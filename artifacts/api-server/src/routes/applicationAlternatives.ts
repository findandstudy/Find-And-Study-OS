import { crmAction } from "../lib/auth";
import { Router, type IRouter } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, applicationEligibilityReceiptsTable as offers, applicationAlternativeDecisionsTable as decisions, auditLogsTable, sessionsTable, programsTable, universitiesTable } from "@workspace/db";
import { assessStudentApplicationEligibility, readAlternativeEligibilityCandidates, readEligibilityCatalogs, readProgramEligibilityCandidate } from "@workspace/portal-runner/admission/applicationEligibilityRepository";
import { prepareAlternativeOffer, assertAlternativeOfferPublishable } from "@workspace/portal-runner/admission/alternativeOffer";
import { evaluateProgramEligibility } from "@workspace/portal-runner/admission/programEligibility";
import { recordApplicationEligibility } from "@workspace/portal-runner/admission/applicationEligibilityReceipt";
import { requireAuth } from "../lib/auth";
import { requireDirectStudentConsent } from "../lib/studentConsentSession";
import { SESSION_COOKIE } from "../lib/replitAuth";
import { isAbsoluteSessionExpired } from "../lib/sessionLifetime";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { lockApplicationAlternativeAccess } from "../lib/applicationAlternativeAccess";
import { buildCurrentAlternativeDraft, readAlternativePreparation } from "../lib/alternativePreparation";
import { currentAlternativeStudentVisibility } from "../lib/alternativeCatalogVisibility";
import { ApplicationEligibilityError, respondApplicationEligibilityProblem } from "../lib/applicationEligibilityErrors";

const router: IRouter = Router();
const windowMs = 15 * 60000;
const limit = rateLimit({ windowMs, max: 60, store: new PgRateLimitStore(windowMs, "application-alternatives"), keyGenerator: req => `user:${req.user!.id}`, standardHeaders: true, legacyHeaders: false });
const id = z.coerce.number().int().positive().max(2147483647);
const publish = z.object({ contentHash: z.string().regex(/^[a-f0-9]{64}$/), previewAt: z.string().max(30), confirm: z.literal(true) }).strict();
const decide = z.object({ offerId: id, requestKey: z.string().uuid(), decision: z.enum(["interested", "request_adviser", "not_interested"]), programId: id.nullable(), consent: z.literal(true) }).strict();
const unavailable = (): never => { throw new ApplicationEligibilityError("ALTERNATIVE_OFFER_NOT_AVAILABLE"); };
const changed = (): never => { throw new ApplicationEligibilityError("ALTERNATIVE_CONTEXT_CHANGED"); };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function limits(tx: Tx) {
  await tx.execute(sql`SET LOCAL statement_timeout = '12s'`);
  await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
}
async function build(tx: Tx, access: Awaited<ReturnType<typeof lockApplicationAlternativeAccess>>, previewAt?: string) {
  if (access.application.stage !== "eligibility_review") return unavailable();
  return buildCurrentAlternativeDraft(tx, access.application, previewAt);
}
function view(row: Pick<typeof offers.$inferSelect, "id" | "applicationId" | "studentId" | "snapshot" | "contentHash" | "createdAt">) {
  const frozen = row.snapshot.alternativeOffer as ReturnType<typeof prepareAlternativeOffer>["alternativeOffer"] | undefined;
  if (!frozen || frozen.schemaVersion !== 1 || frozen.applicationId !== row.applicationId || frozen.studentId !== row.studentId) return unavailable();
  // Return only student-facing facts; no arbitrary rule metadata/source payload.
  return { id: row.id, contentHash: row.contentHash, createdAt: row.createdAt, expiresAt: frozen.expiresAt,
    assessment: row.snapshot.assessment, referenceFeeBasis: frozen.referenceFeeBasis,
    learnerProfile: (() => { const answers = row.snapshot.answers as Record<string, unknown>;
      return { gradeValue: answers.gradeValue, gradeScale: answers.gradeScale, languageTest: answers.languageTest,
        languageOverall: answers.languageOverall, completedEducationLevel: answers.completedEducationLevel }; })(),
    alternatives: frozen.alternatives.map(({ program, location, priceComparison }) => ({
      program: { id: program.id, name: program.name, universityName: program.universityName, city: program.city,
        country: program.country, language: program.language, degree: program.degree, fee: program.fee,
        currency: program.currency, feeType: program.feeType }, location, priceComparison,
    })), admissionDecision: false, authorizationEffect: "NONE" };
}

