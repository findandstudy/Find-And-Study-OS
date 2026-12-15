import { crmAction } from "../lib/auth";
import { recordId } from "../lib/recordId";
import { signingSnapshotIdentity } from "../lib/contractSigningPreflight";
import { boundSignature } from "../lib/signedArtifactScope";
import { signedPdfPath } from "../lib/signedPdfPath";
import { contractScope, contractStaff, privateSession } from "../lib/sensitiveRecordAccess";
import { requirePermission } from "../lib/auth";
import { lockWriteActor, handleWriteAuthorityError, WriteAuthorityChanged } from "../lib/writeAuthority";
import { writeAuditObjectInTransaction } from "../lib/transactionAudit";
import express, { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { getRateLimitIp, getClientIp } from "../lib/clientIp";
import crypto from "crypto";
import { db, agentsTable, usersTable, signingSessionsTable, signedContractsTable, contractTemplatesTable, settingsTable, emailVerificationCodesTable, agentApplicationsTable } from "@workspace/db";
import { and, eq, gt, desc, sql, or, isNull } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { MANAGER_ROLES } from "../lib/roles";
import { writeAudit } from "../lib/auditLog";
import { sendEmail, buildContractSignRequestEmail, buildAgentOnboardingEmail, getAppBaseUrl } from "../lib/email";
import { createSigningToken } from "../lib/signingTokens";
import { hasContractCompanySignature } from "../lib/contractBranding";
import { resolveContractTemplateBranding } from "../lib/contractTemplateBranding";
import { finalizeSign, loadNewestSignedContractForAgent } from "../lib/signContract";
import { reconcileAgentApplicationRestriction } from "../lib/agentApplicationLifecycle";
import { agentIntakeDefaults, signedContractFilename } from "../lib/contractRenderer";
import { RateLimiterPostgres } from "rate-limiter-flexible";
import { pool } from "@workspace/db";
import bcrypt from "bcryptjs";
import { validatePassword } from "../lib/passwordPolicy";
import { CrmApprovalRequired } from "../lib/crmCeiling";
import { issueSession, revokeAccountAccess, getSessionId, SESSION_COOKIE, SESSION_TTL, type SessionUser } from "../lib/replitAuth";
import { isTrustedOrigin } from "../lib/requestOrigin";
import { getSessionCookieOptions } from "../lib/cookieOptions";

const router: IRouter = Router();

// Contract signing carries the signer's signature as a base64 PNG (drawn or
// uploaded). app.ts skips the global 1 MB JSON parser for the sign paths, so the
// sign routes must install their own parser. 3 MB comfortably covers the route's
// own 2 MB (decoded) signature validation (~2.8 M base64 chars) plus the JSON
// envelope, all enforced precisely by validateSignatureImage() in finalizeSign().
const signBodyParser = express.json({ limit: "3mb" });

const AGENT_ROLES = ["agent", "sub_agent", "agent_staff"];

const rateLimiter = new RateLimiterPostgres({
  storeClient: pool,
  storeType: "pool",
  tableName: "rate_limits",
  tableCreated: true,
  points: 5,
  duration: 900,
});

function generateVerificationCode(): string {
  return crypto.randomInt(100000, 999999).toString();
}

// Verification rows are shared with other flows. Bind the digest to both this
// purpose and this account. Superseded links require a fresh verification.
type AgencyTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Agency = typeof agentsTable.$inferSelect;
const verification = emailVerificationCodesTable;
const emailEquals = (email: string) => sql`lower(btrim(${usersTable.email})) = ${email}`;
const digest = (input: string) => crypto.createHash("sha256").update(input).digest("hex");

async function issueInvitation(email: string, req?: Request) {
  return db.transaction(async tx => {
    const [user, duplicate] = await tx.select().from(usersTable).where(emailEquals(email)).limit(2).for("update");
    if (!user || duplicate || user.deletedAt || !user.isActive || user.emailVerified || !AGENT_ROLES.includes(user.role)) return null;
    if (req) {
      if (user.id !== req.user?.id) throw new WriteAuthorityChanged();
      await lockWriteActor(tx, req, []);
    }
    const code = generateVerificationCode();
    const token = user.id + "." + crypto.randomBytes(24).toString("base64url");
    const prefix = "agency:" + user.id + ":";
    await tx.update(verification).set({ used: true }).where(and(
      eq(verification.email,email), eq(verification.used,false), sql`${verification.token} LIKE ${prefix+"%"}`));
    await tx.insert(verification).values({
      email, code: digest(prefix + code), token: prefix + digest(token), expiresAt: new Date(Date.now()+900000),
    });
    return { user, token, code };
  });
}

async function confirmInvitation(input: {token?: string; email: string; code: string}, req: Request, signIn: boolean) {
  const tokenId = input.token ? recordId(input.token.split(".")[0]) : null;
  if (input.token ? (!tokenId || !/^[1-9]\d{0,9}\.[\w-]{32}$/.test(input.token)) : !/^\d{6}$/.test(input.code)) return null;
  return db.transaction(async tx => {
    const [user, duplicate] = await tx.select().from(usersTable)
      .where(tokenId ? eq(usersTable.id,tokenId) : emailEquals(input.email)).limit(2).for("update");
    if (!user?.email || duplicate || user.deletedAt || !user.isActive || user.emailVerified || !AGENT_ROLES.includes(user.role)) return null;
    if (!signIn) {
      if (user.id !== req.user?.id) throw new WriteAuthorityChanged();
      await lockWriteActor(tx, req, []);
    }
    const prefix = "agency:" + user.id + ":";
    const email = user.email.toLowerCase().trim();
    const [consumed] = await tx.update(verification).set({used:true}).where(and(
      eq(verification.email,email), eq(verification.used,false), gt(verification.expiresAt,sql`clock_timestamp()`),
      input.token ? eq(verification.token,prefix+digest(input.token))
        : and(sql`${verification.token} LIKE ${prefix+"%"}`,eq(verification.code,digest(prefix+input.code))),
    )).returning({id:verification.id});
    if (!consumed) return null;
    await tx.update(usersTable).set({emailVerified:true}).where(eq(usersTable.id,user.id));
    await writeAuditObjectInTransaction(tx, {userId:user.id,action:"agent.email_verified",resource:"user",
      resourceId:user.id,changes:{via:input.token ? "link" : "code"},ipAddress:req.ip});
    const sessionUser: SessionUser = {
      id:user.id, replitId:user.replitId || "local-"+user.id, email:user.email,
      firstName:user.firstName, lastName:user.lastName, role:user.role, avatarUrl:user.avatarUrl,
      language:user.language, isActive:true, emailVerified:true, phone:user.phone,
    };
    const issued = signIn ? await issueSession({
      user:sessionUser, access_token:"local-"+crypto.randomBytes(16).toString("hex"),
    },user.id,tx).catch(error => {
      if (error instanceof CrmApprovalRequired) return null;
      throw error;
    }) : null;
    return {sid:issued?.sid, sessionUser:{...sessionUser,...issued?.access}, passwordSet:!!user.passwordHash};
  });
}

function signerSession(req: Request, res: Response, next: NextFunction) {
  privateSession(req,res,()=>{
    if (!req.user || !["agent","sub_agent"].includes(req.user.role) || !req.user.emailVerified ||
        (req.user.role === "sub_agent" && (req.path.includes("/session/") || req.path.endsWith("/pending")))) {
      res.status(403).json({error:"A verified agency owner is required"});return;
    }
    next();
  });
}

async function lockSigner(tx: AgencyTx, req: Request, agency: Agency, session: typeof signingSessionsTable.$inferSelect) {
  await lockWriteActor(tx, req, []);
  const [user] = await tx.select().from(usersTable).where(eq(usersTable.id,req.user!.id)).for("share");
  const [agent,duplicate] = await tx.select().from(agentsTable)
    .where(and(eq(agentsTable.userId,req.user!.id),isNull(agentsTable.deletedAt))).limit(2).for("share");
  if (!user?.emailVerified || !agent || duplicate || agent.id !== agency.id ||
      user.role !== (agent.parentAgentId === null ? "agent" : "sub_agent") || !["active","provisional"].includes(agent.status) ||
      session.agentId !== agent.id || !session.signerEmail.trim() ||
      (session.signerEmail.trim().toLowerCase() !== user.email?.trim().toLowerCase() &&
       session.signerEmail.trim().toLowerCase() !== agent.email?.trim().toLowerCase())) throw new WriteAuthorityChanged();
  if (!session.isPrimaryOnboarding) {
    if (user.role !== "agent" || session.mode !== "admin_driven" || agent.accessTier !== "full") throw new WriteAuthorityChanged();
    return;
  }
  const [latest] = await tx.select({id:signingSessionsTable.id}).from(signingSessionsTable)
    .where(and(eq(signingSessionsTable.agentId,agent.id),eq(signingSessionsTable.isPrimaryOnboarding,true)))
    .orderBy(desc(signingSessionsTable.createdAt),desc(signingSessionsTable.id)).limit(1);
  if (latest?.id !== session.id) throw new WriteAuthorityChanged();
}

async function buildOnboardingVerificationCodeEmail(firstName: string, code: string, email: string, token: string): Promise<{ subject: string; html: string; text: string }> {
  const baseUrl = getAppBaseUrl();
  const verifyUrl = `${baseUrl}/agent/onboarding?token=${encodeURIComponent(token)}`;
  return buildAgentOnboardingEmail({ firstName, email, code, verifyUrl });
}

async function loadAgentForUser(userId: number, userRole: string) {
  if (userRole === "agent_staff") {
    const [staffUser] = await db.select({ managingAgentId: usersTable.managingAgentId }).from(usersTable).where(eq(usersTable.id, userId));
    if (!staffUser?.managingAgentId) return null;
    const [a] = await db.select().from(agentsTable).where(and(eq(agentsTable.id, staffUser.managingAgentId),isNull(agentsTable.deletedAt)));
    return a || null;
  }
  if (!["agent","sub_agent"].includes(userRole)) return null;
  const [a,duplicate] = await db.select().from(agentsTable)
    .where(and(eq(agentsTable.userId,userId),isNull(agentsTable.deletedAt))).limit(2);
  if (!a || duplicate || userRole !== (a.parentAgentId === null ? "agent" : "sub_agent")) return null;
  return a;
}

async function loadOnboardingSession(agentId: number) {
  const [s] = await db.select().from(signingSessionsTable)
    .where(and(eq(signingSessionsTable.agentId, agentId), eq(signingSessionsTable.isPrimaryOnboarding, true)))
    .orderBy(desc(signingSessionsTable.createdAt), desc(signingSessionsTable.id))
    .limit(1);
  return s || null;
}

/**
 * The primary onboarding contract becomes *mandatory* (non-dismissible, portal
 * blocked) once the calendar day of its deadline arrives. Before that day the
 * agent may postpone signing ("Later") and keep using the portal, while a
 * reminder popup is shown on every login.
 */
function isOnboardingContractMandatory(session: typeof signingSessionsTable.$inferSelect | null): boolean {
  if (!session) return false;
  if (session.status === "signed" || session.status === "expired" || session.status === "revoked") return false;
  const deadline = new Date(session.expiresAt);
  if (isNaN(deadline.getTime())) return true; // unparseable deadline: force signing to be safe
  const startOfDeadlineDay = new Date(deadline);
  startOfDeadlineDay.setHours(0, 0, 0, 0);
  return Date.now() >= startOfDeadlineDay.getTime();
}

async function lazyExpire(session: typeof signingSessionsTable.$inferSelect) {
  if (!session) return session;
  const isPastDue = new Date(session.expiresAt).getTime() < Date.now();
  if (isPastDue && (session.status === "intake_pending" || session.status === "review_pending")) {
    try {
      await db.update(signingSessionsTable).set({ status: "expired" }).where(and(
        eq(signingSessionsTable.id, session.id),
        eq(signingSessionsTable.status, session.status),
        eq(signingSessionsTable.tokenHash, session.tokenHash),
        sql`${signingSessionsTable.expiresAt} <= clock_timestamp()`,
      ));
      return { ...session, status: "expired" as const };
    } catch {}
  }
  return session;
}

/**
 * GET /api/agents/me/onboarding-status
 * Returns the gate state for the current agent: emailVerified flag plus
 * a snapshot of their primary onboarding signing session (if any).
 */
router.get("/agents/me/onboarding-status", crmAction("session.self"), requireAuth, async (req: Request, res: Response): Promise<void> => {
  if (!AGENT_ROLES.includes(req.user!.role)) {
    res.json({ requiresOnboarding: false, emailVerified: true, contractStatus: "n/a" });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.id));
  let agent = await loadAgentForUser(req.user!.id, req.user!.role);
  if (!agent || req.user!.role === "agent_staff") {
    res.json({
      requiresOnboarding: !user?.emailVerified,
      emailVerified: !!user?.emailVerified,
      email: user?.email || null,
      contractStatus: "none",
    });
    return;
  }
  let session = await loadOnboardingSession(agent.id);
  if (session) session = await lazyExpire(session);
  // Enforce admin-sent contract deadlines on every panel navigation: expires
  // past-due sessions and suspends the account when a deadline is missed.
  if (agent.accessTier === "full") {
    try { await syncAdminContracts(agent); } catch (err) { console.error("[onboarding-status] admin contract sync:"); }
  }

  let [application] = await db.select().from(agentApplicationsTable)
    .where(or(
      eq(agentApplicationsTable.provisionalAgentId, agent.id),
      eq(agentApplicationsTable.approvedAgentId, agent.id),
    ))
    .orderBy(desc(agentApplicationsTable.createdAt))
    .limit(1);

  if (agent.accessTier !== "full" && application) {
    const current = await reconcileAgentApplicationRestriction(application.id, agent.id);
    if (current) {
      agent = current.agent;
      application = current.application;
      session = current.session || null;
    }
  }

  // Authoritative signed detection. An agent counts as signed whenever they
  // have ANY signing_sessions row with status='signed', resolved to the
  // globally-newest signed contract across ALL sessions — the same resolution
  // used by /api/contracts/me, /api/contracts/me/pdf and /api/agents/me. This
  // must NOT key off PDF presence (pdf_object_key/evidence_hash) or
  // agents.contract_url: the regenerate flow legitimately NULLs those cache
  // fields, and clearing them must never make a signed agent look unsigned and
  // re-trigger the onboarding gate/banner. Resolving across all sessions also
  // covers a re-sign that lands on a LATER (non-primary) session, which
  // loadOnboardingSession does not return.
  const newestSigned = await loadNewestSignedContractForAgent(agent.id);

  let contractStatus: "none" | "pending" | "signed" | "expired" | "revoked" = "none";
  if (newestSigned) {
    contractStatus = "signed";
    session = newestSigned.session;
  } else if (session) {
    if (session.status === "signed") contractStatus = "signed";
    else if (session.status === "expired") contractStatus = "expired";
    else if (session.status === "revoked") contractStatus = "revoked";
    else contractStatus = "pending";
  }
  const provisionalPortal = agent.accessTier !== "full";
  const portalAccessStatus = application?.portalAccessStatus ?? agent.accessTier ?? "full";
  const accessRestrictionReason = application?.accessRestrictionReason ?? null;
  const passwordSet = !!user?.passwordHash;
  res.json({
    requiresOnboarding: provisionalPortal || !user?.emailVerified || !passwordSet || (contractStatus !== "signed" && contractStatus !== "none"),
    emailVerified: !!user?.emailVerified,
    passwordSet,
    email: user?.email || null,
    contractStatus,
    contractMandatory: contractStatus === "pending" ? isOnboardingContractMandatory(session) : false,
    sessionId: session?.id ?? null,
    expiresAt: session?.expiresAt ?? null,
    templateId: session?.templateId ?? null,
    isPrimaryOnboarding: !!session?.isPrimaryOnboarding,
    accessTier: agent.accessTier,
    provisionalPortal,
    portalAccessStatus,
    applicationStatus: application?.status ?? null,
    applicationReferenceCode: application?.referenceCode ?? null,
    applicationDocuments: application ? {
      logo: !!application.logoFileKey,
      representativeId: !!application.representativeIdFileKey,
      businessRegistration: !!application.businessRegistrationFileKey,
    } : null,
    contractDeadlineAt: application?.contractDeadlineAt ?? session?.expiresAt ?? null,
    accessRestrictionReason,
  });
});

