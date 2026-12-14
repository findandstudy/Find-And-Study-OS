import { sql } from "drizzle-orm";
import { STAFF_ROLES } from "./roles";

// Both the operations query and the task routes use this predicate. The only
// interpolations here are fixed SQL clauses. Viewer data is always parameterized.
// A passport reminder derives its office and ownership from the application,
// never from a note, the title or the mere fact that someone assigned the task.
export function taskVisibleSql(lock = false) {
  return `(
    scope.actor_role = 'super_admin' OR (
      (scope.actor_role IN ('admin','manager') OR task.assigned_to = scope.actor_id OR task.assigned_to IS NULL)
      AND EXISTS (
        SELECT 1 FROM users viewer JOIN branches office ON office.id=viewer.branch_id AND office.archived_at IS NULL
        WHERE viewer.id=scope.actor_id AND viewer.is_active AND viewer.deleted_at IS NULL AND viewer.role=scope.actor_role
          AND office.id=ANY(scope.visible_branch_ids)
          AND (task.assigned_to IS NULL OR EXISTS (
            SELECT 1 FROM users responsible WHERE responsible.id=task.assigned_to
              AND responsible.branch_id=office.id AND responsible.is_active AND responsible.deleted_at IS NULL
              AND responsible.role IN ('admin','manager','staff','consultant','editor','accountant')
              ${lock ? "FOR SHARE OF responsible" : ""}))
          AND CASE WHEN task.created_by IS NOT NULL THEN
            NOT EXISTS (SELECT 1 FROM application_passport_renewals link WHERE link.task_id=task.id)
            AND EXISTS (
              SELECT 1 FROM users creator WHERE creator.id=task.created_by AND creator.is_active AND creator.deleted_at IS NULL
                AND ((creator.role IN ('admin','manager') AND creator.branch_id=office.id)
                  OR (creator.role='super_admin' AND task.assigned_to IS NOT NULL))
              ${lock ? "FOR SHARE OF creator" : ""})
          ELSE
            'applications.view'=ANY(scope.grants) AND 'documents.view'=ANY(scope.grants)
            AND EXISTS (
              SELECT 1 FROM application_passport_renewals r JOIN applications a ON a.id=r.application_id
              JOIN students s ON s.id=a.student_id AND s.branch_id=a.branch_id AND s.deleted_at IS NULL
              WHERE r.task_id=task.id AND a.deleted_at IS NULL AND a.branch_id=office.id
                AND a.agent_id IS NOT DISTINCT FROM s.agent_id
                AND NOT EXISTS (SELECT 1 FROM application_passport_renewals other WHERE other.task_id=r.task_id AND other.application_id<>r.application_id)
                AND CASE WHEN coalesce(a.assigned_to_id,s.assigned_to_id) IS NULL
                  THEN 'records.view_unassigned'=ANY(scope.grants)
                  ELSE coalesce(a.assigned_to_id,s.assigned_to_id)=scope.actor_id OR 'records.view_others'=ANY(scope.grants) END
              ${lock ? "FOR SHARE OF r,a,s" : ""})
          END
        ${lock ? "FOR SHARE OF viewer,office" : ""})
    )
  )`;
}

export function taskScope(user: { id:number; role:string; branchId?:number|null }, grants: ReadonlySet<string>, lock = false) {
  if (user.role==="super_admin") return sql`true`;
  if (!user.branchId || !STAFF_ROLES.includes(user.role)) return sql`false`;
  const keys = ["applications.view","documents.view","records.view_unassigned","records.view_others"].filter(k=>grants.has(k));
  return sql`EXISTS (SELECT 1 FROM tasks task CROSS JOIN (
      SELECT ${user.id}::int AS actor_id, ${user.role}::text AS actor_role,
          ARRAY[${user.branchId}]::int[] AS visible_branch_ids,
          ARRAY[${sql.join(keys.map(key=>sql`${key}`),sql`,`)}]::text[] AS grants
    ) scope WHERE task.id=tasks.id AND ${sql.raw(taskVisibleSql(lock))})`;
}
