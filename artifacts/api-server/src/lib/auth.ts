import { Request, Response, NextFunction } from "express";
import { db, auditLogsTable } from "@workspace/db";
import { crmRequired, crmActionAllowed, crmStudentTarget } from "./crmCeiling";
import { isScopeList } from "./apiToken";
import { currentMemberSwitches, getEffectivePermissionSet, matchesRequestPackage } from "./permissions";
import { diagnosticAuditFields } from "./diagnosticAudit";
import { logOperationalError } from "./operationalLog";

export type AuthUser = {
  id: number;
  replitId: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  role: string;
  avatarUrl: string | null;
  language: string;
  isActive: boolean;
};

function activeActor(req: Request, res: Response): req is Request & { user: NonNullable<Request["user"]> } {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return false;
  }
  if (!matchesRequestPackage(req.user) || req.user.isActive !== true || !Number.isSafeInteger(req.user.id) || req.user.id <= 0) {
    res.status(403).json({ error: "Account is pending activation. Contact your administrator." });
    return false;
  }
  return true;
}

// The CRM rollout is pinned to its own tenant. Other installations keep their
// existing authorization middleware until their signed packages are issued.
// This gate is additional to object, agent-switch, token, and transaction gates.
export function crmAction(first: string, ...others: string[]) {
  const alternatives = [first, ...others];
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!crmRequired()) return next();
    // These GETs have a separate anonymous projection. Never expose an
    // internal variant merely because a visitor has a valid session.
    if ((first === "optional.catalog" || first === "optional.editorial") && ["GET", "HEAD"].includes(req.method) && !req.apiTokenAuth &&
        !req.headers.authorization && !req.impersonatedSession &&
        (!req.user || !crmActionAllowed(req.user, alternatives))) {
      delete req.user;
      return next();
    }
    if (!activeActor(req, res)) return;
    if (alternatives.includes("student.self") &&
        (!["GET", "HEAD"].includes(req.method) ||
         (req.user.role === "student" && !crmStudentTarget(req.user, req.params.id)))) {
      res.status(403).json({ error: "Permission denied" });
      return;
    }
    if (!crmActionAllowed(req.user, alternatives)) {
      res.status(403).json({ error: "Permission denied" });
      return;
    }
    next();
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (activeActor(req, res)) next();
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!activeActor(req, res)) return;
    // A legacy role may narrow an approved request. It cannot establish
    // authority, including when a route composes this guard indirectly.
    if (!roles.includes(req.user.role) || (crmRequired() && !crmActionAllowed(req.user, ["session.self"]))) {
      res.status(403).json({ error: "Unauthorised action: Only an administrator can perform this action." });
      return;
    }
    next();
  };
}

export const AGENT_STAFF_PERMISSIONS = [
  "leads", "students", "applications", "documents",
  "course_finder", "messages", "commissions",
  "view_commission_amount", "view_service_fee",
] as const;

export function requireAgentStaffPermission(...requiredPerms: string[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!activeActor(req, res)) return;
    if (req.user.role !== "agent_staff") {
      next();
      return;
    }
    try {
      const allowed = await currentMemberSwitches(req.user);
      if (!requiredPerms.length || !requiredPerms.every(p => p.length > 0 && allowed.has(p))) {
        res.status(403).json({ error: "You do not have permission to access this resource" });
        return;
      }
    } catch (err) {
      logOperationalError("http.request_failed", err);
      res.status(500).json({ error: "Permission check failed" });
      return;
    }
    next();
  };
}

export async function optionalAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  next();
}

/**
 * Scope gate for API-token (Bearer) requests. Cookie/session requests are NOT
 * scope-limited here — they are governed by requireRole / requirePermission —
 * so for them this is a pass-through (no regression to session auth). For token
 * requests, every required scope must be present in req.tokenScopes.
 */
export function requireScope(...required: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.apiTokenAuth) {
      next();
      return;
    }
    const granted = req.tokenScopes;
    if (!isScopeList(granted) || !isScopeList(required) || !required.every(s => granted.includes(s))) {
      res.status(403).json({ error: "Insufficient token scope", required });
      return;
    }
    next();
  };
}

/**
 * Permission gate backed by the canonical resolver. Stored role permissions
 * are authoritative and per-user false overrides remain revocations; static
 * defaults are used only when the role has no database row.
 */
export function requirePermission(...required: string[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!activeActor(req, res)) return;
    try {
      const have = await getEffectivePermissionSet(req.user);
      const ok = required.length > 0 && required.every(p => p.length > 0 && have.has(p) &&
        (!crmRequired() || crmActionAllowed(req.user!, [p])));
      if (!ok) {
        res.status(403).json({ error: "You do not have permission to perform this action" });
        return;
      }
      next();
    } catch (err) {
      logOperationalError("http.request_failed", err);
      res.status(500).json({ error: "Permission check failed" });
    }
  };
}

export function logAudit(
  userId: number | null,
  action: string,
  resource: string,
  resourceId?: number,
  changes?: object,
  ipAddress?: string
): Promise<void> {
  return db.insert(auditLogsTable).values({
    userId,
    resourceId,
    ...diagnosticAuditFields(action, resource, changes, ipAddress),
  }).then(() => undefined).catch((err) => {
    // Legacy callers that intentionally treat audit as diagnostic remain
    // non-throwing. High-impact callers await this promise so the insert is no
    // longer deferred beyond the request lifecycle.
    logOperationalError("audit.write_failed", err);
  });
}
