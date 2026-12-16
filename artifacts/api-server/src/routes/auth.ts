import { json } from "express";
import { registrationSchoolField, schoolFields } from "@workspace/api-zod/student-registration";
import { encryptString, decryptString, isEncrypted, isEncryptionKeyConfigured } from "../lib/encryption";
import { isAbsoluteSessionExpired } from "../lib/sessionLifetime";
import { createApplicationForStudent } from "./public-apply";
import { findMissingMandatoryTypes } from "@workspace/doc-equivalence";
import { getEffectiveDocRequirements, mandatoryDocTypes } from "../lib/effectiveDocRequirements";
import { prepareApplicationDocuments } from "../lib/prepareApplicationDocuments";
import { EMBED_DOCUMENT_MANIFEST_LIMIT, normalizeEmbedDocumentManifest } from "../lib/embedDocumentManifest";
import { registrationScoreSnapshot } from "../lib/studentRegistrationMatching";
import { respondApplicationEligibilityProblem, ApplicationEligibilityError } from "../lib/applicationEligibilityErrors";
import { buildDocNameFromParts } from "../lib/docNaming";
import { requestStudentEducationReview } from "../lib/documentProfileReview";
import { recomputeStudentPhoto } from "../lib/studentPhoto";
import { validatePassportNumber } from "@workspace/portal-adapters/identity-validation";
import { passportRenewalReason } from "../lib/passportRenewal";
import { registrationLeadId, registrationAccess, registrationBranchAllowed, CrmApprovalRequired, type LoginAccess } from "../lib/crmCeiling";
import { intakeBranch, requireActiveBranch } from "../lib/branchAssignment";
import { publicRegistrationConditions } from "../lib/publicCatalogQueryPolicy";
import { getCurrentSeason } from "../lib/season";
import { admissionRuleSelection } from "../lib/applicationEligibilityRepository";
import { effectiveAdmissionRequirements } from "../lib/applicationEligibilityContext";
import { rejectInvalidExamScores, loadExams, loadGradingSystems } from "../lib/examCatalog";
import { Router, type IRouter, type Request, type Response } from "express";
import { getRateLimitIp } from "../lib/clientIp";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { z } from "zod";
import { toLatinUpper, normalizePhoneField } from "../lib/textNormalize";
import { db, documentsTable, usersTable, emailVerificationCodesTable, studentsTable, leadsTable, studentRegistrationProfilesTable, countriesTable, programsTable, universitiesTable, auditLogsTable, sessionsTable } from "@workspace/db";
import { agencyMemberSwitches, getEffectivePermissionSet } from "../lib/permissions";
import { eq, and, desc, gt, sql, isNotNull, isNull, or } from "drizzle-orm";
import { sendEmail } from "../lib/email";
import { emailDeliveryAllowed } from "../lib/emailDeliveryPolicy";
import { directOrigin } from "../lib/originHelper";
import { applyLeadAssignmentRules } from "../lib/leadAssignment";
import { toE164 } from "../lib/inbox/phone";
import {
  clearSession, revokeAccountAccess, revokeAccountGrants,
  getSession,
  getSessionId,
  issueSession,
  SESSION_COOKIE,
  SESSION_TTL,
  type SessionData,
  type SessionUser,
} from "../lib/replitAuth";
import { getSessionCookieOptions } from "../lib/cookieOptions";
import { beginAdminMfa, verifyAdminMfa } from "../lib/adminMfa";
import {
  ADMIN_MFA_CHALLENGE_COOKIE, ADMIN_MFA_CHALLENGE_MS, ADMIN_MFA_ORIGIN, adminMfaRequired,
} from "../lib/adminMfaPolicy";
import { PasswordSchema } from "../lib/passwordPolicy";
import { logAudit } from "../lib/auth";
import { validate, getValidated } from "../middlewares/validate";
import { consumeEmailVerificationToken, findEmailVerificationRecipient, issueEmailVerificationToken } from "../lib/emailVerificationToken";
import { evaluateProgramEligibility } from "../lib/programEligibility";
import { registrationIdentitySchema } from "../lib/registrationIdentitySchema";
import {
  LOGIN_RATE_LIMIT_POINTS,
  LOGIN_RATE_LIMIT_WINDOW_SECONDS,
} from "../lib/loginRateLimitPolicy";

const loginBodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});
const mfaVerifySchema = z.object({
  method: z.enum(["totp", "recovery"]),
  code: z.string().trim().min(1).max(32),
}).strict();

const countryCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);
const registrationProfileSchema = z.object({
  nationalityCode: countryCodeSchema.optional(),
  educationCountryCode: countryCodeSchema.optional(),
  completedEducationLevel: z.string().trim().min(1).max(80).optional(),
  targetEducationLevel: z.string().trim().min(1).max(80).optional(),
  gradeValue: z.number().finite().min(0).max(1000).optional(),
  gradeScale: z.string().trim().min(1).max(40).optional(),
  languageTest: z.string().trim().min(1).max(40).optional(),
  languageOverall: z.number().finite().min(0).max(1000).optional(),
  languageSubscores: z.record(z.string(), z.number().finite().min(0).max(1000)).default({}),
  languageTestDate: z.string().datetime().optional(),
  preferredCountryCodes: z.array(countryCodeSchema).max(20).default([]),
  preferredFields: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  budgetAmount: z.number().finite().nonnegative().max(10_000_000).optional(),
  budgetCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  fundingSource: z.string().trim().min(1).max(80).optional(),
  selectedProgramId: z.number().int().positive().max(2147483647).optional(),
}).strict();

async function selectedProgramMatchesDeclaration(profile: z.infer<typeof registrationProfileSchema>): Promise<boolean> {
  if (!profile.selectedProgramId) return true;
  if (!profile.nationalityCode) return false;
  const [nationality] = await db.select({id:countriesTable.id}).from(countriesTable).where(eq(countriesTable.code,profile.nationalityCode)).limit(1);
  if (!nationality) return false;
  const [program] = await db.select({
    id: programsTable.id,
    degree: programsTable.degree,
    ...admissionRuleSelection,
    countryCode: countriesTable.code,
    field: programsTable.field,
    fee: sql<number | null>`coalesce(${programsTable.discountedFee}, ${programsTable.tuitionFee})`,
    currency: programsTable.currency,
  }).from(programsTable)
    .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
    .leftJoin(countriesTable, sql`lower(trim(${countriesTable.name})) = lower(trim(${universitiesTable.country}))`)
    .where(and(
      eq(programsTable.id, profile.selectedProgramId),
      ...await publicRegistrationConditions(),
    )).limit(1);
  if (!program) return false;
  const assessment=evaluateProgramEligibility(profile,{...program,...effectiveAdmissionRequirements(program.programAdmission,program.institutionAdmission)},{grades:await loadGradingSystems(),exams:await loadExams(),currencies:[]});
  // Selected-program declaration is not an application or admission decision.
  // Academic mismatch remains declared for review; only a known nationality
  // rejection (or missing nationality) prevents selecting that institution.
  return assessment.decision!=="nationality_blocked"&&assessment.decision!=="nationality_required";
}

import { RateLimiterPostgres } from "rate-limiter-flexible";
import { pool } from "@workspace/db";

const router: IRouter = Router();

const rateLimiter = new RateLimiterPostgres({
  storeClient: pool,
  storeType: "pool",
  tableName: "rate_limits",
  tableCreated: true,
  points: 5,
  duration: 900,
});

// Login brute-force protection is enforced independently per IP and per email.
// Successful logins reset both counters so a legitimate user is never locked
// out by their own past failures. The bounded environment override allows an
// operator to tune the threshold without disabling brute-force protection.
const loginRateLimiter = new RateLimiterPostgres({
  storeClient: pool,
  storeType: "pool",
  tableName: "rate_limits",
  tableCreated: true,
  keyPrefix: "login",
  points: LOGIN_RATE_LIMIT_POINTS,
  duration: LOGIN_RATE_LIMIT_WINDOW_SECONDS,
});

async function isLoginRateLimited(ipKey: string, emailKey: string): Promise<boolean> {
  const [ipState, emailState] = await Promise.all([
    loginRateLimiter.get(ipKey),
    loginRateLimiter.get(emailKey),
  ]);
  return [ipState, emailState].some(
    (state) => state !== null && state.consumedPoints >= LOGIN_RATE_LIMIT_POINTS,
  );
}

