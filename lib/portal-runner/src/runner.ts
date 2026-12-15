import { portalExecutionAdmissionGate } from "./admission/portalAdmissionEligibility.js";
/**
 * runner.ts — orchestrates the adapter login + submit flow for a single
 * portal submission.
 *
 * Dry mode  — skips the final portal submit click (doSubmit=false) but still
 *             performs a real browser login and fills every form step.
 *             Credentials are therefore required for dry mode as well.
 *
 * Real mode — caller resolves credentials (DB-first, env fallback) and
 *             passes them as `creds`. The runner injects them into the
 *             adapter via setCredsOverride() before calling adapter.login(),
 *             then clears the override in finally.
 *
 * Screenshot flow:
 *   Adapters capture per-step screenshots and return local /tmp paths in
 *   result.screenshots.  The runner reads each file, uploads it to Object
 *   Storage (PRIVATE_OBJECT_DIR), and stores the persistent /objects/…
 *   reference in RunResult.screenshotUrls.  Upload failures are non-fatal
 *   (e.g. when PRIVATE_OBJECT_DIR is not configured in dev environments).
 *   Local /tmp screenshot files are cleaned up in the finally block.
 *
 * Memory discipline:
 *   - Screenshots are written directly to /tmp by the adapter (no PNG buffer
 *     held in the JS heap during submission). The runner reads one at a time
 *     for upload, then deletes the local file.
 *   - session.close() closes page → context → browser in order.
 *   - tempDir (containing downloaded document files) is deleted in finally.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyPortalOperation } from "./workerScope.js";
import { PortalDocumentsPending } from "./mandatoryDocuments.js";
import { and, eq, isNull, sql } from "drizzle-orm";
import { auditLogsTable, portalSubmissionsTable as queue, db } from "@workspace/db";
import {
  resolveAdapterByKey,
  resolveAdapterForUniversity,
  setCredsOverride,
  clearCredsOverride,
  isSitMember,
  assertSubmitResultContract,
  evaluatePortalPreflight,
  evaluateSitSubmissionIdentityGate,
  PortalSubmissionBlockedError,
} from "@workspace/portal-adapters";
import type {
  SubmitResult,
  SubmitProfile,
  SubmitFiles,
} from "@workspace/portal-adapters";
import {
  uploadBufferToGcs,
  resolveObjectPaths,
} from "@workspace/object-storage";
import { claimApplicationTarget, type ClaimedSubmission } from "./queue.js";
import { loadProgramMapping } from "./programMappingLoader.js";
import { resolveNationalityExclusion } from "./exclusions.js";
import {
  resolveAdapterKey,
  loadAggregatorMemberNames,
} from "./resolveAdapter.js";
import {
  capturePortalRunEvidence,
  PortalRunError,
  type PortalRunEvidence,
} from "./portalEvidence.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ResolvedCreds {
  user: string;
  password: string;
}

export interface RunResult {
  result: SubmitResult;
  screenshotUrls: string[];
  /** PII-safe structural snapshot captured for an unproved terminal outcome. */
  portalEvidence?: PortalRunEvidence;
  /** Extra metadata (dryRun flag, adapter key used, etc.) */
  meta: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// runSubmission
// ---------------------------------------------------------------------------

/**
 * Runs the adapter flow for a claimed submission.
 *
 * @param submission  Claimed submission row (id, universityKey, mode …)
 * @param profile     Built student profile
 * @param files       Downloaded document paths
 * @param tempDir     Temp directory to clean up in finally
 * @param creds       Resolved portal credentials.  Required for BOTH real and
 *                    dry mode — dry mode still performs a full browser login
 *                    and form-fill smoke test; only the final submit click is
 *                    skipped.
 * @param opts        Optional run options. `headless` defaults to true so the
 *                    production worker behaviour is unchanged; the local
 *                    dry-test CLI passes `headless:false` to drive a visible
 *                    browser (residential IP, no Cloudflare/bot block).
 */
