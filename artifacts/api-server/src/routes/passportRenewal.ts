
import { randomBytes } from "node:crypto";
import { Router, json, type IRouter } from "express";
import rateLimit from "express-rate-limit";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES, isValidLanguage } from "@workspace/i18n";
import { db, applicationsTable, documentsTable, applicationPassportRenewalsTable as renewals,
  applicationPassportRenewalReadsTable as reads } from "@workspace/db";
import { getEffectivePermissionSet } from "../lib/permissions";
import { staffCommandScope } from "../lib/applicationWriteScope";
import { requireAuth, requireRole, requirePermission } from "../lib/auth";
import { getRateLimitIp } from "../lib/clientIp";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { STAFF_ROLES } from "../lib/roles";
import { APPLICATION_DOCUMENT_MAX_SIZE, validateStudentDocumentBuffer, validateStudentDocumentFile } from "../lib/fileUploadValidation";
import { checkMandatoryDocs } from "../lib/mandatoryDocs";
import { passportReadGrants, passportReviewGrants, finishPassportRenewal, isPassportRenewalTicketOpen, storePassportReplacement,
  validReplacementPassport, verifyPassportRenewalTicket } from "../lib/passportRenewal";
import { documentAiDisclosure, documentAiDisclosureConsent } from "../lib/documentAiDisclosure";
import { passportRenewalAiAvailable, resolvePassportRenewalAiPlan } from "../lib/passportRenewalAi";
import { renderPassportRenewalUpload } from "../lib/passportRenewalUploadPage";
import { verifyApplicationAccess } from "./applicationStageDocuments";

