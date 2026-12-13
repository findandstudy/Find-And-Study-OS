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

export const GLOBAL_APPLICATION_STAFF_ROLES: ReadonlySet<string> = new Set(["super_admin", "admin"]);

// Match the application's explicit assignment before inheriting the student's.
export function applicationAssignedTo(userId: number) {
  return or(
    eq(applicationsTable.assignedToId, userId),
    and(isNull(applicationsTable.assignedToId), eq(studentsTable.assignedToId, userId)),
  )!;
}

// Keep the shared legacy pool and resolve older records through the linked student
// and assignees, as well as the application branch itself.
export function applicationInStaffBranchScope(visibleBranchIds: number[]) {
  const branchIds = visibleBranchIds.length > 0 ? visibleBranchIds : [-1];
  const ids = sql.join(branchIds.map(id => sql`${id}`), sql`, `);
  return or(
    isNull(applicationsTable.branchId),
    inArray(applicationsTable.branchId, branchIds),
    sql`EXISTS (
      SELECT 1 FROM users application_assignee
      WHERE application_assignee.id = ${applicationsTable.assignedToId}
        AND application_assignee.branch_id IN (${ids})
    )`,
    sql`EXISTS (
      SELECT 1 FROM students scoped_student
      LEFT JOIN users student_assignee ON student_assignee.id = scoped_student.assigned_to_id
      WHERE scoped_student.id = ${applicationsTable.studentId}
        AND (
          scoped_student.branch_id IN (${ids})
          OR student_assignee.branch_id IN (${ids})
        )
    )`,
    sql`(
      ${applicationsTable.branchId} IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM users branch_staff
        WHERE branch_staff.branch_id = ${applicationsTable.branchId}
          AND branch_staff.deleted_at IS NULL
          AND branch_staff.is_active = true
          AND branch_staff.role IN ('staff', 'consultant', 'manager', 'admin', 'editor', 'accountant')
      )
    )`,
  )!;
}
