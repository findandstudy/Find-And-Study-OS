import { db, signedContractsTable, contractTemplatesTable, emailQueueTable } from "@workspace/db";
import { signedPdfPath } from "./signedPdfPath";
import { boundSignature } from "./signedArtifactScope";
import { and, eq, isNull, isNotNull, gt, lt, or, asc } from "drizzle-orm";
import { buildSignedContractEmail, sendEmail, getAppBaseUrl } from "./email";
import { ensureSignedContractPdf, readObjectBuffer } from "./signContract";
import { dispatchNotification } from "./notificationDispatcher";
import { EMAIL_ATTACHMENT_LIMITS, deserializeEmailAttachments, isEmailMailbox } from "./emailDeliveryPolicy";
import { observeQueueCycle } from "./queueObservations";
import { signedContractRollout } from "./signedContractRolloutPolicy";

// These effects are injected only by isolated tests. Production keeps the same
// renderer, storage and durable email queue; no alternate delivery path exists.
export type SignedContractDeliveryEffects = {
  ensurePdf: typeof ensureSignedContractPdf;
  readPdf: (key: string) => Promise<Buffer>;
  buildEmail: typeof buildSignedContractEmail;
  sendEmail: typeof sendEmail;
  notify: typeof dispatchNotification;
};

const deliveryEffects: SignedContractDeliveryEffects = {
  ensurePdf: ensureSignedContractPdf,
  readPdf: async (key) => {
    const buffer = await readObjectBuffer(key, EMAIL_ATTACHMENT_LIMITS.totalBytes);
    if (!buffer) throw new Error("SIGNED_CONTRACT_PDF_NOT_READY");
    return buffer;
  },
  buildEmail: buildSignedContractEmail,
  sendEmail,
  notify: dispatchNotification,
};

function requirePdfAttachment(buffer: Buffer): void {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8
    || buffer.length > EMAIL_ATTACHMENT_LIMITS.totalBytes
    || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("SIGNED_CONTRACT_PDF_ATTACHMENT_INVALID");
  }
}

// How often the delivery sweep runs. Delivery is best-effort and not latency
// sensitive — a sub-minute cadence is plenty for an agent who has just signed.
const DELIVERY_INTERVAL_MS = 30_000;
// Legacy rows retain their recent-only window. Explicit new signature intents
// remain eligible at any age; historical rows are never bulk-enrolled.
const RECENT_WINDOW_DAYS = 3;
// Bound the primary sweep per tick. Each claimed row now also renders one PDF
// (serialized via withRenderLock inside ensureSignedContractPdf), so this also
// caps concurrent render pressure on the instance.
const BATCH_SIZE = 5;
// Legacy-row PDF backfill batch. Deliberately smaller than BATCH_SIZE and run
// AFTER the primary sweep so it never delays freshly-signed deliveries and
// drains a large historical backlog gradually instead of overwhelming a
// memory-constrained instance.
const BACKFILL_BATCH_SIZE = 3;
// A claimed-but-not-delivered row is considered abandoned (worker crashed/
// restarted mid-delivery) after this long and becomes reclaimable. Comfortably
// longer than the worst-case SMTP timeout.
const LEASE_TIMEOUT_MS = 5 * 60_000;
const PDF_ONLY_BATCH_SIZE = 3;

// A signed-PDF render that fails for one of these reasons is treated as an
// out-of-memory / Chromium-crash event: the lease is released (emailed_at stays
// NULL) so the row is retried on a later sweep, instead of being marked
// delivered without a PDF. Case-insensitive; "OOM" also matches "oom".
const OOM_PATTERN = /out of memory|OOM|Chromium|page crashed|Protocol error|Target closed/i;
// Consecutive OOM/crash counter across sweeps. Reset to 0 on the next successful
// render. When it reaches 5 we emit a single CRITICAL alarm log so a super_admin
// can intervene (e.g. the instance is persistently memory-starved). It does NOT
// stop the worker — delivery keeps retrying.
let oomStreak = 0;

