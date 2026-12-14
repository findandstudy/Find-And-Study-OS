import { db, auditLogsTable } from "@workspace/db";
import { sql } from "drizzle-orm";

import { WriteAuthorityChanged } from "./writeAuthority";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Called only inside the authorized student PATCH transaction, after its row
 * is locked and detached. Acquisition provenance and finance are historical;
 * only the current agency pointer on known open applications is removed. */
export async function detachOpenStudentApplications(
  tx: Tx, studentId: number, actorUserId: number, ipAddress?: string,
) {
  const owner = await tx.execute(sql`SELECT id,branch_id FROM students
    WHERE id=${studentId} AND agent_id IS NULL AND deleted_at IS NULL FOR UPDATE`);
  const branchId = owner.rows[0]?.branch_id;
  if (owner.rows.length !== 1 || typeof branchId !== "number" || !Number.isSafeInteger(branchId) || branchId < 1)
    throw new WriteAuthorityChanged("student_agency_unlink_conflict");
  const changed = await tx.execute(sql`WITH candidates AS MATERIALIZED (
    SELECT a.id,a.agent_id,a.branch_id FROM applications a
    JOIN pipeline_stages p ON p.entity_type='application' AND p.key=a.stage
    WHERE a.student_id=${studentId} AND a.deleted_at IS NULL AND a.agent_id IS NOT NULL
      AND p.is_case_close=false AND lower(trim(coalesce(p.variant,''))) NOT IN ('won','lost')
    ORDER BY a.id FOR UPDATE OF a FOR SHARE OF p
  ), conflict AS (
    SELECT 1 FROM candidates WHERE branch_id IS DISTINCT FROM ${branchId} LIMIT 1
  ), detached AS (
    UPDATE applications a SET agent_id=NULL,updated_at=now()
    FROM candidates c WHERE a.id=c.id AND a.branch_id=${branchId}
      AND NOT EXISTS (SELECT 1 FROM conflict)
    RETURNING a.id,c.agent_id AS previous_agent_id
  ) SELECT * FROM detached UNION ALL SELECT NULL,NULL FROM conflict ORDER BY id`);
  if (changed.rows.some(row => row.id == null)) throw new WriteAuthorityChanged("student_agency_unlink_conflict");
  if (changed.rows.length) await tx.insert(auditLogsTable).values({
    userId: actorUserId, action: "student_agency_unlinked_open_applications",
    resource: "student", resourceId: studentId, ipAddress: ipAddress || null,
    changes: JSON.stringify({ version: 1, branchId, applications: changed.rows,
      financialHistoryPreserved: true, originPreserved: true }),
  });
  return changed.rows;
}
