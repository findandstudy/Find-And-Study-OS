import type { Request } from "express";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { applicationsTable as apps, db, usersTable } from "@workspace/db";
import { STAFF_ROLES } from "./roles";
import { lockWriteActor, WriteAuthorityChanged } from "./writeAuthority";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor = NonNullable<Request["user"]>;

// Both an explicitly assigned application and one inheriting its student's
// assignee use the same effective assignment. A branch is always required.
export function staffCommandScope(actor: Actor, grants: ReadonlySet<string>, lock = false) {
  if (!(STAFF_ROLES as readonly string[]).includes(actor.role) || !grants.has("applications.view")) return sql`false`;
  const global = actor.role === "super_admin";
  const effective = sql`coalesce(${apps.assignedToId}, s.assigned_to_id)`;
  return and(isNull(apps.deletedAt), sql`exists (
    select 1 from students s join branches b on b.id=s.branch_id and b.archived_at is null
    where s.id=${apps.studentId} and s.deleted_at is null and s.branch_id=${apps.branchId}
      and (${global} or b.id=${actor.branchId ?? -1})
      and (${global} or ${effective}=${actor.id}
        or (${grants.has("records.view_others")} and ${effective} is not null)
        or (${grants.has("records.view_unassigned")} and ${effective} is null))
    ${lock ? sql`for share of s,b` : sql``})`)!;
}

// Lock the actor and the exact batch instead of trusting a selection made
// before document or workflow preflight. Callers only write returned IDs.
export async function lockStaffCommands(tx: Tx, req: Request, ids: number[], required: readonly string[]) {
  const grants = await lockWriteActor(tx, req, required);
  const rows = await tx.select({
    id: apps.id, branchId: apps.branchId, assignedToId: apps.assignedToId, studentId: apps.studentId,
    agentId: apps.agentId, universityId: apps.universityId, universityName: apps.universityName,
    programId: apps.programId, level: apps.level, stage: apps.stage,
  }).from(apps).where(and(inArray(apps.id,ids),staffCommandScope(req.user!, grants, true)))
    .orderBy(asc(apps.id)).for("update");
  return { rows, grants };
}

export async function lockAssignmentTarget(tx: Tx, id: number | null, rows: { branchId: number | null }[]) {
  if (id === null || rows.length === 0) return;
  const [target] = await tx.select({ branchId: usersTable.branchId }).from(usersTable)
    .where(and(eq(usersTable.id,id),eq(usersTable.isActive,true),isNull(usersTable.deletedAt),
      inArray(usersTable.role, STAFF_ROLES))).for("share");
  if (!target?.branchId || rows.some(row => row.branchId !== target.branchId)) throw new WriteAuthorityChanged();
}