/**
 * Lightweight delivery worker for signed contracts produced by the in-app /
 * onboarding signing flow (finalizeSign leaves emailed_at = NULL). For each
 * pending row the worker:
 *   1. Claims an exclusive lease (delivery_claimed_at) so concurrent instances
 *      never double-deliver.
 *   2. Renders + uploads the signed PDF via ensureSignedContractPdf() and sets
 *      agents.contractUrl. This is the ONLY place headless Chromium runs for the
 *      in-app / onboarding signing flow — never on a request path.
 *   3. Leaves agent dates to the renderer for the newest bound contract.
 *   4. Sends the final PDF attachment to the signer through the durable queue.
 *   5. Fires contract.signed via the notification-rule system (in_app + email
 *      to roles as configured in Settings > Notification Rules).
 *   6. Marks emailed_at = now, permanently excluding the row from future sweeps.
 *
 * PDF rendering runs HERE, off the request path, by design. Chromium is
 * memory-heavy and, when launched inside an HTTP handler, OOM-killed the 512MB
 * autoscale container while a sign POST was in-flight — the edge proxy then
 * returned its own HTML "403 Forbidden" instead of completing the request.
 * Moving the render into this background sweep keeps every request path free of
 * Chromium. If a render still OOMs/crashes here (OOM_PATTERN), the lease is
 * released and emailed_at stays NULL so the row is retried on a later sweep —
 * the instance restarting mid-render never permanently loses delivery.
 */