const router: IRouter = Router();
const windowMs = 15 * 60_000;
const uploadLimiter = rateLimit({
  windowMs, limit: 15, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => getRateLimitIp(req), store: new PgRateLimitStore(windowMs, "passport-renewal-upload"),
});
const policyLimiter = rateLimit({
  windowMs, limit: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => getRateLimitIp(req), store: new PgRateLimitStore(windowMs, "passport-renewal-policy"),
});
const ticketInput = z.object({token: z.string().max(80)}).strict();
const uploadInput = ticketInput.extend({
  providerPolicyHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  providerConsent: z.literal(true).optional(),
  mime: z.enum(["application/pdf","image/png","image/jpeg"]),
  base64: z.string().max(Math.ceil(APPLICATION_DOCUMENT_MAX_SIZE * 4 / 3) + 8).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();

// Write-only link. Its fragment stays out of request headers and page logs.
router.get("/public/passport-renewal", (req, res) => {
  const nonce = randomBytes(16).toString("base64");
  const preferredLanguage = req.acceptsLanguages(...SUPPORTED_LANGUAGES);
  const language = isValidLanguage(preferredLanguage) ? preferredLanguage : DEFAULT_LANGUAGE;
  res.set({
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Content-Language": language, "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; img-src 'self'; connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'",
  });
  res.vary("Accept-Language").type("html").send(renderPassportRenewalUpload(language, nonce, passportRenewalAiAvailable()));
});

const disclosureContext = (token: string) => JSON.stringify(["passport-renewal", token]);

router.post("/public/passport-renewal/ai-policy", policyLimiter, json({ limit: "1kb" }), async (req,res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  if (!passportRenewalAiAvailable()) { res.sendStatus(503); return; }
  const input = ticketInput.safeParse(req.body);
  const ticket = input.success && await verifyPassportRenewalTicket(input.data.token);
  if (!ticket || !await isPassportRenewalTicketOpen(ticket)) { res.sendStatus(404); return; }
  try {
    const { plan } = await resolvePassportRenewalAiPlan();
    res.json(documentAiDisclosure(plan, disclosureContext(input.data.token)));
  } catch {
    res.sendStatus(503);
  }
});

router.post("/public/passport-renewal", uploadLimiter, json({ limit: "8mb" }), async (req,res): Promise<void> => {
  res.set("Cache-Control","no-store");
  const input = uploadInput.safeParse(req.body);
  if (!input.success) { res.status(400).json({ code:"PASSPORT_UPLOAD_INVALID" }); return; }
  const ticket = await verifyPassportRenewalTicket(input.data.token);
  if (!ticket) { res.status(404).json({ code:"PASSPORT_RENEWAL_LINK_CLOSED" }); return; }
  const { base64, mime } = input.data;
  const bytes = Buffer.from(base64,"base64");
  const name = mime === "application/pdf" ? "passport.pdf" : mime === "image/png" ? "passport.png" : "passport.jpg";
  if (bytes.toString("base64") !== base64 || validateStudentDocumentFile("passport",name,mime,bytes.length) ||
      await validateStudentDocumentBuffer("passport",name,mime,bytes)) {
    res.status(400).json({ code:"PASSPORT_UPLOAD_INVALID" }); return;
  }
  let policyHash: string | undefined;
  if (input.data.providerConsent && passportRenewalAiAvailable()) {
    try {
      const { plan } = await resolvePassportRenewalAiPlan();
      policyHash = documentAiDisclosureConsent(plan, disclosureContext(input.data.token), input.data);
    } catch {
      // An unavailable or changed provider does not prevent manual review of the upload.
    }
  }
  const result = await storePassportReplacement(ticket, {base64,mime,size:bytes.length}, policyHash);
  if (!result) { res.status(404).json({ code:"PASSPORT_RENEWAL_LINK_CLOSED" }); return; }
  if (result === "awaiting_review") { res.status(409).json({ code:"PASSPORT_RENEWAL_AWAITING_REVIEW" }); return; }
  res.json({ received:true });
});

const reviewRoles = requireRole(...STAFF_ROLES);
function requestedApplicationId(input: string | string[]) {
  const value = Number(input);
  return Number.isInteger(value) && value > 0 && value <= 2147483647 ? value : null;
}

router.get("/applications/:id/passport-renewal",requireAuth,reviewRoles,requirePermission(...passportReadGrants),async (req,res):Promise<void>=>{
  res.set("Cache-Control","private, no-store");
  const id = requestedApplicationId(req.params.id);
  if (!id || !await verifyApplicationAccess(req,id)) { res.sendStatus(404); return; }
  const [record] = await db.select({
    reason: renewals.reason, documentId: documentsTable.id, resolvedAt: renewals.resolvedAt,
    aiState: reads.state, suggestion: reads.suggestion,
  }).from(renewals)
    .innerJoin(applicationsTable,eq(applicationsTable.id,renewals.applicationId))
    .leftJoin(documentsTable, and(eq(documentsTable.id, renewals.replacementDocumentId), eq(documentsTable.applicationId, renewals.applicationId),
      eq(documentsTable.studentId, applicationsTable.studentId),eq(documentsTable.type,"passport"),
      eq(documentsTable.source, "passport_renewal"), eq(documentsTable.status, "pending"), isNull(documentsTable.deletedAt)))
    .leftJoin(reads, and(eq(reads.applicationId, renewals.applicationId), eq(reads.documentId, documentsTable.id), isNull(renewals.resolvedAt)))
    .where(and(eq(renewals.applicationId,id), staffCommandScope(req.user!,await getEffectivePermissionSet(req.user!))));
  res.json(record ?? null);
});

const reviewInput = z.object({
  documentId:z.number().int().positive(), passportNumber:z.string().trim().min(1).max(30),
  expiry:z.string().length(10), issueDate:z.string().length(10).nullable(),
}).strict();

router.post("/applications/:id/passport-renewal/verify",requireAuth,reviewRoles,requirePermission(...passportReviewGrants),async (req,res):Promise<void>=>{
  const id = requestedApplicationId(req.params.id);
  if (!id || !await verifyApplicationAccess(req,id)) { res.sendStatus(404); return; }
  const input = reviewInput.safeParse(req.body);
  if (!input.success || !validReplacementPassport(input.data.passportNumber,input.data.expiry,input.data.issueDate)) {
    res.status(422).json({ code:"PASSPORT_REPLACEMENT_INVALID" }); return;
  }
  const [app] = await db.select({studentId:applicationsTable.studentId,branchId:applicationsTable.branchId,
    programId:applicationsTable.programId,level:applicationsTable.level}).from(applicationsTable)
    .where(and(eq(applicationsTable.id,id),isNull(applicationsTable.deletedAt)));
  if (!app) { res.sendStatus(404); return; }
  const { mandatory } = await checkMandatoryDocs(app.programId,[],app.level);
  const verified = await finishPassportRenewal(id,input.data.documentId,req,input.data.passportNumber,input.data.expiry,input.data.issueDate,mandatory,app);
  if (!verified) { res.status(409).json({ code:"PASSPORT_RENEWAL_CHANGED" }); return; }
  res.json({ verified:true });
});

export default router;
