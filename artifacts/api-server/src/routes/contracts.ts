import { crmAction } from "../lib/auth";
import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import type { Request, Response } from "express";
import { signedPdfPath } from "../lib/signedPdfPath";
import { writeAuditObjectInTransaction } from "../lib/transactionAudit";
import { Router, type IRouter } from "express";
import { db, contractTemplatesTable, signingSessionsTable, signedContractsTable, agentsTable, usersTable } from "@workspace/db";
import { and, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { requireAuth, requirePermission } from "../lib/auth";
import { writeAudit } from "../lib/auditLog";
import { createSigningToken } from "../lib/signingTokens";
import { dispatchNotification } from "../lib/notificationDispatcher";
import { buildContractSignRequestEmail, sendEmail, getAppBaseUrl } from "../lib/email";
import { recordContractInvitationAcceptance } from "../lib/contractInvitationReceipt";
import { signedContractFilename } from "../lib/contractRenderer";
import { isAgentInScope } from "../lib/branchScope";
import { contractScope, contractStaff } from "../lib/sensitiveRecordAccess";
import { hasContractCompanySignature, contractRequiresEmailVerification } from "../lib/contractBranding";
import { resolveContractTemplateBranding } from "../lib/contractTemplateBranding";
import { backgroundJobsEnabled } from "../lib/backgroundJobs";
import { decideMissingPdfRecovery, MISSING_PDF_LEASE_RESET, PDF_LEASE_MS } from "../lib/signedContractPdfRecovery";
import { repairSignedContractPdfArtifact } from "../lib/signContract";

const router: IRouter = Router();

const DEFAULT_EXPIRY_DAYS = 14;
const CONTRACT_SUBJECT_TYPES = new Set(["agent", "student", "lead", "application", "university", "company", "other"]);

function parseExpiryDays(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 90 ? parsed : DEFAULT_EXPIRY_DAYS;
}

function parseSubject(input: Record<string, unknown>) {
  const rawType = typeof input.subjectType === "string" ? input.subjectType.trim().toLowerCase() : "";
  if (!rawType) {
    if (input.subjectId != null && input.subjectId !== "") throw new Error("INVALID_SUBJECT_ID");
    return { subjectType: null, subjectId: null, subjectLabel: null };
  }
  if (!CONTRACT_SUBJECT_TYPES.has(rawType)) throw new Error("INVALID_SUBJECT_TYPE");
  const parsedId = input.subjectId === undefined || input.subjectId === null || input.subjectId === ""
    ? null
    : Number(input.subjectId);
  if (rawType === "other" ? parsedId !== null :
      (!(typeof input.subjectId === "number" || (typeof input.subjectId === "string" && /^[1-9]\d*$/.test(input.subjectId))) ||
        !Number.isSafeInteger(parsedId) || Number(parsedId) <= 0 || Number(parsedId) > 2147483647)) {
    throw new Error("INVALID_SUBJECT_ID");
  }
  const subjectLabel = typeof input.subjectLabel === "string" && input.subjectLabel.trim()
    ? input.subjectLabel.trim().slice(0, 250)
    : null;
  return { subjectType: rawType, subjectId: parsedId ? Number(parsedId) : null, subjectLabel };
}

type Invitation = typeof signingSessionsTable.$inferSelect;

// No transaction spans SMTP. Revalidate both the initiating session and this
// exact invitation immediately before dispatch, and before returning a link.
async function checkInvitationRelease(req: Request, session: Invitation, tokenHash: string) {
  const need = session.mode === "self_fill" ? "self_fill_links.manage" : "contracts.manage";
  const t = signingSessionsTable;
  await db.transaction(async tx => {
    const grants = await lockWriteActor(tx, req, [need]);
    const scope = await contractScope(req.user!, { tx, grants });
    const [live] = await tx.select({ id: t.id }).from(t).where(and(
      scope.sessions, eq(t.id, session.id), eq(t.mode, session.mode), eq(t.tokenHash, tokenHash),
      eq(t.templateId, session.templateId), eq(t.signerEmail, session.signerEmail),
      sql`${t.subjectType} is not distinct from ${session.subjectType}::text`,
      sql`${t.subjectId} is not distinct from ${session.subjectId}::integer`,
      sql`${t.agentId} is not distinct from ${session.agentId}::integer`,
      sql`${t.signerName} is not distinct from ${session.signerName}::text`,
      inArray(t.status, ["review_pending", "intake_pending"]), isNull(t.revokedAt), isNull(t.signedAt),
      sql`${t.expiresAt} > now()`,
      sql`not exists (select 1 from signed_contracts sc where sc.signing_session_id = ${session.id})`,
    )).for("share");
    if (!live) throw new WriteAuthorityChanged();
  });
}

async function markEmailSent(sessionId: number, tokenHash: string, reminder = false) {
  const now = new Date();
  const updates: Record<string, unknown> = {
    lastSentAt: now,
    sendCount: sql`${signingSessionsTable.sendCount} + 1`,
  };
  if (reminder) updates.lastReminderAt = now;
  // A delayed delivery receipt belongs to the invitation that was actually sent.
  await db.update(signingSessionsTable).set(updates).where(and(eq(signingSessionsTable.id, sessionId),
    eq(signingSessionsTable.tokenHash, tokenHash)));
}

async function pickTemplate(language: string, entityType: string) {
  // Strict match: only the exact (language, entityType) pair, latest version.
  // No silent language fallback — caller must surface the 404 to the operator
  // so they can either pick another language or upload the missing template.
  const exact = await db.select().from(contractTemplatesTable)
    .where(and(
      isNull(contractTemplatesTable.deletedAt),
      eq(contractTemplatesTable.isActive, true),
      eq(contractTemplatesTable.publicationStatus, "published"),
      eq(contractTemplatesTable.language, language),
      eq(contractTemplatesTable.entityType, entityType),
    ))
    .orderBy(desc(contractTemplatesTable.version))
    .limit(1);
  return exact[0] || null;
}

async function loadTemplateById(id: number) {
  const [row] = await db.select().from(contractTemplatesTable)
    .where(and(eq(contractTemplatesTable.id, id), isNull(contractTemplatesTable.deletedAt), eq(contractTemplatesTable.isActive, true), eq(contractTemplatesTable.publicationStatus, "published")));
  return row || null;
}

async function describeUnavailableTemplate(id: number): Promise<{ status: number; error: string }> {
  const [row] = await db.select({
    isActive: contractTemplatesTable.isActive,
    publicationStatus: contractTemplatesTable.publicationStatus,
  }).from(contractTemplatesTable)
    .where(and(eq(contractTemplatesTable.id, id), isNull(contractTemplatesTable.deletedAt)));

  if (!row) return { status: 404, error: `Contract template ${id} not found` };
  if (!row.isActive) return { status: 409, error: `Contract template ${id} is inactive` };
  if (row.publicationStatus !== "published") {
    return {
      status: 409,
      error: `Contract template ${id} is ${row.publicationStatus}. Publish it before creating or sending a signing link.`,
    };
  }
  return { status: 404, error: `Contract template ${id} is unavailable` };
}

// An omitted mode selects the regular contract board only.
async function gateSessionList(req: any, res: any, next: any) {
  const mode = req.query.mode ?? "admin_driven";
  if (mode !== "admin_driven" && mode !== "self_fill") {
    res.status(400).json({ error: "Invalid session mode" }); return;
  }
  return requirePermission(mode === "self_fill" ? "self_fill_links.view" : "contracts.view")(req, res, next);
}

const sessionSummary = {
  id: signingSessionsTable.id,
  templateId: signingSessionsTable.templateId,
  agentId: signingSessionsTable.agentId,
  mode: signingSessionsTable.mode,
  status: signingSessionsTable.status,
  signerEmail: signingSessionsTable.signerEmail,
  signerName: signingSessionsTable.signerName,
  expiresAt: signingSessionsTable.expiresAt,
  openedAt: signingSessionsTable.openedAt,
  signedAt: signingSessionsTable.signedAt,
  revokedAt: signingSessionsTable.revokedAt,
  createdAt: signingSessionsTable.createdAt,
  isPrimaryOnboarding: signingSessionsTable.isPrimaryOnboarding,
  subjectType: signingSessionsTable.subjectType,
  subjectId: signingSessionsTable.subjectId,
  subjectLabel: signingSessionsTable.subjectLabel,
  lastSentAt: signingSessionsTable.lastSentAt,
  lastReminderAt: signingSessionsTable.lastReminderAt,
  sendCount: signingSessionsTable.sendCount,
};

type SessionStatus = "intake_pending" | "review_pending" | "signed" | "revoked" | "expired";
const ALLOWED_STATUSES: readonly SessionStatus[] = ["intake_pending", "review_pending", "signed", "revoked", "expired"] as const;

router.get("/contracts/sessions", crmAction("contracts.view","self_fill_links.view"), requireAuth, contractStaff, gateSessionList, async (req, res): Promise<void> => {
  try {
    const mode = req.query.mode === "self_fill" ? "self_fill" : "admin_driven";
    const filters: SQL[] = [eq(signingSessionsTable.mode, mode), (await contractScope(req.user!)).sessions];
    const statusParam = (req.query.status as string) || "";
    if (statusParam) {
      const wanted = statusParam.split(",").map(s => s.trim()).filter((s): s is SessionStatus => (ALLOWED_STATUSES as readonly string[]).includes(s));
      if (wanted.length) filters.push(inArray(signingSessionsTable.status, wanted));
    }
    const language = (req.query.language as string) || "";
    const entityType = (req.query.entityType as string) || "";
    if (language || entityType) {
      const tplFilters: SQL<unknown>[] = [];
      if (language) tplFilters.push(eq(contractTemplatesTable.language, language));
      if (entityType === "company" || entityType === "individual") tplFilters.push(eq(contractTemplatesTable.entityType, entityType));
      const matchedTpls = await db.select({ id: contractTemplatesTable.id }).from(contractTemplatesTable).where(and(...tplFilters));
      const ids = matchedTpls.map(t => t.id);
      if (!ids.length) { res.json({ data: [] }); return; }
      filters.push(inArray(signingSessionsTable.templateId, ids));
    }
    const dateFrom = (req.query.dateFrom as string) || "";
    const dateTo = (req.query.dateTo as string) || "";
    if (dateFrom) {
      const d = new Date(dateFrom);
      if (!isNaN(d.getTime())) filters.push(gte(signingSessionsTable.createdAt, d));
    }
    if (dateTo) {
      const d = new Date(dateTo);
      if (!isNaN(d.getTime())) filters.push(lte(signingSessionsTable.createdAt, d));
    }
    const search = (req.query.search as string) || "";
    if (search) {
      const term = `%${search.replace(/[%_]/g, "\\$&")}%`;
      const orExpr = or(ilike(signingSessionsTable.signerEmail, term), ilike(signingSessionsTable.signerName, term));
      if (orExpr) filters.push(orExpr);
    }
    const where = filters.length ? and(...filters) : undefined;
    const rows = await db.select(sessionSummary).from(signingSessionsTable)
      .where(where)
      .orderBy(desc(signingSessionsTable.createdAt))
      .limit(500);
    res.json({ data: rows });
  } catch (err) {
    console.error("[contracts] sessions list");
    res.status(500).json({ error: "Failed to list signing sessions" });
  }
});

router.get("/contracts/signed", requireAuth, contractStaff, requirePermission("contracts.view"), async (req, res): Promise<void> => {
  try {
    const scope = await contractScope(req.user!);
    const c = signedContractsTable;
    const rows = await db.select({
      id: c.id, signingSessionId: c.signingSessionId, agentId: c.agentId, templateId: c.templateId,
      signerName: c.signerName, signerEmail: c.signerEmail, signedAt: c.signedAt,
      subjectType: c.subjectType, subjectId: c.subjectId, subjectLabel: c.subjectLabel,
      emailedAt: c.emailedAt, evidenceHash: c.evidenceHash, templateTitle: contractTemplatesTable.title,
      // Legacy UI checks this for presence. Expose only the authorized download route.
      pdfObjectKey: sql<string | null>`case when ${c.pdfObjectKey} is not null
        then '/api/contracts/signed/' || ${c.id} || '/pdf' end`,
    }).from(c).leftJoin(contractTemplatesTable, eq(c.templateId, contractTemplatesTable.id))
      .where(scope.signed).orderBy(desc(c.signedAt)).limit(500);
    res.json({ data: rows });
  } catch (err) {
    console.error("[contracts] signed list");
    res.status(500).json({ error: "Failed to list signed contracts" });
  }
});

// Signed contracts are immutable evidence records. They may be downloaded or
// recovered only when absent, but never overwritten or deleted through the API.
router.delete("/contracts/signed/:id", requireAuth, contractStaff, requirePermission("contracts.manage"), async (_req, res): Promise<void> => {
  res.status(409).json({ error: "Signed contracts are immutable and cannot be deleted." });
});

// Admin-gated streaming download for a signed contract PDF.
router.get("/contracts/signed/:id/pdf", requireAuth, contractStaff, requirePermission("contracts.view"), async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const signedScope = (await contractScope(req.user!)).signed;
    const [row] = await db.select().from(signedContractsTable).where(and(eq(signedContractsTable.id, id), signedScope));
    if (!row) { res.status(403).json({ error: "Contract unavailable" }); return; }
    const pdfKey = row.pdfObjectKey;
    if (!pdfKey) {
      // PDF not yet rendered. The signed-contract delivery worker generates it
      // off the request path (no Chromium here — synchronous render was the
      // autoscale OOM root cause). Absence does not prove a worker is running.
      res.setHeader("Retry-After", "30");
      res.setHeader("Cache-Control", "private, no-store");
      res.status(202).json({ status: "pending", message: "The signature is recorded, but the PDF is not ready. If this persists, contact support.", retryAfter: 30 });
      return;
    }
    const { ObjectStorageService } = await import("../lib/objectStorage");
    const svc = new ObjectStorageService();
    const path = signedPdfPath(pdfKey, row.signingSessionId);
    if (!path) { res.status(404).json({ error: "Signed PDF not found" }); return; }
    const file = await svc.getObjectEntityFile(path);
    // Meaningful, deterministic filename derived from the SAME contractNumber()
    // source as the document body's {{contract_number}} (e.g.
    // FAS-2026-00025_signed.pdf). The storage object key keeps its uuid.
    const filename = signedContractFilename(row.signingSessionId, row.signedAt ? new Date(row.signedAt) : (row.createdAt ? new Date(row.createdAt) : undefined));
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    await svc.streamObjectToResponse(req, res, file, {
      contentType: "application/pdf",
      cacheControl: "private, no-store",
    });
  } catch (err) {
    console.error("[contracts] signed pdf");
    if (!res.headersSent) res.status(500).json({ error: "Failed to download" });
  }
});