router.get("/applications/:id/alternatives", crmAction("applications.view"), requireAuth, limit, async (req, res, next): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  const parsed = id.safeParse(req.params.id);
  if (!parsed.success) { res.status(400).json({ error: "ALTERNATIVE_DECISION_INVALID" }); return; }
  try {
    const data = await db.transaction(async tx => {
      await limits(tx);
      const access = await lockApplicationAlternativeAccess(req, parsed.data, tx, "read");
      const rows = await tx.select().from(offers).where(and(eq(offers.applicationId, parsed.data), eq(offers.purpose, "alternative_offer"))).orderBy(desc(offers.id)).limit(10);
      const latest = await tx.select({ id: decisions.id, offerId: decisions.offerId, decision: decisions.decision, programId: decisions.programId, createdAt: decisions.createdAt }).from(decisions)
        .where(eq(decisions.applicationId, parsed.data)).orderBy(desc(decisions.id)).limit(30);
      const preparation = access.actor.role !== "student" && access.permissions.has("applications.create") && access.application.stage === "eligibility_review"
        ? await readAlternativePreparation(tx, parsed.data) : null;
      const preparationView = preparation ? { status: preparation.status, attempts: preparation.attempts, completedAt: preparation.completed_at, reason: preparation.reason,
        draft: preparation.snapshot && preparation.content_hash ? view({ id: 0, applicationId: parsed.data, studentId: access.student.id, snapshot: preparation.snapshot, contentHash: preparation.content_hash, createdAt: preparation.completed_at! }) : null,
        communicationAuthorized: false, authorizationEffect: "NONE" } : null;
      return { preparation: preparationView, offers: rows.map(view), decisions: latest, canPrepare: access.actor.role !== "student" && access.permissions.has("applications.create") && access.application.stage === "eligibility_review", authorizationEffect: "NONE" };
    });
    res.json(data);
  } catch (error) { if (!respondApplicationEligibilityProblem(res, error)) next(error); }
});

router.post("/applications/:id/alternatives/preview", crmAction("applications.edit"), requireAuth, limit, async (req, res, next): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  const parsed = id.safeParse(req.params.id);
  if (!parsed.success || !z.object({}).strict().safeParse(req.body).success) { res.status(400).json({ error: "ALTERNATIVE_DECISION_INVALID" }); return; }
  try {
    const result = await db.transaction(async tx => { await limits(tx); return build(tx, await lockApplicationAlternativeAccess(req, parsed.data, tx, "prepare")); });
    res.json({ previewAt: result.previewAt,
      publishable: result.publishable, searchLimited: result.alternativeOffer.searchLimited,
      ...view({ id: 0, applicationId: parsed.data, studentId: result.alternativeOffer.studentId, snapshot: result.snapshot, contentHash: result.contentHash, createdAt: new Date(result.previewAt) }) });
  } catch (error) { if (!respondApplicationEligibilityProblem(res, error)) next(error); }
});

