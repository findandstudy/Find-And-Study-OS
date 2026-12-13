import type { Request } from "express";
import { agencyAssignedStaffTable, agentsTable, apiTokensTable, usersTable, type db } from "@workspace/db";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { hashToken, isScopeList } from "./apiToken";
import { extractBearerToken } from "./apiTokenAuth";
import { resolveAgentFeatures } from "./agentFeatures";
import { isAdminRole, isAgentRole, isStaffRole } from "./roles";
import { lockActorGrants, lockWriteActor, WriteAuthorityChanged } from "./writeAuthority";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Subject = { userId: number | null; agentId: number | null; branchId: number | null; assignedToId: number | null };

// The only machine write supported by tokenScopeGuard here is document ingestion.
// Check the exact credential again after waiting for the owner lock.
export async function lockDocumentActor(tx: Tx, req: Request, required: string[], upload = false) {
  const grants = isStaffRole(req.user!.role) ? required : [];
  if (!req.apiTokenAuth) return lockWriteActor(tx, req, grants);
  const token = extractBearerToken(req.headers.authorization);
  if (!upload || !token || !req.tokenScopes?.includes("documents:write")) throw new WriteAuthorityChanged();
  const { permissions } = await lockActorGrants(tx, req, grants);
  const [live] = await tx.select({ scopes: apiTokensTable.scopes, expiresAt: apiTokensTable.expiresAt })
    .from(apiTokensTable).where(and(eq(apiTokensTable.userId, req.user!.id),
      eq(apiTokensTable.tokenHash, hashToken(token)), isNull(apiTokensTable.revokedAt))).for("share");
  if (!live || (live.expiresAt && live.expiresAt.getTime() <= Date.now()) ||
      !isScopeList(live.scopes) || !live.scopes.includes("documents:write")) throw new WriteAuthorityChanged();
  return permissions;
}

// Caller holds the actor and student rows. Never rely on cached agency membership
// or a pre-upload record visibility decision to authorize a commit.
export async function lockDocumentSubjects(tx: Tx, req: Request, grants: ReadonlySet<string>,
  subjects: Subject[], upload = false, applicationAgent?: number | null) {
  const user = req.user!;
  if (user.role === "super_admin") return;
  if (!subjects.length) throw new WriteAuthorityChanged();
  if (user.role === "student") {
    if (!subjects.every(s => s.userId === user.id)) throw new WriteAuthorityChanged();
    return;
  }
  if (isStaffRole(user.role)) {
    const needed = new Set<number>();
    for (const s of subjects) {
      if (s.branchId != null && s.branchId !== user.branchId) throw new WriteAuthorityChanged();
      if (isAdminRole(user.role) || grants.has("records.view_others") || s.assignedToId === user.id ||
          (s.assignedToId === null && grants.has("records.view_unassigned"))) continue;
      if (!s.agentId) throw new WriteAuthorityChanged();
      needed.add(s.agentId);
    }
    if (needed.size) {
      const rows = await tx.select({ id: agencyAssignedStaffTable.agentId }).from(agencyAssignedStaffTable)
        .where(and(eq(agencyAssignedStaffTable.userId, user.id), inArray(agencyAssignedStaffTable.agentId, [...needed])))
        .orderBy(asc(agencyAssignedStaffTable.agentId)).for("share");
      if (new Set(rows.map(r => r.id)).size !== needed.size) throw new WriteAuthorityChanged();
    }
    return;
  }
  if (!isAgentRole(user.role)) throw new WriteAuthorityChanged();
  if (user.role === "agent_staff") {
    const [staff] = await tx.select({ permissions: usersTable.agentStaffPermissions, overrides: usersTable.permissionOverrides })
      .from(usersTable).where(eq(usersTable.id, user.id)).for("share");
    if (!user.managingAgentId || !Array.isArray(staff?.permissions) || !staff.permissions.includes("documents") ||
        (staff.overrides as Record<string, boolean> | null)?.documents === false) throw new WriteAuthorityChanged();
  }
  const agencies = await tx.select({ id: agentsTable.id, parent: agentsTable.parentAgentId,
    plan: agentsTable.planTier, flags: agentsTable.featureOverrides }).from(agentsTable)
    .where(and(user.role === "agent_staff" ? eq(agentsTable.id, user.managingAgentId!) : eq(agentsTable.userId, user.id),
      eq(agentsTable.status, "active"), isNull(agentsTable.deletedAt))).limit(2).for("share");
  if (agencies.length !== 1) throw new WriteAuthorityChanged();
  const [agency] = agencies;
  if (upload && !resolveAgentFeatures(agency.plan, agency.flags).lead_document_upload) throw new WriteAuthorityChanged();
  const children = new Set<number>();
  for (const id of [...subjects.map(s => s.agentId), ...(applicationAgent === undefined ? [] : [applicationAgent])]) {
    if (!id) throw new WriteAuthorityChanged();
    if (id !== agency.id) children.add(id);
  }
  if (!children.size) return;
  if (agency.parent != null || user.role === "sub_agent") throw new WriteAuthorityChanged();
  const rows = await tx.select({ id: agentsTable.id }).from(agentsTable)
    .where(and(inArray(agentsTable.id, [...children]), eq(agentsTable.parentAgentId, agency.id),
      isNull(agentsTable.deletedAt), eq(agentsTable.status, "active"))).orderBy(asc(agentsTable.id)).for("share");
  if (rows.length !== children.size) throw new WriteAuthorityChanged();
}