export async function deliverPendingSignedContracts(effects: SignedContractDeliveryEffects = deliveryEffects): Promise<boolean> {
  let ok = true;
  try {
    const mode = process.env.SIGNED_CONTRACT_DELIVERY_MODE;
    if (mode !== undefined && !["prepare", "send"].includes(mode)) return false;
    // Scope before LIMIT: unrelated older rows must not starve a selected canary
    // or future cohort. Policy checks below remain the execution-time authority.
    let scope;
    if (mode === "prepare") scope = isNull(signedContractsTable.pdfObjectKey);
    if (mode === "send") {
      if (process.env.SIGNED_CONTRACT_SMTP_SCOPE === "canary") {
        const id = process.env.SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID ?? "";
        if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) return false;
        scope = eq(signedContractsTable.id, Number(id));
      } else if (process.env.SIGNED_CONTRACT_SMTP_SCOPE === "future") {
        const value = process.env.SIGNED_CONTRACT_SMTP_FUTURE_FROM ?? "";
        const time = Date.parse(value);
        if (!Number.isFinite(time) || new Date(time).toISOString() !== value) return false;
        scope = and(gt(signedContractsTable.signedAt, new Date(time - 1)), gt(signedContractsTable.deliveryRequestedAt, new Date(time - 1)));
      } else return false;
    }
    const cutoff = new Date(Date.now() - RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const leaseExpiry = new Date(Date.now() - LEASE_TIMEOUT_MS);
    // A row is a delivery candidate when it has never been delivered
    // (emailed_at IS NULL), has a durable intent or was signed recently, and is either unclaimed or its
    // claim lease has expired (the previous attempt crashed mid-flight).
    const reclaimable = or(
      isNull(signedContractsTable.deliveryClaimedAt),
      lt(signedContractsTable.deliveryClaimedAt, leaseExpiry),
    );
    const pending = await db.select({
      id: signedContractsTable.id,
      signingSessionId: signedContractsTable.signingSessionId,
      templateId: signedContractsTable.templateId,
      agentId: signedContractsTable.agentId,
      signerEmail: signedContractsTable.signerEmail,
      signerName: signedContractsTable.signerName,
      signedAt: signedContractsTable.signedAt,
      deliveryIntentVersion: signedContractsTable.deliveryIntentVersion,
      deliveryRequestedAt: signedContractsTable.deliveryRequestedAt,
    })
      .from(signedContractsTable)
      .where(and(boundSignature, isNull(signedContractsTable.emailedAt), or(
        and(eq(signedContractsTable.deliveryIntentVersion, 1), isNotNull(signedContractsTable.deliveryRequestedAt)),
        gt(signedContractsTable.signedAt, cutoff),
      ), reclaimable, scope))
      .orderBy(asc(signedContractsTable.signedAt))
      .limit(BATCH_SIZE);

    if (pending.length === 0) return true;

    const portalUrl = `${getAppBaseUrl()}/login`;
    const adminContractUrl = `${getAppBaseUrl()}/admin/contracts`;

    for (const row of pending) {
      if (signedContractRollout(row) === "off") continue;
      // Atomically claim a lease on the row so concurrent workers / instances
      // don't deliver twice. The lease (delivery_claimed_at) is DISTINCT from
      // the delivered marker (emailed_at): we only set the lease here, and set
      // emailed_at after delivery succeeds. A crash between the two leaves the
      // lease to expire and the row to be reclaimed — delivery is never
      // permanently lost.
      const claimedAt = new Date();
      const owned = and(
        eq(signedContractsTable.id, row.id), boundSignature, isNull(signedContractsTable.emailedAt),
        eq(signedContractsTable.signingSessionId, row.signingSessionId),
        eq(signedContractsTable.templateId, row.templateId),
        row.agentId === null ? isNull(signedContractsTable.agentId) : eq(signedContractsTable.agentId, row.agentId),
        eq(signedContractsTable.signerEmail, row.signerEmail),
      );
      const lease = and(owned, eq(signedContractsTable.deliveryClaimedAt, claimedAt));
      const claimed = await db.update(signedContractsTable)
        .set({ deliveryClaimedAt: claimedAt })
        .where(and(owned, reclaimable, scope))
        .returning({ id: signedContractsTable.id });
      if (claimed.length === 0) continue;

      // Render + upload the signed PDF (and hydrate agents.contractUrl) BEFORE
      // marking the row delivered, so by the time the notification emails go out
      // the download is ready. This is the single Chromium launch site for this
      // flow and it lives off the request path. On an OOM/crash we release the
      // lease and leave emailed_at NULL for a later retry; a non-OOM render error
      // is handled the same way (retry) but without the OOM streak bookkeeping.
      try {
        await effects.ensurePdf(row.id);
        oomStreak = 0;
      } catch (pdfErr) {
        ok = false;
        const msg = String((pdfErr as any)?.message || pdfErr || "");
        if (OOM_PATTERN.test(msg)) {
          oomStreak++;
          console.warn(`[contract-pdf] OOM/crash detected for row=${row.id}, releasing lease for retry`);
          if (oomStreak >= 5) {
            console.error("[contract-pdf] CRITICAL: 5 consecutive OOMs, manual intervention needed");
          }
        } else {
          console.error(`[SIGNED-DELIVERY] PDF render failed for signed_contract ${row.id}, releasing lease for retry`);
        }
        // Both OOM and non-OOM render errors: keep emailed_at NULL and release
        // the lease so the row is retried on a later sweep (still bounded by
        // RECENT_WINDOW_DAYS). Do not throw — the sweep continues to the next row.
        try {
          await db.update(signedContractsTable)
            .set({ deliveryClaimedAt: null })
            .where(and(eq(signedContractsTable.id, row.id), isNull(signedContractsTable.emailedAt), eq(signedContractsTable.deliveryClaimedAt, claimedAt)));
        } catch (resetErr) {
          console.error(`[SIGNED-DELIVERY] failed to release lease for signed_contract ${row.id}`);
        }
        continue;
      }

      // Prepare may render the immutable artifact, but cannot enqueue, notify,
      // activate an agent or mark delivery. Recheck after rendering as well.
      if (signedContractRollout(row) !== "send") {
        await db.update(signedContractsTable).set({ deliveryClaimedAt: null })
          .where(and(eq(signedContractsTable.id, row.id), eq(signedContractsTable.deliveryClaimedAt, claimedAt)));
        continue;
      }

      try {
        const [template] = await db.select({ name: contractTemplatesTable.name, language: contractTemplatesTable.language })
          .from(contractTemplatesTable)
          .where(eq(contractTemplatesTable.id, row.templateId));
        const templateName = template?.name || "Contract";

        // No agent writes from delivery. An old receipt may arrive long after a newer signature.
        const signerEmail = (row.signerEmail || "").trim();
        if (!isEmailMailbox(signerEmail)) throw new Error("SIGNED_CONTRACT_RECIPIENT_INVALID");
        const [pdfRow] = await db.select({
          pdfObjectKey: signedContractsTable.pdfObjectKey, evidenceHash: signedContractsTable.evidenceHash,
          signerName: signedContractsTable.signerName, signedAt: signedContractsTable.signedAt,
          deliveryRequestedAt: signedContractsTable.deliveryRequestedAt,
          deliveryIntentVersion: signedContractsTable.deliveryIntentVersion,
        }).from(signedContractsTable).where(lease);
        if (!pdfRow?.pdfObjectKey || !pdfRow.evidenceHash || !/^[a-f0-9]{64}$/.test(pdfRow.evidenceHash) ||
            pdfRow.signerName !== row.signerName || pdfRow.signedAt.getTime() !== row.signedAt.getTime() ||
            pdfRow.deliveryIntentVersion !== row.deliveryIntentVersion ||
            pdfRow.deliveryRequestedAt?.getTime() !== row.deliveryRequestedAt?.getTime()) {
          throw new Error("SIGNED_CONTRACT_PDF_NOT_READY");
        }
        const path = signedPdfPath(pdfRow.pdfObjectKey, row.signingSessionId);
        if (!path) throw new Error("SIGNED_CONTRACT_PDF_SCOPE");
        const current = and(lease, eq(signedContractsTable.pdfObjectKey, pdfRow.pdfObjectKey),
          eq(signedContractsTable.evidenceHash, pdfRow.evidenceHash));
        {
          // A completion email must contain the stored final artifact. Storage
          // failures must not silently turn it into an attachment-free email.
          const pdfBuffer = await effects.readPdf(path);
          requirePdfAttachment(pdfBuffer);
          const idempotencyKey = `signed-contract:${row.id}:signer:v1`;
          const [receipt] = await db.select({
            toEmail: emailQueueTable.toEmail,
            status: emailQueueTable.status,
            sentAt: emailQueueTable.sentAt,
            attachments: emailQueueTable.attachments,
          }).from(emailQueueTable).where(eq(emailQueueTable.idempotencyKey, idempotencyKey));
          let sent: boolean;
          if (receipt) {
            // Branding, template labels and language can change after enqueue.
            // Reconcile the original queued message by its contract, recipient
            // and immutable PDF, never by rebuilding today's mutable email HTML.
            const attachments = deserializeEmailAttachments(receipt.attachments);
            if (receipt.toEmail !== signerEmail || attachments?.length !== 1
              || attachments[0].contentType !== "application/pdf"
              || !attachments[0].content.equals(pdfBuffer)) {
              throw new Error("SIGNED_CONTRACT_EMAIL_RECEIPT_MISMATCH");
            }
            // Pending work is owned by the existing queue worker. Processing,
            // unknown and failed outcomes are not a new-send authorization.
            sent = receipt.status === "sent" && receipt.sentAt instanceof Date && Number.isFinite(receipt.sentAt.getTime());
          } else {
            const email = await effects.buildEmail({
              signerName: row.signerName,
              templateName,
              portalUrl,
              language: template?.language,
            });
            const safeSlug = templateName.replace(/[^a-z0-9]/gi, "-").replace(/-+/g, "-").slice(0, 60) || "Contract";
            const [fresh] = await db.select({ id: signedContractsTable.id }).from(signedContractsTable).where(current);
            if (!fresh || Date.now() - claimedAt.getTime() >= LEASE_TIMEOUT_MS || signedContractRollout(row) !== "send")
              throw new Error("SIGNED_CONTRACT_ROLLOUT_BLOCKED");
            sent = await effects.sendEmail(signerEmail, email, {
              // The existing queue's exact-payload replay remains a final race
              // guard if another owner enqueues between the read and insertion.
              idempotencyKey,
              attachments: [{ filename: `${safeSlug}-signed.pdf`, content: pdfBuffer, contentType: "application/pdf" }],
            });
          }
          if (sent !== true) throw new Error("SIGNED_CONTRACT_EMAIL_NOT_CONFIRMED");
        }

        // Persist only a confirmed SMTP/durable-queue receipt, under our lease.
        const delivered = await db.update(signedContractsTable)
          .set({ emailedAt: new Date(), deliveryClaimedAt: null })
          .where(current)
          .returning({ id: signedContractsTable.id });
        if (delivered.length === 0) continue;

        // Notify admins/super_admins via the notification-rule system (respects
        // Settings > Notification Rules > Contracts > Contract Signed channels/active).
        // This replaces the previous hardcoded buildSignedContractAdminEmail loop.
        (async () => {
          try {
            await effects.notify({
              event: "contract.signed",
              data: { contractId: row.id },
              title: "Contract Signed",
              body: `${row.signerName || signerEmail || "A signer"} signed "${templateName}".`,
              templateVars: {
                signerName: row.signerName || "",
                signerEmail,
                contractName: templateName,
                contractLink: adminContractUrl,
              },
            });
          } catch (e) { console.error(`[SIGNED-DELIVERY] contract.signed dispatch failed for signed_contract ${row.id}`); }
        })();

        console.log(`[SIGNED-DELIVERY] delivered signed_contract ${row.id}`);
      } catch (err) {
        ok = false;
        // Release the lease so the row is retried on the next sweep (still bounded
        // by RECENT_WINDOW_DAYS). emailed_at stays NULL, so a partial failure
        // before a confirmed receipt never marks the row delivered. If storing
        // the marker failed after SMTP accepted it, the durable key reconciles
        // that already-sent result on the next attempt without a second send.
        console.error(`[SIGNED-DELIVERY] delivery failed for signed_contract ${row.id}, releasing lease for retry`);
        try {
          await db.update(signedContractsTable)
            .set({ deliveryClaimedAt: null })
            .where(and(eq(signedContractsTable.id, row.id), isNull(signedContractsTable.emailedAt), eq(signedContractsTable.deliveryClaimedAt, claimedAt)));
        } catch (resetErr) {
          console.error(`[SIGNED-DELIVERY] failed to release lease for signed_contract ${row.id}`);
        }
      }
    }
    return ok;
  } catch (err) {
    console.error("[SIGNED-DELIVERY] sweep error");
    return false;
  }
}

