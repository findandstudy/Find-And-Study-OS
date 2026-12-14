import { db, agencyAssignedStaffTable, agentsTable, usersTable } from "@workspace/db";
import { and, eq, inArray, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import { activeAgencyBranches } from "./branchAssignment";
import { WriteAuthorityChanged } from "./writeAuthority";
import { recordId } from "./recordId";
import { STAFF_ROLES } from "@workspace/roles";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Assignment is a relationship, not a grant to bypass a branch. Re-check it
// on reads as well as writes, since either endpoint may have moved since.
export function validAgencyStaff(agentId: number | AnyColumn, staffId: number | AnyColumn, fullAccess = false) {
  return sql`exists (
    select 1 from agents a
    join agent_branches l on l.agent_id = a.id
    join branches b on b.id = l.branch_id and b.archived_at is null
    join users u on u.id = ${staffId}
    where a.id = ${agentId} and a.deleted_at is null
      ${fullAccess ? sql`and a.status = 'active' and a.access_tier = 'full'` : sql``}
      and u.is_active and u.deleted_at is null
      and u.role in (${sql.join(STAFF_ROLES.map(role => sql`${role}`), sql`, `)})
      and (u.role = 'super_admin' or u.branch_id = b.id)
  )`;
}

export async function lockAgencyStaff(tx: Tx, ids: number[], branches: number[]) {
  if (!branches.length || ids.some(id => !recordId(id))) throw new WriteAuthorityChanged();
  if (!ids.length) return;
  const rows = await tx.select({ id: usersTable.id }).from(usersTable).where(and(
    inArray(usersTable.id, ids), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
    inArray(usersTable.role, STAFF_ROLES), or(eq(usersTable.role, "super_admin"), inArray(usersTable.branchId, branches)),
  )).orderBy(usersTable.id).for("share");
  if (rows.length !== new Set(ids).size) throw new WriteAuthorityChanged();
}

export async function lockAgencyAssignmentTarget(tx: Tx, agentId: number, actor: { role: string; branchId?: number | null }) {
  const [agency] = await tx.select({ id: agentsTable.id }).from(agentsTable)
    .where(and(eq(agentsTable.id, agentId), isNull(agentsTable.deletedAt))).for("update");
  if (!agency) return null;
  const branches = await activeAgencyBranches(tx, agentId);
  if (!branches.length || (actor.role !== "super_admin" && branches.some(id => id !== actor.branchId))) return null;
  return branches;
}

export interface StaffEntry { userId: number; isPrimary?: boolean }

export interface NormalizedStaff {
  userId: number;
  isPrimary: boolean;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  avatarUrl: string | null;
  role: string | null;
}

export function parseStaffInput(input: unknown, fallbackPrimaryId?: number | null): StaffEntry[] | null {
  if (input == null) return fallbackPrimaryId == null ? [] : [{ userId: fallbackPrimaryId, isPrimary: true }];
  if (!Array.isArray(input) || input.length > 200) return null;
  const entries: StaffEntry[] = [];
  for (const item of input) {
    const uid = recordId(typeof item === "object" && item ? item.userId : item);
    if (!uid || (item?.isPrimary !== undefined && typeof item.isPrimary !== "boolean")) return null;
    entries.push({ userId: uid, isPrimary: item?.isPrimary ?? false });
  }
  return dedupeAndEnsurePrimary(entries);
}

function dedupeAndEnsurePrimary(list: StaffEntry[]): StaffEntry[] {
  const seen = new Map<number, StaffEntry>();
  for (const e of list) if (!seen.has(e.userId)) seen.set(e.userId, { ...e });
  const arr = Array.from(seen.values());
  if (arr.length === 0) return arr;
  const primaries = arr.filter(a => a.isPrimary);
  if (primaries.length === 0) arr[0].isPrimary = true;
  else if (primaries.length > 1) {
    let first = true;
    for (const a of arr) {
      if (a.isPrimary) {
        if (first) first = false;
        else a.isPrimary = false;
      }
    }
  }
  return arr;
}

/**
 * Replace the agency_assigned_staff rows for an agent with `staff`. Keeps
 * `agents.assigned_staff_id` synced to the primary user (back-compat for
 * notification/contract checkers). Pass empty array to clear all.
 */
export async function setAgencyStaff(agentId: number, staff: StaffEntry[], tx: Tx) {
  const normalized = dedupeAndEnsurePrimary(staff);
  const [agent] = await tx.select({ id: agentsTable.id }).from(agentsTable)
    .where(and(eq(agentsTable.id, agentId), isNull(agentsTable.deletedAt))).for("update");
  if (!agent) throw new WriteAuthorityChanged();
  await lockAgencyStaff(tx, normalized.map(s => s.userId), await activeAgencyBranches(tx, agentId));
  const primary = normalized.find(s => s.isPrimary)?.userId ?? null;
  await tx.delete(agencyAssignedStaffTable).where(eq(agencyAssignedStaffTable.agentId, agentId));
  if (normalized.length) {
    await tx.insert(agencyAssignedStaffTable).values(
      normalized.map(s => ({ agentId, userId: s.userId, isPrimary: !!s.isPrimary })),
    );
  }
  await tx.update(agentsTable).set({ assignedStaffId: primary }).where(eq(agentsTable.id, agentId));
  return primary;
}

/**
 * Read back-compat helper: if join-table list is empty, resolve the legacy
 * agents.assigned_staff_id scalar into a synthetic NormalizedStaff[]. This
 * keeps unmigrated rows rendering correctly.
 */
export async function getAgencyStaffWithLegacy(agentId: number, legacyStaffId: number | null): Promise<NormalizedStaff[]> {
  const list = await getAgencyStaff(agentId);
  if (list.length > 0 || !legacyStaffId) return list;
  const [u] = await db.select({
    id: usersTable.id,
    firstName: usersTable.firstName,
    lastName: usersTable.lastName,
    email: usersTable.email,
    phone: usersTable.phone,
    avatarUrl: usersTable.avatarUrl,
    role: usersTable.role,
  }).from(usersTable).where(and(eq(usersTable.id, legacyStaffId), validAgencyStaff(agentId, usersTable.id)));
  if (!u) return [];
  return [{
    userId: u.id,
    isPrimary: true,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    phone: u.phone,
    avatarUrl: u.avatarUrl,
    role: u.role,
  }];
}

/** Fetch normalized staff list for one agent (joined with user names). */
export async function getAgencyStaff(agentId: number): Promise<NormalizedStaff[]> {
  const rows = await db.select({
    userId: agencyAssignedStaffTable.userId,
    isPrimary: agencyAssignedStaffTable.isPrimary,
    firstName: usersTable.firstName,
    lastName: usersTable.lastName,
    email: usersTable.email,
    phone: usersTable.phone,
    avatarUrl: usersTable.avatarUrl,
    role: usersTable.role,
  })
    .from(agencyAssignedStaffTable)
    .leftJoin(usersTable, eq(agencyAssignedStaffTable.userId, usersTable.id))
    .where(and(eq(agencyAssignedStaffTable.agentId, agentId), validAgencyStaff(agentId, agencyAssignedStaffTable.userId)));
  return rows.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

/** Bulk fetch keyed by agentId. */
export async function getAgencyStaffMap(agentIds: number[]): Promise<Map<number, NormalizedStaff[]>> {
  const map = new Map<number, NormalizedStaff[]>();
  if (agentIds.length === 0) return map;
  const rows = await db.select({
    agentId: agencyAssignedStaffTable.agentId,
    userId: agencyAssignedStaffTable.userId,
    isPrimary: agencyAssignedStaffTable.isPrimary,
    firstName: usersTable.firstName,
    lastName: usersTable.lastName,
    email: usersTable.email,
    phone: usersTable.phone,
    avatarUrl: usersTable.avatarUrl,
    role: usersTable.role,
  })
    .from(agencyAssignedStaffTable)
    .leftJoin(usersTable, eq(agencyAssignedStaffTable.userId, usersTable.id))
    .where(and(inArray(agencyAssignedStaffTable.agentId, agentIds),
      validAgencyStaff(agencyAssignedStaffTable.agentId, agencyAssignedStaffTable.userId)));
  for (const r of rows) {
    const arr = map.get(r.agentId) || [];
    arr.push({
      userId: r.userId,
      isPrimary: r.isPrimary,
      firstName: r.firstName,
      lastName: r.lastName,
      email: r.email,
      phone: r.phone,
      avatarUrl: r.avatarUrl,
      role: r.role,
    });
    map.set(r.agentId, arr);
  }
  for (const [k, v] of map) v.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  return map;
}

/**
 * Return the agentIds for which the given user is listed in the agency's
 * assigned-staff join table. Used to extend a non-admin staff member's
 * read-only visibility into the students/applications belonging to the
 * agencies they are assigned to (Task #128). Notification recipient
 * resolution intentionally does NOT use this — agency membership grants
 * visibility only, never notification fanout.
 */
export async function getAgencyMemberAgentIds(userId: number): Promise<number[]> {
  if (!userId || isNaN(userId)) return [];
  const rows = await db.select({ agentId: agencyAssignedStaffTable.agentId })
    .from(agencyAssignedStaffTable)
    .where(and(eq(agencyAssignedStaffTable.userId, userId), validAgencyStaff(agencyAssignedStaffTable.agentId, userId, true)));
  const set = new Set<number>();
  for (const r of rows) if (r.agentId != null) set.add(r.agentId);
  return Array.from(set);
}

/**
 * Resolve the platform-side contact responsible for records originating from
 * an agency. A sub-agent inherits the first configured primary contact found
 * while walking up its parent chain. Only active internal staff accounts are
 * eligible; agency team members are intentionally excluded.
 */
export async function resolveAgencyPlatformAssignee(agentId: number): Promise<number | null> {
  const visited = new Set<number>();
  let currentId: number | null = agentId;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const [agent] = await db.select({
      id: agentsTable.id,
      parentAgentId: agentsTable.parentAgentId,
      assignedStaffId: agentsTable.assignedStaffId,
    }).from(agentsTable).where(eq(agentsTable.id, currentId));
    if (!agent) return null;

    const staff = await getAgencyStaffWithLegacy(agent.id, agent.assignedStaffId ?? null);
    const ordered = [...staff].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
    for (const candidate of ordered) {
      const [active] = await db.select({ id: usersTable.id }).from(usersTable).where(and(
        validAgencyStaff(agentId, usersTable.id),
        eq(usersTable.id, candidate.userId),
        eq(usersTable.isActive, true),
        isNull(usersTable.deletedAt),
        inArray(usersTable.role, STAFF_ROLES),
      ));
      if (active) return active.id;
    }
    currentId = agent.parentAgentId ?? null;
  }
  return null;
}

export function staffDisplayName(s: { firstName: string | null; lastName: string | null }): string {
  return [s.firstName, s.lastName].filter(Boolean).join(" ").trim();
}
