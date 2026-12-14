import { db, agentsTable, usersTable, rolesTable, DEFAULT_ROLE_PERMISSIONS } from "@workspace/db";
import { and, eq, getTableColumns, isNull, isNotNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { agencyMemberSwitches, applyPermissionOverrides } from "./permissions";
import { isAgentRole } from "./roles";

const owner = alias(agentsTable, "agency_owner");
const parent = alias(agentsTable, "agency_parent");
const active = (a: typeof agentsTable | typeof owner | typeof parent) =>
  and(eq(a.status, "active"), eq(a.accessTier, "full"), isNull(a.deletedAt),
    sql`exists (select 1 from agent_branches ab join branches b on b.id = ab.branch_id
      where ab.agent_id = ${a.id} and b.archived_at is null)`);

// An active branch on each side alone is insufficient. The two active
// links must refer to the same office, including when a notice has no ID.
const sharedBranch = (a: typeof agentsTable | typeof owner | typeof parent, other: import("drizzle-orm/pg-core").AnyPgColumn,
  branchId?: number | null) =>
  sql`exists (select 1 from agent_branches child_link join agent_branches parent_link
    on parent_link.branch_id=child_link.branch_id join branches b on b.id=child_link.branch_id
    where child_link.agent_id=${a.id} and parent_link.agent_id=${other} and b.archived_at is null
      ${branchId == null ? sql`` : sql`and b.id=${branchId}`})`;

// Resolve membership and the two supported levels in one statement. A cached
// parent/child list would survive reassignment or suspension on another worker.
function currentAgency(userId: number, role: string) {
  const member = role === "agent_staff";
  return db.select(getTableColumns(owner)).from(usersTable)
    .innerJoin(owner, member ? eq(owner.id, usersTable.managingAgentId) : eq(owner.userId, usersTable.id))
    .leftJoin(parent, eq(parent.id, owner.parentAgentId))
    .where(and(
      eq(usersTable.id, userId), eq(usersTable.role, role), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
      active(owner),
      member ? undefined : role === "agent" ? isNull(owner.parentAgentId) : isNotNull(owner.parentAgentId),
      member ? undefined : sql`not exists (select 1 from agents duplicate where duplicate.user_id = ${usersTable.id}
        and duplicate.deleted_at is null and duplicate.id <> ${owner.id})`,
      or(isNull(owner.parentAgentId), and(isNotNull(parent.id), active(parent), isNull(parent.parentAgentId), sharedBranch(owner, parent.id))),
    ));
}

export async function getAgentVisibleIds(userId: number, userRole: string): Promise<number[]> {
  if (!Number.isSafeInteger(userId) || userId <= 0 || !isAgentRole(userRole)) return [];
  const mine = currentAgency(userId, userRole).as("my_agency");
  const rows = await db.select({ id: agentsTable.id, own: mine.id }).from(mine)
    .innerJoin(agentsTable, and(active(agentsTable), or(
      eq(agentsTable.id, mine.id),
      and(isNull(mine.parentAgentId), eq(agentsTable.parentAgentId, mine.id), sharedBranch(agentsTable, mine.id)),
    )));
  if (!rows.length) return [];
  return [rows[0].own, ...rows.filter(r => r.id !== r.own).map(r => r.id)];
}

export async function getAgentRecord(userId: number, userRole: string) {
  if (!Number.isSafeInteger(userId) || userId <= 0 || !isAgentRole(userRole)) return null;
  const [record] = await currentAgency(userId, userRole);
  return record ?? null;
}

export async function getManagingAgentId(userId: number, userRole: string): Promise<number | null> {
  return (await getAgentRecord(userId, userRole))?.id ?? null;
}

// CRM notices only go to the current agency and its direct parent.
// Do not reuse a previous event's audience after a move or permission change.
export async function getAgentNotificationRecipientIds(
  agentId: number, resource?: { branchId: number | null; permission: "applications" | "students" | "leads" | "documents" },
): Promise<number[]> {
  if (!Number.isSafeInteger(agentId) || agentId <= 0 || (resource && !resource.branchId)) return [];
  const permission = resource?.permission ?? "applications";
  const rows = await db.select({
    id: usersTable.id, role: usersTable.role,
    switches: usersTable.agentStaffPermissions, overrides: usersTable.permissionOverrides,
    packageName: rolesTable.name, packageGrants: rolesTable.permissions,
  }).from(owner)
    .leftJoin(parent, eq(parent.id, owner.parentAgentId))
    .innerJoin(agentsTable, or(eq(agentsTable.id, owner.id), eq(agentsTable.id, parent.id)))
    .innerJoin(usersTable, or(
      and(eq(usersTable.managingAgentId, agentsTable.id), eq(usersTable.role, "agent_staff")),
      and(eq(usersTable.id, agentsTable.userId), or(
        and(isNull(agentsTable.parentAgentId), eq(usersTable.role, "agent")),
        and(isNotNull(agentsTable.parentAgentId), eq(usersTable.role, "sub_agent")),
      )),
    ))
    .leftJoin(rolesTable, eq(rolesTable.name, usersTable.role))
    .where(and(
      resource && sql`exists (select 1 from agent_branches origin_link join agent_branches target_link
        on target_link.branch_id=origin_link.branch_id join branches b on b.id=origin_link.branch_id
        where origin_link.agent_id=${owner.id} and target_link.agent_id=${agentsTable.id}
          and b.id=${resource.branchId} and b.archived_at is null)`,
      eq(owner.id, agentId), active(owner), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
      or(isNull(owner.parentAgentId), and(isNotNull(parent.id), active(parent), isNull(parent.parentAgentId), sharedBranch(owner, parent.id, resource?.branchId))),
    ));
  return [...new Set(rows.filter(row => {
    const overrides = row.overrides as Record<string, boolean> | null;
    const grants = row.packageName == null ? DEFAULT_ROLE_PERMISSIONS[row.role] : row.packageGrants;
    if (!Array.isArray(grants) || !applyPermissionOverrides(grants, overrides).has(permission + ".view")) return false;
    return row.role !== "agent_staff" || agencyMemberSwitches(row.switches, overrides).has(permission);
  }).map(row => row.id))];
}