// Compatibility route: recover a missing artifact only. Never clear an existing
// final PDF/hash or steal an active worker lease. Rendering stays off HTTP paths.
router.post("/contracts/signed/:id/regenerate", requireAuth, contractStaff, requirePermission("contracts.manage"), async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) { res.status(400).json({ error: "Invalid id" }); return; }
    const signedScope = (await contractScope(req.user!)).signed;
    const [row] = await db.select().from(signedContractsTable).where(and(eq(signedContractsTable.id, id), signedScope));
    if (!row) { res.status(403).json({ error: "Contract unavailable" }); return; }
    const { signedPdfWorkerMode } = await import("../lib/signedContractDelivery");
    const { signedContractRollout } = await import("../lib/signedContractRolloutPolicy");
    const now = new Date();
    const mode = signedPdfWorkerMode(backgroundJobsEnabled());
    const decision = decideMissingPdfRecovery(row, {
      delivery: mode === "delivery" && (!!row.emailedAt || signedContractRollout(row) !== "off"),
      pdfOnly: mode === "render",
    }, now);
    if (!decision.ok) { res.status(decision.status).json({ error: decision.error, code: decision.code }); return; }
    const recovered = await db.transaction(async tx => {
      const grants = await lockWriteActor(tx, req, ["contracts.manage"]);
      const currentScope = await contractScope(req.user!, { tx, grants });
      const updated = await tx.update(signedContractsTable)
        .set(MISSING_PDF_LEASE_RESET)
        .where(and(
          eq(signedContractsTable.id, id), currentScope.signed,
          eq(signedContractsTable.signingSessionId, row.signingSessionId),
          row.agentId === null ? isNull(signedContractsTable.agentId) : eq(signedContractsTable.agentId, row.agentId),
          isNull(signedContractsTable.pdfObjectKey),
          isNull(signedContractsTable.evidenceHash),
          or(isNull(signedContractsTable.deliveryClaimedAt), lt(signedContractsTable.deliveryClaimedAt, new Date(now.getTime() - PDF_LEASE_MS))),
        )).returning({ id: signedContractsTable.id });
      if (updated.length) await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id,
        action: "contract.recover_missing_pdf",
        resource: "signed_contract",
        resourceId: id,
        changes: { signingSessionId: row.signingSessionId, agentId: row.agentId },
        ipAddress: Array.isArray(req.ip) ? req.ip[0] : req.ip,
      });
      return updated;
    });
    if (!recovered.length) { res.status(409).json({ error: "The contract changed or was claimed by a worker. Refresh before retrying." }); return; }

    res.status(202).json({ status: "pending", message: "The missing PDF is eligible for background recovery. Existing signatures and delivery records were preserved." });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    console.error("[contracts] regenerate pdf");
    res.status(500).json({ error: "Failed to queue regeneration" });
  }
});