/**
 * POST /api/agents/me/resend-verification — generates a new 6-digit code,
 * invalidates older codes, emails the agent.
 */
router.post("/agents/me/resend-verification", crmAction("session.self"), requireAuth, async (req: Request, res: Response): Promise<void> => {
  if (!AGENT_ROLES.includes(req.user!.role)) throw new WriteAuthorityChanged();
  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`agent-resend:${ip}`);
    await rateLimiter.consume(`agent-resend:${req.user!.id}`);
  } catch {
    res.status(429).json({ error: "Too many attempts. Please wait before requesting again." });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.id));
  if (!user || !user.email) { res.status(404).json({ error: "User not found" }); return; }
  if (user.emailVerified) { res.status(400).json({ error: "Email already verified" }); return; }

  const normalizedEmail = user.email.toLowerCase().trim();
  const invitation = await issueInvitation(normalizedEmail, req);
  if (!invitation) { res.status(409).json({error:"Unable to issue a new code"}); return; }
  const {code,token} = invitation;
  try {
    const email = await buildOnboardingVerificationCodeEmail(user.firstName || "Agent", code, normalizedEmail, token);
    await sendEmail(normalizedEmail, email);
  } catch (err) {
    console.error("[agent-onboarding] resend code email failed:");
  }
  await writeAudit({
    userId: req.user!.id,
    action: "agent.email_verification_sent",
    resource: "user",
    resourceId: req.user!.id,
    changes: { resent: true },
    ipAddress: req.ip,
  });
  res.json({ success: true });
});