/**
 * Backfill for legacy signed contracts that were delivered (emailed_at IS NOT
 * NULL) BEFORE PDF rendering moved into this worker, so they never got a
 * pdf_object_key. For each such row we ONLY render + upload the PDF
 * (ensureSignedContractPdf also hydrates agents.contractUrl). We never re-send
 * any email and never touch emailed_at — these rows are already delivered.
 *
 * Runs at the tail of each sweep with a small batch so it never delays the
 * primary (freshly-signed) flow and drains a large historical backlog
 * gradually. The lease re-uses delivery_claimed_at: the primary sweep only ever
 * considers emailed_at IS NULL rows, so the two candidate sets are disjoint and
 * can never contend for the same row. No new column / migration is required.
 */
export async function backfillMissingSignedPdfs(): Promise<boolean> {
  let ok = true;
  try {
    const leaseExpiry = new Date(Date.now() - LEASE_TIMEOUT_MS);
    const reclaimable = or(
      isNull(signedContractsTable.deliveryClaimedAt),
      lt(signedContractsTable.deliveryClaimedAt, leaseExpiry),
    );
    const candidates = await db.select({ id: signedContractsTable.id })
      .from(signedContractsTable)
      .where(and(
        boundSignature,
        isNull(signedContractsTable.pdfObjectKey),
        isNull(signedContractsTable.evidenceHash),
        isNotNull(signedContractsTable.emailedAt),
        reclaimable,
      ))
      .orderBy(asc(signedContractsTable.signedAt))
      .limit(BACKFILL_BATCH_SIZE);

    if (candidates.length === 0) return true;

    for (const row of candidates) {
      // Atomically claim via delivery_claimed_at. Reusing this column is safe:
      // emailed rows are never primary-sweep candidates, so there is no contention.
      const claimedAt = new Date();
      const claimed = await db.update(signedContractsTable)
        .set({ deliveryClaimedAt: claimedAt })
        .where(and(
          eq(signedContractsTable.id, row.id),
          boundSignature,
          isNull(signedContractsTable.pdfObjectKey),
          isNull(signedContractsTable.evidenceHash),
          isNotNull(signedContractsTable.emailedAt),
          or(isNull(signedContractsTable.deliveryClaimedAt), lt(signedContractsTable.deliveryClaimedAt, leaseExpiry)),
        ))
        .returning({ id: signedContractsTable.id });
      if (claimed.length === 0) continue;

      console.log(`[contract-pdf-backfill] start row=${row.id}`);
      try {
        // Render + upload only. ensureSignedContractPdf sets pdf_object_key
        // (compare-and-set) which permanently drops the row from this backfill
        // set; it does NOT email and does NOT touch emailed_at.
        await ensureSignedContractPdf(row.id);
        oomStreak = 0;
        console.log(`[contract-pdf-backfill] done row=${row.id}`);
      } catch (pdfErr) {
        ok = false;
        const msg = String((pdfErr as any)?.message || pdfErr || "");
        if (OOM_PATTERN.test(msg)) {
          oomStreak++;
          console.warn(`[contract-pdf-backfill] OOM detected row=${row.id}, releasing lease for retry`);
          if (oomStreak >= 5) {
            console.error("[contract-pdf] CRITICAL: 5 consecutive OOMs, manual intervention needed");
          }
        } else {
          console.error(`[contract-pdf-backfill] render failed row=${row.id}, releasing lease for retry`);
        }
        // Release the lease so the row is retried on a later sweep. emailed_at is
        // already set and must stay set, so the release guards only on the PDF
        // still being missing.
        try {
          await db.update(signedContractsTable)
            .set({ deliveryClaimedAt: null })
            .where(and(eq(signedContractsTable.id, row.id), eq(signedContractsTable.deliveryClaimedAt, claimedAt), isNull(signedContractsTable.pdfObjectKey)));
        } catch (resetErr) {
          console.error(`[contract-pdf-backfill] failed to release lease for row=${row.id}`);
        }
      }
    }
    return ok;
  } catch (err) {
    console.error("[contract-pdf-backfill] sweep error");
    return false;
  }
}