async function recordFailedLogin(ipKey: string, emailKey: string): Promise<void> {
  // The limiter rejects the promise when the newly recorded failure crosses
  // the threshold. The current request still receives its normal generic
  // authentication failure; the next request is rejected before password
  // verification. allSettled also ensures one bucket is not skipped if the
  // other reaches its limit first.
  await Promise.allSettled([
    loginRateLimiter.consume(ipKey),
    loginRateLimiter.consume(emailKey),
  ]);
}

function setSessionCookie(req: Request, res: Response, sid: string) {
  res.cookie(SESSION_COOKIE, sid, getSessionCookieOptions(req, SESSION_TTL));
}

function buildSessionUser(user: Record<string, unknown>): SessionUser {
  const result: SessionUser = {
    id: user.id as number,
    replitId: (user.replitId as string) || `local-${user.id}`,
    email: user.email as string | null,
    firstName: user.firstName as string | null,
    lastName: user.lastName as string | null,
    role: user.role as string,
    avatarUrl: user.avatarUrl as string | null,
    language: user.language as string,
    isActive: user.isActive as boolean,
    emailVerified: user.emailVerified as boolean,
    phone: user.phone as string | null,
  };
  // Emit effective permissions for ALL roles (staff, consultant, agent_staff, ...) so the
  // frontend sidebar can gate menus. authMiddleware populates user.agentStaffPermissions
  // from the role's effective permission set. Admins rely on isAdmin instead.
  result.agentStaffPermissions = user.role === "agent_staff"
    ? Array.from(agencyMemberSwitches(user.agentStaffPermissions, user.permissionOverrides))
    : Array.isArray(user.agentStaffPermissions) ? (user.agentStaffPermissions as string[]) : [];
  return result;
}

function generateVerificationCode(): string {
  return crypto.randomInt(100000, 999999).toString();
}

function buildVerificationCodeEmail(firstName: string, code: string): { subject: string; html: string; text: string } {
  const subject = "Your Verification Code — Find And Study OS";
  const display = firstName.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:560px;margin:40px auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.1);">
    <div style="background:linear-gradient(135deg,#6366f1,#8b5cf6);padding:32px;text-align:center;">
      <h1 style="margin:0;color:#fff;font-size:24px;">Find And Study OS</h1>
      <p style="margin:8px 0 0;color:rgba(255,255,255,.8);font-size:14px;">Email Verification</p>
    </div>
    <div style="padding:32px;">
      <h2 style="margin:0 0 16px;color:#111827;font-size:20px;">Verify Your Email</h2>
      <p style="margin:0 0 24px;color:#374151;font-size:15px;line-height:1.6;">
        Hi ${display}, use the code below to verify your email address. This code expires in 15 minutes.
      </p>
      <div style="text-align:center;margin:0 0 24px;">
        <div style="display:inline-block;background:#f0f0ff;border:2px solid #6366f1;border-radius:12px;padding:16px 32px;letter-spacing:8px;font-size:32px;font-weight:700;color:#6366f1;">${code}</div>
      </div>
      <p style="margin:0 0 8px;color:#6b7280;font-size:13px;text-align:center;">
        If you did not create an account, you can safely ignore this email.
      </p>
    </div>
  </div>
