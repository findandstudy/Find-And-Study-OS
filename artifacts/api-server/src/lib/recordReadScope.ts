import { applicationsTable, leadsTable, studentsTable } from "@workspace/db";
import { and, eq, inArray, isNotNull, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { getAssignmentVisibility, type AssignmentVisibility } from "./permissions";

function assignmentScope(column: AnyColumn, userId: number, visibility: AssignmentVisibility | null, additional?: SQL) {
  if (visibility === null || visibility === "all") return undefined;
  return or(
    visibility === "assigned" ? isNotNull(column) : eq(column, userId),
    visibility === "own_or_unassigned" ? isNull(column) : undefined,
    additional,
  );
}

export function staffLeadReadScope(userId: number, permissions: ReadonlySet<string> | null) {
  if (!permissions) return undefined;
  return and(
    permissions.has("records.view_others") ? undefined : isNull(leadsTable.agentId),
    assignmentScope(leadsTable.assignedToId, userId, getAssignmentVisibility(permissions)),
  );
}

export function staffStudentReadScope(userId: number, visibility: AssignmentVisibility | null, agencyAgentIds: number[]) {
  return assignmentScope(
    studentsTable.assignedToId, userId, visibility,
    agencyAgentIds.length ? inArray(studentsTable.agentId, agencyAgentIds) : undefined,
  );
}

export const GLOBAL_APPLICATION_STAFF_ROLES: ReadonlySet<string> = new Set(["super_admin"]);

// Match the application's explicit assignment before inheriting the student's.
export function applicationAssignedTo(userId: number) {
  return or(
    eq(applicationsTable.assignedToId, userId),
    and(isNull(applicationsTable.assignedToId), eq(studentsTable.assignedToId, userId)),
  )!;
}

// Assignments do not substitute for an application and its student's branch.
export function applicationInStaffBranchScope(visibleBranchIds: number[]) {
  if (!visibleBranchIds.length) return sql`false`;
  return and(
    inArray(applicationsTable.branchId, visibleBranchIds),
    sql`EXISTS (
      SELECT 1 FROM students scoped_student
      JOIN branches active_branch ON active_branch.id = scoped_student.branch_id AND active_branch.archived_at IS NULL
      WHERE scoped_student.id = ${applicationsTable.studentId}
        AND scoped_student.deleted_at IS NULL
        AND scoped_student.branch_id = ${applicationsTable.branchId}
    )`,
  )!;
}