/**
 * Render-only sweep used by local HTTP development when the global background
 * job coordinator is intentionally disabled. It never sends email, dispatches
 * notifications, or marks a contract delivered. The existing database lease
 * keeps this safe if two local API processes briefly overlap.
 */
export async function generatePendingSignedContractPdfs(ensurePdf = ensureSignedContractPdf): Promise<void> {
  let ok = true;
  try {
    const cutoff = new Date(Date.now() - RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const leaseExpiry = new Date(Date.now() - LEASE_TIMEOUT_MS);
    const reclaimable = or(
      isNull(signedContractsTable.deliveryClaimedAt),
      lt(signedContractsTable.deliveryClaimedAt, leaseExpiry),
    );
    // Older signatures are eligible only with an existing durable request.
    // Never infer intent, modify finalized evidence or authorize a delivery.
    const eligible = and(
      boundSignature,
      isNull(signedContractsTable.pdfObjectKey),
      isNull(signedContractsTable.evidenceHash),
      or(
        gt(signedContractsTable.signedAt, cutoff),
        and(isNull(signedContractsTable.emailedAt), eq(signedContractsTable.deliveryIntentVersion, 1),
          isNotNull(signedContractsTable.deliveryRequestedAt)),
      ),
      reclaimable,
    );
    const candidates = await db.select({ id: signedContractsTable.id })
      .from(signedContractsTable)
      .where(eligible)
      .orderBy(asc(signedContractsTable.signedAt))
      .limit(PDF_ONLY_BATCH_SIZE);

    for (const row of candidates) {
      const claimedAt = new Date();
      const claimed = await db.update(signedContractsTable)
        .set({ deliveryClaimedAt: claimedAt })
        .where(and(eq(signedContractsTable.id, row.id), eligible))
        .returning({ id: signedContractsTable.id });
      if (claimed.length === 0) continue;

      try {
        await ensurePdf(row.id);
        oomStreak = 0;
        console.log(`[contract-pdf-local] ready row=${row.id}`);
      } catch (pdfErr) {
        ok = false;
        const msg = String((pdfErr as any)?.message || pdfErr || "");
        if (OOM_PATTERN.test(msg)) oomStreak++;
        console.error(`[contract-pdf-local] render failed row=${row.id}`);
      } finally {
        // PDF generation and email delivery are separate concerns. Always
        // release the lease so the normal delivery worker can later claim the
        // row and send its email when that worker is enabled.
        try {
          await db.update(signedContractsTable)
            .set({ deliveryClaimedAt: null })
            .where(and(eq(signedContractsTable.id, row.id), eq(signedContractsTable.deliveryClaimedAt, claimedAt)));
        } catch (resetErr) {
          ok = false;
          console.error(`[contract-pdf-local] failed to release lease for row=${row.id}`);
        }
      }
    }
    observeQueueCycle("signedPdfs", ok);
  } catch (err) {
    observeQueueCycle("signedPdfs", false);
    console.error("[contract-pdf-local] sweep error");
  }
}

export function signedContractPdfWorkerEnabled(
  raw = process.env.SIGNED_CONTRACT_PDF_WORKER_ENABLED,
  nodeEnv = process.env.NODE_ENV,
): boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw !== undefined) {
    console.warn(`[contract-pdf-local] Invalid SIGNED_CONTRACT_PDF_WORKER_ENABLED=${JSON.stringify(raw)}; disabled`);
    return false;
  }
  return nodeEnv === "development" || nodeEnv === "test";
}