/**
 * POST /api/agents/me/verify-email — confirms the 6-digit code, flips
 * users.emailVerified=true, refreshes the session payload.
 */
router.post("/agents/me/verify-email", crmAction("session.self"), requireAuth, async (req: Request, res: Response): Promise<void> => {
  if (!AGENT_ROLES.includes(req.user!.role)) throw new WriteAuthorityChanged();
  const { code } = req.body || {};
  if (!code || typeof code !== "string") { res.status(400).json({ error: "Code is required" }); return; }
  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`agent-verify:${ip}`);
    await rateLimiter.consume(`agent-verify:${req.user!.id}`);
  } catch {
    res.status(429).json({ error: "Too many attempts. Please request a new code." });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.id));
  if (!user?.email) { res.status(404).json({ error: "User not found" }); return; }
  if (user.emailVerified) { res.json({ success: true, alreadyVerified: true }); return; }
  const normalizedEmail = user.email.toLowerCase().trim();
  const verified = await confirmInvitation({email:normalizedEmail,code:code.trim()},req,false);
  if (!verified) { res.status(400).json({error:"Invalid or expired verification code"});return; }
  res.json({ success: true });
});

/**
 * POST /api/agents/onboarding/verify-with-link — public, no auth required.
 * Hit when the agent clicks the verify button in their welcome email
 * (`{ token }` body) OR enters their 6-digit code manually on the public
 * onboarding page (`{ email, code }` body). Validates the credential,
 * verifies an active agency account and creates a logged-in session so the
 * agent can immediately set their password.
 *
 * Returns a uniform error on any failure to prevent account enumeration.
 */