</body>
</html>`;
  const text = `Hi ${firstName},\n\nYour verification code is: ${code}\n\nThis code expires in 15 minutes.\nIf you did not create an account, you can safely ignore this email.`;
  return { subject, html, text };
}

router.get("/auth/me", async (req: Request, res: Response) => {
  res.set("Cache-Control","private, no-store");
  if (!req.user) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }
  // authMiddleware has already refreshed the user row and effective permission
  // context for this request. Rebuilding the public shape from that value avoids
  // a second users-table lookup on every /auth/me poll.
  const userData = buildSessionUser(req.user as unknown as Record<string, unknown>);

  const sid = req.cookies?.sid;
  let isImpersonating = false;
  let originalUserId: number | null = null;
  if (sid) {
    const sess = await getSession(sid);
    const origSid = sess?.originalSid;
    if (origSid) {
      isImpersonating = true;
      try {
        const origSess = await getSession(origSid);
        if (origSess?.user?.id) originalUserId = origSess.user.id;
      } catch {}
    }
  }

  const permissions = Array.from(
    await getEffectivePermissionSet(req.user)
  );

  res.json({ ...userData, permissions, isImpersonating, originalUserId });
});

async function finishPasswordLogin(
  req: Request, res: Response, user: typeof usersTable.$inferSelect, sid: string, access: LoginAccess | undefined, recoveryCodes?: string[],
) {
  res.set("Cache-Control","private, no-store");
  setSessionCookie(req, res, sid);
  const ip = getRateLimitIp(req);
  const email = user.email ?? "";
  try {
    await Promise.all([loginRateLimiter.delete("ip:" + ip), loginRateLimiter.delete("email:" + email)]);
  } catch (err) {
    console.error("[auth/login] failed to reset rate-limit buckets:", err);
  }
  const maskedEmail = email.replace(/(.{2}).*(@.*)/, "$1***$2");
  await logAudit(user.id, "auth.login.success", "user", user.id, { email: maskedEmail }, ip);
  const sessionUser = buildSessionUser(user);
  const permissions = access?.permissions ?? Array.from(await getEffectivePermissionSet({ id: sessionUser.id, role: sessionUser.role }));
  res.json({ user: { ...sessionUser, permissions, ...access }, ...(recoveryCodes ? { recoveryCodes } : {}) });
}

router.post("/auth/mfa/verify", async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.get("origin") !== ADMIN_MFA_ORIGIN || req.apiTokenAuth || req.headers.authorization !== undefined) {
    res.status(403).json({ error: "MFA_ORIGIN_REQUIRED" });
    return;
  }
  const token = req.cookies?.[ADMIN_MFA_CHALLENGE_COOKIE];
  const input = mfaVerifySchema.safeParse(req.body);
  if (typeof token !== "string") {
    res.status(401).json({ error: "MFA_CHALLENGE_EXPIRED" });
    return;
  }
  if (!input.success) {
    res.status(400).json({ error: "MFA_CODE_INVALID" });
    return;
  }
  const result = await verifyAdminMfa({
    token, ...input.data, ip: getRateLimitIp(req),
    makeSession: (user, adminMfaVersion) => ({
      user: buildSessionUser(user), adminMfaVersion,
      access_token: "local-" + crypto.randomBytes(16).toString("hex"),
    }),
  });
  if (result.status === "verified") {
    res.clearCookie(ADMIN_MFA_CHALLENGE_COOKIE, { path: "/", httpOnly: true, secure: true, sameSite: "strict" });
    await finishPasswordLogin(req, res, result.user, result.sid, result.access, result.recoveryCodes);
  } else if (result.status === "rate_limited") {
    res.status(429).json({ error: "MFA_RATE_LIMITED" });
  } else {
    res.status(401).json({ error: result.status === "expired" ? "MFA_CHALLENGE_EXPIRED" : "MFA_CODE_INVALID" });
  }
});

router.post("/auth/login", validate({ body: loginBodySchema }), async (req: Request, res: Response) => {
  try {
    const { email: normalizedEmail, password } = getValidated<{ body: typeof loginBodySchema }>(req).body;
    const ip = getRateLimitIp(req);
    const ipKey = `ip:${ip}`;
    const emailKey = `email:${normalizedEmail}`;

    try {
      if (await isLoginRateLimited(ipKey, emailKey)) {
        res.status(429).json({ error: "Too many login attempts. Please try again in a few minutes." });
        return;
      }
    } catch {
      // Authentication stays fail-closed when the shared limiter store is
      // unavailable; otherwise a database incident would remove brute-force
      // protection entirely.
      res.status(429).json({ error: "Too many login attempts. Please try again in a few minutes." });
      return;
    }

    const maskedEmail = normalizedEmail.replace(/(.{2}).*(@.*)/, "$1***$2");
    const [user] = await db.select().from(usersTable).where(eq(usersTable.email, normalizedEmail));
    if (!user || user.deletedAt || !user.passwordHash) {
      await recordFailedLogin(ipKey, emailKey);
      await logAudit(null, "auth.login.failure", "user", undefined, { email: maskedEmail, reason: "no_user_or_no_password" }, ip);
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      await recordFailedLogin(ipKey, emailKey);
      await logAudit(user.id, "auth.login.failure", "user", user.id, { email: maskedEmail, reason: "bad_password" }, ip);
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    if (!user.isActive) {
      if (user.role === "student" && user.activationPending && !user.emailVerified &&
          user.createdFromSource==="student_registration") {
        res.set("Cache-Control","private, no-store");
        // A correct password is sufficient to request another verification
        // email, never to create a session before verification.
        const mailReceipt=user.email && isEncryptionKeyConfigured()
          ? bindRegistrationReceipt(req,res,user.email,crypto.randomBytes(32).toString("hex")) : undefined;
        res.status(403).json({error:"Verify your email before signing in.",code:"REGISTRATION_VERIFY_EMAIL",mailReceipt});
        return;
      }
      const isPublicApplyPendingVerification = user.role === "student" && user.activationPending
        && user.createdFromSource === "public_apply" && !user.emailVerified;
      if (!isPublicApplyPendingVerification) {
        await recordFailedLogin(ipKey, emailKey);
        await logAudit(user.id, "auth.login.failure", "user", user.id, { email: maskedEmail, reason: "deactivated" }, ip);
        res.status(403).json({ error: "Your account has been deactivated. Please contact an administrator." });
        return;
      }
    }

    if (adminMfaRequired(user)) {
      res.setHeader("Cache-Control", "private, no-store");
      if (req.get("origin") !== ADMIN_MFA_ORIGIN || req.apiTokenAuth || req.headers.authorization !== undefined) {
        res.status(403).json({ error: "MFA_ORIGIN_REQUIRED" });
        return;
      }
      const mfa = await beginAdminMfa(user);
      if (!mfa) {
        res.status(403).json({ error: "MFA_UNAVAILABLE" });
        return;
      }
      res.cookie(ADMIN_MFA_CHALLENGE_COOKIE, mfa.token, {
        ...getSessionCookieOptions(req, ADMIN_MFA_CHALLENGE_MS), sameSite: "strict",
      });
      res.json({ mfa: mfa.prompt });
      return;
    }

    // Serialize session issuance with password changes and account suspension.
    const login = await db.transaction(async tx => {
      const [current] = await tx.select().from(usersTable)
        .where(eq(usersTable.id, user.id)).for("update");
      if (!current || current.deletedAt || current.role !== user.role || current.email !== normalizedEmail ||
          current.passwordHash !== user.passwordHash || current.isActive !== user.isActive ||
          current.activationPending !== user.activationPending || current.emailVerified !== user.emailVerified ||
          current.createdFromSource !== user.createdFromSource || adminMfaRequired(current)) return null;
      const { sid, access } = await issueSession({
        user: buildSessionUser(current),
        access_token: `local-${crypto.randomBytes(16).toString("hex")}`,
      }, current.id, tx);
      return { current, sid, access };
    });
    if (!login) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }
    await finishPasswordLogin(req, res, login.current, login.sid, login.access);
  } catch (err) {
    if (err instanceof CrmApprovalRequired) {
      res.set("Cache-Control","private, no-store");
      res.status(403).json({error:"Access is pending approval.",code:"PACKAGE_REQUIRED"});
      return;
    }
    console.error("[auth/login] authentication could not be completed");
    if (!res.headersSent) {
      res.status(500).json({ error: "Server is temporarily unavailable. Please try again in a moment." });
    }
  }
});

// A lead owns no login session and no portal rights. Bind its continuation to
// both an HttpOnly, path-limited cookie and the open tab, never an email lookup.
const DRAFT_COOKIE = "student_intake";
const DRAFT_PATH = "/api/auth/registration";
const DRAFT_TTL = 2 * 60 * 60 * 1000;
const RECEIPT_COOKIE = "registration_mail_receipt";
const RECEIPT_TTL = 30 * 60 * 1000;
const RESEND_PATH = "/api/auth/resend-verification-email";

// A receipt is not a session, an application draft or a verification token.
// Only the submitter or a returning candidate with the correct password
// can receive the transport result. Public requests get a generic response.
function bindRegistrationReceipt(req:Request,res:Response,email:string,nonce:string) {
  const sealed=encryptString(JSON.stringify({kind:"registration-mail-v1",email,nonce,expires:Date.now()+RECEIPT_TTL}));
  res.cookie(RECEIPT_COOKIE,sealed,{...getSessionCookieOptions(req,RECEIPT_TTL),path:RESEND_PATH,sameSite:"strict"});
  return nonce;
}

function ownsRegistrationReceipt(req: Request, email: string) {
  const sealed = req.cookies?.[RECEIPT_COOKIE];
  if (typeof sealed!=="string" || sealed.length>2048 || !isEncrypted(sealed)) return false;
  try {
    const receipt=JSON.parse(decryptString(sealed));
    return receipt.kind==="registration-mail-v1" && receipt.email===email &&
      receipt.expires>Date.now() && typeof receipt.nonce==="string" &&
      receipt.nonce===req.get("x-registration-intent");
  } catch { return false; }
}
const intentSchema = z.object({
  kind:z.literal("student-intake-v1"), nonce:z.string().length(64), expires:z.number().int(),
  leadId:z.number().int().positive(), branchId:z.number().int().positive(),
  email:z.string().email(), phone:z.string(), passwordHash:z.string().length(60),
}).strict();
type IntakeIntent = z.infer<typeof intentSchema>;
function readIntakeIntent(req:Request): IntakeIntent | null {
  const cookie = req.cookies?.[DRAFT_COOKIE];
  if (typeof cookie!=="string" || cookie.length>3072 || !isEncrypted(cookie)) return null;
  try {
    const intent = intentSchema.parse(JSON.parse(decryptString(cookie)));
    if (req.get("x-registration-intent")!==intent.nonce || Date.now()>=intent.expires) return null;
    return intent;
  } catch { return null; }
}

router.post("/auth/register", async (req: Request, res: Response) => {
  const identity = registrationIdentitySchema.safeParse(req.body);
  if (!identity.success) {
    res.status(400).json({
      error: "INVALID_REGISTRATION_IDENTITY",
      fields: identity.error.issues.map((issue) => issue.path.join(".")),
    });
    return;
  }
  const { email: normalizedEmail, password, firstName, lastName, phone } = identity.data;
  const matchingProfile = req.body.matchingProfile == null
    ? null
    : registrationProfileSchema.safeParse(req.body.matchingProfile);

  if (matchingProfile && !matchingProfile.success) {
    res.status(400).json({ error: "INVALID_MATCHING_PROFILE", fields: matchingProfile.error.issues.map(issue => issue.path.join(".")) });
    return;
  }
  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`register:${ip}`);
  } catch {
    res.status(429).json({ error: "Too many registration attempts. Please try again later." });
    return;
  }

  const pwdResult = PasswordSchema.safeParse(password);
  if (!pwdResult.success) {
    res.status(400).json({ error: pwdResult.error.issues[0]?.message || "Invalid password" });
    return;
  }
  if(matchingProfile?.success&&await rejectInvalidExamScores(res,matchingProfile.data))return;
  if (matchingProfile?.success && !await selectedProgramMatchesDeclaration(matchingProfile.data)) {
    res.status(400).json({ error: "SELECTED_PROGRAM_NO_LONGER_MATCHES" });
    return;
  }

  const [existing] = await db.select().from(usersTable).where(eq(usersTable.email, normalizedEmail));
  if (req.body.registrationStep === "start") {
    res.set("Cache-Control","private, no-store");
    if (req.user || req.apiTokenAuth || req.impersonatedSession || req.headers.authorization) {
      res.status(403).json({error:"Sign out before starting a new registration."}); return;
    }
    if (existing) {
      res.status(409).json({error:"An account with this email already exists"}); return;
    }
    const contact = phone ? normalizePhoneField(phone) : "";
    if (!contact || !toE164(contact) || !toLatinUpper(firstName).trim() || !toLatinUpper(lastName).trim() ||
        /[<>\u0000-\u001F]/.test(firstName+lastName) || matchingProfile) {
      res.status(422).json({error:"Please check your contact information."}); return;
    }
    if (!isEncryptionKeyConfigured()) {
      res.status(503).json({error:"Registration is temporarily unavailable."}); return;
    }
    const nonce = crypto.randomBytes(32).toString("hex");
    const passwordHash = await bcrypt.hash(password,10);
    const { lead,cookie } = await db.transaction(async tx=>{
      const branchId = await intakeBranch(tx);
      const [lead] = await tx.insert(leadsTable).values({
        firstName:toLatinUpper(firstName), lastName:toLatinUpper(lastName), email:normalizedEmail,
        phone:contact, phoneE164:toE164(contact), source:"student_registration_pending",
        // Public tracking is attribution only. The CRM trigger resolves published keys and pins first touch.
        utmContent:typeof req.body.utmContent==="string" && /^fas_[0-9a-f]{32}$/.test(req.body.utmContent) ? req.body.utmContent : null,
        status:"new", branchId, season:await getCurrentSeason(tx), ...directOrigin(),
      }).returning();
      const intent = intentSchema.parse({kind:"student-intake-v1",nonce,leadId:lead.id,branchId,
        email:normalizedEmail,phone:contact,passwordHash,expires:Date.now()+DRAFT_TTL});
      await tx.insert(auditLogsTable).values({userId:null,action:"registration.started",resource:"lead",
        resourceId:lead.id,changes:JSON.stringify({branchId})});
      return { lead, cookie:encryptString(JSON.stringify(intent)) };
    });
    await assignRegisteredLead(lead,req.ip);
    res.cookie(DRAFT_COOKIE,cookie,{...getSessionCookieOptions(req,DRAFT_TTL),path:DRAFT_PATH,sameSite:"strict"});
    res.status(201).json({registrationIntent:nonce,requiresVerification:false});
    return;
  }
  if (existing) {
    if (existing.role !== "student") {
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }

    const [archivedStudent] = await db.select().from(studentsTable).where(and(eq(studentsTable.userId, existing.id), isNotNull(studentsTable.deletedAt)));
    if (archivedStudent && !existing.deletedAt && existing.passwordHash &&
        await bcrypt.compare(password, existing.passwordHash)) {
      const hash = await bcrypt.hash(password, 10);
      const code = generateVerificationCode();
      const restored = await db.transaction(async tx => {
        const [account] = await tx.select().from(usersTable).where(and(
          eq(usersTable.id, existing.id), eq(usersTable.email, normalizedEmail),
          eq(usersTable.role, "student"), isNull(usersTable.deletedAt),
        )).for("update");
        if (!account || account.passwordHash !== existing.passwordHash) return false;
        const archives = await tx.select({ id: studentsTable.id, branchId: studentsTable.branchId,
          email: studentsTable.email }).from(studentsTable).where(and(
          eq(studentsTable.userId, existing.id), isNotNull(studentsTable.deletedAt),
        )).limit(2).for("update");
        const [archived] = archives;
        if (archives.length !== 1 || archived.id !== archivedStudent.id ||
            archived.email?.trim().toLowerCase() !== normalizedEmail || !archived.branchId ||
            (account.branchId !== null && account.branchId !== archived.branchId)) return false;
        await requireActiveBranch(tx, archived.branchId);
        const [active] = await tx.select({ id: studentsTable.id }).from(studentsTable)
          .where(and(eq(studentsTable.userId, account.id), isNull(studentsTable.deletedAt))).limit(1);
        if (active) return false;
        if (!account.isActive && !account.activationPending) {
          const [latestAdminStatus] = await tx.select({
            suspended: sql<boolean>`${auditLogsTable.changes} ~ '"isActive"[[:space:]]*:[[:space:]]*false'`,
          }).from(auditLogsTable).where(and(
            eq(auditLogsTable.resource, "user"), eq(auditLogsTable.resourceId, account.id),
            eq(auditLogsTable.action, "update_user"),
            sql`${auditLogsTable.changes} ~ '"isActive"[[:space:]]*:[[:space:]]*(true|false)'`,
          )).orderBy(desc(auditLogsTable.id)).limit(1);
          if (latestAdminStatus?.suspended) return false;
        }
        await tx.update(usersTable).set({
          passwordHash: hash, isActive: false, activationPending: true, emailVerified: false,
          passwordResetToken: null, passwordResetExpires: null, emailVerificationToken: null,
          firstName: toLatinUpper(firstName.trim()), lastName: toLatinUpper(lastName.trim()),
          phone: phone ? normalizePhoneField(phone) : null,
        }).where(eq(usersTable.id, account.id));
        await revokeAccountAccess(tx, account.id);
        await tx.update(studentsTable).set({ deletedAt: null, deletedBy: null }).where(eq(studentsTable.id, archived.id));
        await tx.insert(auditLogsTable).values({ userId: account.id, action: "auth.registration_restore_pending",
          resource: "student", resourceId: archived.id, changes: JSON.stringify({branchId:archived.branchId}) });
        if (matchingProfile?.success) {
          const profile = {
            ...matchingProfile.data,
            languageTestDate: matchingProfile.data.languageTestDate ? new Date(matchingProfile.data.languageTestDate) : null,
          };
          await tx.insert(studentRegistrationProfilesTable).values({ userId: account.id, ...profile })
            .onConflictDoUpdate({ target: studentRegistrationProfilesTable.userId, set: {
              ...profile, declarationStatus: "declared", updatedAt: new Date(),
            } });
        }
        await tx.update(emailVerificationCodesTable).set({ used: true })
          .where(eq(emailVerificationCodesTable.email, normalizedEmail));
        await tx.insert(emailVerificationCodesTable).values({ email: normalizedEmail, code, expiresAt: new Date(Date.now() + 15 * 60 * 1000) });
        return true;
      });
      if (restored) {
        let verificationSent = false;
        try {
          const emailContent = buildVerificationCodeEmail(firstName.trim(), code);
          verificationSent = await sendEmail(normalizedEmail, emailContent);
        } catch {
          console.error("[EMAIL VERIFICATION] Archived student code could not be delivered");
        }
        res.status(201).json({ verificationSent, message: "Account restored. Please verify your email.", requiresVerification: true, email: normalizedEmail });
        return;
      }
    }

    res.status(409).json({ error: "An account with this email already exists" });
    return;
  }

  // A matching address alone is not proof of ownership of an archived dossier.
  // Capture a new, unverified lead at account submission. Verification can only
  // activate that same registration. It cannot attach a dossier by email.

  const code = generateVerificationCode();
  const hash = await bcrypt.hash(password, 10);
  const user = await db.transaction(async (tx) => {
    const [created] = await tx.insert(usersTable).values({
      email: normalizedEmail,
      firstName: toLatinUpper(firstName.trim()),
      lastName: toLatinUpper(lastName.trim()),
      phone: phone ? normalizePhoneField(phone) : null,
      passwordHash: hash,
      role: "student",
      createdFromSource: "student_registration",
      branchId: await intakeBranch(tx),
      isActive: false,
      activationPending: true,
      emailVerified: false,
      language: "en",
    }).onConflictDoNothing({ target: usersTable.email }).returning();
    if (!created) return null;
    await tx.update(emailVerificationCodesTable).set({ used: true })
      .where(eq(emailVerificationCodesTable.email, normalizedEmail));
    const answers = matchingProfile?.success ? matchingProfile.data : null;
    await tx.insert(studentRegistrationProfilesTable).values({
      userId: created.id,
      ...answers,
      languageTestDate: answers?.languageTestDate ? new Date(answers.languageTestDate) : null,
    });
    await tx.insert(emailVerificationCodesTable).values({
      email: normalizedEmail,
      code,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    const lead = await provisionRegistrationLead(tx, created, "account");
    if (!lead) throw new Error("REGISTRATION_LEAD_REQUIRED");
    return created;
  });
  if (!user) {
    res.status(409).json({ error: "An account with this email already exists" });
    return;
  }
  let verificationSent = false;
  try {
    verificationSent = await sendEmail(normalizedEmail, buildVerificationCodeEmail(firstName.trim(), code));
  } catch {
    console.error("[EMAIL VERIFICATION] Could not deliver the registration code");
  }

  res.status(201).json({
    verificationSent,
    message: "Account created. Please verify your email.",
    requiresVerification: true,
    email: normalizedEmail,
  });
});

// Both paths hold the account row lock until the verification and related
// CRM writes commit. No existing dossier is selected by email.
async function provisionRegistrationLead(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0], user: typeof usersTable.$inferSelect, method: "account" | "code" | "link",
) {
  if (user.role !== "student" || !user.email || user.managingAgentId != null) return;
  const leadId = registrationLeadId(user.createdFromSource);
  if (leadId) {
    if (method === "account" || !user.branchId || !user.emailVerified || !user.isActive) return;
    const [verified] = await tx.update(leadsTable).set({source:"student_registration"})
      .where(and(eq(leadsTable.id,leadId), eq(leadsTable.branchId,user.branchId),
        eq(leadsTable.source,"student_registration_pending"), eq(leadsTable.email,user.email),
        eq(leadsTable.originType,"direct"), isNull(leadsTable.deletedAt), isNull(leadsTable.agentId),
        isNull(leadsTable.agencyAssignedToId), isNull(leadsTable.convertedStudentId))).returning();
    return verified;
  }
  // Older unverified accounts predate the first-step lead.
  const [profile] = await tx.select().from(studentRegistrationProfilesTable)
    .where(eq(studentRegistrationProfilesTable.userId, user.id)).limit(1).for("share");
  if (!profile || (user.createdFromSource != null && user.createdFromSource !== "student_registration")) return;
  // An archived or existing dossier has its own recovery path. A shared
  // email, even when verified, is not a claim on an existing lead.
  const prior = await tx.select({ id: studentsTable.id }).from(studentsTable)
    .where(eq(studentsTable.userId, user.id)).limit(1).for("share");
  if (prior.length) return;
  const branchId = await intakeBranch(tx, null, user.branchId);
  const [country] = profile.nationalityCode
    ? await tx.select({ name: countriesTable.name }).from(countriesTable)
      .where(eq(countriesTable.code,profile.nationalityCode)).limit(1) : [];
  const [choice] = profile.selectedProgramId
    ? await tx.select({ name:programsTable.name, university:universitiesTable.name }).from(programsTable)
      .innerJoin(universitiesTable, eq(universitiesTable.id,programsTable.universityId))
      .where(and(eq(programsTable.id,profile.selectedProgramId), ...await publicRegistrationConditions())).limit(1) : [];
  const phone = user.phone ? normalizePhoneField(user.phone).slice(0,30) : null;
  const [lead] = await tx.insert(leadsTable).values({
    branchId, season:await getCurrentSeason(tx),
    firstName:toLatinUpper((user.firstName || "").trim()).slice(0,100) || "STUDENT",
    lastName:toLatinUpper((user.lastName || "").trim()).slice(0,100) || "REGISTRATION",
    email:user.email, phone, phoneE164:toE164(phone), nationality:country?.name ?? profile.nationalityCode,
    interestedLevel:profile.targetEducationLevel, interestedProgram:choice?.name, interestedUniversity:choice?.university,
    source:method==="account"?"student_registration_pending":"student_registration", status:"new", ...directOrigin(),
  }).returning();
  await tx.update(usersTable).set({ branchId, createdFromSource:`student_registration:${lead.id}` })
    .where(eq(usersTable.id,user.id));
  await tx.insert(auditLogsTable).values({ userId:user.id, action:"registration.lead_created", resource:"lead",
    resourceId:lead.id, changes:JSON.stringify({branchId,method}) });
  return lead;
}

async function assignRegisteredLead(createdLead: typeof leadsTable.$inferSelect | undefined, ip?: string) {
  if (createdLead) {
    try {
      await applyLeadAssignmentRules(createdLead, ip);
    } catch {
      console.error("[AUTH VERIFY-EMAIL] Lead assignment could not be completed");
    }
  }
}

router.post("/auth/verify-email", async (req: Request, res: Response) => {
  const { email, code } = req.body ?? {};
  if (typeof email !== "string" || !email.trim() || email.length > 320 || typeof code !== "string" || !/^\d{6}$/.test(code.trim())) {
    res.status(400).json({ error: "Email and verification code are required" });
    return;
  }

  const normalizedEmail = email.toLowerCase().trim();

  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`verify:${ip}`);
    await rateLimiter.consume(`verify:${normalizedEmail}`);
  } catch {
    res.status(429).json({ error: "Too many verification attempts. Please request a new code." });
    return;
  }

  const confirmed = await db.transaction(async (tx) => {
    const [account] = await tx.select().from(usersTable)
      .where(and(
        eq(usersTable.email, normalizedEmail),
        isNull(usersTable.deletedAt),
        eq(usersTable.emailVerified, false),
        or(eq(usersTable.isActive, true), eq(usersTable.activationPending, true)),
      )).for("update");
    if (!account) return null;

    const [consumed] = await tx.update(emailVerificationCodesTable).set({ used: true })
      .where(and(
        eq(emailVerificationCodesTable.email, normalizedEmail),
        eq(emailVerificationCodesTable.code, code.trim()),
        eq(emailVerificationCodesTable.used, false),
        isNull(emailVerificationCodesTable.token),
        gt(emailVerificationCodesTable.expiresAt, sql`clock_timestamp()`),
      )).returning({ id: emailVerificationCodesTable.id });
    if (!consumed) return null;
    await tx.update(emailVerificationCodesTable).set({ used: true })
      .where(eq(emailVerificationCodesTable.email, normalizedEmail));

    const activate = account.activationPending && account.role === "student" && Boolean(account.passwordHash);
    const [user] = await tx.update(usersTable).set({
      emailVerified: true,
      isActive: account.isActive || activate,
      activationPending: account.activationPending && !activate,
      emailVerificationToken: null,
    }).where(eq(usersTable.id, account.id)).returning();
    const createdLead = await provisionRegistrationLead(tx, user, "code");
    await tx.insert(auditLogsTable).values({
      userId: user.id, action: "auth.email_verify", resource: "user", resourceId: user.id,
      changes: JSON.stringify({ method: "code" }), ipAddress: req.ip ?? null,
    });
    // Only a verified student can start a session via email code. Other
    // roles must complete their normal sign-in, including any configured MFA.
    const issued = user.role === "student" && user.isActive && user.passwordHash
      ? await issueSession({ user: buildSessionUser(user), access_token: "local-" + crypto.randomBytes(16).toString("hex") }, user.id, tx)
        .catch(error => {
          if (error instanceof CrmApprovalRequired) return null; // Verification succeeds without portal access.
          throw error;
        })
      : null;
    return { user, createdLead, sid: issued?.sid, access: issued?.access };
  });
  if (!confirmed) {
    res.status(400).json({ error: "Invalid or expired verification code" });
    return;
  }
  const { user, createdLead } = confirmed;
  await assignRegisteredLead(createdLead, req.ip);
  if (confirmed.sid) {
    setSessionCookie(req, res, confirmed.sid);
    res.set("Cache-Control","private, no-store");
    res.json({ user: { ...buildSessionUser(user), ...confirmed.access }, verified: true });
    return;
  }
  res.json({ verified: true });
});

const optionalDate = z.string().date().optional();
const registrationSubmission = z.object({
  programId:z.number().int().positive().max(2147483647),
  confirmed:z.literal(true),
  matchingProfile:registrationProfileSchema,
  details:z.object({
    firstName:z.string().trim().min(1).max(100).transform(v=>toLatinUpper(v).trim()).refine(name=>!!name && !/[<>\u0000-\u001F]/.test(name)).optional(),
    lastName:z.string().trim().min(1).max(100).transform(v=>toLatinUpper(v).trim()).refine(name=>!!name && !/[<>\u0000-\u001F]/.test(name)).optional(),
    passportNumber:z.string().trim().min(1).max(50).transform(value=>value.toUpperCase())
      .refine(value=>!validatePassportNumber(value)).optional(),
    dateOfBirth:optionalDate, passportIssueDate:optionalDate, passportExpiry:optionalDate,
    gender:z.enum(["male","female"]).optional(),
    highSchool:z.string().trim().min(1).max(200).optional(),
    universityBachelor:z.string().trim().min(1).max(200).optional(),
    universityMaster:z.string().trim().min(1).max(200).optional(),
    graduationYear:z.number().int().min(1900).max(2100).optional(),
    address:z.string().trim().min(1).max(300).optional(),
    motherName:z.string().trim().min(1).max(100).optional(),
    fatherName:z.string().trim().min(1).max(100).optional(),
  }).strict(),
  documents:z.array(z.object({
    label:z.string().trim().toLowerCase().min(1).max(64),
    mediaType:z.enum(["image/jpeg","image/png","application/pdf"]),
    data:z.string().min(4).max(8*1024*1024).refine(s=>Buffer.from(s,"base64").toString("base64")===s),
  }).strict()).min(1).max(EMBED_DOCUMENT_MANIFEST_LIMIT),
}).strict();

class RegistrationProblem extends Error {
  constructor(readonly status:number, readonly reason:string) { super(reason); }
}

type RegistrationTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function lockCandidate(tx:RegistrationTx, req:Request, intent:IntakeIntent|null, details:z.infer<typeof registrationSubmission>["details"]) {
  const changed = () => new RegistrationProblem(409,"REGISTRATION_CHANGED");
  if (intent) {
    const [lead] = await tx.select().from(leadsTable).where(eq(leadsTable.id,intent.leadId)).for("update");
    if (Date.now()>=intent.expires || !lead || lead.deletedAt || lead.convertedStudentId!=null || lead.status==="converted" ||
        lead.branchId!==intent.branchId || lead.email!==intent.email || lead.phone!==intent.phone ||
        lead.source!=="student_registration_pending" || lead.originType!=="direct" || lead.agentId!=null || lead.agencyAssignedToId!=null)
      throw changed();
    await requireActiveBranch(tx,intent.branchId);
    const [prior] = await tx.select({id:studentsTable.id}).from(studentsTable).where(eq(studentsTable.originLeadId,lead.id)).limit(1);
    if (prior) throw changed();
    // Never update or attach an account discovered by matching its address.
    const [account]=await tx.insert(usersTable).values({
      role:"student",isActive:false,activationPending:true,emailVerified:false,
      createdFromSource:"student_registration",branchId:intent.branchId,
      firstName:details.firstName ?? lead.firstName, lastName:details.lastName ?? lead.lastName,
      email:intent.email,phone:intent.phone,passwordHash:intent.passwordHash,
    }).onConflictDoNothing({target:usersTable.email}).returning();
    if (!account || !await registrationBranchAllowed(tx,account)) throw changed();
    await tx.insert(studentRegistrationProfilesTable).values({userId:account.id});
    return {lead,account};
  }
  // Older accounts may already have verified their email before choosing a program.
  const userId=req.user?.id;
  if (!userId) throw changed();
  const [account] = await tx.select().from(usersTable).where(eq(usersTable.id,userId)).for("update");
  const [live] = await tx.select({sess:sessionsTable.sess}).from(sessionsTable)
    .where(and(eq(sessionsTable.sid,req.cookies[SESSION_COOKIE]),eq(sessionsTable.userId,userId),
      gt(sessionsTable.expire,sql`clock_timestamp()`))).for("share");
  const session = live?.sess as SessionData | undefined;
  const leadId = registrationLeadId(account?.createdFromSource);
  if (!account || !session || session.user?.id !== userId || session.user.role !== "student" ||
      session.user.email !== account.email || session.originalSid || session.authority?.branchId !== account.branchId ||
      !session.issued_at || isAbsoluteSessionExpired(session.issued_at) || !account.email || !leadId) throw changed();
  const [lead] = await tx.select().from(leadsTable).where(eq(leadsTable.id,leadId)).for("update");
  if (!lead || !await registrationAccess(tx, account)) throw changed();
  return {lead,account};
}

router.post("/auth/registration/submit", async (req,res,next) => {
  res.set("Cache-Control","private, no-store");
  const intent = readIntakeIntent(req);
  const valid = req.user
    ? req.user.role === "student" && !req.get("x-registration-intent") && !!req.cookies?.[SESSION_COOKIE]
    : !!intent;
  if (!valid || req.impersonatedSession || req.apiTokenAuth || req.headers.authorization) {
    res.status(403).json({error:"REGISTRATION_REQUIRED"}); return;
  }
  try { await rateLimiter.consume(intent?"intake-submit:"+intent.leadId:"registration-submit:"+req.user!.id); }
  catch { res.status(429).json({error:"REGISTRATION_RETRY_LATER"}); return; }
  next();
}, json({limit:"29mb"}), async (req,res) => {
  const parsed = registrationSubmission.safeParse(req.body);
  if (!parsed.success) {
    res.status(422).json({ error:"REGISTRATION_INCOMPLETE", fields:parsed.error.issues.map(i=>i.path.join(".")) });
    return;
  }
  const intent = readIntakeIntent(req);
  if (!intent && !req.user) {res.status(403).json({error:"REGISTRATION_REQUIRED"});return;}
  const { programId, details, documents, matchingProfile } = parsed.data;
  const institution = registrationSchoolField(matchingProfile);
  if (schoolFields.some(key => key !== institution && details[key] !== undefined)) {
    res.status(422).json({error:"REGISTRATION_EDUCATION_MISMATCH"}); return;
  }
  if (matchingProfile.selectedProgramId !== programId) {
    res.status(409).json({error:"REGISTRATION_CHANGED"}); return;
  }
  if (!matchingProfile.nationalityCode || !matchingProfile.completedEducationLevel || !matchingProfile.targetEducationLevel ||
      (!matchingProfile.languageTest && (matchingProfile.languageOverall!=null || matchingProfile.languageTestDate ||
        Object.keys(matchingProfile.languageSubscores).length))) {
    res.status(422).json({error:"REGISTRATION_INCOMPLETE"}); return;
  }
  if (await rejectInvalidExamScores(res,matchingProfile)) return;
  if (!await selectedProgramMatchesDeclaration(matchingProfile)) {
    res.status(422).json({error:"PROGRAM_UNAVAILABLE"}); return;
  }
  if (documents.reduce((total,doc)=>total+Buffer.byteLength(doc.data,"base64"),0)>20*1024*1024) {
    res.status(422).json({error:"INVALID_DOCUMENTS"}); return;
  }
  const manifest = normalizeEmbedDocumentManifest(documents.map(d=>d.label));
  if (manifest.length !== documents.length || new Set(documents.map(d=>crypto.createHash("sha256").update(d.data).digest("hex"))).size !== documents.length) {
    res.status(422).json({error:"INVALID_DOCUMENTS"}); return;
  }
  try {
    const prepared = await prepareApplicationDocuments(documents);
    if (prepared.warnings.length || prepared.validDocs.length !== manifest.length)
      throw new RegistrationProblem(422,"INVALID_DOCUMENTS");
    const published = await publicRegistrationConditions();
    const receipt = await db.transaction(async tx => {
      const {account,lead} = await lockCandidate(tx,req,intent,details);
      const leadId = lead.id, userId = account.id;
      if (!account.email) throw new RegistrationProblem(409,"REGISTRATION_CHANGED");
      // Replace optional declarations as a unit. Clearing an exam must also
      // clear any previously stored score, date and subscores.
      const [answers] = await tx.update(studentRegistrationProfilesTable).set({
        ...matchingProfile,
        gradeValue:matchingProfile.gradeValue ?? null, gradeScale:matchingProfile.gradeScale ?? null,
        languageTest:matchingProfile.languageTest ?? null, languageOverall:matchingProfile.languageOverall ?? null,
        languageTestDate:matchingProfile.languageTestDate ? new Date(matchingProfile.languageTestDate) : null,
        declarationStatus:"declared",
      }).where(eq(studentRegistrationProfilesTable.userId,userId)).returning();
      if (!answers?.nationalityCode || !answers.targetEducationLevel || !answers.completedEducationLevel)
        throw new RegistrationProblem(422,"REGISTRATION_INCOMPLETE");
      const [country] = await tx.select({name:countriesTable.name}).from(countriesTable)
        .where(eq(countriesTable.code,answers.nationalityCode)).for("share");
      const [program] = await tx.select({name:programsTable.name,degree:programsTable.degree,university:universitiesTable.name})
        .from(programsTable).innerJoin(universitiesTable,eq(universitiesTable.id,programsTable.universityId))
        .where(and(eq(programsTable.id,programId),...published)).for("share");
      if (!program || !country) throw new RegistrationProblem(409,"REGISTRATION_CHANGED");
      const requirements = await getEffectiveDocRequirements({programId,level:program.degree},tx);
      const slots = new Set(requirements.map(r=>r.documentType.toLowerCase()));
      if (!slots.size) slots.add("other");
      if (manifest.some(label=>!slots.has(label)) || findMissingMandatoryTypes(mandatoryDocTypes(requirements),new Set(manifest)).length)
        throw new RegistrationProblem(422,"DOCUMENTS_REQUIRED");
      const branchId = await requireActiveBranch(tx, account.branchId);
      if (lead.assignedToId) {
        const [owner] = await tx.select({id:usersTable.id}).from(usersTable).where(and(eq(usersTable.id,lead.assignedToId),
          eq(usersTable.branchId,branchId),eq(usersTable.isActive,true),isNull(usersTable.deletedAt))).for("share");
        if (!owner) throw new RegistrationProblem(409,"REGISTRATION_CHANGED");
      }
      const scores = registrationScoreSnapshot(answers,await loadGradingSystems(tx),await loadExams(tx));
      const [student] = await tx.insert(studentsTable).values({
        ...details, ...scores, ...directOrigin(), userId, originLeadId:leadId, branchId, season:await getCurrentSeason(tx),
        firstName:details.firstName ?? account.firstName!,lastName:details.lastName ?? account.lastName!,email:account.email,
        phone:account.phone,phoneE164:toE164(account.phone),nationality:country.name,
        interestedLevel:answers.targetEducationLevel,assignedToId:lead.assignedToId,
      }).returning();
      const reason = passportRenewalReason(details.passportExpiry,!!details.passportNumber || slots.has("passport") && manifest.includes("passport"));
      const created = await createApplicationForStudent(student.id,programId,program.name,program.university,
        scores.gpa,scores.languageScore,leadId,"public_apply",tx,
        reason ? {reason,consent:{email:false,whatsapp:false}} : undefined);
      if (created.quotaError) throw new ApplicationEligibilityError("QUOTA_FULL");
      const applicationId = created.appId;
      if (!applicationId) throw new RegistrationProblem(409,"APPLICATION_INCOMPLETE");
      for (const doc of prepared.validDocs) {
        const file = {studentId:student.id,name:buildDocNameFromParts(student.firstName,student.lastName,doc.label,doc.mediaType),
          type:doc.label,status:"pending",fileData:doc.data,mimeType:doc.mediaType,sizeBytes:doc.sizeBytes};
        await tx.insert(documentsTable).values([file,{...file,leadId,applicationId}]);
      }
      await requestStudentEducationReview(tx,student.id,null);
      await recomputeStudentPhoto(student.id,tx,true);
      const [converted] = await tx.update(leadsTable).set({
        status:"converted", convertedStudentId:student.id, source:"student_registration",
        firstName:student.firstName,lastName:student.lastName,nationality:country.name, interestedLevel:answers.targetEducationLevel,
        interestedUniversity:program.university, interestedProgram:program.name,
      })
        .where(and(eq(leadsTable.id,leadId),eq(leadsTable.branchId,branchId),isNull(leadsTable.convertedStudentId),
          isNull(leadsTable.deletedAt))).returning({id:leadsTable.id});
      if (!converted) throw new RegistrationProblem(409,"REGISTRATION_CHANGED");
      await tx.update(usersTable).set({createdFromSource:"student_registration",firstName:student.firstName,
        lastName:student.lastName}).where(eq(usersTable.id,userId));
      await tx.insert(auditLogsTable).values({userId,action:"registration.submitted",resource:"application",resourceId:applicationId,
        changes:JSON.stringify({branchId,leadId,studentId:student.id,programId,documentCount:manifest.length})});
      const verificationToken = intent ? await issueEmailVerificationToken(intent.email,tx) : null;
      return {verificationToken,submitted:true,applicationId,reviewRequired:!!reason || created.eligibilityReceipt?.decision !== "compatible"};
    },{isolationLevel:"repeatable read"});
    const {verificationToken,...result} = receipt;
    if (intent && verificationToken) {
      // Delivery is deliberately after commit. A mail outage cannot lose a
      // submitted application or trigger another conversion on a retry.
      res.clearCookie(DRAFT_COOKIE,{path:DRAFT_PATH});
      let verificationSent=false;
      if (emailDeliveryAllowed()) {
        try {
          bindRegistrationReceipt(req,res,intent.email,intent.nonce);
          const {sendRegistrationVerification}=await import("../lib/email");
          verificationSent=await sendRegistrationVerification(intent.email,verificationToken);
        } catch { console.error("[registration] Verification link could not be sent"); }
      }
      res.status(201).json({submitted:true,requiresVerification:true,verificationSent});
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    if (respondApplicationEligibilityProblem(res,error)) return;
    if (error instanceof RegistrationProblem) { res.status(error.status).json({error:error.reason}); return; }
    const problem = error as {code?:string;cause?:{code?:string}};
    if ([problem.code,problem.cause?.code].some(code=>code==="40001" || code==="23505" || code==="40P01")) {
      res.status(409).json({error:"REGISTRATION_CHANGED"}); return;
    }
    console.error("[registration] Submission rolled back");
    res.status(500).json({error:"APPLICATION_INCOMPLETE"});
  }
});

router.post("/auth/resend-code", async (req: Request, res: Response) => {
  const { email } = req.body ?? {};
  if (typeof email !== "string" || !email.trim() || email.length > 320) {
    res.status(400).json({ error: "Email is required" });
    return;
  }

  const normalizedEmail = email.toLowerCase().trim();

  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`resend:${ip}`);
    await rateLimiter.consume(`resend:${normalizedEmail}`);
  } catch {
    res.status(429).json({ error: "Too many resend attempts. Please wait before requesting a new code." });
    return;
  }

  if (!emailDeliveryAllowed()) {
    res.status(503).json({ error:"Email delivery is currently unavailable." });
    return;
  }
  const code = generateVerificationCode();
  const user = await db.transaction(async tx => {
    const [account] = await tx.select().from(usersTable)
      .where(and(
        eq(usersTable.email, normalizedEmail),
        isNull(usersTable.deletedAt),
        or(eq(usersTable.isActive, true), eq(usersTable.activationPending, true)),
      )).for("update");
    if (!account || account.emailVerified) return account;

    await tx.update(emailVerificationCodesTable).set({ used: true }).where(and(
      eq(emailVerificationCodesTable.email, normalizedEmail),
      eq(emailVerificationCodesTable.used, false),
      isNull(emailVerificationCodesTable.token),
    ));
    await tx.insert(emailVerificationCodesTable).values({
      email: normalizedEmail, code, expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    return account;
  });
  if (!user || user.emailVerified) {
    res.json({ message: "If an account exists, a new code has been sent." });
    return;
  }

  try {
    const emailContent = buildVerificationCodeEmail(user.firstName || "Student", code);
    await sendEmail(normalizedEmail, emailContent);
  } catch (err) {
    console.error("[EMAIL VERIFICATION] Failed to send verification email:", err);
  }

  res.json({ message: "If an account exists, a new code has been sent." });
});

router.post("/auth/forgot-password", async (req: Request, res: Response) => {
  const email = req.body?.email;
  if (typeof email !== "string" || !email.trim() || email.length > 320) {
    res.status(400).json({ error: "Email is required" });
    return;
  }

  const normalizedEmail = email.toLowerCase().trim();

  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`forgot:${ip}`);
    await rateLimiter.consume(`forgot:${normalizedEmail}`);
  } catch {
    res.status(429).json({ error: "Too many reset requests. Please try again later." });
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, normalizedEmail));

  if (!user || user.deletedAt || (!user.isActive && !user.activationPending)) {
    res.json({ message: "If an account with that email exists, a password reset link has been sent." });
    return;
  }

  const { generateSecureToken, buildPasswordResetEmail, sendEmail, getAppBaseUrl } = await import("../lib/email");
  const resetToken = generateSecureToken();
  const tokenHash = crypto.createHash("sha256").update(resetToken).digest("hex");
  const resetExpires = new Date(Date.now() + 60 * 60 * 1000);

  const [issued] = await db
    .update(usersTable)
    .set({ passwordResetToken: tokenHash, passwordResetExpires: resetExpires })
    .where(and(
      eq(usersTable.id, user.id),
      eq(usersTable.email, normalizedEmail),
      isNull(usersTable.deletedAt),
      or(eq(usersTable.isActive, true), eq(usersTable.activationPending, true)),
    ))
    .returning({ id: usersTable.id });
  if (!issued) {
    res.json({ message: "If an account with that email exists, a password reset link has been sent." });
    return;
  }

  const baseUrl = getAppBaseUrl();
  const resetUrl = `${baseUrl}/login?token=${resetToken}`;

  const emailContent = await buildPasswordResetEmail({
    firstName: user.firstName || "User",
    resetUrl,
  });
  const accepted = await sendEmail(normalizedEmail, emailContent);
  await logAudit(user.id, "auth.password_reset.request", "user", user.id, {
    delivery: process.env.EMAIL_DELIVERY_DISABLED === "true" ? "blocked" : accepted ? "accepted" : "unconfirmed",
  }, req.ip);
  res.json({ message: "If an account with that email exists, a password reset link has been sent." });
});

router.post("/auth/set-password", async (req: Request, res: Response) => {
  const { token, password } = req.body ?? {};
  if (typeof token !== "string" || !token || token.length > 512 || typeof password !== "string" || !password) {
    res.status(400).json({ error: "Token and password are required" });
    return;
  }

  const pwdResult = PasswordSchema.safeParse(password);
  if (!pwdResult.success) {
    res.status(400).json({ error: pwdResult.error.issues[0]?.message || "Invalid password" });
    return;
  }

  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`set-password:${ip}`);
  } catch {
    res.status(429).json({ error: "Too many attempts. Please try again later." });
    return;
  }

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const [user] = await db
    .select()
    .from(usersTable)
    .where(
      and(
        eq(usersTable.passwordResetToken, tokenHash),
        gt(usersTable.passwordResetExpires, new Date()),
        isNull(usersTable.deletedAt),
        or(eq(usersTable.isActive, true), eq(usersTable.activationPending, true)),
      )
    );

  if (!user) {
    res.status(400).json({ error: "Invalid or expired link. Please request a new one." });
    return;
  }

  const hash = await bcrypt.hash(password, 10);
  const passwordResetCommitted = await db.transaction(async (tx) => {
    // Evaluate expiry after obtaining the lock, even if the request waited.
    const [current] = await tx.select().from(usersTable).where(eq(usersTable.id, user.id)).for("update");
    if (!current || current.email !== user.email || current.role !== user.role ||
        current.passwordHash !== user.passwordHash || current.passwordResetToken !== tokenHash) return false;
    const [claimed] = await tx
      .update(usersTable)
      .set({
        passwordHash: hash,
        passwordResetToken: null,
        passwordResetExpires: null,
        isActive: sql`${usersTable.isActive} OR (${usersTable.activationPending} AND ${usersTable.emailVerified} AND ${usersTable.role} = 'student')`,
        activationPending: sql`${usersTable.activationPending} AND NOT ${usersTable.emailVerified}`,
      })
      .where(and(
        eq(usersTable.id, user.id),
        eq(usersTable.passwordResetToken, tokenHash),
        gt(usersTable.passwordResetExpires, sql`clock_timestamp()`),
        isNull(usersTable.deletedAt),
        or(eq(usersTable.isActive, true), eq(usersTable.activationPending, true)),
      ))
      .returning({ id: usersTable.id });
    if (!claimed) return false;
    await tx.delete(sessionsTable).where(
      sql`(${sessionsTable.userId} = ${user.id} OR ${sessionsTable.sess}->'user'->>'id' = ${String(user.id)})`,
    );
    await revokeAccountGrants(tx, user.id);
    await tx.insert(auditLogsTable).values([
      {
        userId: user.id,
        action: "auth.set_password",
        resource: "user",
        resourceId: user.id,
        changes: JSON.stringify({ recovery: true }),
        ipAddress: req.ip || null,
      },
      {
        userId: user.id,
        action: "auth.password_reset.complete",
        resource: "user",
        resourceId: user.id,
        changes: JSON.stringify({ sessionsRevoked: true }),
        ipAddress: req.ip || null,
      },
    ]);
    return true;
  });
  if (!passwordResetCommitted) {
    res.status(400).json({ error: "Invalid or expired link. Please request a new one." });
    return;
  }

  res.json({ success: true, message: user.emailVerified ? "Password has been set. You can now log in." : "Password has been set. Please verify your email to activate your account." });
});

router.get("/auth/verify-email-token/:token", async (req: Request, res: Response) => {
  const ip = getRateLimitIp(req);
  try {
    await rateLimiter.consume(`verify-token:${ip}`);
  } catch {
    res.redirect("/login?verifyError=invalid");
    return;
  }

  const { token } = req.params;
  if (!token) {
    res.status(400).json({ error: "Token is required" });
    return;
  }

  const rawToken = String(token);
  res.set("Cache-Control","private, no-store");
  res.set("Referrer-Policy","no-referrer");
  const verifiedEmail = await findEmailVerificationRecipient(rawToken);
  if (!verifiedEmail) {
    res.redirect("/login?verifyError=invalid");
    return;
  }
  const user = await db.transaction(async tx => {
    const [account] = await tx.select().from(usersTable).where(and(
      eq(usersTable.email, verifiedEmail), isNull(usersTable.deletedAt), eq(usersTable.emailVerified, false),
      or(eq(usersTable.isActive, true), eq(usersTable.activationPending, true)),
    )).for("update");
    if (!account || !await consumeEmailVerificationToken(rawToken, verifiedEmail, tx)) return null;
    await tx.update(emailVerificationCodesTable).set({used:true})
      .where(and(eq(emailVerificationCodesTable.email,verifiedEmail),eq(emailVerificationCodesTable.used,false)));
    const activate = account.activationPending && account.role === "student" && Boolean(account.passwordHash);
    const [activated] = await tx.update(usersTable).set({
      emailVerified: true,
      emailVerificationToken: null,
      isActive: account.isActive || activate,
      activationPending: account.activationPending && !activate,
    }).where(eq(usersTable.id, account.id)).returning();
    await tx.insert(auditLogsTable).values({
      userId: account.id, action: "auth.email_verify", resource: "user", resourceId: account.id,
      changes: JSON.stringify({ method: "token" }), ipAddress: req.ip ?? null,
    });
    return { createdLead: await provisionRegistrationLead(tx, activated, "link") };
  });
  if (!user) {
    res.redirect("/login?verifyError=invalid");
    return;
  }

  await assignRegisteredLead(user.createdLead, req.ip);
  res.redirect("/login?verified=true");
});

router.post("/auth/resend-verification-email", async (req: Request, res: Response) => {
  res.set("Cache-Control","private, no-store");
  const acceptedRequest = {message:"If verification is pending, check your inbox and spam folder for the latest link."};
  const input = req.body?.email;
  const emailParam = typeof input === "string" && input.length <= 320 ? input.trim().toLowerCase() : undefined;

  const accountFilter = req.user ? eq(usersTable.id, req.user.id)
    : emailParam ? eq(usersTable.email, emailParam) : null;
  if (!accountFilter) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const ip = getRateLimitIp(req);
  const rateLimitKey = req.user ? `resend-verify:${req.user.id}` : `resend-verify:${emailParam}`;
  try {
    await rateLimiter.consume(`resend-verify:${ip}`);
    await rateLimiter.consume(rateLimitKey);
  } catch {
    res.status(429).json({ error: "Too many attempts. Please wait before requesting again." });
    return;
  }

  if (!emailDeliveryAllowed()) {
    res.status(503).json({error:"Email delivery is currently unavailable."}); return;
  }
  const [user] = await db.select().from(usersTable).where(accountFilter);
  if (!user || user.emailVerified || user.deletedAt || (!user.isActive && !user.activationPending)) {
    res.json(acceptedRequest);
    return;
  }

  const { sendRegistrationVerification } = await import("../lib/email");

  const verificationToken = await db.transaction(async tx => {
    const [current] = await tx.select().from(usersTable).where(eq(usersTable.id, user.id)).for("update");
    if (!current?.email || current.email !== user.email || current.emailVerified ||
        current.deletedAt || (!current.isActive && !current.activationPending)) return null;
    const token = await issueEmailVerificationToken(current.email, tx);
    await tx.update(usersTable).set({ emailVerificationToken: null }).where(eq(usersTable.id, current.id));
    return token;
  });
  if (!verificationToken) {
    res.json(acceptedRequest);
    return;
  }

  const email=user.email || "";
  const sent=await sendRegistrationVerification(email,verificationToken,true).catch(()=>false);
  if (!sent) console.warn("[registration] Verification resend not confirmed by relay");
  if (req.user?.id===user.id || ownsRegistrationReceipt(req,email)) {
    res.json({verificationSent:sent});
    return;
  }
  res.json(acceptedRequest);
});

async function handleLogout(req: Request, res: Response) {
  res.clearCookie(ADMIN_MFA_CHALLENGE_COOKIE, { path: "/", httpOnly: true, secure: true, sameSite: "strict" });
  const sid = getSessionId(req);
  if (req.user) {
    await logAudit(req.user.id, "auth.logout", "user", req.user.id, {}, req.ip);
  }
  await clearSession(res, sid, req);
  res.status(204).end();
}

router.post("/auth/logout", handleLogout);

export default router;
