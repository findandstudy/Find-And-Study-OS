import { type Request, type Response, type NextFunction } from "express";
import { db, usersTable, rolesTable, DEFAULT_ROLE_PERMISSIONS, getAllPermissions } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  clearSession,
  getSessionId,
  getSession,
  touchSession,
  sameSessionAuthority,
  SESSION_COOKIE,
  SESSION_TTL,
  type SessionUser,
} from "../lib/replitAuth";
import { getSessionCookieOptions } from "../lib/cookieOptions";
import { extractBearerToken, lookupApiToken } from "../lib/apiTokenAuth";
import { bindCrmCeiling, pendingSelf, pendingSelfRoute, registrationAccess, registrationLeadId, crmRequired, readCrmCeiling } from "../lib/crmCeiling";
import { agencyMemberSwitches, applyPermissionOverrides, bindRequestPackage, defaultRoleGrants } from "../lib/permissions";
import { getRemainingSessionCookieTtl, resolveSessionIssuedAt } from "../lib/sessionLifetime";
import { isAuthoritativeImpersonationParent } from "../lib/impersonationPolicy";
import { adminMfaSessionAllowed } from "../lib/adminMfa";
import { adminMfaRequired } from "../lib/adminMfaPolicy";

declare global {
  namespace Express {
    interface Request {
      isAuthenticated(): this is AuthedRequest;
      user?: SessionUser | undefined;
      // Scopes granted to the API token that authenticated this request.
      // Undefined for cookie/session requests (those are gated by role/perms).
      tokenScopes?: string[] | undefined;
      // True when the request authenticated via an "Authorization: Bearer"
      // API token rather than a session cookie. Used to bypass CSRF and to
      // switch on scope enforcement.
      apiTokenAuth?: boolean | undefined;
      impersonatedSession?: boolean;
    }

    interface AuthedRequest {
      user: SessionUser;
    }
  }
}

// Only Super Admin bypasses the versioned/configured role package. Admin must
// receive the same effective permission projection as every other role.
const ADMINISH_ROLES = new Set(["super_admin"]);

async function resolveRolePerms(role: string, fromRequest?: unknown): Promise<unknown> {
  if (fromRequest !== undefined) return fromRequest === null ? defaultRoleGrants(role) : fromRequest;
  const [row] = await db.select({ permissions: rolesTable.permissions })
    .from(rolesTable).where(eq(rolesTable.name, role));
  return row ? row.permissions : Object.hasOwn(DEFAULT_ROLE_PERMISSIONS, role) ? defaultRoleGrants(role) : undefined;
}

// Do not serialize the request's authority or import permissions from the
// session payload. The same ceiling applies to interactive and API requests.
async function enrichWithEffectivePerms(
  user: SessionUser,
  dbUser: typeof usersTable.$inferSelect,
  permissionsFromAuthQuery?: unknown,
  directStudent=false,
): Promise<boolean> {
  Object.defineProperties(user, {
    branchId: { value: dbUser.branchId, enumerable: false },
    managingAgentId: { value: dbUser.managingAgentId, enumerable: false },
  });
  if (ADMINISH_ROLES.has(user.role)) {
    // The central role starts from the complete catalogue, but an explicit
    // denial must take effect even if the signed upper bound still includes it.
    const grants = applyPermissionOverrides(getAllPermissions(), dbUser.permissionOverrides as Record<string, boolean> | null);
    if (!await bindCrmCeiling(user,dbUser,grants,new Set())) return false;
    bindRequestPackage(user, grants, new Set());
    return true;
  }
  const rolePerms = await resolveRolePerms(user.role, permissionsFromAuthQuery);
  const recognized = permissionsFromAuthQuery !== null || Object.hasOwn(DEFAULT_ROLE_PERMISSIONS, user.role);
  const effective = !recognized || !Array.isArray(rolePerms) ? new Set<string>() :
    applyPermissionOverrides(rolePerms, dbUser.permissionOverrides as Record<string, boolean> | null);
  const member = user.role === "agent_staff" && !!dbUser.managingAgentId;
  const switches = member ? agencyMemberSwitches(dbUser.agentStaffPermissions,dbUser.permissionOverrides) : new Set<string>();
  if (!await bindCrmCeiling(user,dbUser,effective,switches,directStudent)) return false;
  const current = bindRequestPackage(user,effective,switches);
  Object.defineProperty(user, "effectivePermissions", {
    value: Object.freeze(current.grants), enumerable: false,
  });
  user.agentStaffPermissions = [...current.grants, ...current.switches];
  return true;
}

async function fetchDbUser(id: number): Promise<{
  dbUser: typeof usersTable.$inferSelect;
  rolePermissions: unknown;
} | null> {
  const [row] = await db
    .select({
      dbUser: usersTable,
      storedRole: rolesTable.name,
      rolePermissions: rolesTable.permissions,
    })
    .from(usersTable)
    .leftJoin(rolesTable, eq(usersTable.role, rolesTable.name))
    .where(eq(usersTable.id, id));
  if (!row) return null;
  return {
    dbUser: row.dbUser,
    // null means there is no stored role row and the static default applies.
    rolePermissions: row.storedRole === null ? null : (row.rolePermissions ?? []),
  };
}

