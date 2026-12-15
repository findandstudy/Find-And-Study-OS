import { signedPdfPath } from "../lib/signedPdfPath";
import { logOperationalError } from "../lib/operationalLog";
import { writeAuditObjectInTransaction } from "../lib/transactionAudit";
import express, { Router, type IRouter } from "express";
import rateLimit from "express-rate-limit";
import { agentApplicationsTable, db, contractTemplatesTable, signingSessionsTable, signedContractsTable, agentsTable, emailVerificationCodesTable } from "@workspace/db";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import crypto from "crypto";
import { hashToken } from "../lib/signingTokens";
import { renderTemplate, buildAgentContext, cleanupSignatureImages, SIG_PLACEHOLDER, toSignatureDataUrl, contractNumber, signedContractFilename, documentShell } from "../lib/contractRenderer";

import { ObjectStorageService } from "../lib/objectStorage";
import { finalizeSign } from "../lib/signContract";
import { readContractDeliveryStatus } from "../lib/contractDeliveryStatus";
import { writeAudit } from "../lib/auditLog";
import { buildSignVerificationCodeEmail, getAppBaseUrl } from "../lib/email";
import { dispatchNotification } from "../lib/notificationDispatcher";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { getRateLimitIp, getClientIp } from "../lib/clientIp";
import {
  applyContractBranding,
  contractRequiresEmailVerification,
  publicContractBranding,
} from "../lib/contractBranding";
import { markAgentApplicationContractSigned } from "../lib/agentApplicationLifecycle";
import { contractSigningIntakeRequirements, mergeContractSigningIntake, normalizeContractSigningIntake } from "../lib/contractSigningFields";
import { signingSnapshotIdentity } from "../lib/contractSigningPreflight";

const router: IRouter = Router();

// app.ts bypasses the global 1 MB JSON parser for all /api/public/sign/* paths.
// Apply a 3 MB parser here at the router level so every sub-route under
// /public/sign/:token/* (send-code, verify-code, intake, sign) has access to
// req.body.  The sign step carries a base64 PNG that can approach 2 MB; the
// other steps carry small JSON but must also be covered since the global parser
// is now bypassed for the whole prefix.
router.use("/public/sign", (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}, express.json({ limit: "3mb" }));

