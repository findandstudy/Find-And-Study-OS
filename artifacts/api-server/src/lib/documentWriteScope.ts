import type { Request } from "express";
import { agencyAssignedStaffTable, agentBranchesTable, branchesTable, agentsTable, apiTokensTable, usersTable, type db } from "@workspace/db";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { applyPermissionOverrides, canAccessAssignedRecord } from "./permissions";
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
  subjects: Subject[], upload = false, applicationAgent?: number | null, applicationBranches: number[] = []) {
  const user = req.user!;
  if (subjects.some(s => !s.branchId)) throw new WriteAuthorityChanged();
  const required = new Set([...subjects.map(s => s.branchId!), ...applicationBranches]);
  if (required.size) {
    const active = await tx.select({ id: branchesTable.id }).from(branchesTable)
      .where(and(inArray(branchesTable.id, [...required]), isNull(branchesTable.archivedAt)))
      .orderBy(asc(branchesTable.id)).for("share");
    if (active.length !== required.size) throw new WriteAuthorityChanged();
  }
  if (user.role === "super_admin") return;
  if (!subjects.length) throw new WriteAuthorityChanged();
  if (user.role === "student") {
    if (!subjects.every(s => s.userId === user.id)) throw new WriteAuthorityChanged();
    return;
  }
  if (isStaffRole(user.role)) {
    if (applicationBranches.some(id => id !== user.branchId)) throw new WriteAuthorityChanged();
    const effective = new Set(grants);
    const needed = new Set<number>();
    for (const s of subjects) {
      if (s.branchId !== user.branchId) throw new WriteAuthorityChanged();
      if (isAdminRole(user.role) || canAccessAssignedRecord(effective, s.assignedToId, user.id)) continue;
      if (!s.agentId) throw new WriteAuthorityChanged();
      needed.add(s.agentId);
    }
    if (needed.size) {
      if (!user.branchId) throw new WriteAuthorityChanged();
      const rows = await tx.select({ id: agencyAssignedStaffTable.agentId }).from(agencyAssignedStaffTable)
        .innerJoin(agentsTable, eq(agentsTable.id, agencyAssignedStaffTable.agentId))
        .innerJoin(agentBranchesTable, eq(agentBranchesTable.agentId, agentsTable.id))
        .where(and(eq(agencyAssignedStaffTable.userId, user.id), inArray(agencyAssignedStaffTable.agentId, [...needed]),
          eq(agentBranchesTable.branchId, user.branchId), isNull(agentsTable.deletedAt),
          eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full")))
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
        !applyPermissionOverrides(staff.permissions as string[], staff.overrides as Record<string, boolean> | null).has("documents")) throw new WriteAuthorityChanged();
  }
  const agencies = await tx.select({ id: agentsTable.id, parent: agentsTable.parentAgentId,
    plan: agentsTable.planTier, flags: agentsTable.featureOverrides }).from(agentsTable)
    .where(and(user.role === "agent_staff" ? eq(agentsTable.id, user.managingAgentId!) : eq(agentsTable.userId, user.id),
      eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full"), isNull(agentsTable.deletedAt))).limit(2).for("share");
  if (agencies.length !== 1) throw new WriteAuthorityChanged();
  const [agency] = agencies;
  if ((user.role === "agent" && agency.parent !== null) || (user.role === "sub_agent" && agency.parent === null)) {
    throw new WriteAuthorityChanged();
  }
  if (agency.parent !== null) {
    const [parent] = await tx.select({ id: agentsTable.id }).from(agentsTable).where(and(
      eq(agentsTable.id, agency.parent), isNull(agentsTable.parentAgentId), eq(agentsTable.status, "active"),
      eq(agentsTable.accessTier, "full"), isNull(agentsTable.deletedAt))).for("share");
    if (!parent) throw new WriteAuthorityChanged();
  }
  if (upload && !resolveAgentFeatures(agency.plan, agency.flags).lead_document_upload) throw new WriteAuthorityChanged();
  const children = new Set<number>();
  for (const id of [...subjects.map(s => s.agentId), ...(applicationAgent === undefined ? [] : [applicationAgent])]) {
    if (!id) throw new WriteAuthorityChanged();
    if (id !== agency.id) children.add(id);
  }
  if (children.size) {
    if (agency.parent != null || user.role === "sub_agent") throw new WriteAuthorityChanged();
    const rows = await tx.select({ id: agentsTable.id }).from(agentsTable)
      .where(and(inArray(agentsTable.id, [...children]), eq(agentsTable.parentAgentId, agency.id),
        isNull(agentsTable.deletedAt), eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full")))
      .orderBy(asc(agentsTable.id)).for("share");
    if (rows.length !== children.size) throw new WriteAuthorityChanged();
  }

  // A direct user branch cannot substitute for a revoked agency link.
  const links = await tx.select({ id: agentBranchesTable.agentId, branch: agentBranchesTable.branchId })
    .from(agentBranchesTable).where(and(inArray(agentBranchesTable.agentId, [agency.id, ...children]),
      inArray(agentBranchesTable.branchId, [...required])))
    .orderBy(asc(agentBranchesTable.agentId), asc(agentBranchesTable.branchId)).for("share");
  const linked = (id: number, branch: number) => links.some(l => l.id === id && l.branch === branch);
  if ([...required].some(branch => !linked(agency.id, branch)) ||
      subjects.some(s => !linked(s.agentId!, s.branchId!)) ||
      (applicationAgent != null && applicationBranches.some(branch => !linked(applicationAgent, branch)))) {
    throw new WriteAuthorityChanged();
  }
}