router.post("/agents/onboarding/verify-with-link", async (req: Request, res: Response): Promise<void> => {
  const body = (req.body || {}) as { token?: string; email?: string; code?: string };
  const tokenInput = typeof body.token === "string" ? body.token.trim() : "";
  const emailInput = typeof body.email === "string" ? body.email.toLowerCase().trim() : "";
  const codeInput = typeof body.code === "string" ? body.code.trim() : "";

  if (!tokenInput && !(emailInput && codeInput)) {
    res.status(400).json({ error: "Token or email+code is required" });
    return;
  }

  // This endpoint is intentionally unauthenticated and CSRF-exempt (it is hit
  // before any session/CSRF cookie exists) yet it MINTS a logged-in session.
  // Without an origin check that combination allows login CSRF: a cross-site
  // auto-submitting form could silently bind the victim's browser to the
  // attacker's account. Require a trusted same-site Origin/Referer before
  // doing any work. The legitimate flow always runs from the app's own page,
  // so the header is present and matches.
  if (!isTrustedOrigin(req)) {
    res.status(403).json({ error: "Invalid request origin" });
    return;
  }

  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`agent-verify-link:${ip}`);
    if (!tokenInput) await rateLimiter.consume("agent-verify-code:"+digest(emailInput));
  } catch {
    res.status(429).json({ error: "Too many attempts. Please try again later." });
    return;
  }

  // Uniform error to prevent enumeration of which emails exist / are verified
  // and to avoid leaking which arm (token vs code) failed.
  const INVALID = { status: 400, body: { error: "Invalid or expired link. Request a new code on the verification page." } };

  const verified = await confirmInvitation({token:tokenInput,email:emailInput,code:codeInput},req,true);
  if (!verified) { res.status(INVALID.status).json(INVALID.body); return; }
  if (!verified.sid) {
    res.set("Cache-Control","private, no-store");
    res.status(403).json({error:"Email verified. Portal access is pending approval.",code:"PACKAGE_REQUIRED"});
    return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.cookie(SESSION_COOKIE, verified.sid, getSessionCookieOptions(req, SESSION_TTL));
  res.json({success:true,user:verified.sessionUser,passwordSet:verified.passwordSet});
});

/**
 * POST /api/agents/onboarding/resend-public — public, no auth. Lets a user
 * whose token/code expired request a fresh one without first having to log in
 * (which they cannot do because their password isn't set yet). Always returns
 * a generic success response to prevent enumeration; the email is only
 * actually sent when the address belongs to an unverified agent.
 */
router.post("/agents/onboarding/resend-public", async (req: Request, res: Response): Promise<void> => {
  const { email } = (req.body || {}) as { email?: string };
  if (!email || typeof email !== "string") {
    res.status(400).json({ error: "Email is required" });
    return;
  }
  const ip = getRateLimitIp(req);
  const normalizedEmail = email.toLowerCase().trim();
  if (normalizedEmail.length > 254) {res.json({success:true});return;}
  try {
    await rateLimiter.consume(`agent-resend-pub:${ip}`);
    await rateLimiter.consume("agent-resend-pub:"+digest(normalizedEmail));
  } catch {
    res.status(429).json({ error: "Too many attempts. Please wait a few minutes before requesting again." });
    return;
  }
  // Generic success — do not reveal whether the address exists or is verified.
  const GENERIC_OK = { success: true };
  const invitation = await issueInvitation(normalizedEmail);
  if (!invitation) { res.json(GENERIC_OK);return; }
  const {code,token,user} = invitation;
  try {
    const emailContent = await buildOnboardingVerificationCodeEmail(user.firstName || "Agent", code, normalizedEmail, token);
    await sendEmail(normalizedEmail, emailContent);
  } catch (err) {
    console.error("[agent-onboarding] public resend email failed:");
  }
  await writeAudit({
    userId: user.id, action: "agent.email_verification_sent", resource: "user", resourceId: user.id,
    changes: { resentPublic: true }, ipAddress: req.ip,
  });
  res.json(GENERIC_OK);
});

/**
 * POST /api/agents/me/set-password — authenticated agent who has not yet set
 * a password chooses one. Refuses to overwrite an existing password (use the
 * standard /auth/set-password reset flow for that).
 */
router.post("/agents/me/set-password", crmAction("session.self"), requireAuth, async (req: Request, res: Response): Promise<void> => {
  if (!AGENT_ROLES.includes(req.user!.role)) {
    res.status(403).json({ error: "Only agents may use this endpoint" });
    return;
  }
  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`agent-setpw:${ip}`);
    await rateLimiter.consume(`agent-setpw:${req.user!.id}`);
  } catch {
    res.status(429).json({ error: "Too many attempts. Please wait before trying again." });
    return;
  }
  const { password } = req.body || {};
  const pwd = validatePassword(password);
  if (!pwd.ok) { res.status(400).json({ error: pwd.message }); return; }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.id));
  if (!user) { res.status(404).json({ error: "User not found" }); return; }
  if (!user.emailVerified) { res.status(400).json({ error: "Email must be verified first" }); return; }
  if (user.passwordHash) {
    res.status(400).json({ error: "Password already set. Use the password reset flow to change it." });
    return;
  }
  const hash = await bcrypt.hash(pwd.value, 10);
  await db.transaction(async tx => {
    const [current] = await tx.select().from(usersTable).where(eq(usersTable.id, user.id)).for("update");
    if (!current || !current.emailVerified || current.email !== user.email || current.passwordHash ||
        current.deletedAt || !current.isActive) throw new WriteAuthorityChanged();
    await lockWriteActor(tx, req, []);
    await tx.update(usersTable).set({ passwordHash: hash, passwordResetToken: null, passwordResetExpires: null })
      .where(eq(usersTable.id, current.id));
    await revokeAccountAccess(tx, current.id, getSessionId(req));
    await writeAuditObjectInTransaction(tx, {
      userId: current.id, action: "auth.set_password", resource: "user", resourceId: current.id,
      changes: { via: "agent_onboarding" }, ipAddress: req.ip,
    });
  });
  res.json({ success: true });
});

/**
 * GET /api/contracts/me — primary onboarding session info plus rendered
 * preview HTML for the review step. Returns the signed PDF link if signed.
 */
