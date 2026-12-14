import type { Request } from "express";
import { AGENT_ROLES, STAFF_ROLES, isAgentRole, isStaffRole } from "@workspace/roles";
import { applicationsTable as apps, portalSubmissionsTable as submissions, portalLifecycleProposalsTable as proposals, studentsTable } from "@workspace/db";
import { and, isNull, sql, type SQL } from "drizzle-orm";
import { requireAgentStaffPermission, requirePermission, requireRole } from "./auth";
import { getVisibleBranchIds } from "./branchScope";
import { currentMemberSwitches, getEffectivePermissionSet } from "./permissions";
import { privateSession, recordScope } from "./sensitiveRecordAccess";

type Actor = NonNullable<Request["user"]>;

// Configuration and cross-branch worker commands have no branch column.
// Branch managers can operate on authorized applications but cannot administer shared accounts.
const operators = requireRole("super_admin", "admin");
export const portalSettingsRead = [privateSession, operators, requirePermission("settings.view")];
export const portalSettingsWrite = [privateSession, operators, requirePermission("settings.view", "settings.edit")];
export const portalOperationsRead = [...portalSettingsRead, requirePermission("applications.view", "records.view_others", "records.view_unassigned")];
export const portalOperationsWrite = [...portalOperationsRead, requirePermission("settings.edit", "applications.edit")];
// The worker runs a system-wide scan. Never accept a branch administrator for
// a command that cannot be restricted to the caller's visible applications.
export const portalGlobalRun = [...portalOperationsWrite, requireRole("super_admin")];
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
  if (user.role === "agent_staff" && !(await currentMemberSwitches(user)).has("applications")) return sql`false`;
  // A missing/deactivated agency must match zero rows. Check the live
  // relationship in the data query, including the agent-staff parent.
  const owner = user.role === "agent_staff"
    ? sql`owner.id = actor.managing_agent_id and owner.id = ${user.managingAgentId ?? -1}`
    : sql`owner.user_id = actor.id`;
  return and(isNull(apps.deletedAt), sql`${apps.agentId} in (
    select target.id from users actor
    join agents owner on ${owner}
    join agents target on target.id = owner.id or
      (${user.role !== "sub_agent"} and owner.parent_agent_id is null and target.parent_agent_id = owner.id)
    join agent_branches ob on ob.agent_id=owner.id and ob.branch_id=${apps.branchId}
    join agent_branches tb on tb.agent_id=target.id and tb.branch_id=ob.branch_id
    join branches b on b.id=ob.branch_id and b.archived_at is null
    join students st on st.id=${apps.studentId} and st.agent_id=target.id and st.branch_id=b.id and st.deleted_at is null
    where actor.id = ${user.id} and actor.role = ${user.role} and actor.is_active and actor.deleted_at is null
      and (actor.role='agent_staff' or (actor.role='agent' and owner.parent_agent_id is null)
        or (actor.role='sub_agent' and owner.parent_agent_id is not null))
      and owner.deleted_at is null and owner.status = 'active' and owner.access_tier = 'full'
      and (actor.role = 'agent_staff' or not exists (
        select 1 from agents duplicate where duplicate.user_id=actor.id and duplicate.deleted_at is null and duplicate.id<>owner.id))
      and (owner.parent_agent_id is null or exists (
        select 1 from agents parent join agent_branches pb on pb.agent_id=parent.id
        join branches pbranch on pbranch.id=pb.branch_id and pbranch.archived_at is null
        where parent.id=owner.parent_agent_id and parent.parent_agent_id is null and pb.branch_id=ob.branch_id
          and parent.status='active' and parent.access_tier='full' and parent.deleted_at is null))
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

// Review data and its evidence must describe the same legacy submission.
// Lock the linked records when recording (or replaying) a decision so a
// concurrent transfer cannot move the proposal out of the reviewer's scope.
export function portalProposalScope(user: Actor, lock = false): SQL {
  if (user.role !== "super_admin" && (user.role !== "admin" || !user.branchId)) return sql`false`;
  const branch = user.role === "super_admin" ? sql`` : sql`
    and a.branch_id = ${user.branchId} and s.branch_id = a.branch_id
    and exists (select 1 from branches b where b.id = a.branch_id and b.archived_at is null
      ${lock ? sql`for share` : sql``})`;
  return sql`exists (
    select 1 from portal_submissions ps
    join applications a on a.id = ps.application_id and a.deleted_at is null
    join students s on s.id = a.student_id and s.deleted_at is null
    join portal_lifecycle_observations obs on obs.submission_id = ps.id and obs.application_id = a.id
    where ps.id = ${proposals.submissionId} and a.id = ${proposals.applicationId}
      and obs.id = ${proposals.observationId} and obs.observation_hash = ${proposals.observationHash}
      and ps.deleted_at is null and ps.organization_id is null
      and (ps.student_id is null or ps.student_id = s.id) ${branch}
    ${lock ? sql`for share of ps, a, s, obs` : sql``}
  )`;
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
