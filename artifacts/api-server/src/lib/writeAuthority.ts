import type { ErrorRequestHandler, Request } from "express";
import {
  db, usersTable, rolesTable, sessionsTable, DEFAULT_ROLE_PERMISSIONS, getAllPermissions,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { applyPermissionOverrides } from "./permissions";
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

  if (adminMfaRequired(actor)) await lockDirectSession(tx, req, actor);
  return { actor, permissions };
}

// A role, branch, agency or member switch can change while preflight is running.
// Keep the same actor and their current agency grant locked until the insert or replay ends.
export async function lockIntakeActor(tx: Tx, req: Request, action: "applications" | "course_finder" | "leads") {
  const { actor } = await lockActorGrants(tx, req, []);
  if (actor.role === "agent_staff") {
    const switches = Array.isArray(actor.agentStaffPermissions) ? actor.agentStaffPermissions : [];
    const allowed = applyPermissionOverrides(switches, actor.permissionOverrides as Record<string, boolean> | null);
    if (!switches.includes(action) || !allowed.has(action)) throw new WriteAuthorityChanged();
  }
  return actor;
}

export async function lockWriteActor(tx: Tx, req: Request, required: readonly string[]) {
  if (req.apiTokenAuth) throw new WriteAuthorityChanged();
  const { actor, permissions } = await lockActorGrants(tx, req, required);
  if (!adminMfaRequired(actor)) await lockDirectSession(tx, req, actor);
  return permissions;
}

async function lockDirectSession(tx: Tx, req: Request, actor: typeof usersTable.$inferSelect) {
  // Privileged writes require a fresh, first-party interactive session.
  const sid = req.cookies?.[SESSION_COOKIE];
  if (req.apiTokenAuth || typeof sid !== "string" || !sid || req.headers.authorization !== undefined) throw new WriteAuthorityChanged();
  const [row] = await tx.select().from(sessionsTable).where(eq(sessionsTable.sid, sid)).for("share");
  const data = row?.sess as unknown as SessionData | undefined;
  const now = Date.now();
  if (!row || row.userId !== actor.id || !data || data.originalSid !== undefined ||
      data.user?.id !== actor.id || data.user.role !== actor.role || (data.authority !== undefined && !sameSessionAuthority(data, actor)) ||
      !(row.expire.getTime() > now) || typeof data.issued_at !== "number" ||
      !Number.isSafeInteger(data.issued_at) || data.issued_at <= 0 || data.issued_at > now ||
      isAbsoluteSessionExpired(data.issued_at, now) || !await adminMfaSessionAllowed(actor, data, tx)) {
    throw new WriteAuthorityChanged();
  }
}