router.get("/contracts/me", crmAction("session.self"), requireAuth, signerSession, async (req: Request, res: Response): Promise<void> => {
  const agent = await loadAgentForUser(req.user!.id, req.user!.role);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  let session = await loadOnboardingSession(agent.id);
  if (!session) { res.json({ data: null }); return; }
  session = await lazyExpire(session);

  // Read-time resolution: if the agent has re-signed via a resend, the newest
  // signed_contract lives on a LATER session (often isPrimaryOnboarding=false)
  // that loadOnboardingSession does not return. loadNewestSignedContractForAgent
  // returns the agent's globally-newest signed contract (ORDER BY signed_at DESC,
  // id DESC over ALL sessions, including the primary one). So when the primary
  // onboarding session is signed and the newest signed contract belongs to a
  // DIFFERENT session, that newer session is by definition the authoritative one
  // — surface it. Using session identity (rather than a timestamp `>` compare)
  // keeps this consistent with /contracts/me/pdf and /agents/me, which both stream
  // the same globally-newest record (avoids an equal-timestamp tie-break skew).
  const newest = await loadNewestSignedContractForAgent(agent.id);
  if (session.status === "signed" && newest && newest.session.id !== session.id) {
    session = newest.session;
  }

  const [template] = await db.select().from(contractTemplatesTable).where(eq(contractTemplatesTable.id, session.templateId));
  let signedContract: typeof signedContractsTable.$inferSelect | null = null;
  if (session.status === "signed") {
    const [s] = await db.select().from(signedContractsTable).where(and(eq(signedContractsTable.signingSessionId, session.id),eq(signedContractsTable.agentId,agent.id),boundSignature));
    signedContract = s || null;
  }
  let previewHtml: string | null = null;
  if (template && (session.status === "review_pending" || session.status === "intake_pending")) {
    try {
      const { renderTemplate, buildAgentContext, cleanupSignatureImages, documentShell } = await import("../lib/contractRenderer");
      const ctx = buildAgentContext(agent, (session.intakeData as any) || null, {
        signerEmail: session.signerEmail, signerName: session.signerName || undefined,
      });
      const rendered = renderTemplate(template.bodyHtml, ctx);
      // Strip empty <img src=""> placeholders left by the unfilled
      // {{signature}} / {{main_agency_signature}} variables. Without this
      // the agent dashboard preview shows broken-image icons inside the
      // signature boxes before signing. Public signing routes already do
      // this; we mirror their behavior here. Empty placeholderText keeps
      // the signature boxes visually blank in the pre-sign preview.
      // Wrap in the shared documentShell() so the preview carries the same
      // template <style> blocks + A4 page framing the final signed PDF uses,
      // rendered by the client in a sandboxed iframe (mirrors public signing).
      previewHtml = documentShell(cleanupSignatureImages(rendered, ""));
    } catch (err) {
      console.error("[contracts/me] preview render failed:");
    }
  }
  res.json({
    data: {
      sessionId: session.id,
      status: session.status,
      expiresAt: session.expiresAt,
      isPrimaryOnboarding: session.isPrimaryOnboarding,
      signerEmail: session.signerEmail,
      signerName: session.signerName,
      mode: session.mode,
      intakeData: session.intakeData || null,
      // Defaults from the agent record so the intake form opens pre-filled. The
      // client seeds each field as: saved intake answer ?? agent default.
      intakeDefaults: agentIntakeDefaults(agent),
      template: template ? {
        id: template.id,
        name: template.name,
        language: template.language,
        entityType: template.entityType,
        intakeSchema: template.intakeSchema || null,
      } : null,
      previewHtml,
      // Agent-scoped download endpoint — the admin /api/contracts/signed/:id/pdf
      // requires contracts.view (manager+ only), which agents lack.
      signedPdfUrl: signedContract ? `/api/contracts/me/pdf` : null,
      signedAt: signedContract?.signedAt ?? null,
    },
  });
});

/**
 * POST /api/contracts/me/intake — the authenticated agent submits their
 * pre-contract "Agency Information" answers for their primary onboarding
 * session and advances it from intake_pending → review_pending. The email is
 * always forced to the agent's own account address (any client-supplied email
 * is ignored), and there is NO separate email verification step. Operates only
 * on the agent's own session.
 */
router.post("/contracts/me/intake", crmAction("session.self"), requireAuth, signerSession, async (req: Request, res: Response): Promise<void> => {
  const agent = await loadAgentForUser(req.user!.id, req.user!.role);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  let session = await loadOnboardingSession(agent.id);
  if (!session) { res.status(404).json({ error: "No onboarding session found" }); return; }
  session = await lazyExpire(session);
  if (session.status === "signed" || session.status === "revoked") {
    res.status(409).json({ error: "Session already finalized" }); return;
  }
  if (session.status === "expired") {
    res.status(410).json({ error: "This contract link has expired", code: "expired" }); return;
  }

  const intakeRaw = req.body?.intake;
  if (!intakeRaw || typeof intakeRaw !== "object" || Array.isArray(intakeRaw)) {
    res.status(400).json({ error: "intake object is required" }); return;
  }
  // Cap field count and value length to prevent abuse (mirrors public intake).
  const cleaned: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(intakeRaw)) {
    if (count >= 50) break;
    const key = String(k).slice(0, 80);
    const val = v == null ? "" : String(v).slice(0, 2000);
    cleaned[key] = val;
    count++;
  }
  // Force the contact email to the agent's own account address — agents never
  // verify or edit it in this flow.
  const ownEmail = (session.signerEmail || agent.email || "").toLowerCase().trim();
  if (ownEmail) {
    for (const k of Object.keys(cleaned)) {
      if (/email/i.test(k)) cleaned[k] = ownEmail;
    }
  }

  await db.transaction(async tx => {
    await lockSigner(tx, req, agent, session);
    const [fresh] = await tx.select().from(signingSessionsTable)
      .where(eq(signingSessionsTable.id,session.id)).for("update");
    if (!fresh || !fresh.isPrimaryOnboarding || fresh.revokedAt || fresh.expiresAt.getTime() <= Date.now() ||
        !["intake_pending","review_pending"].includes(fresh.status) || fresh.tokenHash !== session.tokenHash ||
        signingSnapshotIdentity(fresh) !== signingSnapshotIdentity(session)) throw new WriteAuthorityChanged();
    await tx.update(signingSessionsTable).set({
    intakeData: cleaned,
    status: "review_pending",
    signerName: cleaned.signerName || cleaned.fullName || cleaned.contactName || session.signerName,
  }).where(eq(signingSessionsTable.id, session.id));
    await writeAuditObjectInTransaction(tx, {
    userId: req.user!.id,
    action: "agent.contract_intake_submitted",
    resource: "signing_session",
    resourceId: session.id,
    changes: { agentId: agent.id, fields: Object.keys(cleaned) },
    ipAddress: req.ip,
  });

  });


  res.json({ data: { success: true } });
});

/**
 * GET /api/contracts/me/pdf — stream the signed PDF for the authenticated
 * agent's own signed contract. Authorisation is by ownership: the contract's
 * agentId must match the agent record bound to the current user. This is
 * the agent-side counterpart of the admin-only /api/contracts/signed/:id/pdf.
 */