export async function runSubmission(
  submission: Pick<
    ClaimedSubmission,
    "id" | "universityKey" | "universityName" | "mode"
  >,
  profile: SubmitProfile,
  files: SubmitFiles,
  tempDir: string,
  creds?: ResolvedCreds,
  opts?: {
    headless?: boolean;
    diagnosticApplicationId?: number;
    revalidateWorker?: () => Promise<void>;
    adapterKey?: string;
    /** Program-mapping key override (multi-portal account key when routed). */
    programMappingKey?: string;
    /** Member catalog university id for member-level program overrides. */
    memberUniversityId?: number | null;
  },
): Promise<RunResult> {
  async function requireCurrentAdmission() {
    if (submission.mode === "real") {
      const gate = await portalExecutionAdmissionGate(submission.id,submission.universityKey,profile);
      if (!gate.ready) throw new Error(`ADMISSION_REVIEW_REQUIRED: ${gate.code}`);
    }
    const diagnostic = opts?.diagnosticApplicationId !== undefined;
    if (!creds?.user || !creds.password || !opts?.adapterKey || (diagnostic && submission.mode !== "dry"))
      throw new Error("PORTAL_EXECUTION_SCOPE_REQUIRED");
    await verifyPortalOperation(opts.revalidateWorker, {
      ...(diagnostic ? {applicationId: opts.diagnosticApplicationId, submissionId: undefined} : {submissionId: submission.id}),
      mode: submission.mode, universityKey: submission.universityKey, adapterKey: opts.adapterKey,
    });
  }
  try { await requireCurrentAdmission(); }
  catch (error) { await cleanup(tempDir); throw error; }

  // ----- 0. Preventive nationality-exclusion check ------------------------
  // If the student's nationality is on this university's exclusive-region list
  // the application must go through a specific agency — skip the portal ENTIRELY
  // (no login, no submit) and surface a permanent exclusive_region result. This
  // fires for BOTH dry and real mode; the writeback maps it ahead of dry_run.
  const exclusion = await resolveNationalityExclusion(
    submission.universityKey,
    profile.nationality,
  );
  if (exclusion.excluded) {
    await cleanup(tempDir);
    return {
      result: {
        submitted: false,
        alreadyExists: false,
        programMissing: false,
        exclusiveRegion: true,
        ...(exclusion.agencyName
          ? { exclusiveAgency: exclusion.agencyName }
          : {}),
        detail: exclusion.agencyName
          ? `Exclusive bölge — ${exclusion.agencyName} üzerinden başvurulmalı`
          : "Exclusive bölge — acenta üzerinden başvurulmalı",
      },
      screenshotUrls: [],
      meta: { exclusionSkipped: true },
    };
  }

  // ----- 1. Resolve adapter -----------------------------------------------
  // Priority:
  //   1. opts.adapterKey — explicit override from a routed caller (junction /
  //      routes_via). Passed only when a redirect actually applies.
  //   2. resolveAdapterKey(universityKey).adapterKey — maps the submission's
  //      universityKey to its registered adapter via portal_universities.
  //      adapter_key. This is what makes AGGREGATOR keys resolve to their
  //      adapters (study_in_turkey → sit, united_education → united) and keeps
  //      member→aggregator precedence at the adapter level: a member submission
  //      arrives with universityKey=study_in_turkey and MUST pick "sit", never
  //      the member's standalone adapter (e.g. salesforce:atlas).
  //   3. raw universityKey — legacy fallback for standalone portals where
  //      universityKey === adapter_key (e.g. topkapi); byte-for-byte unchanged.
  //   4. universityName — last-resort name match.
  // Always resolve via DB (cheap, try/catched) — even when opts.adapterKey is
  // supplied by a caller that already routed — so `resolved.routedVia` is
  // available below for the aggregator dynamic-membership lookup regardless
  // of caller. This does not change adapter SELECTION (still opts.adapterKey
  // first) — it only widens what we know about the routing that occurred.
  const resolved = await resolveAdapterKey(submission.universityKey);
  const resolvedAdapterKey = opts?.adapterKey ?? resolved.adapterKey;

  const primary = await resolveAdapterByKey(resolvedAdapterKey);
  const adapter = opts?.revalidateWorker
    ? (primary?.key === resolvedAdapterKey && resolved.adapterKey === resolvedAdapterKey ? primary : null)
    : primary ?? (await resolveAdapterByKey(submission.universityKey)) ??
      (await resolveAdapterForUniversity(submission.universityName));

  if (!adapter) {
    await cleanup(tempDir);
    throw new Error(
      `NO_ADAPTER: no adapter found for key="${submission.universityKey}" / name="${submission.universityName}"`,
    );
  }

  // ----- 1.5 SIT membership enforcement -----------------------------------
  // Being in the SIT CATALOG is NOT the same as being a real SIT member for
  // FAS. Non-member universities (applied to DIRECTLY via their own panels,
  // e.g. Altınbaş / İstanbul Okan / Üsküdar) must NEVER have anything created
  // in SIT. Skip the portal ENTIRELY (no login, no student, no application) and
  // route them to the direct channel. Gated by SIT_ENFORCE_MEMBERSHIP (default
  // ON); set it to "false" for a one-off test run that processes every uni.
  // Dynamic DB "Members" list for aggregator adapters (united/sit). Sourced
  // from portal_account_universities under the aggregator's OWN key so the
  // panel's Members tab is the live source of truth: adding a university
  // there makes it recognized as a member immediately, no code deploy needed.
  // UNION'd with each adapter's static allowlist (never shrinks it) — a
  // transient DB failure (loadAggregatorMemberNames fails safe to []) degrades
  // to the pre-existing static behaviour instead of blocking known members.
  // Note: removing a university from the panel already stops routing to this
  // adapter upstream (resolveAdapterKey no longer returns "united"/"sit" for
  // it), independent of this list.
  let memberUniversities: string[] | undefined;
  if (adapter.key === "united" || adapter.key === "sit") {
    const aggregatorPortalKey = resolved.routedVia ?? submission.universityKey;
    memberUniversities = await loadAggregatorMemberNames(aggregatorPortalKey);
  }

  if (adapter.key === "sit" && process.env.SIT_ENFORCE_MEMBERSHIP !== "false") {
    const targetName =
      profile.universityName ?? submission.universityName ?? "";
    const member = isSitMember(targetName, memberUniversities);
    console.log(
      `[sit] membership: ${targetName || "(unknown)"} → member=${member} (route=${member ? "sit" : "direct"})`,
    );
    if (!member) {
      await cleanup(tempDir);
      return {
        result: {
          submitted: false,
          alreadyExists: false,
          programMissing: false,
          skippedNotMember: true,
          routeTo: "direct",
          detail: `SIT üyesi değil — doğrudan üniversite panelinden başvurulmalı ("${targetName}")`,
        },
        screenshotUrls: [],
        meta: { sitMembershipSkipped: true },
      };
    }
  }

  // ----- 2. Final browser-free readiness gate ------------------------------
  // API enqueue paths run the same preflight and may recover missing values
  // from documents first. Re-evaluate inside the runner as a defense-in-depth
  // boundary so stale/legacy queued rows still cannot open a portal with an
  // incomplete profile.
  const preflight = evaluatePortalPreflight({
    adapterKey: adapter.key,
    profile,
    files,
  });
  if (preflight.supported && !preflight.ready) {
    await cleanup(tempDir);
    throw new Error(
      `PORTAL_PREFLIGHT_NOT_READY: adapter=${adapter.key}` +
        ` missing=${preflight.missingFields.join(",") || "-"}` +
        ` incompatible=${preflight.incompatibleFields.map((issue) => issue.field).join(",") || "-"}` +
        ` documents=${preflight.missingDocuments.join(",") || "-"}`,
    );
  }

  if (adapter.key === "sit") {
    const identity = evaluateSitSubmissionIdentityGate(
      profile,
      profile.passportIdentityProof,
    );
    if (!identity.allowed) {
      await cleanup(tempDir);
      throw new Error(
        `SIT_IDENTITY_PROOF_FAILED: fields=${identity.fields.join(",") || "passportIdentityProof"}`,
      );
    }
    if (identity.verification === "unavailable") {
      console.warn(
        `[portal-runner] SIT passport proof unavailable for submission #${submission.id}; ` +
          "continuing after deterministic identity and document validation",
      );
    }
  }

  const isDry = submission.mode !== "real";

  // ----- 4. Login + submit -------------------------------------------------
  // doSubmit=true for real mode; doSubmit=false for dry mode (fill form, no click)
  const localScreenshots: string[] = [];
  let session: Awaited<ReturnType<typeof adapter.login>> | null = null;

  if (creds) {
    setCredsOverride(adapter.key, {
      user: creds.user,
      password: creds.password,
    });
  }

  try {
    await requireCurrentAdmission();
    session = await adapter.login({ headless: opts?.headless ?? true, credentials: creds });

    // Inject panel-managed mapping (synonyms / program & country overrides)
    // keyed by universityKey. Empty/missing row → fields omitted → the adapter
    // falls back to its built-in code defaults (no behaviour change). The DB
    // values, when present, are merged OVER the built-ins by the adapter.
    const mapping = await loadProgramMapping(
      opts?.programMappingKey ?? submission.universityKey,
      opts?.memberUniversityId ?? null,
    );
    const enrichedProfile: SubmitProfile = {
      ...profile,
      ...mapping,
      ...(memberUniversities !== undefined ? { memberUniversities } : {}),
    };

    await requireCurrentAdmission();
    const result = await adapter.submit(
      session,
      enrichedProfile,
      files,
      !isDry,
    );
    assertSubmitResultContract(adapter.key, result);
    const adapterError =
      typeof (result as SubmitResult & { error?: unknown }).error === "string"
        ? (result as SubmitResult & { error: string }).error
        : "";
    const terminalOutcomeProved =
      result.submitted ||
      result.alreadyExists ||
      result.programMissing ||
      result.programFull ||
      result.exclusiveRegion ||
      result.skippedNotMember;
    const portalEvidence =
      adapterError || (!isDry && !terminalOutcomeProved)
        ? await capturePortalRunEvidence(session.page, adapter.key)
        : null;

    // ----- 4. Upload per-step screenshots to Object Storage ----------------
    // Adapters write screenshots to /tmp and return local paths in
    // result.screenshots.  We upload each one and store the /objects/…
    // reference.  Non-fatal: if PRIVATE_OBJECT_DIR is not set (dev
    // environments) or upload fails, screenshotUrls is simply empty.
    const rawShots = result.screenshots ?? [];
    const persistentUrls: string[] = [];

    for (let i = 0; i < rawShots.length; i++) {
      const shotPath = rawShots[i];
      if (!shotPath) continue;
      localScreenshots.push(shotPath);
      try {
        const buffer = await fs.readFile(shotPath);
        const basename = path.basename(shotPath);
        const { gcsPath, objectsRef } = resolveObjectPaths(
          `portal-submissions/${submission.id}/${i}-${basename}`,
        );
        await uploadBufferToGcs({ gcsPath, buffer, contentType: "image/png" });
        persistentUrls.push(objectsRef);
      } catch {
        // Non-fatal — PRIVATE_OBJECT_DIR not set, GCS unavailable, etc.
      }
    }

    return {
      result,
      screenshotUrls: persistentUrls,
      ...(portalEvidence ? { portalEvidence } : {}),
      meta: {
        adapterKey: adapter.key,
        preflight,
        ...(isDry ? { dryRun: true } : {}),
      },
    };
  } catch (error) {
    if (error instanceof PortalDocumentsPending) throw error;
    if (error instanceof PortalSubmissionBlockedError) {
      return {
        result: {
          submitted: false,
          alreadyExists: false,
          programMissing: false,
          blockedReason: error.reason,
          detail: error.message,
        },
        screenshotUrls: [],
        meta: { adapterKey: adapter.key, preflight, ...(isDry ? { dryRun: true } : {}) },
      };
    }
    const portalEvidence = session
      ? await capturePortalRunEvidence(session.page, adapter.key)
      : null;
    const message = error instanceof Error ? error.message : String(error);
    throw new PortalRunError(message, portalEvidence);
  } finally {
    if (creds) clearCredsOverride(adapter.key);
    // Close page → context → browser in order (see browser.ts)
    await session?.close().catch(() => {});
    await cleanup(tempDir);
    // Clean up local /tmp screenshot files written by the adapter
    for (const p of localScreenshots) {
      await fs.unlink(p).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

// Never convert a pre-dispatch approval wait into a failed application, a
// provider retry, or a new submission. Leave the original intent in the queue.
export async function deferPortalDocuments(claim: ClaimedSubmission, workerId: string): Promise<boolean> {
  return db.transaction(async tx => {
    const [row] = await tx.update(queue).set({
      status: "queued", error: "PORTAL_DOCUMENT_APPROVAL_PENDING", lockedBy: null, lockedAt: null,
      updatedAt: sql`clock_timestamp()`,
    }).where(and(
      eq(queue.id, claim.id), eq(queue.applicationId, claim.applicationId), eq(queue.studentId, claim.studentId),
      eq(queue.status, "running"), eq(queue.lockedBy, workerId), eq(queue.attempts, claim.attempts + 1),
      eq(queue.universityKey, claim.universityKey), eq(queue.mode, claim.mode),
      eq(queue.submissionAction, "submit"), eq(queue.submissionAction, claim.submissionAction),
      sql`${queue.targetIdentitySha256} is not distinct from ${claim.targetIdentitySha256}`,
      sql`${queue.adapterKey} is not distinct from ${claim.adapterKey}`,
      sql`${queue.enqueuedBy} is not distinct from ${claim.enqueuedBy}`,
      isNull(queue.deletedAt), isNull(queue.providerCommittedAt), isNull(queue.organizationId),
      sql`exists (select 1 from applications a join students s on s.id=a.student_id
         join branches b on b.id=s.branch_id and b.archived_at is null
         where a.id=${queue.applicationId} and s.id=${queue.studentId}
           and a.branch_id=s.branch_id and a.agent_id is not distinct from s.agent_id
           and ${sql.raw(claimApplicationTarget)} = ${claim.applicationTarget}
           and a.deleted_at is null and s.deleted_at is null for share of a,s,b)`,
    )).returning({id: queue.id});
    if (!row) return false;
    await tx.insert(auditLogsTable).values({
      action: "portal.awaiting_document_approval", resource: "portal_submission", resourceId: row.id,
      changes: JSON.stringify({applicationId: claim.applicationId, attempt: claim.attempts + 1}),
    });
    return true;
  });
}

export async function cleanupPortalProfile(tempDir: string): Promise<void> {
  if (path.dirname(tempDir) !== path.resolve(os.tmpdir()) ||
      !/^portal-(?:sub|app)-[1-9][0-9]*-[a-zA-Z0-9]{6}$/.test(path.basename(tempDir))) return;
  const stat = await fs.lstat(tempDir).catch(() => null);
  if (!stat?.isDirectory() || (process.getuid && stat.uid !== process.getuid())) return;
  await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
}
const cleanup = cleanupPortalProfile;