const SIGN_WINDOW_MS = 15 * 60 * 1000;
const signLimiter = rateLimit({
  windowMs: SIGN_WINDOW_MS,
  max: 30,
  message: { error: "Too many requests. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  store: new PgRateLimitStore(SIGN_WINDOW_MS, "sign"),
  keyGenerator: (req) => getRateLimitIp(req),
  skip: () => process.env.NODE_ENV === "test",
});

// Tighter limiter for sending verification codes: the signer types an
// arbitrary email and we send a code there, so cap it harder than the general
// signing limiter to avoid using the endpoint as a spam relay.
const codeLimiter = rateLimit({
  windowMs: SIGN_WINDOW_MS,
  max: 8,
  message: { error: "Too many requests. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  store: new PgRateLimitStore(SIGN_WINDOW_MS, "sign-code"),
  keyGenerator: (req) => getRateLimitIp(req),
  skip: () => process.env.NODE_ENV === "test",
});

function generateVerificationCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Serialize code issuance, verification and intake with edits, revocations and
// link rotation. A request already in flight must still own the current link.
type SigningTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function lockPendingLink(tx: SigningTx, prior: typeof signingSessionsTable.$inferSelect) {
  const [current] = await tx.select().from(signingSessionsTable)
    .where(eq(signingSessionsTable.id, prior.id)).for("update");
  return !!current && current.tokenHash === prior.tokenHash && !current.revokedAt && !current.signedAt &&
    current.expiresAt.getTime() > Date.now() && ["intake_pending","review_pending"].includes(current.status) &&
    signingSnapshotIdentity(current) === signingSnapshotIdentity(prior);
}

const objectStorage = new ObjectStorageService();

interface ResolvedSession {
  session: typeof signingSessionsTable.$inferSelect;
  template: typeof contractTemplatesTable.$inferSelect;
  agent: typeof agentsTable.$inferSelect | null;
  expired: boolean;
}

async function resolveByToken(rawToken: string): Promise<ResolvedSession | { error: string; status: number; code?: string }> {
  if (!rawToken || typeof rawToken !== "string" || rawToken.length < 16 || rawToken.length > 200) {
    return { error: "Invalid token", status: 400 };
  }
  const tokenHash = hashToken(rawToken);
  let [session] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.tokenHash, tokenHash));
  if (!session) return { error: "Signing link not found", status: 404 };
  if (session.status === "revoked" || session.revokedAt) {
    return { error: "This signing link has been revoked", status: 410, code: "revoked" };
  }
  // Backward compatibility for agency signing links created before verified
  // application emails were copied into the signing session. This is safe only
  // when the linked application has a verification timestamp and every email
  // on the session matches that application.
  if (["intake_pending","review_pending"].includes(session.status) && session.expiresAt.getTime() > Date.now()
      && !session.verifiedEmail && session.subjectType === "agent_application" && session.subjectId) {
    const prior = session;
    const verified = await db.transaction(async tx => {
      if (!await lockPendingLink(tx, prior)) return null;
      const [application] = await tx.select({
        email: agentApplicationsTable.email,
        emailVerifiedAt: agentApplicationsTable.emailVerifiedAt,
      }).from(agentApplicationsTable).where(eq(agentApplicationsTable.id, prior.subjectId!)).for("share");
      const email = application?.email.trim().toLowerCase();
      if (!application?.emailVerifiedAt || !email || email !== prior.signerEmail.trim().toLowerCase() ||
          email !== (prior.expectedEmail || prior.signerEmail).trim().toLowerCase()) return prior;
      const [updated] = await tx.update(signingSessionsTable).set({
        verifiedEmail: application.email, emailVerifiedAt: application.emailVerifiedAt,
        emailVerificationMethod: "verified_agent_application", updatedAt: new Date(),
      }).where(and(eq(signingSessionsTable.id, prior.id), eq(signingSessionsTable.tokenHash, tokenHash),
        eq(signingSessionsTable.subjectId, prior.subjectId!), eq(signingSessionsTable.subjectType, "agent_application"),
        isNull(signingSessionsTable.verifiedEmail), gt(signingSessionsTable.expiresAt, new Date()))).returning();
      return updated;
    });
    if (!verified) return { error: "Signing link changed. Please reload.", status: 409 };
    session = verified;
  }
  // Lazy expire: if past expiresAt and still in a non-terminal state, persist
  // status=expired so admin lists/badges/filters reflect reality without
  // waiting for the next sweep tick.
  const isPastDue = session.expiresAt.getTime() <= Date.now();
  if (isPastDue && (session.status === "intake_pending" || session.status === "review_pending")) {
    try {
      await db.update(signingSessionsTable).set({ status: "expired" }).where(and(
        eq(signingSessionsTable.id, session.id),
        eq(signingSessionsTable.status, session.status), eq(signingSessionsTable.tokenHash, tokenHash),
        sql`${signingSessionsTable.expiresAt} <= clock_timestamp()`, isNull(signingSessionsTable.revokedAt),
      ));
      session = { ...session, status: "expired" };
    } catch (e) {
      logOperationalError("http.request_failed", e);
    }
  }
  // Expire access to the page, previews and PDF together without changing a signed record.
  if (isPastDue || session.status === "expired") return { error: "This signing link has expired", status: 410, code: "expired" };
  if (!["intake_pending", "review_pending", "signed"].includes(session.status)) {
    return { error: "Signing link unavailable", status: 410 };
  }
  const expired = isPastDue;
  const [template] = await db.select().from(contractTemplatesTable).where(eq(contractTemplatesTable.id, session.templateId));
  if (!template) return { error: "Template missing", status: 404 };
  const resolvedTemplate = {
    ...template,
    version: session.templateVersionSnapshot ?? template.version,
    name: session.templateNameSnapshot ?? template.name,
    language: session.templateLanguageSnapshot ?? template.language,
    entityType: session.templateEntityTypeSnapshot ?? template.entityType,
    bodyHtml: session.templateBodyHtmlSnapshot ?? template.bodyHtml,
    intakeSchema: session.templateIntakeSchemaSnapshot ?? template.intakeSchema,
    signingPageConfig: session.templateSigningPageConfigSnapshot ?? template.signingPageConfig,
  };
  // A CRM-bound invitation may not bootstrap its own recipient from
  // user input. Do not invalidate access to already signed copies.
  if (session.subjectId && session.status !== "signed" && (
      !contractRequiresEmailVerification(resolvedTemplate.signingPageConfig) ||
      !(session.mode === "self_fill" ? session.expectedEmail : session.signerEmail)?.trim())) {
    return { error:"This invitation needs to be reissued", status:409, code:"signer_binding_required" };
  }
  let agent: typeof agentsTable.$inferSelect | null = null;
  if (session.agentId) {
    const [a] = await db.select().from(agentsTable).where(eq(agentsTable.id, session.agentId));
    agent = a || null;
  }
  return { session, template: resolvedTemplate, agent, expired };
}

