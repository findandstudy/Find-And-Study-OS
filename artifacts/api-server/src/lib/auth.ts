import { Request, Response, NextFunction } from "express";
import { db, auditLogsTable, usersTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { isScopeList } from "./apiToken";
import { applyPermissionOverrides, getEffectivePermissionSet } from "./permissions";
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
  if (req.user.isActive !== true || !Number.isSafeInteger(req.user.id) || req.user.id <= 0) {
    res.status(403).json({ error: "Account is pending activation. Contact your administrator." });
    return false;
  }
  return true;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (activeActor(req, res)) next();
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!activeActor(req, res)) return;
    if (!roles.includes(req.user.role)) {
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
      const [staffUser] = await db.select({ agentStaffPermissions: usersTable.agentStaffPermissions, overrides: usersTable.permissionOverrides })
        .from(usersTable)
        .where(and(eq(usersTable.id, req.user.id), eq(usersTable.role, "agent_staff"),
          eq(usersTable.isActive, true), isNull(usersTable.deletedAt)));
      const perms = staffUser?.agentStaffPermissions;
      const allowed = applyPermissionOverrides(Array.isArray(perms) ? perms : [],
        staffUser?.overrides as Record<string, boolean> | null);
      if (!Array.isArray(perms) || !requiredPerms.length
        || !requiredPerms.every(p => p.length > 0 && perms.includes(p) && allowed.has(p))) {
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
      const ok = required.length > 0 && required.every(p => p.length > 0 && have.has(p));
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
    action,
    resource,
    resourceId,
    changes: changes ? JSON.stringify(changes) : null,
    ipAddress: ipAddress || null,
  }).then(() => undefined).catch((err) => {
    // Legacy callers that intentionally treat audit as diagnostic remain
    // non-throwing. High-impact callers await this promise so the insert is no
    // longer deferred beyond the request lifecycle.
    logOperationalError("audit.write_failed", err);
  });
}