/** Match startup precedence. A disabled delivery sweep does not run a second worker. */
export function signedPdfWorkerMode(jobs: boolean): "delivery" | "render" | "off" {
  if (!jobs) return signedContractPdfWorkerEnabled() ? "render" : "off";
  const mode = process.env.SIGNED_CONTRACT_DELIVERY_MODE;
  return mode === undefined || mode === "prepare" || mode === "send" ? "delivery" : "off";
}

let pdfOnlyInterval: ReturnType<typeof setInterval> | null = null;
let pdfOnlyInitialTimer: ReturnType<typeof setTimeout> | null = null;
let pdfOnlySweeping = false;

async function runPdfOnlySweep(): Promise<void> {
  if (pdfOnlySweeping) return;
  pdfOnlySweeping = true;
  try {
    await generatePendingSignedContractPdfs();
  } finally {
    pdfOnlySweeping = false;
  }
}

export function startSignedContractPdfWorker(intervalMs = DELIVERY_INTERVAL_MS): () => Promise<void> {
  if (pdfOnlyInterval || pdfOnlyInitialTimer) return stopSignedContractPdfWorker;
  console.log(`[contract-pdf-local] Render-only worker started, running every ${intervalMs / 1000}s`);
  pdfOnlyInitialTimer = setTimeout(() => {
    pdfOnlyInitialTimer = null;
    void runPdfOnlySweep();
  }, 1_000);
  pdfOnlyInitialTimer.unref?.();
  pdfOnlyInterval = setInterval(() => { void runPdfOnlySweep(); }, intervalMs);
  pdfOnlyInterval.unref?.();
  return stopSignedContractPdfWorker;
}

