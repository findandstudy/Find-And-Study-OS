import type { ErrorRequestHandler, Request } from "express";
import {
  db, usersTable, apiTokensTable, rolesTable, sessionsTable, DEFAULT_ROLE_PERMISSIONS, getAllPermissions,
} from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { hashToken, isScopeList, SCOPE_PERMISSIONS } from "./apiToken";
import { extractBearerToken } from "./apiTokenAuth";
import { isAdminRole } from "./roles";
import { agencyMemberSwitches, applyPermissionOverrides } from "./permissions";
import { SESSION_COOKIE, sameSessionAuthority, type SessionData } from "./replitAuth";
import { isAbsoluteSessionExpired } from "./sessionLifetime";
import { adminMfaSessionAllowed } from "./adminMfa";
import { adminMfaRequired } from "./adminMfaPolicy";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class WriteAuthorityChanged extends Error {}

export const handleWriteAuthorityError: ErrorRequestHandler = (err, _req, res, next) => {
  if (!(err instanceof WriteAuthorityChanged)) return next(err);
  res.status(403).json({ error: "Permission denied", code: "WRITE_AUTHORITY_CHANGED" });
};

/** The route authenticates and checks the resource first. Keep the actor and
 * current grant locked through the business write and its audit, including
 * when an administrator revoked access after the initial request check. */
export async function lockActorGrants(tx: Tx, req: Request, required: readonly string[]) {
  const user = req.user;
  if (!user || !user.isActive) throw new WriteAuthorityChanged();
  const [actor] = await tx.select().from(usersTable).where(eq(usersTable.id, user.id)).for("share");
  if (!actor || actor.isActive !== true || actor.deletedAt !== null || actor.role !== user.role ||
      actor.branchId !== (user.branchId ?? null) || actor.managingAgentId !== (user.managingAgentId ?? null)) {
    throw new WriteAuthorityChanged();
  }

  const permissions = new Set<string>();
  if (actor.role === "super_admin") {
    for (const permission of getAllPermissions()) permissions.add(permission);
  } else {
    const [role] = await tx.select({ permissions: rolesTable.permissions }).from(rolesTable)
      .where(eq(rolesTable.name, actor.role)).for("share");
    const grants = role ? ((role.permissions as string[] | null) ?? []) : (DEFAULT_ROLE_PERMISSIONS[actor.role] ?? []);
    for (const permission of applyPermissionOverrides(grants, actor.permissionOverrides as Record<string, boolean> | null)) permissions.add(permission);
  }
  if (!required.every(permission => permissions.has(permission))) throw new WriteAuthorityChanged();

  if (!req.apiTokenAuth || adminMfaRequired(actor)) await lockDirectSession(tx, req, actor);
  return { actor, permissions };
}

// A role, branch, agency or member switch can change while preflight is running.
// Keep the same actor and their current agency grant locked until the insert or replay ends.
export async function lockIntakeActor(tx: Tx, req: Request, action: "applications" | "course_finder" | "leads") {
  const grants = action === "leads" ? ["leads.create"] : SCOPE_PERMISSIONS["applications:write"];
  const selfApply = action === "course_finder" && req.user?.role === "student";
  const { actor } = await lockActorGrants(tx, req, selfApply ? [] : grants);
  if (req.apiTokenAuth) {
    if (action !== "applications") throw new WriteAuthorityChanged();
    await lockTokenGrant(tx, req, "applications:write");
  }
  if (actor.role === "agent_staff") {
    const enabled = agencyMemberSwitches(actor.agentStaffPermissions, actor.permissionOverrides);
    if (!enabled.has(action) || (action === "course_finder" &&
        (!enabled.has("students") || !enabled.has("applications")))) throw new WriteAuthorityChanged();
  }
  return actor;
}

export async function lockWriteActor(tx: Tx, req: Request, required: readonly string[]) {
  if (req.apiTokenAuth) throw new WriteAuthorityChanged();
  const { permissions } = await lockActorGrants(tx, req, required);
  return permissions;
}

// Only the two intake endpoints exposed by tokenScopeGuard accept machine writes.
// Both the owner grants and the exact credential must still be current at commit.
export async function lockTokenGrant(tx: Tx, req: Request, scope: "documents:write" | "applications:write") {
  const token = extractBearerToken(req.headers.authorization);
  if (!req.apiTokenAuth || !req.user || !isAdminRole(req.user.role) || !token ||
      !req.tokenScopes?.includes(scope)) throw new WriteAuthorityChanged();
  const [live] = await tx.select({ scopes: apiTokensTable.scopes, expiresAt: apiTokensTable.expiresAt })
    .from(apiTokensTable).where(and(eq(apiTokensTable.userId, req.user.id),
      eq(apiTokensTable.tokenHash, hashToken(token)), isNull(apiTokensTable.revokedAt))).for("share");
  if (!live || (live.expiresAt && !(live.expiresAt.getTime() > Date.now())) ||
      !isScopeList(live.scopes) || !live.scopes.includes(scope)) throw new WriteAuthorityChanged();
}

async function lockDirectSession(tx: Tx, req: Request, actor: typeof usersTable.$inferSelect) {
  // Privileged writes require a fresh, first-party interactive session.
  const sid = req.cookies?.[SESSION_COOKIE];
  if (req.apiTokenAuth || typeof sid !== "string" || !sid || req.headers.authorization !== undefined) throw new WriteAuthorityChanged();
  const [row] = await tx.select().from(sessionsTable).where(eq(sessionsTable.sid, sid)).for("share");
  const data = row?.sess as unknown as SessionData | undefined;
  const now = Date.now();
  if (!row || row.userId !== actor.id || !data || data.originalSid !== undefined ||
      data.user?.id !== actor.id || data.user.role !== actor.role || !sameSessionAuthority(data, actor) ||
      !(row.expire.getTime() > now) || typeof data.issued_at !== "number" ||
      !Number.isSafeInteger(data.issued_at) || data.issued_at <= 0 || data.issued_at > now ||
      isAbsoluteSessionExpired(data.issued_at, now) || !await adminMfaSessionAllowed(actor, data, tx)) {
    throw new WriteAuthorityChanged();
  }
}
