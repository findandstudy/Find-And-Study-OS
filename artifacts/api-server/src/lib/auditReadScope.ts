import {
  applicationsTable, auditLogsTable, db, documentsTable, leadsTable, studentsTable, usersTable,
} from "@workspace/db";
import { and, eq, inArray, isNotNull, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import { getAgentVisibleIds } from "./agentVisibility";
import { getVisibleBranchIds, visibleRecordBranches } from "./branchScope";
import { currentMemberSwitches, getEffectivePermissionSet } from "./permissions";
import { isAgentRole } from "./roles";
import type { SessionUser } from "./replitAuth";

// One predicate for the dashboard, the filtered audit rows and the count.
// Legacy events carry arbitrary JSON and no trustworthy independent branch.
// Scope by the live subject, never infer ownership from the log's author.
export async function auditReadScope(user: SessionUser, dashboard: boolean) {
  const permissions = await getEffectivePermissionSet(user);
  if (!permissions.has(dashboard ? "dashboard.view" : "audit.view")) return null;
  const agency = isAgentRole(user.role);
  const global = !dashboard && user.role === "super_admin";
  const branches = await getVisibleBranchIds(user.id, user.role, user);
  const actor = eq(usersTable.id, auditLogsTable.userId);
  if (global) return { global, predicate: undefined, actor };

  const ids = agency ? await getAgentVisibleIds(user.id, user.role) : [];
  const switches = user.role === "agent_staff" ? await currentMemberSwitches(user) : null;
  const enabled = (area: string) => permissions.has(area + ".view") && (!switches || switches.has(area));
  const scope = (branch: AnyColumn, assigned: AnyColumn, agent: AnyColumn) => and(
    visibleRecordBranches(branch, branches),
    sql`exists (select 1 from branches active where active.id=${branch} and active.archived_at is null)`,
    agency ? and(
      inArray(agent, ids),
      sql`exists (select 1 from agent_branches link join agents a on a.id=link.agent_id
        where link.branch_id=${branch} and link.agent_id=${agent}
          and a.deleted_at is null and a.status='active' and a.access_tier='full')`,
    ) : dashboard ? eq(assigned, user.id)
      : user.role === "admin" ? undefined : or(
        permissions.has("records.view_others") ? isNotNull(assigned) : eq(assigned, user.id),
        permissions.has("records.view_unassigned") ? isNull(assigned) : undefined,
      ),
  );
  const studentScope = and(isNull(studentsTable.deletedAt),
    scope(studentsTable.branchId, studentsTable.assignedToId, studentsTable.agentId));
  const leadScope = and(isNull(leadsTable.deletedAt),
    scope(leadsTable.branchId, leadsTable.assignedToId, leadsTable.agentId),
    !agency && user.role !== "admin" && !permissions.has("records.view_others") ? isNull(leadsTable.agentId) : undefined);
  const appScope = and(isNull(applicationsTable.deletedAt),
    scope(applicationsTable.branchId, applicationsTable.assignedToId, applicationsTable.agentId),
    sql`exists (select 1 from students parent_student
      where parent_student.id=${applicationsTable.studentId} and parent_student.deleted_at is null
        and parent_student.branch_id=${applicationsTable.branchId}
        ${agency ? sql`and parent_student.agent_id=${applicationsTable.agentId}` : sql``})`);
  const students = db.select({ id: studentsTable.id }).from(studentsTable).where(studentScope);
  const leads = db.select({ id: leadsTable.id }).from(leadsTable).where(leadScope);
  const apps = db.select({ id: applicationsTable.id }).from(applicationsTable).where(appScope);

  // A valid student link must not hide a conflicting application or lead link.
  const docs = db.select({ id: documentsTable.id }).from(documentsTable).where(and(
    isNull(documentsTable.deletedAt),
    or(isNotNull(documentsTable.studentId), isNotNull(documentsTable.applicationId), isNotNull(documentsTable.leadId)),
    or(isNull(documentsTable.studentId), inArray(documentsTable.studentId, students)),
    or(isNull(documentsTable.applicationId), inArray(documentsTable.applicationId, apps)),
    or(isNull(documentsTable.leadId), inArray(documentsTable.leadId, leads)),
    sql`(${documentsTable.studentId} is null or ${documentsTable.applicationId} is null
      or exists (select 1 from applications linked_app where linked_app.id=${documentsTable.applicationId}
        and linked_app.student_id=${documentsTable.studentId}))`,
    sql`(${documentsTable.leadId} is null or (${documentsTable.applicationId} is null and ${documentsTable.studentId} is null)
      or exists (select 1 from leads linked_lead where linked_lead.id=${documentsTable.leadId}
        and linked_lead.converted_student_id=coalesce(${documentsTable.studentId},
          (select linked_app.student_id from applications linked_app where linked_app.id=${documentsTable.applicationId}))))`,
  ));
  const resources = [
    enabled("students") ? and(eq(auditLogsTable.resource, "student"), inArray(auditLogsTable.resourceId, students)) : undefined,
    enabled("leads") ? and(eq(auditLogsTable.resource, "lead"), inArray(auditLogsTable.resourceId, leads)) : undefined,
    enabled("applications") ? and(eq(auditLogsTable.resource, "application"), inArray(auditLogsTable.resourceId, apps)) : undefined,
    enabled("documents") ? and(eq(auditLogsTable.resource, "document"), inArray(auditLogsTable.resourceId, docs)) : undefined,
  ];
  const predicate = and(or(...resources) ?? sql`false`,
    agency ? sql`${auditLogsTable.action} !~* '(note|assignment|commission|finance|payment|fee|internal)'` : undefined);
  const actorScope = and(actor, or(eq(usersTable.id, user.id),
    !agency && permissions.has("users.view") ? visibleRecordBranches(usersTable.branchId, branches) : undefined));
  return { global, predicate, actor: actorScope };
}

// For scoped views do not return legacy before/after payloads, IPs, original
// file names, or resolve untrusted user/agency IDs recorded in that JSON.
export const auditSummaryColumns = {
  id: auditLogsTable.id, action: auditLogsTable.action, resource: auditLogsTable.resource,
  resourceId: auditLogsTable.resourceId, createdAt: auditLogsTable.createdAt,
  userId: usersTable.id,
  userName: sql<string | null>`nullif(trim(concat_ws(' ', ${usersTable.firstName}, ${usersTable.lastName})), '')`,
  changes: sql<null>`null`,
};