export async function stopSignedContractPdfWorker(): Promise<void> {
  if (pdfOnlyInitialTimer) clearTimeout(pdfOnlyInitialTimer);
  if (pdfOnlyInterval) clearInterval(pdfOnlyInterval);
  pdfOnlyInitialTimer = null;
  pdfOnlyInterval = null;
  const deadline = Date.now() + 10_000;
  while (pdfOnlySweeping && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

let deliveryInterval: ReturnType<typeof setInterval> | null = null;
let deliveryInitialTimer: ReturnType<typeof setTimeout> | null = null;
// Re-entrancy guard: a sweep can outlast the interval in pathological cases
// (many SMTP calls), so never let two sweeps run concurrently on the same
// instance.
let sweeping = false;

async function runSweep(): Promise<void> {
  if (sweeping) return;
  if (signedPdfWorkerMode(true) !== "delivery") return;
  sweeping = true;
  try {
    // Primary flow first (freshly-signed deliveries), then drain a small batch
    // of legacy rows that predate worker-side rendering. Both have their own
    // internal try/catch and never throw, so one can't starve the other.
    const deliveryOk = await deliverPendingSignedContracts();
    const backfillOk = await backfillMissingSignedPdfs();
    observeQueueCycle("signedPdfs", deliveryOk && backfillOk);
  } finally {
    sweeping = false;
  }
}

export function startSignedContractDeliveryWorker(intervalMs = DELIVERY_INTERVAL_MS): () => Promise<void> {
  if (deliveryInterval || deliveryInitialTimer) return stopSignedContractDeliveryWorker;
  console.log(`[SIGNED-DELIVERY] Worker started, running every ${intervalMs / 1000}s`);
  deliveryInitialTimer = setTimeout(() => {
    deliveryInitialTimer = null;
    void runSweep();
  }, 15000);
  deliveryInterval = setInterval(() => { runSweep(); }, intervalMs);
  return stopSignedContractDeliveryWorker;
}

export async function stopSignedContractDeliveryWorker(): Promise<void> {
  if (deliveryInitialTimer) clearTimeout(deliveryInitialTimer);
  if (deliveryInterval) clearInterval(deliveryInterval);
  deliveryInitialTimer = null;
  deliveryInterval = null;
  const deadline = Date.now() + 10_000;
  while (sweeping && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