router.get("/public/sign/:token", signLimiter, async (req, res): Promise<void> => {
  try {
    const r = await resolveByToken(String(req.params.token));
    if ("error" in r) { res.status(r.status).json({ error: r.error, code: r.code }); return; }
    if (!r.session.openedAt && r.session.status !== "signed") {
      try {
        await db.transaction(async tx => {
          const [opened] = await tx.update(signingSessionsTable).set({ openedAt: new Date() }).where(and(
            eq(signingSessionsTable.id, r.session.id), eq(signingSessionsTable.tokenHash, r.session.tokenHash),
            eq(signingSessionsTable.status, r.session.status), isNull(signingSessionsTable.openedAt),
            isNull(signingSessionsTable.revokedAt), gt(signingSessionsTable.expiresAt, new Date()),
          )).returning({id:signingSessionsTable.id});
          if (opened) await writeAuditObjectInTransaction(tx, {
            userId: r.session.createdByUserId ?? null,
            action: "contract.opened", resource: "signing_session", resourceId: opened.id, ipAddress: req.ip,
          });
        });
      } catch (auditErr) {
        logOperationalError("http.request_failed", auditErr);
      }
    }
    const intakeRequirements = r.session.status !== 'signed'
      ? contractSigningIntakeRequirements({ bodyHtml:r.template.bodyHtml, intakeSchema:r.template.intakeSchema,
        intakeData:r.session.intakeData, language:r.template.language }) : null;
    const emailDelivery = r.session.status === "signed" ? await readContractDeliveryStatus(r.session.id) : undefined;
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      data: {
        sessionId: r.session.id,
        mode: r.session.mode,
        status: r.session.status,
        ...(intakeRequirements ? { missingIntakeFields:intakeRequirements.missingFields } : {}),
        ...(emailDelivery ? { emailDelivery } : {}),
        signerEmail: r.session.signerEmail,
        verifiedEmail: r.session.verifiedEmail,
        emailVerificationRequired: contractRequiresEmailVerification(r.template.signingPageConfig),
        signerName: r.session.signerName,
        expiresAt: r.session.expiresAt,
        expired: r.expired,
        template: {
          id: r.template.id,
          name: r.template.name,
          language: r.template.language,
          entityType: r.template.entityType,
          intakeSchema: intakeRequirements?.fields ?? r.template.intakeSchema ?? null,
          signingPageConfig: publicContractBranding(r.template.signingPageConfig),
        },
        agent: r.agent ? {
          id: r.agent.id,
          firstName: r.agent.firstName,
          lastName: r.agent.lastName,
          businessName: r.agent.businessName,
          email: r.agent.email,
          phone: r.agent.phone,
          country: r.agent.country,
          entityType: r.agent.entityType,
          taxNumber: r.agent.taxNumber,
        } : null,
        intakeData: intakeRequirements?.intake ?? r.session.intakeData ?? null,
      }
    });
  } catch (err) {
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to resolve signing link" });
  }
});