router.get("/contracts/me/pdf", crmAction("session.self"), requireAuth, signerSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const agent = await loadAgentForUser(req.user!.id, req.user!.role);
    if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
    // Stream the agent's NEWEST signed contract (across all sessions), not just
    // the primary onboarding session's — a resend re-sign produces a newer
    // signed_contract on a later session, and that is the authoritative one.
    const newest = await loadNewestSignedContractForAgent(agent.id);
    if (!newest) {
      res.status(404).json({ error: "Signed contract not available" });
      return;
    }
    const signed = newest.signed;
    if (signed.agentId !== agent.id) { res.status(403).json({ error: "Forbidden" }); return; }
    const pdfKey = signed.pdfObjectKey;
    if (!pdfKey) {
      // PDF not yet rendered. The signed-contract delivery worker generates it
      // off the request path (no Chromium here — synchronous render was the
      // autoscale OOM root cause). Tell the client to retry shortly.
      res.setHeader("Retry-After", "30");
      res.status(202).json({ status: "pending", message: "PDF is being generated. Please try again in a moment.", retryAfter: 30 });
      return;
    }
    const { ObjectStorageService } = await import("../lib/objectStorage");
    const svc = new ObjectStorageService();
    const path = signedPdfPath(pdfKey, signed.signingSessionId);
    if (!path) { res.status(404).json({error:"Signed contract not available"});return; }
    const file = await svc.getObjectEntityFile(path);
    // Same contractNumber() source as the document body's {{contract_number}}
    // (e.g. FAS-2026-00025_signed.pdf), shared with the admin + public download
    // paths. Fallback order (signedAt -> createdAt) is identical everywhere so
    // the filename's year can never drift between routes for the same contract.
    const filename = signedContractFilename(
      signed.signingSessionId,
      signed.signedAt ? new Date(signed.signedAt) : (signed.createdAt ? new Date(signed.createdAt) : undefined),
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    await svc.streamObjectToResponse(req, res, file, {
      contentType: "application/pdf",
      cacheControl: "private, no-store",
    });
  } catch (err) {
    console.error("[contracts/me/pdf]:");
    if (!res.headersSent) res.status(500).json({ error: "Failed to download signed contract" });
  }
});

/**
 * POST /api/contracts/me/sign — agent draws their signature in the dashboard
 * and finalizes the primary onboarding session (no token).
 */
router.post("/contracts/me/sign", crmAction("session.self"), signBodyParser, requireAuth, signerSession, async (req: Request, res: Response): Promise<void> => {
  const signStart = Date.now();
  console.log(`[contracts/sign] start user=${req.user!.id} rss=${Math.round(process.memoryUsage().rss / (1024 * 1024))}MB`);
  const agent = await loadAgentForUser(req.user!.id, req.user!.role);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  const session = await loadOnboardingSession(agent.id);
  if (!session) { res.status(404).json({ error: "No onboarding session found" }); return; }
  // The agency-information intake must be completed first: a session that still
  // carries intake_pending may not be signed (otherwise a direct API call could
  // skip the "Your Details" step the template requires).
  if (session.status === "intake_pending") {
    res.status(409).json({ error: "Please complete the agency information step before signing", code: "intake_required" }); return;
  }

  const { signatureImagePngBase64, signerName } = req.body || {};
  if (!signatureImagePngBase64 || typeof signatureImagePngBase64 !== "string") {
    res.status(400).json({ error: "signatureImagePngBase64 is required" }); return;
  }
  if (signatureImagePngBase64.length > 2_800_000) {
    res.status(413).json({ error: "Signature image too large" }); return;
  }
  const signerIp = getClientIp(req);
  const ua = (req.headers["user-agent"] as string) || null;

  let result;
  try {
    result = await finalizeSign({
      sessionId: session.id,
      agentSession: session,
      authorizeAgent: tx => lockSigner(tx, req, agent, session),
      signatureImagePngBase64,
      signerName: signerName ? String(signerName) : (session.signerName || null),
      signerIp,
      signerUserAgent: ua,
      triggerUserId: req.user!.id,
    });
  } catch (err) {
    // Without this, an unexpected throw in finalizeSign would become an
    // unhandled rejection: the request hangs and the edge proxy eventually
    // returns its own opaque "403 Forbidden" HTML page instead of a usable
    // error. Convert it into a clean JSON 500 so the agent sees a real message.
    const errMs = Date.now() - signStart;
    const errRss = Math.round(process.memoryUsage().rss / (1024 * 1024));
    console.error(`[contracts/sign] error user=${req.user!.id} ms=${errMs} rss=${errRss}MB`);
    res.status(500).json({ error: "Sözleşme imzalanamadı. Lütfen tekrar deneyin." });
    return;
  }
  if (!result.ok) {
    const rejMs = Date.now() - signStart;
    const rejRss = Math.round(process.memoryUsage().rss / (1024 * 1024));
    console.log(`[contracts/sign] rejected user=${req.user!.id} status=${result.status} ms=${rejMs} rss=${rejRss}MB`);
    res.status(result.status).json({ error: result.error }); return;
  }
  const doneMs = Date.now() - signStart;
  const doneRss = Math.round(process.memoryUsage().rss / (1024 * 1024));
  console.log(`[contracts/sign] done user=${req.user!.id} signedContractId=${result.signedContractId} ms=${doneMs} rss=${doneRss}MB`);
  res.json({ data: { signedContractId: result.signedContractId } });
});

const ADMIN_PENDING_STATUSES = ["review_pending", "intake_pending"];

/**
 * Enforce admin-sent (non-onboarding) contract deadlines for an agent. Expires
 * any past-due unsigned session and, when a deadline was missed, suspends the
 * agent's user account (isActive=false) — requireAuth then blocks them until an
 * administrator reactivates the account. Returns the sessions still pending
 * (unsigned and not yet expired). Error-safe so it never breaks its callers.
 */
async function syncAdminContracts(agent: typeof agentsTable.$inferSelect) {
  if (agent.accessTier !== "full") return [];
  // agent_staff and sub_agent users should never receive admin-driven contracts
  if (agent.userId) {
    const [linkedUser] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, agent.userId));
    if (linkedUser && (linkedUser.role === "agent_staff" || linkedUser.role === "sub_agent")) {
      return [];
    }
  }
  const rows = await db.select().from(signingSessionsTable).where(and(
    eq(signingSessionsTable.agentId, agent.id),
    eq(signingSessionsTable.isPrimaryOnboarding, false),
    eq(signingSessionsTable.mode, "admin_driven"),
  ));
  const now = Date.now();
  const pending: typeof rows = [];
  for (const s of rows) {
    if (!ADMIN_PENDING_STATUSES.includes(s.status)) continue;
    if (new Date(s.expiresAt).getTime() < now) {
      // Conditionally expire only if still in the same pending status; if the
      // session was signed concurrently the predicate won't match and no row is
      // returned, so we must NOT count it as a missed deadline (avoids
      // suspending an account whose contract was actually signed in time).
      if (!agent.userId) continue;
      await db.transaction(async tx => {
        const [user] = await tx.select().from(usersTable).where(eq(usersTable.id,agent.userId!)).for("update");
        if (!user || user.role !== "agent" || user.deletedAt) return;
        const [owned] = await tx.select().from(agentsTable).where(and(eq(agentsTable.id,agent.id),
          eq(agentsTable.userId,user.id),isNull(agentsTable.deletedAt),eq(agentsTable.accessTier,"full"))).for("share");
        if (!owned) return;
        const [expired] = await tx.update(signingSessionsTable).set({status:"expired"}).where(and(
          eq(signingSessionsTable.id,s.id),eq(signingSessionsTable.agentId,agent.id),eq(signingSessionsTable.status,s.status),
          eq(signingSessionsTable.tokenHash,s.tokenHash),eq(signingSessionsTable.mode,"admin_driven"),
          eq(signingSessionsTable.isPrimaryOnboarding,false),isNull(signingSessionsTable.revokedAt),
          sql`${signingSessionsTable.expiresAt} < clock_timestamp()`,
        )).returning({id:signingSessionsTable.id});
        if (!expired) return;
        await tx.update(usersTable).set({isActive:false,activationPending:false}).where(eq(usersTable.id,user.id));
        await revokeAccountAccess(tx,user.id);
        await writeAuditObjectInTransaction(tx,{userId:null,action:"agent.contract_deadline_missed",resource:"user",
          resourceId:user.id,changes:{sessionId:s.id,agentId:agent.id}});
      });
    } else {
      pending.push(s);
    }
  }
  return pending;
}

