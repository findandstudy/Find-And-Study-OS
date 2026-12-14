import type { PoolClient } from "pg";
import { agencyMemberSwitches } from "../permissions";
import type { VisaCase, VisaWorkflowActor } from "@workspace/api-zod";

/** Resolve ownership afresh inside the guarded tenant transaction. No cached
 * agency visibility, caller-supplied IDs or synthetic numeric-ID translation.
 * Test snapshots retain their historical actor IDs; actual receipts keep the
 * authenticated user ID. Only explicitly synthetic accounts can receive grants.
 */
export async function resolveVisaPortalActor(
  client: PoolClient,
  item: VisaCase,
  actor: VisaWorkflowActor,
): Promise<VisaWorkflowActor> {
  const clean = { id: actor.id, role: actor.role, synthetic: actor.synthetic };
  const binding = item.application.recordBinding;
  if (!binding || !actor.synthetic) return clean;
  const user = (
    await client.query<{
      id: number;
      role: string;
      managingAgentId: number | null;
      permissions: string[] | null;
      overrides: Record<string,boolean> | null;
    }>(
      `SELECT id,role,managing_agent_id AS "managingAgentId",
    agent_staff_permissions AS permissions, permission_overrides AS overrides FROM users
    WHERE id=$1 AND is_active=true AND email_verified=true
      AND deleted_at IS NULL AND email ~* '^test[-+][^@]+@example[.]invalid$'
    FOR SHARE`,
      [actor.id],
    )
  ).rows[0];
  if (!user || user.role !== actor.role) return clean;
  const record = (
    await client.query<{
      userId: number | null;
      agentId: number | null;
      studentAgentId: number | null;
      branchId: number;
    }>(
      `SELECT s.user_id AS "userId",a.agent_id AS "agentId",s.agent_id AS "studentAgentId",
       a.branch_id AS "branchId"
    FROM applications a JOIN students s ON s.id=a.student_id AND s.branch_id=a.branch_id
    JOIN branches b ON b.id=a.branch_id AND b.archived_at IS NULL
    WHERE a.id=$1 AND s.id=$2 AND a.deleted_at IS NULL AND s.deleted_at IS NULL
      AND s.first_name || ' ' || s.last_name ~* '^TEST\\y'
      AND s.email ~* '^test[-+][^@]+@example[.]invalid$' AND a.notes ~* 'TEST'
    FOR SHARE OF a,s,b`,
      [binding.applicationId, binding.studentId],
    )
  ).rows[0];
  // The frozen agency ID is provenance, not current authorization. Self
  // ownership survives unlink/transfer; agency access requires the fresh
  // application AND student relationship below on every request.
  if (!record) return clean;
  const student = user.role === "student" && record.userId === user.id;
  const switches = agencyMemberSwitches(user.permissions, user.overrides);
  let agency = false;
  // Reuse portal semantics: parent can see its own immediate sub-agencies;
  // sub-agent sees its own records. Staff additionally needs applications.
  if (
    record.agentId &&
    record.studentAgentId === record.agentId &&
    ["agent", "sub_agent", "agent_staff"].includes(user.role) &&
    (user.role !== "agent_staff" || switches.has("applications"))
  ) {
    const { rows: owners } = await client.query<{ id: number; parentAgentId: number | null }>(
      `SELECT g.id,g.parent_agent_id AS "parentAgentId" FROM agents g
       JOIN agent_branches ab ON ab.agent_id=g.id AND ab.branch_id=$4
       WHERE g.status='active' AND g.deleted_at IS NULL AND g.access_tier='full'
         AND ($2='agent_staff' OR NOT EXISTS (
           SELECT 1 FROM agents duplicate WHERE duplicate.user_id=$1 AND duplicate.id<>g.id AND duplicate.deleted_at IS NULL))
         AND (g.parent_agent_id IS NULL OR EXISTS (
           SELECT 1 FROM agents parent JOIN agent_branches pb ON pb.agent_id=parent.id
           JOIN branches b ON b.id=pb.branch_id AND b.archived_at IS NULL
           WHERE parent.id=g.parent_agent_id AND parent.parent_agent_id IS NULL AND parent.deleted_at IS NULL
             AND parent.status='active' AND parent.access_tier='full' FOR SHARE OF parent,pb,b))
         AND (($2='agent_staff' AND g.id=$3)
           OR (g.user_id=$1 AND (($2='agent' AND g.parent_agent_id IS NULL)
             OR ($2='sub_agent' AND g.parent_agent_id IS NOT NULL))))
       LIMIT 2 FOR SHARE OF g,ab`,
      [user.id, user.role, user.managingAgentId, record.branchId],
    );
    if (owners.length === 1) {
      const owner = owners[0];
      agency = Boolean(
        (
          await client.query(
            `SELECT g.id FROM agents g
        JOIN agent_branches ab ON ab.agent_id=g.id AND ab.branch_id=$4
        WHERE g.id=$1 AND g.status='active' AND g.deleted_at IS NULL AND g.access_tier='full'
          AND (g.id=$2 OR ($3::boolean AND g.parent_agent_id=$2)) FOR SHARE OF g,ab`,
            [
              record.agentId,
              owner.id,
              !owner.parentAgentId && user.role !== "sub_agent",
              record.branchId,
            ],
          )
        ).rowCount,
      );
    }
  }
  return {
    ...clean,
    recordAccess: {
      applicationId: binding.applicationId,
      studentId: binding.studentId,
      student,
      agency,
      agencyDocuments:
        agency &&
        (user.role !== "agent_staff" ||
          switches.has("documents")),
    },
  };
}
