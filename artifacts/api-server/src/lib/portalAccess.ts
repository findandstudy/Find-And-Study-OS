import type { Request } from "express";
import { AGENT_ROLES, STAFF_ROLES, isAgentRole, isStaffRole } from "@workspace/roles";
import { applicationsTable as apps, portalSubmissionsTable as submissions, studentsTable } from "@workspace/db";
import { and, isNull, sql, type SQL } from "drizzle-orm";
import { requireAgentStaffPermission, requirePermission, requireRole } from "./auth";
import { getVisibleBranchIds } from "./branchScope";
import { getEffectivePermissionSet } from "./permissions";
import { privateSession, recordScope } from "./sensitiveRecordAccess";

type Actor = NonNullable<Request["user"]>;

// Configuration and cross-branch worker commands have no branch column.
// Branch managers can operate on authorized applications but cannot administer shared accounts.
const operators = requireRole("super_admin", "admin");
export const portalSettingsRead = [privateSession, operators, requirePermission("settings.view")];
export const portalSettingsWrite = [privateSession, operators, requirePermission("settings.view", "settings.edit")];
export const portalOperationsRead = [...portalSettingsRead, requirePermission("applications.view", "records.view_others", "records.view_unassigned")];
export const portalOperationsWrite = [...portalOperationsRead, requirePermission("settings.edit", "applications.edit")];
export const portalRead = [privateSession, requireRole(...STAFF_ROLES, ...AGENT_ROLES),
  requireAgentStaffPermission("applications"), requirePermission("applications.view")];
export const portalWrite = [privateSession, requireRole(...STAFF_ROLES), requirePermission("applications.view", "applications.edit")];
export const portalFanout = [...portalWrite, requirePermission("applications.create")];

export async function portalApplicationScope(user: Actor): Promise<SQL> {
  if (isStaffRole(user.role)) {
    const grants = await getEffectivePermissionSet(user);
    if (!grants.has("applications.view")) return sql`false`;
    const branches = await getVisibleBranchIds(user.id, user.role, user);
    return recordScope(apps, user.id, branches, grants);
  }
  if (!isAgentRole(user.role)) return sql`false`;
  // A missing/deactivated agency must match zero rows. Check the live
  // relationship in the data query, including the agent-staff parent.
  const owner = user.role === "agent_staff"
    ? sql`owner.id = actor.managing_agent_id`
    : sql`owner.user_id = actor.id`;
  return and(isNull(apps.deletedAt), sql`${apps.agentId} in (
    select target.id from users actor
    join agents owner on ${owner}
    join agents target on target.id = owner.id or
      (${user.role !== "sub_agent"} and owner.parent_agent_id is null and target.parent_agent_id = owner.id)
    where actor.id = ${user.id} and actor.role = ${user.role} and actor.is_active and actor.deleted_at is null
      and owner.deleted_at is null and owner.status = 'active' and owner.access_tier = 'full'
      and target.deleted_at is null and target.status = 'active' and target.access_tier = 'full'
  )`)!;
}

export async function portalSubmissionScope(user: Actor): Promise<SQL> {
  const scope = await portalApplicationScope(user);
  // Legacy sessions carry no organization grant. Never treat a populated
  // organization ID or a mismatched student reference as a shared record.
  return and(isNull(submissions.deletedAt), isNull(submissions.organizationId),
    sql`exists (select 1 from ${apps} where ${apps.id} = ${submissions.applicationId}
      and (${submissions.studentId} is null or ${apps.studentId} = ${submissions.studentId}) and ${scope})`)!;
}

export async function portalReadFields(user: Actor) {
  const staff = isStaffRole(user.role);
  const permissions = await getEffectivePermissionSet(user);
  const technical = user.role === "super_admin" || (user.role === "admin" && permissions.has("settings.view"));
  const studentScope = staff && permissions.has("students.view")
    ? recordScope(studentsTable, user.id, await getVisibleBranchIds(user.id, user.role, user), permissions)
    : sql`false`;
  return { staff, technical, studentScope };
}

export function portalProjection<T extends typeof submissions.$inferSelect>(technical: boolean, row: T) {
  if (technical) return row;
  const { id, applicationId, universityKey, universityName, status, mode, createdAt, updatedAt, attempts } = row;
  return { id, applicationId, universityKey, universityName, status, mode, createdAt, updatedAt, attempts };
}
