import { isAgentSourcedAndBlockedForStaff } from "../rbac/agentSourceScope";
import { taskScope } from "../taskScope";
import { db, pool, usersTable, tasksTable } from "@workspace/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { notificationResource } from "@workspace/api-zod";
import { getAgentNotificationRecipientIds } from "../agentVisibility";
import { isInBranchScope } from "../branchScope";
import { getEffectivePermissionSet } from "../permissions";
import { canReceiveAgencyExpiry, canReceiveContractNotice } from "../sensitiveRecordAccess";
import { STAFF_ROLES } from "../roles";
import { canUseWorkBoard, workPipelineTenant } from "../workPipelines";

export type NoticeScopeInput = {
  type?: string;
  event?: string;
  actionUrl?: string | null;
  data?: unknown;
};
type Viewer = Pick<
  typeof usersTable.$inferSelect,
  "id" | "role" | "branchId" | "managingAgentId" | "notificationPreferences"
>;
const contractEvent = (event: string) => event === "agent.contract_expiring" || /^(contract|company_contract|university_contract)\./.test(event);
const dataOf = (row: NoticeScopeInput) =>
  row.data && typeof row.data === "object" && !Array.isArray(row.data)
    ? (row.data as Record<string, unknown>)
    : {};

/** Resolve from server-owned records, never from a claimed recipient or branch. */
export async function notificationScope(
  row: NoticeScopeInput,
): Promise<(user: Viewer) => Promise<boolean>> {
  const data = dataOf(row),
    event = row.type ?? row.event ?? "";
  const resource = notificationResource(row.actionUrl, data);
  if (contractEvent(event)) {
    // A verification code is only for the external signer. Old notices with
    // no trustworthy record ID cannot establish access.
    if (event === "contract.verification_code") return async () => false;
    const id = event === "contract.sent" ? data.signingSessionId : data.contractId;
    const { rows: [rule] } = await pool.query(
      "SELECT recipient_type,recipient_roles FROM notification_rules WHERE event=$1", [event],
    );
    return async user => {
      if (rule?.recipient_type === "role" && (!Array.isArray(rule.recipient_roles)
          || !rule.recipient_roles.includes(user.role))) return false;
      if (event === "agent.contract_expiring") return canReceiveAgencyExpiry(user, data);
      return canReceiveContractNotice(user, event, id, data);
    };
  }
  if (event.startsWith("task.")) {
    const id = Number(
      data.taskId ?? /[?&]taskId=([0-9]+)/.exec(row.actionUrl ?? "")?.[1],
    );
    if (!Number.isSafeInteger(id) || id < 1) return async () => false;
    const urlId = /[?&]taskId=([0-9]+)/.exec(row.actionUrl ?? "")?.[1];
    if (urlId && Number(urlId) !== id) return async () => false;
    const noteId = /[?&]noteId=([^&#]+)/.exec(row.actionUrl ?? "")?.[1];
    return async user => {
      if (!STAFF_ROLES.includes(user.role)) return false;
      const [task] = await db.select({owner:tasksTable.assignedTo,notes:tasksTable.taskNotes})
        .from(tasksTable).where(and(eq(tasksTable.id,id),isNull(tasksTable.archivedAt),
          taskScope(user,await getEffectivePermissionSet(user))));
      if (!task) return false;
      if (event === "task.assigned") return task.owner === user.id;
      return event === "task.mention" && !!noteId && Array.isArray(task.notes) &&
        task.notes.some(note=>note.id===noteId && note.mentions?.includes(user.id));
    };
  }
  if (resource) {
    const query =
      resource.kind === "application"
        ? `SELECT a.branch_id,s.branch_id AS student_branch_id,s.id AS student_id,a.assigned_to_id,COALESCE(a.agent_id,s.agent_id) AS agent_id,CASE WHEN s.agent_id IS NOT NULL AND (a.agent_id IS NULL OR a.agent_id=s.agent_id) THEN s.agent_id ELSE NULL END AS current_agent_id,s.user_id FROM applications a JOIN students s ON s.id=a.student_id AND s.deleted_at IS NULL WHERE a.id=$1 AND a.deleted_at IS NULL`
        : resource.kind === "student"
          ? `SELECT branch_id,assigned_to_id,agent_id,user_id FROM students WHERE id=$1 AND deleted_at IS NULL`
          : `SELECT branch_id,assigned_to_id,agent_id,NULL::integer AS user_id FROM leads WHERE id=$1 AND deleted_at IS NULL`;
    const {
      rows: [record],
    } = await pool.query(query, [resource.id]);
    if (!record || (resource.kind === "application" && data.studentId != null && data.studentId !== record.student_id)) return async () => false;
    const permission = event.startsWith("document.") || event.startsWith("student.document_")
      ? "documents" : resource.kind === "application" ? "applications" : resource.kind === "student" ? "students" : "leads";
    return async (user) => {
      if (resource.kind === "application" && (!record.branch_id || record.student_branch_id !== record.branch_id)) return false;
      if (user.role === "student")
        return resource.kind !== "lead" && record.user_id === user.id;
      if (["agent", "sub_agent", "agent_staff"].includes(user.role)) {
        const currentAgentId = resource.kind === "application" ? record.current_agent_id : record.agent_id;
        if (!currentAgentId || !record.branch_id) return false;
        const eligible = await getAgentNotificationRecipientIds(currentAgentId, { branchId: record.branch_id, permission });
        return eligible.includes(user.id);
      }
      if (!STAFF_ROLES.includes(user.role)) return false;
      if (!(await isInBranchScope(user.id, user.role, record.branch_id, user)))
        return false;
      const permissions = await getEffectivePermissionSet(user);
      if (!permissions.has(permission + ".view")) return false;
      if (["super_admin", "admin", "manager"].includes(user.role)) return true;
      if (isAgentSourcedAndBlockedForStaff(user, record.agent_id)) return false;
      return (
        record.assigned_to_id === user.id ||
        (record.assigned_to_id == null
          ? permissions.has("records.view_unassigned")
          : permissions.has("records.view_others"))
      );
    };
  }
  if (event.startsWith("pipeline.")) {
    const tenant = workPipelineTenant();
    if (!tenant || typeof data.boardId !== "string") return async () => false;
    const {
      rows: [board],
    } = await pool.query(
      `SELECT document FROM local_work_pipelines.boards WHERE tenant_id=$1 AND id::text=$2`,
      [tenant, data.boardId],
    );
    return async (user) =>
      Boolean(
        board &&
        !board.document.archived && canUseWorkBoard(user,board.document) &&
        (board.document.createdBy === user.id ||
          board.document.memberIds?.includes(user.id)),
      );
  }
  if (event.startsWith("message.")) {
    const id = Number(
      data.conversationId ??
        /[?&]conversation=([0-9]+)/.exec(row.actionUrl ?? "")?.[1],
    );
    if (!Number.isSafeInteger(id) || id < 1) return async () => false;
    return async (user) => {
      const { rows } = await pool.query(
        "SELECT 1 FROM conversation_participants p JOIN conversations c ON c.id=p.conversation_id WHERE p.conversation_id=$1 AND p.user_id=$2 AND c.channel='internal'",
        [id, user.id],
      );
      return rows.length > 0;
    };
  }
  // Old record notifications without any authoritative resource binding cannot
  // safely expose their stored body after an ownership change.
  if (/^(application|student|document|lead|visa)\./.test(event))
    return async () => false;
  if (event === "system.broadcast")
    return async (user) =>
      (!Array.isArray(data.targetRoles) ||
        !data.targetRoles.length ||
        data.targetRoles.includes(user.role)) &&
      (!Array.isArray(data.recipientBranchIds) ||
        data.recipientBranchIds.includes(user.branchId));
  if (event === "agent.profile_changed")
    return async (user) => ["super_admin", "admin"].includes(user.role);
  const {
    rows: [rule],
  } = await pool.query(
    `SELECT recipient_type,recipient_roles FROM notification_rules WHERE event=$1`,
    [event],
  );
  if (rule?.recipient_type === "role")
    return async (user) =>
      Array.isArray(rule.recipient_roles) &&
      rule.recipient_roles.includes(user.role);
  return async () => true;
}

export async function scopedNotificationRecipients(
  row: NoticeScopeInput,
  ids: number[],
): Promise<Viewer[]> {
  const unique = [...new Set(ids)].filter(
    (id) => Number.isSafeInteger(id) && id > 0,
  );
  if (!unique.length) return [];
  const users = await db
    .select({
      id: usersTable.id,
      role: usersTable.role,
      branchId: usersTable.branchId,
      managingAgentId: usersTable.managingAgentId,
      notificationPreferences: usersTable.notificationPreferences,
    })
    .from(usersTable)
    .where(
      and(
        inArray(usersTable.id, unique),
        eq(usersTable.isActive, true),
        isNull(usersTable.deletedAt),
      ),
    );
  const permits = await notificationScope(row),
    allowed: Viewer[] = [];
  for (const user of users) if (await permits(user)) allowed.push(user);
  return allowed;
}

export async function visibleNotifications<T extends NoticeScopeInput>(
  userId: number,
  rows: T[],
): Promise<T[]> {
  const [user] = await db
    .select({
      id: usersTable.id,
      role: usersTable.role,
      branchId: usersTable.branchId,
      managingAgentId: usersTable.managingAgentId,
      notificationPreferences: usersTable.notificationPreferences,
    })
    .from(usersTable)
    .where(
      and(
        eq(usersTable.id, userId),
        eq(usersTable.isActive, true),
        isNull(usersTable.deletedAt),
      ),
    );
  if (!user) return [];
  const decisions = new Map<string, Promise<boolean>>(),
    visible: T[] = [];
  for (const row of rows) {
    const recipientRole=dataOf(row)._notificationRecipientRole;
    if(typeof recipientRole==="string"&&recipientRole!==user.role)continue;
    // The same student can have a profile event and a separately protected
    // document event. Include the entire binding, including secondary IDs.
    const key = JSON.stringify([row.type ?? row.event, row.actionUrl, dataOf(row)]);
    if (!decisions.has(key))
      decisions.set(
        key,
        notificationScope(row).then((permits) => permits(user)),
      );
    if (await decisions.get(key)) visible.push(row);
  }
  return visible;
}