router.get("/public/sign/:token/preview", signLimiter, async (req, res): Promise<void> => {
  try {
    const r = await resolveByToken(String(req.params.token));
    if ("error" in r) { res.status(r.status).json({ error: r.error }); return; }
    if (r.expired) { res.status(410).json({ error: "Link expired" }); return; }
    const ctx = buildAgentContext(r.agent, r.session.status !== 'signed'
      ? normalizeContractSigningIntake(r.session.intakeData) : (r.session.intakeData as any) || null, {
      signerEmail: r.session.signerEmail,
      signerName: r.session.signerName || undefined,
      number: contractNumber(r.session.id),
    });
    const rendered = renderTemplate(r.template.bodyHtml, ctx);
    const placeholder = SIG_PLACEHOLDER[r.template.language] || SIG_PLACEHOLDER.en;
    // Wrap the rendered body in the SAME document shell used for the final PDF
    // (contractPdf.ts also imports documentShell) so the review-step preview is
    // a full, self-contained HTML document. The signing UI renders it inside a
    // sandboxed <iframe>, which preserves the template's own <style> blocks and
    // inline CSS instead of stripping them through the app's prose/DOMPurify
    // pipeline — making the preview visually faithful to the signed PDF.
    const html = documentShell(applyContractBranding(
      cleanupSignatureImages(rendered, placeholder),
      r.template.signingPageConfig,
    ));
    res.json({ data: { html, templateName: r.template.name } });
  } catch (err) {
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to render contract preview" });
  }
});