function buildSessionUser(dbUser: typeof usersTable.$inferSelect): SessionUser {
  const result: SessionUser = {
    id: dbUser.id,
    replitId: dbUser.replitId || `local-${dbUser.id}`,
    email: dbUser.email,
    firstName: dbUser.firstName,
    lastName: dbUser.lastName,
    role: dbUser.role,
    avatarUrl: dbUser.avatarUrl,
    language: dbUser.language,
    isActive: dbUser.isActive,
    emailVerified: dbUser.emailVerified,
    phone: dbUser.phone,
  };
  return result;
}

// A restricted student can still load the site, sign out and open the
// read-only profile. The renderer must see only an anonymous request.
// Only the public branding endpoints are needed for the sign-in screen.
export function anonymousStudentPage(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return false;
  if (/^\/api(?:\/|$)/i.test(path)) {
    return path === "/api/settings/branding" || path === "/api/settings/branding/logo";
  }
  return !/^\/admin\/agent-team-preview(?:\/|$)/i.test(path);
}

export async function authMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  req.isAuthenticated = function (this: Request) {
    return this.user != null;
  } as Request["isAuthenticated"];

  // Bearer API token takes precedence over the session cookie when present.
  // A malformed/unknown/expired/revoked token is rejected outright (401) rather
  // than silently falling back to session auth, which would be surprising and
  // could mask a bad credential.
  const bearer = extractBearerToken(req.headers.authorization);
  if (bearer) {
    const result = await lookupApiToken(bearer);
    if (!result) {
      res.status(401).json({ error: "Invalid or expired API token" });
      return;
    }
    if (adminMfaRequired(result.dbUser)) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.user = buildSessionUser(result.dbUser);
    if (!await enrichWithEffectivePerms(req.user, result.dbUser)) {
      res.status(403).json({ error:"Permission denied", code:"PACKAGE_REQUIRED" });
      return;
    }
    req.tokenScopes = result.scopes;
    req.apiTokenAuth = true;
    next();
    return;
  }

  // These top-level Vite bundles are already public, immutable and identical
  // for every session. Avoid a session/role lookup for every parallel import.
  // The existing static handler still owns file resolution and missing-file 404s.
  if (req.headers.authorization === undefined &&
      (req.method === "GET" || req.method === "HEAD") &&
      /^\/assets\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,220}-[A-Za-z0-9_-]{8}\.(?:js|css)$/.test(req.path)) {
    next();
    return;
  }

  // Profile photos use the same revocable session and scope as other private files.
  const sid = getSessionId(req);
  if (!sid) {
    next();
    return;
  }

  const session = await getSession(sid);
  if (!session?.user?.id) {
    await clearSession(res, sid, req);
    next();
    return;
  }

  if (session.originalSid) {
    req.impersonatedSession = true;
    const parentSession = await getSession(session.originalSid);
    const parentAuthRow = parentSession?.user?.id
      ? await fetchDbUser(parentSession.user.id)
      : null;
    const parentStillAuthoritative = isAuthoritativeImpersonationParent(
      { userId: session.user.id, issuedAt: session.issued_at },
      parentSession?.user?.id
        ? {
            userId: parentSession.user.id,
            role: parentSession.user.role,
            issuedAt: parentSession.issued_at,
            originalSid: parentSession.originalSid,
          }
        : null,
      parentAuthRow
        ? {
            id: parentAuthRow.dbUser.id,
            role: parentAuthRow.dbUser.role,
            isActive: parentAuthRow.dbUser.isActive === true,
            isDeleted: parentAuthRow.dbUser.deletedAt !== null,
          }
        : null,
    );
    if (!parentStillAuthoritative || (crmRequired() && (!parentAuthRow ||
      !await db.transaction(tx=>readCrmCeiling(tx,parentAuthRow.dbUser)))) || (parentAuthRow && parentSession
      && (!sameSessionAuthority(parentSession, parentAuthRow.dbUser) || !await adminMfaSessionAllowed(parentAuthRow.dbUser, parentSession)))) {
      await clearSession(res, sid, req);
      next();
      return;
    }
  }

  const authUserRow = await fetchDbUser(session.user.id);
  if (!authUserRow) {
    await clearSession(res, sid, req);
    next();
    return;
  }
  const { dbUser, rolePermissions } = authUserRow;

  // A new role must be bound to a newly authenticated session.
  if (session.user.role !== dbUser.role || !sameSessionAuthority(session, dbUser)) {
    await clearSession(res, sid, req);
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  // a) Soft-deleted account
  if (dbUser.deletedAt !== null) {
    await clearSession(res, sid, req);
    res.status(401).json({ error: "Account not found" });
    return;
  }

  // b) Deactivated account. A public-application student may log in only to
  // finish email verification; the central student verification gate keeps the
  // rest of the API closed until verification activates the account.
  const isPublicApplyPendingVerification = (
    dbUser.role === "student"
    && dbUser.createdFromSource === "public_apply"
    && dbUser.activationPending
    && dbUser.emailVerified === false
    && Boolean(dbUser.passwordHash)
  );
  if (dbUser.isActive !== true && !isPublicApplyPendingVerification) {
    await clearSession(res, sid, req);
    res.status(403).json({ error: "Account deactivated" });
    return;
  }

  if (!await adminMfaSessionAllowed(dbUser, session)) {
    await clearSession(res, sid, req);
    next();
    return;
  }

  // Delegated viewing cannot authorize commands under the target identity.
  const leaveSession = req.method === "POST" &&
    (req.path === "/api/auth/logout" || req.path === "/api/agents/me/return-to-agent");
  if (req.impersonatedSession && !leaveSession && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    res.status(403).json({ error: "A direct user session is required" });
    return;
  }

  req.user = buildSessionUser(dbUser);
  if (registrationLeadId(dbUser.createdFromSource) && !leaveSession) {
    res.set("Cache-Control", "private, no-store");
    if (anonymousStudentPage(req.method, req.path) ||
        (req.method === "GET" && (/^\/api\/public\/programs\/[1-9]\d*\/document-requirements$/.test(req.path) ||
          ["/api/catalog-options","/api/public/countries","/api/public/ai/document-provider-policy"].includes(req.path))) ||
        (req.method === "POST" && ["/api/public/student-registration/matches","/api/public/documents/merge-parts",
          "/api/public/ai/extract-document"].includes(req.path))) {
      delete req.user;
      next();
      return;
    }
    const self = req.method === "GET" && req.path === "/api/auth/me";
    const submit = req.method === "POST" && req.path === "/api/auth/registration/submit";
    if ((self || submit) && !req.impersonatedSession && !req.headers.authorization &&
        session.authority?.branchId === dbUser.branchId && session.user.email === dbUser.email) {
      const access = await db.transaction(tx => registrationAccess(tx, dbUser));
      if (access) {
        if (self) res.json({ ...req.user, ...access, isImpersonating:false, originalUserId:null });
        else next(); // CSRF check and a second ownership check under the submit transaction.
        return;
      }
    }
    if (self) await clearSession(res, sid, req);
    res.status(403).json({ error:"Registration access required" });
    return;
  }
  const directStudent = dbUser.role === "student" && dbUser.createdFromSource === "student_registration" &&
    !req.impersonatedSession && !req.headers.authorization && session.user.emailVerified === true &&
    session.user.email === dbUser.email && session.authority?.branchId === dbUser.branchId &&
    session.authority?.managingAgentId === null;
  if (!isPublicApplyPendingVerification && !leaveSession && !await enrichWithEffectivePerms(req.user,dbUser,rolePermissions,directStudent)) {
    res.set("Cache-Control","private, no-store");
    if (dbUser.role === "student" && !req.impersonatedSession && !req.headers.authorization &&
        anonymousStudentPage(req.method, req.path)) {
      delete req.user;
      next();
      return;
    }
    if (pendingSelfRoute(req.method,req.path,!!req.impersonatedSession || !!req.headers.authorization)) {
      const profile=await pendingSelf(dbUser);
      if (profile) {
        const self=req.path==="/api/auth/me" ? {...req.user,permissions:[],isImpersonating:false,originalUserId:null} : profile;
        res.json({...self,accessMode:"self_read_only"});
        return;
      }
    }
    // Revocation ends the old session. Do not discard a verified student's
    // limited session merely because an older client polled another endpoint.
    if (dbUser.role !== "student" || req.impersonatedSession || req.path === "/api/auth/me") {
      await clearSession(res, sid, req);
    }
    res.status(403).json({ error:"Permission denied", code:"PACKAGE_REQUIRED" });
    return;
  }

  // The helper throttles PostgreSQL writes to once per session per five
  // minutes while user status/role remains checked on every request.
  setImmediate(() => {
    touchSession(sid, resolveSessionIssuedAt(session.issued_at), session).catch(() => {});
  });

  // Slide the BROWSER cookie expiry forward to match the server-side session.
  // Without this, the cookie's maxAge is fixed at login time (30 min) and
  // disappears even though the user is actively using the app — leading to
  // unexpected 401 "Authentication required" errors on the next mutation.
  const remainingCookieTtl = getRemainingSessionCookieTtl(
    resolveSessionIssuedAt(session.issued_at),
    SESSION_TTL,
  );
  res.cookie(SESSION_COOKIE, sid, getSessionCookieOptions(req, remainingCookieTtl));

  next();
}