// Explicit administrator repair for an absent/unreadable final artefact. This
// does not create a signing session or signature and never changes signed_at,
// signature bytes or frozen contract inputs. The old object is retained; the
// new object/evidence pair and its reason are committed with one audit record.
router.post("/contracts/signed/:id/repair-pdf", requireAuth, contractStaff, requirePermission("contracts.manage"), async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    if (reason.length < 8 || reason.length > 500) {
      res.status(400).json({ error: "A repair reason between 8 and 500 characters is required." });
      return;
    }
    const [row] = await db.select({ id: signedContractsTable.id }).from(signedContractsTable)
      .where(and(eq(signedContractsTable.id, id), (await contractScope(req.user!)).signed));
    if (!row) { res.status(403).json({ error: "Contract unavailable" }); return; }
    const authorizeRepair = async (tx: ContractTx) => {
      const grants = await lockWriteActor(tx, req, ["contracts.manage"]);
      const scope = await contractScope(req.user!, { tx, grants });
      const [allowed] = await tx.select({ id: signedContractsTable.id }).from(signedContractsTable)
        .where(and(eq(signedContractsTable.id, id), scope.signed)).for("share");
      if (!allowed) throw new WriteAuthorityChanged();
    };
    await db.transaction(authorizeRepair);
    const repaired = await repairSignedContractPdfArtifact(id, {
      userId: (req as any).user?.id ?? null,
      reason,
      ipAddress: Array.isArray(req.ip) ? req.ip[0] : req.ip ?? null,
    }, authorizeRepair);
    res.json({
      status: "repaired",
      evidenceHash: repaired.evidenceHash,
      message: "The PDF artefact was rebuilt from frozen signing evidence. The original signature and signing time were preserved.",
    });
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    const code = String((error as Error)?.message || error);
    if (code === "SIGNED_ARTIFACT_HEALTHY") {
      res.status(409).json({ code, error: "The stored PDF artefact is healthy and cannot be replaced." });
      return;
    }
    if (code === "SIGNED_CONTRACT_NOT_FOUND") { res.status(404).json({ code, error: "Not found" }); return; }
    if (code.startsWith("CONTRACT_FROZEN_") || code.startsWith("SIGNED_ARTIFACT_REPAIR_")) {
      res.status(409).json({ code, error: "The frozen signing evidence is incomplete or changed; the PDF was not repaired." });
      return;
    }
    console.error("[contracts] repair pdf artifact");
    res.status(500).json({ error: "Failed to repair the PDF artefact" });
  }
});

type ContractTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function checkInvitation(tx: ContractTx, req: Request, need: string, template: typeof contractTemplatesTable.$inferSelect,
  subject: ReturnType<typeof parseSubject>, agentId?: number | null) {
  const grants = await lockWriteActor(tx, req, [need]);
  const scope = await contractScope(req.user!, { tx, grants });
  if (!await scope.accepts(subject) || (agentId && !await scope.accepts({ subjectType: "agent", subjectId: agentId }))) {
    throw new WriteAuthorityChanged();
  }
  const t = contractTemplatesTable;
  const [active] = await tx.select({ id: t.id }).from(t).where(and(eq(t.id, template.id),
    eq(t.version, template.version), eq(t.publicationStatus, "published"), eq(t.isActive, true),
    isNull(t.deletedAt), eq(t.bodyHtml, template.bodyHtml))).for("share");
  if (!active) throw new WriteAuthorityChanged();
}

router.post("/contracts/admin-send", requireAuth, contractStaff, requirePermission("contracts.manage"), async (req, res): Promise<void> => {
  try {
    const body = req.body || {};
    const {
      agentId,
      signerEmail: requestedSignerEmail,
      signerName: requestedSignerName,
      language: requestedLang,
      entityType: requestedEntityType,
      expiryDays,
      templateId: explicitTemplateId,
    } = body;
    let subject;
    try {
      subject = parseSubject(body);
    } catch (err: any) {
      if (err?.message === "INVALID_SUBJECT_TYPE") { res.status(400).json({ error: "Invalid subjectType" }); return; }
      if (err?.message === "INVALID_SUBJECT_ID") { res.status(400).json({ error: "subjectId is required for the selected subjectType" }); return; }
      throw err;
    }

    // Backwards-compatible agentId support. The new UI treats the association
    // as optional and represents an agent association through subjectType/id.
    const legacyAgentId = agentId === undefined || agentId === null || agentId === ""
      ? null
      : Number(agentId);
    if (legacyAgentId !== null && (!Number.isSafeInteger(legacyAgentId) || legacyAgentId <= 0 || legacyAgentId > 2147483647 ||
        (typeof agentId !== "number" && typeof agentId !== "string") || (subject.subjectType && subject.subjectType !== "agent"))) {
      res.status(400).json({ error: "Invalid agentId" }); return;
    }
    const subjectAgentId = subject.subjectType === "agent" ? subject.subjectId : null;
    if (legacyAgentId && subjectAgentId && legacyAgentId !== subjectAgentId) {
      res.status(400).json({ error: "agentId and subjectId must reference the same agent" }); return;
    }
    const aId = legacyAgentId || subjectAgentId;
    if (!await (await contractScope(req.user!)).accepts(subject)) {
      res.status(403).json({ error: "Subject unavailable" }); return;
    }
    let agent: typeof agentsTable.$inferSelect | null = null;
    if (aId) {
      const rows = await db.select().from(agentsTable).where(eq(agentsTable.id, aId));
      agent = rows[0] || null;
      if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
      const inScope = await isAgentInScope((req as any).user!.id, (req as any).user!.role, aId);
      if (!inScope) { res.status(403).json({ error: "Access denied: agent is outside your branch scope" }); return; }
    }
    if (agent?.userId) {
      const [linkedUser] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, agent.userId));
      if (linkedUser && (linkedUser.role === "agent_staff" || linkedUser.role === "sub_agent")) {
        res.status(400).json({ error: "Contracts cannot be sent to agent staff or sub-agent accounts" });
        return;
      }
    }

    const fallbackAgentName = agent
      ? (`${agent.firstName || ""} ${agent.lastName || ""}`.trim() || agent.businessName || null)
      : null;
    const signerName = typeof requestedSignerName === "string" && requestedSignerName.trim()
      ? requestedSignerName.trim().slice(0, 200)
      : fallbackAgentName;
    const signerEmail = (typeof requestedSignerEmail === "string" && requestedSignerEmail.trim()
      ? requestedSignerEmail
      : agent?.email || "").trim().toLowerCase();
    if (!signerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signerEmail)) {
      res.status(400).json({ error: agent ? "Agent has no valid email on file; enter a signerEmail" : "A valid signerEmail is required" });
      return;
    }

    if (agent) {
      subject = {
        subjectType: "agent",
        subjectId: agent.id,
        subjectLabel: subject.subjectLabel || agent.businessName || fallbackAgentName,
      };
    }

    const lang = (requestedLang && typeof requestedLang === "string") ? requestedLang : (agent?.preferredContractLanguage || "en");
    const entityType = requestedEntityType === "individual" || agent?.entityType === "individual" ? "individual" : "company";
    let tpl = null as unknown as Awaited<ReturnType<typeof pickTemplate>>;
    if (explicitTemplateId) {
      const tid = parseInt(String(explicitTemplateId), 10);
      if (!tid) { res.status(400).json({ error: "Invalid templateId" }); return; }
      tpl = await loadTemplateById(tid);
      if (!tpl) {
        const unavailable = await describeUnavailableTemplate(tid);
        res.status(unavailable.status).json({ error: unavailable.error });
        return;
      }
    } else {
      tpl = await pickTemplate(lang, entityType);
      if (!tpl) { res.status(404).json({ error: `No active template found for language=${lang}, entityType=${entityType}` }); return; }
    }

    const { rawToken, tokenHash } = createSigningToken();
    const days = parseExpiryDays(expiryDays);
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const brandingSnapshot = await resolveContractTemplateBranding(tpl, { captureLogo: true });
    if (subject.subjectId && !contractRequiresEmailVerification(brandingSnapshot)) {
      res.status(409).json({error:"Choose a template with email verification for linked records"}); return;
    }
    if (!hasContractCompanySignature(brandingSnapshot)) {
      res.status(409).json({
        error: "The selected template has no official company signature. Assign a brand profile with a signature and publish a new template version before issuing a signing link.",
      });
      return;
    }

    const session = await db.transaction(async tx => {
      await checkInvitation(tx, req, "contracts.manage", tpl!, subject, aId);
      const [session] = await tx.insert(signingSessionsTable).values({
        templateId: tpl.id,
        templateVersionSnapshot: tpl.version,
        templateNameSnapshot: tpl.name,
        templateLanguageSnapshot: tpl.language,
        templateEntityTypeSnapshot: tpl.entityType,
        templateBodyHtmlSnapshot: tpl.bodyHtml,
        templateIntakeSchemaSnapshot: tpl.intakeSchema,
        templateSigningPageConfigSnapshot: brandingSnapshot,
        agentId: aId || null,
        tokenHash,
        mode: "admin_driven",
        status: "review_pending",
        intakeData: null,
        signerEmail,
        signerName,
        subjectType: subject.subjectType,
        subjectId: subject.subjectId,
        subjectLabel: subject.subjectLabel,
        expiresAt,
        createdByUserId: (req as any).user?.id ?? null,
      }).returning();
      await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id, action: "contract.invitation_issued", resource: "signing_session",
        resourceId: session.id, changes: { mode: session.mode, templateId: session.templateId }, ipAddress: req.ip,
      });
      return session;
    });

    const signUrl = `${getAppBaseUrl()}/sign/${rawToken}`;
    let emailSent = false;
    try {
      const email = await buildContractSignRequestEmail({
        signerName,
        agentName: agent?.businessName || subject.subjectLabel || null,
        templateName: tpl.name,
        signUrl,
        expiresAt,
        selfFill: false,
      });
      await checkInvitationRelease(req, session, tokenHash);
      emailSent = await recordContractInvitationAcceptance(() => sendEmail(signerEmail, email), () => markEmailSent(session.id, tokenHash));
    } catch (err) {
      if (err instanceof WriteAuthorityChanged) throw err;
      console.error("[contracts] failed to send sign request email");
    }

    const actorUserId = (req as any).user?.id ?? undefined;
    const sentVars = { signerName: signerName || "", signerEmail, contractName: tpl.name || "", contractLink: `${getAppBaseUrl()}/admin/contracts` };
    if (emailSent) (async () => {
      try {
        await dispatchNotification({
          event: "contract.sent",
          data: { signingSessionId: session.id },
          title: "Contract Sent",
          body: `Contract "${sentVars.contractName}" sent to ${sentVars.signerName || sentVars.signerEmail}.`,
          actorUserId,
          templateVars: sentVars,
        });
      } catch (e) { console.error("[contracts] contract.sent dispatch"); }
    })();

    await writeAudit({
      userId: actorUserId ?? null,
      action: emailSent ? "contract.link_sent" : "contract.link_created",
      resource: "signing_session",
      resourceId: session.id,
      changes: {
        mode: "admin_driven",
        agentId: aId || null,
        templateId: tpl.id,
        subjectType: subject.subjectType,
        subjectId: subject.subjectId,
        expiresAt: expiresAt.toISOString(),
        emailSent,
      },
      ipAddress: req.ip,
    });

    await checkInvitationRelease(req, session, tokenHash);
    res.status(201).json({ data: { sessionId: session.id, signUrl, templateId: tpl.id, expiresAt, emailSent } });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    console.error("[contracts] admin-send");
    res.status(500).json({ error: "Failed to create signing session" });
  }
});

