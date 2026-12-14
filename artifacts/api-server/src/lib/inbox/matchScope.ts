import type { Request } from "express";
import { agentsTable, branchesTable, db, leadsTable, studentsTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { activeAgencyBranches } from "../branchAssignment";
import { canAccessAssignedRecord } from "../permissions";
import { isAgentSourcedAndBlockedForStaff } from "../rbac/agentSourceScope";
import { isAdminRole } from "../roles";
import type { IdentityCandidate } from "./identityResolver";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor = NonNullable<Request["user"]>;
type Target = Pick<IdentityCandidate, "type" | "id">;

export async function currentAgencyBranches(tx: Tx, id: number) {
  const [agency] = await tx.select({ id: agentsTable.id, parent: agentsTable.parentAgentId })
    .from(agentsTable).where(and(eq(agentsTable.id, id), isNull(agentsTable.deletedAt),
      eq(agentsTable.status, "active"))).for("share");
  if (!agency) return [];
  const branches = await activeAgencyBranches(tx, id);
  if (!agency.parent) return branches;
  const [parent] = await tx.select({ id: agentsTable.id }).from(agentsTable).where(and(
    eq(agentsTable.id, agency.parent), isNull(agentsTable.deletedAt), eq(agentsTable.status, "active"),
    isNull(agentsTable.parentAgentId),
  )).for("share");
  if (!parent) return [];
  const allowed = await activeAgencyBranches(tx, parent.id);
  return branches.filter(branch => allowed.includes(branch));
}

// Even an exact search result is only a hint. Resolve all display data from
// the locked, visible record. The same scope guards manual linking and 409s.
export async function visibleMatch(tx: Tx, actor: Actor, grants: Set<string>, target: Target) {
  const { type, id } = target;
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) return null;
  const admin = isAdminRole(actor.role);
  if (!grants.has(type + "s.view")) return null;
  if (type === "agent") {
    const [agent] = await tx.select().from(agentsTable)
      .where(eq(agentsTable.id, id)).for("share");
    if (!agent || (!admin && !canAccessAssignedRecord(grants, agent.assignedStaffId, actor.id))) return null;
    const branches = await currentAgencyBranches(tx, id);
    if (!branches.length || (actor.role !== "super_admin" && (!actor.branchId || !branches.includes(actor.branchId)))) return null;
    return { type, id, branchId: actor.role === "super_admin" ? null : actor.branchId, agentId: id,
      assignedToId: null, firstName: agent.firstName, lastName: agent.lastName,
      email: agent.email, phone: agent.phone, status: agent.status };
  }

  const table = type === "student" ? studentsTable : leadsTable;
  const [row] = await tx.select({ branchId: table.branchId, agentId: table.agentId, assignedToId: table.assignedToId,
    firstName: table.firstName, lastName: table.lastName, email: table.email, phone: table.phone,
    status: table.status }).from(table).where(and(eq(table.id, id), isNull(table.deletedAt))).for("share");
  if (!row?.branchId || (actor.role !== "super_admin" && row.branchId !== actor.branchId) ||
      isAgentSourcedAndBlockedForStaff(actor, row.agentId) ||
      (!admin && !canAccessAssignedRecord(grants, row.assignedToId, actor.id))) return null;
  const [branch] = await tx.select({ id: branchesTable.id }).from(branchesTable)
    .where(and(eq(branchesTable.id, row.branchId), isNull(branchesTable.archivedAt))).for("share");
  if (!branch || (row.agentId && !(await currentAgencyBranches(tx, row.agentId)).includes(branch.id))) return null;
  return { type, id, ...row };
}
