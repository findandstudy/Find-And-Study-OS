import type { PoolClient } from "pg";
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
    }>(
      `SELECT id,role,managing_agent_id AS "managingAgentId",
    agent_staff_permissions AS permissions FROM users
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
    }>(
      `SELECT s.user_id AS "userId",a.agent_id AS "agentId",s.agent_id AS "studentAgentId"
    FROM applications a JOIN students s ON s.id=a.student_id
    WHERE a.id=$1 AND s.id=$2 AND a.deleted_at IS NULL AND s.deleted_at IS NULL
      AND s.first_name || ' ' || s.last_name ~* '^TEST\\y'
      AND s.email ~* '^test[-+][^@]+@example[.]invalid$' AND a.notes ~* 'TEST'
    FOR SHARE OF a,s`,
      [binding.applicationId, binding.studentId],
    )
  ).rows[0];
  // The frozen agency ID is provenance, not current authorization. Self
  // ownership survives unlink/transfer; agency access requires the fresh
  // application AND student relationship below on every request.
  if (!record) return clean;
  const student = user.role === "student" && record.userId === user.id;
  let agency = false;
  // Reuse portal semantics: parent can see its own immediate sub-agencies;
  // sub-agent sees its own records. Staff additionally needs applications.
  if (
    record.agentId &&
    record.studentAgentId === record.agentId &&
    ["agent", "sub_agent", "agent_staff"].includes(user.role) &&
    (user.role !== "agent_staff" || user.permissions?.includes("applications"))
  ) {
    const owner = (
      await client.query<{ id: number; parentAgentId: number | null }>(
        `SELECT id,parent_agent_id AS "parentAgentId" FROM agents
       WHERE status='active' AND deleted_at IS NULL
         AND (($2='agent_staff' AND id=$3) OR ($2<>'agent_staff' AND user_id=$1))
       FOR SHARE`,
        [user.id, user.role, user.managingAgentId],
      )
    ).rows[0];
    if (owner) {
      agency = Boolean(
        (
          await client.query(
            `SELECT id FROM agents WHERE id=$1
        AND status='active' AND deleted_at IS NULL
        AND (id=$2 OR ($3::boolean AND parent_agent_id=$2)) FOR SHARE`,
            [
              record.agentId,
              owner.id,
              !owner.parentAgentId && user.role !== "sub_agent",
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
          Boolean(user.permissions?.includes("documents"))),
    },
  };
}