router.post("/contracts/self-fill-link", requireAuth, contractStaff, requirePermission("self_fill_links.manage"), async (req, res): Promise<void> => {
  try {
    const { signerEmail, signerName, language, entityType, expiryDays, templateId } = req.body || {};
    let subject;
    try {
      subject = parseSubject(req.body || {});
    } catch (err: any) {
      if (err?.message === "INVALID_SUBJECT_TYPE") { res.status(400).json({ error: "Invalid subjectType" }); return; }
      if (err?.message === "INVALID_SUBJECT_ID") { res.status(400).json({ error: "subjectId is required for the selected subjectType" }); return; }
      throw err;
    }
    if (!await (await contractScope(req.user!)).accepts(subject)) {
      res.status(403).json({ error: "Subject unavailable" }); return;
    }
    const hasEmail = typeof signerEmail === "string" && signerEmail.trim().length > 0;
    if (subject.subjectId && !hasEmail) {
      res.status(400).json({ error: "A linked contract requires an invited signer email", code:"SIGNER_EMAIL_REQUIRED" }); return;
    }
    if ((signerEmail != null && typeof signerEmail !== "string") ||
        (hasEmail && (signerEmail.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signerEmail.trim())))) {
      res.status(400).json({ error: "Invalid signerEmail" }); return;
    }
    let tpl: Awaited<ReturnType<typeof pickTemplate>> | Awaited<ReturnType<typeof loadTemplateById>> | null = null;
    if (templateId !== undefined && templateId !== null && templateId !== "") {
      const tid = typeof templateId === "number" ? templateId : parseInt(String(templateId), 10);
      if (!Number.isInteger(tid) || tid <= 0) { res.status(400).json({ error: "Invalid templateId" }); return; }
      tpl = await loadTemplateById(tid);
      if (!tpl) {
        const unavailable = await describeUnavailableTemplate(tid);
        res.status(unavailable.status).json({ error: unavailable.error });
        return;
      }
    } else {
      const lang = (language && typeof language === "string") ? language : "en";
      const ent = entityType === "individual" ? "individual" : "company";
      tpl = await pickTemplate(lang, ent);
      if (!tpl) { res.status(404).json({ error: `No active template found for language=${lang}, entityType=${ent}` }); return; }
    }

    const { rawToken, tokenHash } = createSigningToken();
    const days = parseExpiryDays(expiryDays);
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const normalizedEmail = hasEmail ? String(signerEmail).toLowerCase().trim() : "";
    const brandingSnapshot = await resolveContractTemplateBranding(tpl, { captureLogo: true });
    if (subject.subjectId && !contractRequiresEmailVerification(brandingSnapshot)) {
      res.status(409).json({error:"Choose a template with email verification for linked records"}); return;
    }
    if (!hasContractCompanySignature(brandingSnapshot)) {
      res.status(409).json({
        error: "The selected template has no official company signature. Assign a brand profile with a signature and publish a new template version before issuing a signing link.",
      });
      return;
    }
    const session = await db.transaction(async tx => {
      await checkInvitation(tx, req, "self_fill_links.manage", tpl!, subject);
      const [session] = await tx.insert(signingSessionsTable).values({
        templateId: tpl.id,
        templateVersionSnapshot: tpl.version,
        templateNameSnapshot: tpl.name,
        templateLanguageSnapshot: tpl.language,
        templateEntityTypeSnapshot: tpl.entityType,
        templateBodyHtmlSnapshot: tpl.bodyHtml,
        templateIntakeSchemaSnapshot: tpl.intakeSchema,
        templateSigningPageConfigSnapshot: brandingSnapshot,
        agentId: null,
        tokenHash,
        mode: "self_fill",
        status: "intake_pending",
        intakeData: null,
        signerEmail: normalizedEmail,
        // Lock the expected email at creation time. send-code/verify-code will
        // reject any address that doesn't match, preventing a signer from
        // redirecting the verification code to an arbitrary inbox after the link
        // has been issued (email rebinding attack).
        expectedEmail: hasEmail ? normalizedEmail : null,
        signerName: signerName ? String(signerName).slice(0, 200) : null,
        subjectType: subject.subjectType,
        subjectId: subject.subjectId,
        subjectLabel: subject.subjectLabel,
        expiresAt,
        createdByUserId: (req as any).user?.id ?? null,
      }).returning();
      await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id, action: "contract.invitation_issued", resource: "signing_session",
        resourceId: session.id, changes: { mode: session.mode, templateId: session.templateId }, ipAddress: req.ip,
      });
      return session;
    });

    const signUrl = `${getAppBaseUrl()}/sign/${rawToken}`;
    let emailSent = false;
    if (hasEmail) {
      try {
        const email = await buildContractSignRequestEmail({
          signerName: signerName || null,
          agentName: null,
          templateName: tpl.name,
          signUrl,
          expiresAt,
          selfFill: true,
        });
        await checkInvitationRelease(req, session, tokenHash);
        emailSent = await recordContractInvitationAcceptance(() => sendEmail(session.signerEmail!, email), () => markEmailSent(session.id, tokenHash));
      } catch (err) {
        if (err instanceof WriteAuthorityChanged) throw err;
        console.error("[contracts] failed to send self-fill email");
      }
    }

    const sfActorId = (req as any).user?.id ?? undefined;
    const sfVars = { signerName: signerName || "", signerEmail: normalizedEmail || "", contractName: tpl.name || "", contractLink: `${getAppBaseUrl()}/admin/contracts` };
    if (emailSent) (async () => {
      try {
        await dispatchNotification({
          event: "contract.sent",
          data: { signingSessionId: session.id },
          title: "Contract Sent",
          body: `Contract "${sfVars.contractName}" sent to ${sfVars.signerName || sfVars.signerEmail}.`,
          actorUserId: sfActorId,
          templateVars: sfVars,
        });
      } catch (e) { console.error("[contracts] contract.sent dispatch (self_fill)"); }
    })();

    await writeAudit({
      userId: sfActorId ?? null,
      action: emailSent ? "contract.link_sent" : "contract.link_created",
      resource: "signing_session",
      resourceId: session.id,
      changes: { mode: "self_fill", templateId: tpl.id, expiresAt: expiresAt.toISOString(), emailSent },
      ipAddress: req.ip,
    });

    await checkInvitationRelease(req, session, tokenHash);
    res.status(201).json({ data: { sessionId: session.id, signUrl, templateId: tpl.id, expiresAt, emailSent } });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    console.error("[contracts] self-fill-link");
    res.status(500).json({ error: "Failed to create self-fill link" });
  }
});

