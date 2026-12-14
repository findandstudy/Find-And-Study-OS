import { db, usersTable, agentBranchesTable, branchesTable } from "@workspace/db";
import { getAgentRecord } from "./agentVisibility";
import { isAgentRole } from "./roles";
import { intakeBranchId } from "./branchAssignment";
import { and, eq, inArray, isNull, sql, type AnyColumn } from "drizzle-orm";

const SUPER_ROLES = new Set(["super_admin"]);

export function visibleRecordBranches(column: AnyColumn, branchIds: number[] | null) {
  if (branchIds === null) return undefined;
  return branchIds.length ? inArray(column, branchIds) : sql`false`;
}

type BranchContext = {
  branchId?: number | null;
  managingAgentId?: number | null;
};

function hasRequestBranchContext(context: BranchContext | undefined): context is BranchContext {
  return !!context && Object.prototype.hasOwnProperty.call(context, "branchId");
}

/**
 * Returns the list of branch IDs the user is allowed to see.
 * - super_admin → null (means: no scoping, see everything)
 * - any other role with a branch_id → [branchId]
 * - agents/sub_agents/agent_staff → all branches assigned to their agency
 *   via the agency's own active links, never a stale direct user branch
 * - users with no branch assigned → [] (sees nothing branch-scoped)
 */
export async function getVisibleBranchIds(
  userId: number,
  role: string,
  context?: BranchContext,
): Promise<number[] | null> {
  if (SUPER_ROLES.has(role)) return null;

  if (isAgentRole(role)) {
    const agency = await getAgentRecord(userId, role);
    if (!agency || (role === "agent_staff" && context && "managingAgentId" in context &&
        agency.id !== context.managingAgentId)) return [];
    const rows = await db.select({ id: branchesTable.id }).from(agentBranchesTable)
      .innerJoin(branchesTable, eq(agentBranchesTable.branchId, branchesTable.id))
      .where(and(eq(agentBranchesTable.agentId, agency.id), isNull(branchesTable.archivedAt),
        sql`exists (select 1 from agents child where child.id=${agency.id}
          and child.deleted_at is null and child.status='active' and child.access_tier='full'
          and child.parent_agent_id is not distinct from ${agency.parentAgentId}::integer
          and (child.parent_agent_id is null or exists (
            select 1 from agents parent join agent_branches pl on pl.agent_id=parent.id
            where parent.id=child.parent_agent_id and parent.parent_agent_id is null
              and parent.status='active' and parent.deleted_at is null and parent.access_tier='full'
              and pl.branch_id=${branchesTable.id})))`));
    return rows.map(row => row.id);
  }

  const user = hasRequestBranchContext(context) ? context : (await db.select({ branchId: usersTable.branchId })
    .from(usersTable).where(and(eq(usersTable.id, userId), eq(usersTable.role, role),
      eq(usersTable.isActive, true), isNull(usersTable.deletedAt))))[0];
  if (!user?.branchId) return [];
  const [branch] = await db.select({ id: branchesTable.id }).from(branchesTable)
    .where(and(eq(branchesTable.id, user.branchId), isNull(branchesTable.archivedAt)));
  return branch ? [branch.id] : [];
}

// A missing, ambiguous or out-of-scope selection must not fall back to the first branch.
export async function resolveCreateBranchId(
  userId: number,
  role: string,
  explicitBranchId?: number | null,
  context?: BranchContext,
): Promise<number | null> {
  if (explicitBranchId != null && (!Number.isSafeInteger(explicitBranchId) || explicitBranchId < 1 || explicitBranchId > 2147483647)) return null;
  const visible = await getVisibleBranchIds(userId, role, context);
  if (visible === null) {
    const target = explicitBranchId ?? intakeBranchId();
    if (!target) return null;
    const [branch] = await db.select({ id: branchesTable.id }).from(branchesTable)
      .where(and(eq(branchesTable.id, target), isNull(branchesTable.archivedAt)));
    return branch?.id ?? null;
  }
  const target = explicitBranchId ?? (visible.length === 1 ? visible[0] : intakeBranchId());
  return target && visible.includes(target) ? target : null;
}

export async function isInBranchScope(
  userId: number,
  userRole: string,
  recordBranchId: number | null,
  context?: BranchContext,
): Promise<boolean> {
  if (recordBranchId == null) return SUPER_ROLES.has(userRole);
  const visibleBranchIds = await getVisibleBranchIds(userId, userRole, context);
  if (visibleBranchIds === null) return true; // super_admin sees everything
  if (visibleBranchIds.length === 0) return false; // user has no branch assignments
  return visibleBranchIds.includes(recordBranchId);
}

export async function isAgentInScope(
  callerUserId: number,
  callerRole: string,
  agentId: number,
  context?: BranchContext,
): Promise<boolean> {
  const visible = await getVisibleBranchIds(callerUserId, callerRole, context);
  if (visible === null) return true; // super_admin
  if (visible.length === 0) return false;
  const links = await db
    .select({ branchId: agentBranchesTable.branchId })
    .from(agentBranchesTable)
    .where(eq(agentBranchesTable.agentId, agentId));
  if (links.length === 0) return false;
  const allowed = new Set(visible);
  return links.some(l => allowed.has(l.branchId));
}