/**
 * GET /api/contracts/me/pending — admin-sent (non-onboarding) contracts the
 * authenticated agent still needs to sign, each with its signing deadline.
 * Enforces the deadline (suspends the account on miss) as a side effect.
 */
router.get("/contracts/me/pending", crmAction("session.self"), requireAuth, signerSession, async (req: Request, res: Response): Promise<void> => {
  const agent = await loadAgentForUser(req.user!.id, req.user!.role);
  if (!agent) { res.json({ data: [] }); return; }
  const pending = await syncAdminContracts(agent);
  const data: Array<{ sessionId: number; status: string; expiresAt: Date; templateName: string | null }> = [];
  for (const s of pending) {
    const [tpl] = await db.select({ name: contractTemplatesTable.name })
      .from(contractTemplatesTable).where(eq(contractTemplatesTable.id, s.templateId));
    data.push({ sessionId: s.id, status: s.status, expiresAt: s.expiresAt, templateName: tpl?.name ?? null });
  }
  res.json({ data });
});

/**
 * GET /api/contracts/me/session/:id — agent-scoped detail (with rendered
 * preview HTML) for one of the agent's own non-onboarding signing sessions.
 */
router.get("/contracts/me/session/:id", crmAction("session.self"), requireAuth, signerSession, async (req: Request, res: Response): Promise<void> => {
  const agent = await loadAgentForUser(req.user!.id, req.user!.role);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  const sid = recordId(req.params.id);
  if (!sid) { res.status(400).json({ error: "Invalid session id" }); return; }
  let [session] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.id, sid));
  if (!session || session.agentId !== agent.id || session.isPrimaryOnboarding) {
    res.status(404).json({ error: "Contract not found" }); return;
  }
  session = await lazyExpire(session);
  const [template] = await db.select().from(contractTemplatesTable).where(eq(contractTemplatesTable.id, session.templateId));
  let previewHtml: string | null = null;
  if (template && (session.status === "review_pending" || session.status === "intake_pending")) {
    try {
      const { renderTemplate, buildAgentContext, cleanupSignatureImages, documentShell } = await import("../lib/contractRenderer");
      const ctx = buildAgentContext(agent, (session.intakeData as any) || null, {
        signerEmail: session.signerEmail, signerName: session.signerName || undefined,
      });
      previewHtml = documentShell(cleanupSignatureImages(renderTemplate(template.bodyHtml, ctx), ""));
    } catch (err) {
      console.error("[contracts/me/session] preview render failed:");
    }
  }
  res.json({
    data: {
      sessionId: session.id,
      status: session.status,
      expiresAt: session.expiresAt,
      isPrimaryOnboarding: session.isPrimaryOnboarding,
      signerEmail: session.signerEmail,
      signerName: session.signerName,
      template: template ? { id: template.id, name: template.name, language: template.language, entityType: template.entityType } : null,
      previewHtml,
    },
  });
});

/**
 * POST /api/contracts/me/session/:id/sign — agent draws their signature in the
 * dashboard and finalizes one of their own non-onboarding signing sessions.
 */
router.post("/contracts/me/session/:id/sign", crmAction("session.self"), signBodyParser, requireAuth, signerSession, async (req: Request, res: Response): Promise<void> => {
  const agent = await loadAgentForUser(req.user!.id, req.user!.role);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  const sid = recordId(req.params.id);
  if (!sid) { res.status(400).json({ error: "Invalid session id" }); return; }
  const [session] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.id, sid));
  if (!session || session.agentId !== agent.id || session.isPrimaryOnboarding) {
    res.status(404).json({ error: "Contract not found" }); return;
  }
  const { signatureImagePngBase64, signerName } = req.body || {};
  if (!signatureImagePngBase64 || typeof signatureImagePngBase64 !== "string") {
    res.status(400).json({ error: "signatureImagePngBase64 is required" }); return;
  }
  if (signatureImagePngBase64.length > 2_800_000) {
    res.status(413).json({ error: "Signature image too large" }); return;
  }
  const signerIp = getClientIp(req);
  const ua = (req.headers["user-agent"] as string) || null;
  let result;
  try {
    result = await finalizeSign({
      sessionId: session.id,
      agentSession: session,
      authorizeAgent: tx => lockSigner(tx, req, agent, session),
      signatureImagePngBase64,
      signerName: signerName ? String(signerName) : (session.signerName || null),
      signerIp,
      signerUserAgent: ua,
      triggerUserId: req.user!.id,
    });
  } catch (err) {
    // Without this, an unexpected throw in finalizeSign would become an
    // unhandled rejection: the request hangs and the edge proxy eventually
    // returns its own opaque "403 Forbidden" HTML page instead of a usable
    // error. Convert it into a clean JSON 500 so the agent sees a real message.
    console.error("[contracts/sign] finalizeSign threw:");
    res.status(500).json({ error: "Sözleşme imzalanamadı. Lütfen tekrar deneyin." });
    return;
  }
  if (!result.ok) { res.status(result.status).json({ error: result.error }); return; }
  res.json({ data: { signedContractId: result.signedContractId } });
});

/**
 * POST /api/contracts/agent/:agentId/resend-onboarding — admin reissues a
 * primary onboarding session for an agent whose previous session expired or
 * was revoked. Reuses the originally assigned template if any.
 */