async function gateSessionMutate(req: any, res: any, next: any) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) { res.status(400).json({ error: "Invalid id" }); return; }
  const scope = (await contractScope(req.user)).sessions;
  const t = signingSessionsTable;
  const [row] = await db.select({ mode: t.mode, status: t.status, tokenHash: t.tokenHash, signerEmail: t.signerEmail,
    signerName: t.signerName, subjectType: t.subjectType, subjectId: t.subjectId, agentId: t.agentId })
    .from(t).where(and(eq(t.id, id), scope));
  if (!row || !["self_fill", "admin_driven"].includes(row.mode)) {
    res.status(403).json({ error: "Session unavailable" }); return;
  }
  // Repeat authorization and lifecycle checks in the write. A concurrent
  // signature, revocation, recipient edit or link rotation invalidates this operation.
  res.locals.sessionCondition = and(scope, eq(t.id, id), eq(t.mode, row.mode), eq(t.status, row.status),
    eq(t.signerEmail, row.signerEmail), eq(t.tokenHash, row.tokenHash), isNull(t.signedAt),
    sql`${t.signerName} is not distinct from ${row.signerName}::text`,
    sql`${t.subjectType} is not distinct from ${row.subjectType}::text`,
    sql`${t.subjectId} is not distinct from ${row.subjectId}::integer`,
    sql`${t.agentId} is not distinct from ${row.agentId}::integer`,
    sql`not exists (select 1 from signed_contracts ledger where ledger.signing_session_id = ${id})`);
  const need = row.mode === "self_fill" ? "self_fill_links.manage" : "contracts.manage";
  res.locals.contractGrant = need;
  return requirePermission(need)(req, res, next);
}

async function currentSessionCondition(tx: ContractTx, req: Request, res: Response, subject?: ReturnType<typeof parseSubject>) {
  const grants = await lockWriteActor(tx, req, [res.locals.contractGrant]);
  const scope = await contractScope(req.user!, { tx, grants });
  if (subject && !await scope.accepts(subject)) throw new WriteAuthorityChanged();
  return and(res.locals.sessionCondition, scope.sessions);
}