router.post("/applications/:id/alternatives/publish", crmAction("applications.edit"), requireAuth, limit, async (req, res, next): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  const app = id.safeParse(req.params.id), input = publish.safeParse(req.body);
  if (!app.success || !input.success) { res.status(400).json({ error: "ALTERNATIVE_DECISION_INVALID" }); return; }
  try {
    const result = await db.transaction(async tx => {
      await limits(tx);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'alternative-offer:' + app.data},0))`);
      const access = await lockApplicationAlternativeAccess(req, app.data, tx, "prepare");
      const [existing] = await tx.select().from(offers).where(and(eq(offers.applicationId, app.data), eq(offers.purpose, "alternative_offer"), eq(offers.contentHash, input.data.contentHash))).limit(1);
      if (existing) return { offer: view(existing), replay: true };
      const previous = await tx.select({ id: offers.id }).from(offers).where(and(eq(offers.applicationId, app.data), eq(offers.purpose, "alternative_offer"))).limit(50);
      if (previous.length >= 50) throw new ApplicationEligibilityError("ALTERNATIVE_OFFER_LIMIT");
      const preview = await build(tx, access, input.data.previewAt);
      if (preview.contentHash !== input.data.contentHash) return changed();
      assertAlternativeOfferPublishable(preview);
      const receipt = await recordApplicationEligibility(tx, { applicationId: app.data, studentId: access.student.id,
        actorUserId: access.actor.id, source: "manual_review", purpose: "alternative_offer", assessment: preview.snapshot as unknown as Awaited<ReturnType<typeof assessStudentApplicationEligibility>> });
      const [row] = await tx.select().from(offers).where(eq(offers.id, receipt.id));
      return { offer: view(row), replay: false };
    });
    res.json(result);
  } catch (error) { if (!respondApplicationEligibilityProblem(res, error)) next(error); }
});

router.post("/applications/:id/alternatives/decision", crmAction("applications.view"), requireAuth, requireDirectStudentConsent, limit, async (req, res, next): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  const app = id.safeParse(req.params.id), input = decide.safeParse(req.body);
  if (!app.success || !input.success || (input.data.decision === "interested") !== (input.data.programId !== null)) { res.status(400).json({ error: "ALTERNATIVE_DECISION_INVALID" }); return; }
  try {
    const result = await db.transaction(async tx => {
      await limits(tx);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'alternative-decision:' + req.user!.id + ':' + input.data.requestKey},0))`);
      const access = await lockApplicationAlternativeAccess(req, app.data, tx, "student_decision");
      const sid = req.cookies?.[SESSION_COOKIE];
      if (req.apiTokenAuth || req.headers.authorization !== undefined || typeof sid !== "string" || !/^[a-f0-9]{64}$/.test(sid)) throw new ApplicationEligibilityError("ALTERNATIVES_ACCESS_DENIED");
      // Lock the current session too: logout/revocation cannot race the
      // decision commit. Never project access tokens or the full session JSON.
      const [session] = await tx.select({ owner: sessionsTable.userId, expire: sessionsTable.expire,
        subject: sql<string>`left(${sessionsTable.sess}->'user'->>'id',32)`, role: sql<string>`left(${sessionsTable.sess}->'user'->>'role',32)`,
        impersonated: sql<boolean>`${sessionsTable.sess} ? 'originalSid'`, issuedAt: sql<unknown>`${sessionsTable.sess}->'issued_at'` })
        .from(sessionsTable).where(eq(sessionsTable.sid, sid)).for("share");
      if (!session || session.owner !== access.actor.id || session.subject !== String(access.actor.id) || session.role !== "student"
        || session.impersonated || session.expire.getTime() <= Date.now() || typeof session.issuedAt !== "number"
        || !Number.isSafeInteger(session.issuedAt) || isAbsoluteSessionExpired(session.issuedAt)) throw new ApplicationEligibilityError("ALTERNATIVES_ACCESS_DENIED");
      const [old] = await tx.select().from(decisions).where(and(eq(decisions.userId, access.actor.id), eq(decisions.requestKey, input.data.requestKey))).limit(1);
      if (old) {
        if (old.applicationId !== app.data || old.offerId !== input.data.offerId || old.decision !== input.data.decision || old.programId !== input.data.programId) return changed();
        return { id: old.id, replay: true, authorizationEffect: "NONE" };
      }
      const [offer] = await tx.select().from(offers).where(and(eq(offers.id, input.data.offerId), eq(offers.applicationId, app.data), eq(offers.studentId, access.student.id), eq(offers.purpose, "alternative_offer"))).for("share");
      if (!offer) return unavailable();
      const frozen = view(offer);
      if (input.data.decision === "interested") {
        if (access.application.stage !== "eligibility_review" || new Date(frozen.expiresAt).getTime() <= Date.now()
          || !frozen.alternatives.some(option => option.program.id === input.data.programId)) return changed();
        const assessment = await assessStudentApplicationEligibility(access.student.id, input.data.programId, tx, true);
        const current = await readProgramEligibilityCandidate(input.data.programId!, tx, true);
        const [availability] = await tx.select({ quota: programsTable.quota }).from(programsTable).where(eq(programsTable.id, input.data.programId!)).for("share");
        const [visible] = await tx.select({id:programsTable.id}).from(programsTable).innerJoin(universitiesTable,eq(programsTable.universityId,universitiesTable.id))
          .where(and(eq(programsTable.id,input.data.programId!),await currentAlternativeStudentVisibility(tx))).limit(1);
        const { catalogs } = await readEligibilityCatalogs(tx, true);
        if (!current || !visible || !availability || (availability.quota !== null && availability.quota <= 0)
          || evaluateProgramEligibility(assessment.answers, current, catalogs).decision !== "compatible") return changed();
        // Recheck all frozen program/price/location facts, not just membership.
        const chosen = frozen.alternatives.find(option => option.program.id === input.data.programId)!.program;
        if (["id", "name", "universityName", "city", "country", "language", "degree", "fee", "currency", "feeType"].some(key => chosen[key as keyof typeof chosen] !== current[key as keyof typeof current])) return changed();
      }
      const [receipt] = await tx.insert(decisions).values({ offerId: offer.id, applicationId: app.data, studentId: access.student.id, userId: access.actor.id,
        requestKey: input.data.requestKey, decision: input.data.decision, programId: input.data.programId, offerHash: offer.contentHash }).returning({ id: decisions.id });
      await tx.insert(auditLogsTable).values({ userId: access.actor.id, action: "application_alternative_decided", resource: "application", resourceId: app.data,
        changes: JSON.stringify({ receiptId: receipt.id, offerId: offer.id, contentHash: offer.contentHash, decision: input.data.decision, programId: input.data.programId, authorizationEffect: "NONE" }) });
      return { id: receipt.id, replay: false, authorizationEffect: "NONE" };
    });
    res.json(result);
  } catch (error) { if (!respondApplicationEligibilityProblem(res, error)) next(error); }
});
export default router;