router.post("/contracts/agent/:agentId/resend-onboarding", requireAuth, requireRole(...MANAGER_ROLES), contractStaff, requirePermission("contracts.manage"), async (req: Request, res: Response): Promise<void> => {
  const agentId = recordId(req.params.agentId);
  if (!agentId) { res.status(400).json({ error: "Invalid agent id" }); return; }
  if (req.user!.role !== "super_admin" && !await (await contractScope(req.user!)).accepts({subjectType:"agent",subjectId:agentId})) throw new WriteAuthorityChanged();
  const [agent] = await db.select().from(agentsTable).where(and(eq(agentsTable.id, agentId),isNull(agentsTable.deletedAt)));
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  if (!agent.email) { res.status(400).json({ error: "Agent has no email on file" }); return; }

  // Pick template: explicit body, then agent's assignment, then strict (lang, entityType).
  let templateId = recordId(req.body?.templateId);
  if (req.body?.templateId != null && !templateId) { res.status(400).json({error:"Invalid template id"});return; }
  if (!templateId && agent.assignedContractTemplateId) templateId = agent.assignedContractTemplateId;
  let template: typeof contractTemplatesTable.$inferSelect | undefined;
  if (templateId) {
    [template] = await db.select().from(contractTemplatesTable).where(and(
      eq(contractTemplatesTable.id, templateId),
      eq(contractTemplatesTable.isActive, true),
      eq(contractTemplatesTable.publicationStatus, "published"),
      isNull(contractTemplatesTable.deletedAt),
    ));
    // An explicitly selected/assigned template must not silently turn into a
    // different agreement when the selected version is no longer available.
    if (!template) { res.status(404).json({ error: "Selected contract template is unavailable or unpublished" }); return; }
  }
  if (!template) {
    const lang = agent.preferredContractLanguage || "en";
    const entityType = agent.entityType === "individual" ? "individual" : "company";
    [template] = await db.select().from(contractTemplatesTable)
      .where(and(
        eq(contractTemplatesTable.language, lang),
        eq(contractTemplatesTable.entityType, entityType),
        eq(contractTemplatesTable.isActive, true),
        eq(contractTemplatesTable.publicationStatus, "published"),
        isNull(contractTemplatesTable.deletedAt),
      ))
      .orderBy(desc(contractTemplatesTable.version)).limit(1);
  }
  if (!template) { res.status(404).json({ error: "No matching contract template found" }); return; }

  const templateBrandingSnapshot = await resolveContractTemplateBranding(template, { captureLogo: true });
  if (!hasContractCompanySignature(templateBrandingSnapshot)) {
    res.status(409).json({
      error: "Selected contract template has no official company signature. Configure one in Contract Brand Profiles before resending.",
    });
    return;
  }

  const [settings] = await db.select({ days: settingsTable.defaultSigningDeadlineDays }).from(settingsTable);
  const days = Math.max(1, Math.min(365, settings?.days || 14));
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  const { rawToken, tokenHash } = createSigningToken();
  const signerName = `${agent.firstName || ""} ${agent.lastName || ""}`.trim() || agent.businessName || null;
  const recipient = agent.email;
  const session = await db.transaction(async tx => {
    const grants = await lockWriteActor(tx,req,["contracts.manage"]);
    const scope = await contractScope(req.user!,{tx,grants});
    const [fresh] = await tx.select().from(agentsTable).where(eq(agentsTable.id,agentId)).for("update");
    if (!fresh || fresh.deletedAt || fresh.email !== recipient || fresh.userId !== agent.userId ||
        fresh.assignedContractTemplateId !== agent.assignedContractTemplateId ||
        !await scope.accepts({subjectType:"agent",subjectId:agentId})) throw new WriteAuthorityChanged();
    const [active] = await tx.select().from(contractTemplatesTable).where(and(
      eq(contractTemplatesTable.id,template.id),eq(contractTemplatesTable.version,template.version),
      eq(contractTemplatesTable.publicationStatus,"published"),eq(contractTemplatesTable.isActive,true),
      isNull(contractTemplatesTable.deletedAt))).for("share");
    if (!active || active.bodyHtml !== template.bodyHtml || active.brandProfileId !== template.brandProfileId ||
        active.updatedAt.getTime() !== template.updatedAt.getTime()) throw new WriteAuthorityChanged();
    await tx.update(signingSessionsTable).set({ status:"revoked", revokedAt:new Date() })
      .where(and(eq(signingSessionsTable.agentId,agentId),eq(signingSessionsTable.isPrimaryOnboarding,true),
        or(eq(signingSessionsTable.status,"review_pending"),eq(signingSessionsTable.status,"intake_pending"))));
    const [issued] = await tx.insert(signingSessionsTable).values({
    templateId: template.id,
    templateVersionSnapshot: template.version,
    templateNameSnapshot: template.name,
    templateLanguageSnapshot: template.language,
    templateEntityTypeSnapshot: template.entityType,
    templateBodyHtmlSnapshot: template.bodyHtml,
    templateIntakeSchemaSnapshot: template.intakeSchema,
    templateSigningPageConfigSnapshot: templateBrandingSnapshot,
    agentId: agent.id,
    tokenHash,
    mode: "admin_driven",
    status: Array.isArray(template.intakeSchema) && template.intakeSchema.length ? "intake_pending" : "review_pending",
    intakeData: null,
    signerEmail: recipient,
    signerName,
    expiresAt,
    isPrimaryOnboarding: true,
    createdByUserId: req.user!.id,
  }).returning();

  // Persist the assigned template id on the agent for future re-issues.
  if (agent.assignedContractTemplateId !== template.id) {
    await tx.update(agentsTable).set({ assignedContractTemplateId: template.id }).where(eq(agentsTable.id, agent.id));
  }
    await writeAuditObjectInTransaction(tx,{userId:req.user!.id,action:"agent.onboarding_issued",
      resource:"signing_session",resourceId:issued.id,changes:{agentId,templateId:template.id},ipAddress:req.ip});
    return issued;
  });

  const baseUrl = getAppBaseUrl();
  let emailSent = false;
  try {
    const email = await buildContractSignRequestEmail({
      signerName,
      agentName: agent.businessName || null,
      templateName: template.name,
      signUrl: `${baseUrl}/agent`,
      expiresAt,
      selfFill: false,
    });
    if (process.env.EMAIL_DELIVERY_DISABLED !== "true") emailSent = await sendEmail(recipient, email);
  } catch (err) {
    console.error("[agent-onboarding] resend email failed:");
  }
  await writeAudit({
    userId: req.user!.id,
    action: "agent.contract_resent_after_expiry",
    resource: "signing_session",
    resourceId: session.id,
    changes: { agentId: agent.id, templateId: template.id, expiresAt: expiresAt.toISOString(), emailSent },
    ipAddress: req.ip,
  });
  res.setHeader("Cache-Control", "private, no-store");
  res.status(201).json({ data: { sessionId: session.id, expiresAt, emailSent, signUrlIfNeeded: `${baseUrl}/sign/${rawToken}` } });
});

router.use(handleWriteAuthorityError);
export default router;

// ————————————————————————————————————————————————————————————————————————————
// Helpers exported for the gate middleware in routes/index.ts and the agents
// POST handler that creates the initial verification code + signing session.
// ————————————————————————————————————————————————————————————————————————————

export const ONBOARDING_HELPERS = {
  generateVerificationCode,
  buildOnboardingVerificationCodeEmail,
  loadAgentForUser,
  loadOnboardingSession,
  lazyExpire,
  isOnboardingContractMandatory,
};