// HTML variant of the contract preview. The signing SPA loads this inside a
// sandboxed <iframe src> on the review step. Unlike the JSON /preview endpoint
// (whose HTML, when dropped into a srcDoc iframe, INHERITS the SPA's strict
// style-src 'self' CSP and renders completely unstyled in production), a
// document fetched from this real URL carries its OWN response CSP — the
// scoped, inline-style-allowing, script-forbidding policy applied to
// `.../preview.html` in app.ts — so the templates' inline styles render while
// scripts stay blocked. Reuses the same token resolution, expiry checks, rate
// limiting and shared documentShell renderer as the JSON endpoint above.
router.get("/public/sign/:token/preview.html", signLimiter, async (req, res): Promise<void> => {
  const esc = (s: string): string =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const sendPlain = (status: number, message: string): void => {
    res.status(status).type("html").send(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>` +
      `<body style="margin:0;padding:24px;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#475569;font-size:14px;">` +
      `${esc(message)}</body></html>`
    );
  };
  try {
    const r = await resolveByToken(String(req.params.token));
    if ("error" in r) { sendPlain(r.status, r.error); return; }
    if (r.expired) { sendPlain(410, "Link expired"); return; }
    const ctx = buildAgentContext(r.agent, r.session.status !== 'signed'
      ? normalizeContractSigningIntake(r.session.intakeData) : (r.session.intakeData as any) || null, {
      signerEmail: r.session.signerEmail,
      signerName: r.session.signerName || undefined,
      number: contractNumber(r.session.id),
    });
    const rendered = renderTemplate(r.template.bodyHtml, ctx);
    const placeholder = SIG_PLACEHOLDER[r.template.language] || SIG_PLACEHOLDER.en;
    const html = documentShell(applyContractBranding(
      cleanupSignatureImages(rendered, placeholder),
      r.template.signingPageConfig,
    ));
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.send(html);
  } catch (err) {
    logOperationalError("http.request_failed", err);
    sendPlain(500, "Failed to render contract preview");
  }
});

// NOTE: /public/sign/:token/preview-pdf was removed. Headless-Chromium PDF
// rendering on the synchronous request path OOM-kills the autoscale instance,
// which makes the edge proxy return an opaque HTML "403 Forbidden". Use the
// /preview endpoint (returns HTML) for in-browser contract review instead.

// Send a 6-digit verification code to the email the signer entered. The signer
// must verify ownership of this email before they are allowed to sign.
router.post("/public/sign/:token/send-code", codeLimiter, async (req, res): Promise<void> => {
  try {
    const r = await resolveByToken(String(req.params.token));
    if ("error" in r) { res.status(r.status).json({ error: r.error, code: r.code }); return; }
    if (r.expired) { res.status(410).json({ error: "Link expired" }); return; }
    if (r.session.status === "signed" || r.session.status === "revoked") {
      res.status(409).json({ error: "Session already finalized" }); return;
    }
    if (!contractRequiresEmailVerification(r.template.signingPageConfig)) {
      res.status(409).json({
        error: "Email verification is disabled for this contract",
        code: "email_verification_not_required",
      });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
      res.status(400).json({ error: "A valid email is required" }); return;
    }
    // admin_driven: the verification code must be sent to the invited signer's
    // address only. Accepting an arbitrary email would allow anyone with the
    // link to reroute the code to their own inbox and impersonate the signer.
    if (r.session.mode === "admin_driven") {
      const expected = (r.session.signerEmail || "").trim().toLowerCase();
      if (!expected || email !== expected) {
        res.status(403).json({ error: "Email address does not match the invited signer", code: "email_mismatch" });
        return;
      }
    }
    // self_fill: if an expectedEmail was set at link-creation time, enforce it.
    // This prevents anyone with the link from redirecting the code to a
    // different inbox after the session was created (email rebinding attack).
    if (r.session.mode === "self_fill" && r.session.expectedEmail) {
      const expected = r.session.expectedEmail.trim().toLowerCase();
      if (email !== expected) {
        res.status(409).json({ error: "Email address does not match the address this link was created for", code: "email_mismatch" });
        return;
      }
    }
    // Bind the code to this specific signing link by storing the same token
    // hash used for the session, so a code issued for one link cannot be
    // replayed against another link/flow for the same email.
    const tokenHash = hashToken(String(req.params.token));
    if (r.session.verifiedEmail && r.session.verifiedEmail.trim().toLowerCase() !== email) {
      res.status(409).json({ error: "The signer is already verified", code: "email_mismatch" }); return;
    }
    const code = generateVerificationCode();
    const issued = await db.transaction(async tx => {
      if (!await lockPendingLink(tx, r.session)) return false;
      await tx.update(emailVerificationCodesTable).set({ used: true }).where(and(
        eq(emailVerificationCodesTable.email, email), eq(emailVerificationCodesTable.token, tokenHash),
        eq(emailVerificationCodesTable.used, false),
      ));
      await tx.insert(emailVerificationCodesTable).values({
        email, code, token: tokenHash, expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      });
      return true;
    });
    if (!issued) { res.status(409).json({ error: "Signing link changed. Please reload." }); return; }
    // Route verification-code delivery through the notification-rule system so
    // Settings > Notification Rules > Contracts > Email Verification Code controls
    // both activation (isActive) and template customization (channels/body).
    // externalEmail + externalEmailFallback ensure the rule's active/email-channel
    // flags are honored: if the rule is inactive or email is not in channels, the
    // code email is not sent (dispatchNotification returns early).
    try {
      const delivery = await dispatchNotification({
        event: "contract.verification_code",
        recipientUserIds: [],
        title: "Your verification code",
        body: `Your verification code for "${r.template.name}": ${code}`,
        templateVars: {
          verificationCode: code,
          contractName: r.template.name,
          signerName: r.session.signerName || email,
          signerEmail: email,
          contractLink: `${getAppBaseUrl()}/sign/${String(req.params.token)}`,
        },
        externalEmail: email,
        externalEmailFallback: () => buildSignVerificationCodeEmail({ code, templateName: r.template.name, language: r.template.language }),
      });
      if (!delivery?.externalEmailAccepted) {
        res.status(503).json({ error: "Verification email delivery could not be confirmed. Check your inbox before requesting another code.", code: "verification_delivery_unconfirmed" });
        return;
      }
    } catch (mailErr) {
      logOperationalError("http.request_failed", mailErr);
      res.status(503).json({ error: "Verification email delivery could not be confirmed.", code: "verification_delivery_unconfirmed" });
      return;
    }
    res.json({ success: true });
  } catch (err) {
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to send verification code" });
  }
});

// Verify the 6-digit code. On success, persist the verified email on the
// session and adopt it as the signer's email (the signer supplies their own).
router.post("/public/sign/:token/verify-code", codeLimiter, async (req, res): Promise<void> => {
  try {
    const r = await resolveByToken(String(req.params.token));
    if ("error" in r) { res.status(r.status).json({ error: r.error, code: r.code }); return; }
    if (r.expired) { res.status(410).json({ error: "Link expired" }); return; }
    if (r.session.status === "signed" || r.session.status === "revoked") {
      res.status(409).json({ error: "Session already finalized" }); return;
    }
    if (!contractRequiresEmailVerification(r.template.signingPageConfig)) {
      res.status(409).json({
        error: "Email verification is disabled for this contract",
        code: "email_verification_not_required",
      });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const code = String(req.body?.code || "").trim();
    if (!email || !EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) {
      res.status(400).json({ error: "Email and 6-digit code are required" }); return;
    }
    // admin_driven: only the invited signer's address is accepted — same rule
    // as send-code so the two halves of the flow stay consistent.
    if (r.session.mode === "admin_driven") {
      const expected = (r.session.signerEmail || "").trim().toLowerCase();
      if (!expected || email !== expected) {
        res.status(403).json({ error: "Email address does not match the invited signer", code: "email_mismatch" });
        return;
      }
    }
    // self_fill: mirror the send-code check — enforce expectedEmail lock if set.
    if (r.session.mode === "self_fill" && r.session.expectedEmail) {
      const expected = r.session.expectedEmail.trim().toLowerCase();
      if (email !== expected) {
        res.status(409).json({ error: "Email address does not match the address this link was created for", code: "email_mismatch" });
        return;
      }
    }
    // The code must have been issued for THIS signing link (token hash bound).
    const tokenHash = hashToken(String(req.params.token));
    if (r.session.verifiedEmail && r.session.verifiedEmail.trim().toLowerCase() !== email) {
      res.status(409).json({ error: "The signer is already verified", code: "email_mismatch" }); return;
    }
    const verified = await db.transaction(async tx => {
      if (!await lockPendingLink(tx, r.session)) return false;
      const [consumed] = await tx.update(emailVerificationCodesTable).set({used: true}).where(and(
        eq(emailVerificationCodesTable.email, email), eq(emailVerificationCodesTable.code, code),
        eq(emailVerificationCodesTable.token, tokenHash), eq(emailVerificationCodesTable.used, false),
        gt(emailVerificationCodesTable.expiresAt, new Date()),
      )).returning({id:emailVerificationCodesTable.id});
      if (!consumed) return false;
      await tx.update(signingSessionsTable).set({
        verifiedEmail: email, emailVerificationMethod: "one_time_code", emailVerifiedAt: new Date(),
        ...(r.session.mode === "self_fill" ? { signerEmail: email, expectedEmail: email } : {}),
      }).where(eq(signingSessionsTable.id, r.session.id));
      return true;
    });
    if (!verified) {
      res.status(400).json({ error: "Invalid or expired code", code: "invalid_code" }); return;
    }
    res.json({ success: true, verifiedEmail: email });
  } catch (err) {
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to verify code" });
  }
});

router.post("/public/sign/:token/intake", signLimiter, async (req, res): Promise<void> => {
  try {
    const r = await resolveByToken(String(req.params.token));
    if ("error" in r) { res.status(r.status).json({ error: r.error }); return; }
    if (r.expired) { res.status(410).json({ error: "Link expired" }); return; }
    if (r.session.mode !== "self_fill") { res.status(400).json({ error: "Intake only allowed for self-fill links" }); return; }
    if (r.session.status === "signed" || r.session.status === "revoked") {
      res.status(409).json({ error: "Session already finalized" }); return;
    }
    const intakeRaw = req.body?.intake;
    if (!intakeRaw || typeof intakeRaw !== "object" || Array.isArray(intakeRaw)) {
      res.status(400).json({ error: "intake object is required" }); return;
    }
    // Cap field count and value length to prevent abuse.
    const cleaned: Record<string, string> = {};
    let count = 0;
    for (const [k, v] of Object.entries(intakeRaw)) {
      if (count >= 50) break;
      const key = String(k).slice(0, 80);
      if (['__proto__','prototype','constructor'].includes(key)) { res.status(400).json({ error:'Invalid intake field' }); return; }
      const val = v == null ? "" : String(v).slice(0, 2000);
      cleaned[key] = val;
      count++;
    }
    const savedIntake = mergeContractSigningIntake(r.session.intakeData, cleaned);
    const required = contractSigningIntakeRequirements({ bodyHtml:r.template.bodyHtml, intakeSchema:r.template.intakeSchema,
      intakeData:savedIntake, language:r.template.language });
    if (required.missingFields.length) { res.status(422).json({ error:'Complete the required contract details before continuing.',
      code:'CONTRACT_INTAKE_REQUIRED', missingFields:required.missingFields }); return; }
    const sessionUpdate: Record<string, unknown> = {
      intakeData: savedIntake,
      status: "review_pending",
      signerName: cleaned.signerName || cleaned.fullName || r.session.signerName,
    };
    if (!contractRequiresEmailVerification(r.template.signingPageConfig)) {
      const signerEmail = String(cleaned.signerEmail || "").trim().toLowerCase();
      if (!EMAIL_RE.test(signerEmail)) {
        res.status(400).json({ error: "A valid signer email is required" }); return;
      }
      if (r.session.expectedEmail && signerEmail !== r.session.expectedEmail.trim().toLowerCase()) {
        res.status(409).json({
          error: "Email address does not match the address this link was created for",
          code: "email_mismatch",
        });
        return;
      }
      // Verification was explicitly disabled by the template owner. Preserve
      // the supplied identity without falsely marking it as verified.
      sessionUpdate.signerEmail = signerEmail;
    }
    const saved = await db.transaction(async tx => {
      if (!await lockPendingLink(tx, r.session)) return false;
      await tx.update(signingSessionsTable).set(sessionUpdate).where(eq(signingSessionsTable.id, r.session.id));
      return true;
    });
    if (!saved) { res.status(409).json({ error:'Contract details changed. Reload before continuing.' }); return; }
    res.json({ success: true, intakeData:savedIntake });
  } catch (err) {
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to save intake" });
  }
});

router.post("/public/sign/:token/sign", signLimiter, async (req, res): Promise<void> => {
  const signStart = Date.now();
  const startRss = Math.round(process.memoryUsage().rss / (1024 * 1024));
  console.log(`[public-sign] start rss=${startRss}MB`);
  try {
    const r = await resolveByToken(String(req.params.token));
    if ("error" in r) { res.status(r.status).json({ error: r.error }); return; }
    if (r.expired) { res.status(410).json({ error: "Link expired" }); return; }
    if (r.session.status === "signed") { res.status(409).json({ error: "Already signed" }); return; }
    if (r.session.status === "revoked") { res.status(410).json({ error: "Link revoked" }); return; }
    if (r.session.mode === "self_fill" && !r.session.intakeData) {
      res.status(400).json({ error: "Intake must be completed first" }); return;
    }
    const verified = r.session.verifiedEmail?.trim().toLowerCase();
    if (contractRequiresEmailVerification(r.template.signingPageConfig) && (!verified
        || verified !== r.session.signerEmail.trim().toLowerCase()
        || (r.session.expectedEmail && verified !== r.session.expectedEmail.trim().toLowerCase()))) {
      res.status(403).json({ error: "Email verification required before signing", code: "email_not_verified" }); return;
    }
    const { signatureImagePngBase64, signerName } = req.body || {};
    if (!signatureImagePngBase64 || typeof signatureImagePngBase64 !== "string") {
      res.status(400).json({ error: "signatureImagePngBase64 is required" }); return;
    }
    // Cheap early envelope guard (base64 chars). The precise 2 MB *decoded*
    // limit is enforced by validateSignatureImage() inside finalizeSign(); a 2 MB
    // decoded PNG is ~2.8 M base64 chars, so this cap rejects only larger
    // payloads without falsely rejecting valid sub-2 MB images (and stays under
    // the 3 MB JSON body parser).
    if (signatureImagePngBase64.length > 2_800_000) {
      res.status(413).json({ error: "Signature image too large" }); return;
    }

    const signerIp = getClientIp(req);
    const signerUserAgent = (req.headers["user-agent"] as string) || null;
    const finalSignerName = signerName ? String(signerName).slice(0, 200) : (r.session.signerName || null);

    // Lightweight hot path: signature image stored as base64 TEXT in the DB
    // (no GCS, no Chromium). PDF rendering is deferred to the delivery worker
    // which calls ensureSignedContractPdf() off the request path — decoupled so
    // the sign POST cannot OOM-crash the autoscale instance.
    const result = await finalizeSign({
      sessionId: r.session.id,
      publicSession: r.session,
      signatureImagePngBase64,
      signerName: finalSignerName,
      signerIp,
      signerUserAgent,
    });
    if (!result.ok) {
      const rejMs = Date.now() - signStart;
      const rejRss = Math.round(process.memoryUsage().rss / (1024 * 1024));
      console.log(`[public-sign] rejected sessionId=${r.session.id} status=${result.status} ms=${rejMs} rss=${rejRss}MB`);
      res.status(result.status).json({ error: result.error, ...('code' in result ? {code:result.code,missingFields:result.missingFields} : {}) });
      return;
    }

    const doneMs = Date.now() - signStart;
    const doneRss = Math.round(process.memoryUsage().rss / (1024 * 1024));
    console.log(`[public-sign] done signedContractId=${result.signedContractId} ms=${doneMs} rss=${doneRss}MB`);

    try {
      await markAgentApplicationContractSigned({
        subjectType: r.session.subjectType,
        subjectId: r.session.subjectId,
      });
    } catch (lifecycleError) {
      // The signature is already durably committed. Reconciliation also runs
      // when the applicant/admin reads the application, so never invalidate a
      // successful signature because a secondary lifecycle update failed.
      logOperationalError("http.request_failed", lifecycleError);
    }

    res.json({ data: { signedContractId: result.signedContractId } });
  } catch (err) {
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to complete signing" });
  }
});


/**
 * Public PDF download. Authorised purely by possession of the signing token —
 * no session cookie. Only serves the PDF once the session has been signed.
 * The token is the same opaque secret emailed to the signer.
 */
router.get("/public/sign/:token/pdf", signLimiter, async (req, res): Promise<void> => {
  try {
    const r = await resolveByToken(String(req.params.token));
    if ("error" in r) { res.status(r.status).json({ error: r.error }); return; }
    if (r.session.status !== "signed") {
      res.status(404).json({ error: "Signed PDF not available" });
      return;
    }
    const [signed] = await db.select({
      pdfObjectKey: signedContractsTable.pdfObjectKey,
      signedAt: signedContractsTable.signedAt, createdAt: signedContractsTable.createdAt,
    }).from(signedContractsTable)
      .innerJoin(signingSessionsTable, eq(signedContractsTable.signingSessionId, signingSessionsTable.id))
      .where(and(eq(signingSessionsTable.id, r.session.id), eq(signingSessionsTable.tokenHash, r.session.tokenHash),
        eq(signingSessionsTable.status, "signed"), isNull(signingSessionsTable.revokedAt),
        gt(signingSessionsTable.expiresAt, new Date()),
        eq(signedContractsTable.templateId, signingSessionsTable.templateId),
        eq(signedContractsTable.signerEmail, signingSessionsTable.signerEmail),
        sql`${signedContractsTable.agentId} IS NOT DISTINCT FROM ${signingSessionsTable.agentId}`));
    if (!signed) { res.status(404).json({ error: "Signed PDF not found" }); return; }
    const pdfKey = signed.pdfObjectKey;
    if (!pdfKey) {
      // PDF not yet rendered. The signed-contract delivery worker generates it
      // off the request path (no Chromium here — synchronous render was the
      // autoscale OOM root cause). Tell the client to retry shortly.
      res.setHeader("Retry-After", "30");
      res.setHeader("Cache-Control", "private, no-store");
      res.status(202).json({ status: "pending", message: "The signature is recorded, but the PDF is not ready. If this persists, contact support.", retryAfter: 30 });
      return;
    }
    const path = signedPdfPath(pdfKey, r.session.id);
    if (!path) { res.status(404).json({ error: "Signed PDF not found" }); return; }
    const file = await objectStorage.getObjectEntityFile(path);
    // Same contractNumber() source as the document body's {{contract_number}}
    // (e.g. FAS-2026-00025_signed.pdf), shared with the admin download path.
    const filename = signedContractFilename(r.session.id, signed.signedAt ? new Date(signed.signedAt) : (signed.createdAt ? new Date(signed.createdAt) : undefined));
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    await objectStorage.streamObjectToResponse(req, res, file, {
      contentType: "application/pdf",
      cacheControl: "private, no-store",
    });
  } catch (err) {
    logOperationalError("http.request_failed", err);
    if (!res.headersSent) res.status(500).json({ error: "Failed to download PDF" });
  }
});

export default router;