// Update signer details on a non-signed session (self_fill only; admin_driven identity is fixed after dispatch).
router.patch("/contracts/sessions/:id", crmAction("contracts.manage","self_fill_links.manage"), requireAuth, contractStaff, gateSessionMutate, async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select({
      status: signingSessionsTable.status, mode: signingSessionsTable.mode, email: signingSessionsTable.signerEmail,
      subjectType: signingSessionsTable.subjectType, subjectId: signingSessionsTable.subjectId,
      subjectLabel: signingSessionsTable.subjectLabel, agentId: signingSessionsTable.agentId,
    }).from(signingSessionsTable).where(eq(signingSessionsTable.id, id));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.mode !== "self_fill") { res.status(409).json({ error: "Signer identity is fixed on admin-driven sessions and cannot be edited" }); return; }
    if (existing.status === "signed" || existing.status === "revoked") {
      res.status(409).json({ error: "This session is final" }); return;
    }
    const { signerName, signerEmail } = req.body ?? {};
    const updates: Partial<typeof signingSessionsTable.$inferInsert> = {};
    let redirect = false;
    if (signerName !== undefined) {
      if (signerName !== null && (typeof signerName !== "string" || signerName.length > 200)) {
        res.status(400).json({ error: "Invalid signerName" }); return;
      }
      updates.signerName = signerName || null;
    }
    if (signerEmail !== undefined) {
      const normalizedEmail = typeof signerEmail === "string" ? signerEmail.trim().toLowerCase() : "";
      if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        res.status(400).json({ error: "Invalid signerEmail" }); return;
      }
      redirect = normalizedEmail !== existing.email.trim().toLowerCase();
      updates.signerEmail = normalizedEmail;
      if (redirect) {
        // Revoke the old invitation and its token-bound codes. Only an explicit
        // resend can issue a usable link to the new address.
        updates.expectedEmail = normalizedEmail;
        updates.tokenHash = createSigningToken().tokenHash;
        updates.lastSentAt = null;
        updates.lastReminderAt = null;
      }
    }
    if (req.body?.subjectType !== undefined || req.body?.subjectId !== undefined || req.body?.subjectLabel !== undefined) {
      try {
        const subject = parseSubject({
          subjectType: existing.subjectType, subjectId: existing.subjectId, subjectLabel: existing.subjectLabel,
          ...req.body,
        });
        if (!await (await contractScope(req.user!)).accepts(subject)) {
          res.status(403).json({ error: "Subject unavailable" }); return;
        }
        if (subject.subjectId && !String(updates.signerEmail ?? existing.email ?? "").trim()) {
          res.status(400).json({error:"A linked contract requires an invited signer email",code:"SIGNER_EMAIL_REQUIRED"}); return;
        }
        if (existing.agentId && (subject.subjectType !== "agent" || subject.subjectId !== existing.agentId)) {
          res.status(409).json({ error: "Create a new invitation for a different agent." }); return;
        }
        if (existing.subjectType !== subject.subjectType || existing.subjectId !== subject.subjectId) {
          redirect = true;
          updates.tokenHash = createSigningToken().tokenHash;
          updates.lastSentAt = null;
          updates.lastReminderAt = null;
        }
        Object.assign(updates, subject);
      } catch (err: any) {
        if (err?.message === "INVALID_SUBJECT_TYPE") { res.status(400).json({ error: "Invalid subjectType" }); return; }
        if (err?.message === "INVALID_SUBJECT_ID") { res.status(400).json({ error: "subjectId is required for the selected subjectType" }); return; }
        throw err;
      }
    }
    if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No fields to update" }); return; }
    const row = await db.transaction(async tx => {
      const condition = await currentSessionCondition(tx, req, res,
        updates.subjectType !== undefined ? parseSubject(updates as Record<string, unknown>) : undefined);
      const [saved] = await tx.update(signingSessionsTable).set(updates)
        .where(and(condition, redirect ? and(
          isNull(signingSessionsTable.verifiedEmail), isNull(signingSessionsTable.emailVerifiedAt),
          isNull(signingSessionsTable.intakeData),
        ) : undefined)).returning(sessionSummary);
      if (saved) await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id, action: "contract.session_updated", resource: "signing_session",
        resourceId: id, changes: { changedFields: Object.keys(updates) }, ipAddress: req.ip,
      });
      return saved;
    });
    if (!row) {
      res.status(409).json({ error: redirect ? "The session changed or already contains signer data. Create a new invitation." : "Session changed" });
      return;
    }
    res.json({ data: row, resendRequired: redirect });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    console.error("[contracts] patch session");
    res.status(500).json({ error: "Failed to update session" });
  }
});

router.post("/contracts/sessions/:id/revoke", crmAction("contracts.manage","self_fill_links.manage"), requireAuth, contractStaff, gateSessionMutate, async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    // Lifecycle guard: a signed session is final and must not be revoked —
    // doing so would orphan the signed_contracts row and break token-gated
    // PDF access. Already-revoked is a no-op.
    const [existing] = await db.select({ status: signingSessionsTable.status }).from(signingSessionsTable).where(eq(signingSessionsTable.id, id));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status === "signed") { res.status(409).json({ error: "Cannot revoke a signed session" }); return; }
    if (existing.status === "revoked") { res.json({ success: true, alreadyRevoked: true }); return; }
    const [row] = await db.transaction(async tx => {
    const [row] = await tx.update(signingSessionsTable)
      .set({ status: "revoked", revokedAt: new Date() })
      .where(await currentSessionCondition(tx, req, res))
      .returning({ id: signingSessionsTable.id });
    if (row) await writeAuditObjectInTransaction(tx, {
      userId: (req as any).user?.id ?? null,
      action: "contract.revoked",
      resource: "signing_session",
      resourceId: id,
      ipAddress: req.ip,
    });
    return [row];
  });
    if (!row) { res.status(409).json({ error: "Session state changed; refresh and try again" }); return; }

    res.json({ success: true });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    console.error("[contracts] revoke");
    res.status(500).json({ error: "Failed to revoke session" });
  }
});

// Hard-delete a non-signed session. Signed sessions are protected because the
// signed_contracts row holds them as the audit anchor.
router.delete("/contracts/sessions/:id", crmAction("contracts.manage","self_fill_links.manage"), requireAuth, contractStaff, gateSessionMutate, async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select({ status: signingSessionsTable.status }).from(signingSessionsTable).where(eq(signingSessionsTable.id, id));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status === "signed") { res.status(409).json({ error: "Cannot delete a signed session" }); return; }
    const removed = await db.transaction(async tx => {
      const [saved] = await tx.delete(signingSessionsTable).where(await currentSessionCondition(tx, req, res))
        .returning({ id: signingSessionsTable.id });
      if (saved) await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id, action: "contract.session_deleted", resource: "signing_session",
        resourceId: id, changes: { previousStatus: existing.status }, ipAddress: req.ip,
      });
      return saved;
    });
    if (!removed) { res.status(409).json({ error: "Session changed" }); return; }
    res.json({ success: true });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    console.error("[contracts] delete session");
    res.status(500).json({ error: "Failed to delete session" });
  }
});

router.post("/contracts/sessions/:id/resend", crmAction("contracts.manage","self_fill_links.manage"), requireAuth, contractStaff, gateSessionMutate, async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const [session] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.id, id));
    if (!session) { res.status(404).json({ error: "Not found" }); return; }
    if (session.status === "signed" || session.status === "revoked") {
      res.status(409).json({ error: "Cannot resend a signed or revoked session" }); return;
    }
    // Issue a new token and reset expiry.
    const { rawToken, tokenHash } = createSigningToken();
    const expiresAt = new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
    const rotated = await db.transaction(async tx => {
      const condition = await currentSessionCondition(tx, req, res);
      const [rotated] = await tx.update(signingSessionsTable)
        .set({ tokenHash, expiresAt, ...(session.status === "expired" ? {
          status: session.mode === "self_fill" && !session.intakeData ? "intake_pending" : "review_pending",
        } : {}) })
        .where(condition).returning({ id: signingSessionsTable.id });
      if (rotated) await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id, action: "contract.invitation_rotated", resource: "signing_session",
        resourceId: id, changes: { reminder: false }, ipAddress: req.ip,
      });
      return rotated;
    });
    if (!rotated) { res.status(409).json({ error: "Session changed" }); return; }
    const [tpl] = await db.select().from(contractTemplatesTable).where(eq(contractTemplatesTable.id, session.templateId));
    const signUrl = `${getAppBaseUrl()}/sign/${rawToken}`;
    let emailSent = false;
    if (tpl && session.signerEmail) {
      try {
        const email = await buildContractSignRequestEmail({
          signerName: session.signerName,
          agentName: null,
          templateName: tpl.name,
          signUrl,
          expiresAt,
          selfFill: session.mode === "self_fill",
        });
        await checkInvitationRelease(req, session, tokenHash);
        emailSent = await recordContractInvitationAcceptance(() => sendEmail(session.signerEmail!, email), () => markEmailSent(id, tokenHash));
      } catch (err) {
        if (err instanceof WriteAuthorityChanged) throw err;
        console.error("[contracts] failed to resend email");
      }
    }
    const resendActorId = (req as any).user?.id ?? undefined;
    const resendVars = { signerName: session.signerName || "", signerEmail: session.signerEmail || "", contractName: tpl?.name || "", contractLink: `${getAppBaseUrl()}/admin/contracts` };
    if (emailSent) (async () => {
      try {
        await dispatchNotification({
          event: "contract.sent",
          data: { signingSessionId: session.id },
          title: "Contract Resent",
          body: `Contract "${resendVars.contractName}" resent to ${resendVars.signerName || resendVars.signerEmail}.`,
          actorUserId: resendActorId,
          templateVars: resendVars,
        });
      } catch (e) { console.error("[contracts] contract.sent dispatch (resend)"); }
    })();
    await writeAudit({
      userId: resendActorId ?? null,
      action: emailSent ? "contract.link_sent" : "contract.resend_delivery_unconfirmed",
      resource: "signing_session",
      resourceId: id,
      changes: { resent: true, emailSent },
      ipAddress: req.ip,
    });
    await checkInvitationRelease(req, session, tokenHash);
    res.json({ data: { signUrl, expiresAt, emailSent } });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    console.error("[contracts] resend");
    res.status(500).json({ error: "Failed to resend session" });
  }
});

router.post("/contracts/sessions/:id/remind", crmAction("contracts.manage","self_fill_links.manage"), requireAuth, contractStaff, gateSessionMutate, async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const [session] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.id, id));
    if (!session) { res.status(404).json({ error: "Not found" }); return; }
    if (session.status === "signed" || session.status === "revoked") {
      res.status(409).json({ error: "Cannot remind a signed or revoked session" }); return;
    }
    if (!session.signerEmail) { res.status(409).json({ error: "A signer email is required before sending a reminder" }); return; }

    const [tpl] = await db.select().from(contractTemplatesTable).where(eq(contractTemplatesTable.id, session.templateId));
    if (!tpl) { res.status(404).json({ error: "Contract template not found" }); return; }

    const { rawToken, tokenHash } = createSigningToken();
    const expired = session.expiresAt.getTime() <= Date.now();
    const expiresAt = expired ? new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 24 * 60 * 60 * 1000) : session.expiresAt;
    const rotated = await db.transaction(async tx => {
      const condition = await currentSessionCondition(tx, req, res);
      const [rotated] = await tx.update(signingSessionsTable).set({
        tokenHash, expiresAt,
        ...(expired || session.status === "expired" ? { status: session.mode === "self_fill" && !session.intakeData ? "intake_pending" : "review_pending" } : {}),
      }).where(condition).returning({ id: signingSessionsTable.id });
      if (rotated) await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id, action: "contract.invitation_rotated", resource: "signing_session",
        resourceId: id, changes: { reminder: true }, ipAddress: req.ip,
      });
      return rotated;
    });
    if (!rotated) { res.status(409).json({ error: "Session changed" }); return; }

    const signUrl = `${getAppBaseUrl()}/sign/${rawToken}`;
    const email = await buildContractSignRequestEmail({
      signerName: session.signerName,
      agentName: null,
      templateName: tpl.name,
      signUrl,
      expiresAt,
      selfFill: session.mode === "self_fill",
    });
    await checkInvitationRelease(req, session, tokenHash);
    const emailSent = await recordContractInvitationAcceptance(() => sendEmail(session.signerEmail!, email), () => markEmailSent(id, tokenHash, true));
    await writeAudit({
      userId: (req as any).user?.id ?? null,
      action: emailSent ? "contract.reminder_sent" : "contract.reminder_delivery_unconfirmed",
      resource: "signing_session",
      resourceId: id,
      changes: { expiresAt: expiresAt.toISOString(), emailSent },
      ipAddress: req.ip,
    });
    await checkInvitationRelease(req, session, tokenHash);
    res.json({ data: { signUrl, expiresAt, emailSent } });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    console.error("[contracts] reminder");
    res.status(502).json({ error: "Failed to send contract reminder" });
  }
});

export default router;
