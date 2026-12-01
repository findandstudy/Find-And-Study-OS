import {
  db,
  notificationsTable,
  notificationRulesTable,
  auditLogsTable,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  notificationActionUrl,
  notificationPreferenceAllows,
} from "@workspace/api-zod";
import { notificationPriority } from "../notificationPriority";

type Store = Pick<typeof db, "select" | "insert" | "execute">;
export type ApplicationNotice = {
  applicationId: number;
  actorId: number;
  event: string;
  key: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
};
/** Caller supplies its business transaction. PostgreSQL delivers NOTIFY only
 * after commit; a rollback removes both the notice and its delivery receipt.
 * These workflow events deliberately support in-app delivery only. */
export async function recordApplicationNotice(
  tx: Store,
  input: ApplicationNotice,
) {
  const [rule] = await tx
    .select()
    .from(notificationRulesTable)
    .where(eq(notificationRulesTable.event, input.event));
  if (
    !rule?.isActive ||
    !Array.isArray(rule.channels) ||
    !rule.channels.includes("in_app")
  )
    return;
  const result = await tx.execute(sql`WITH RECURSIVE owners AS (
    SELECT g.id,g.parent_agent_id,g.user_id,ARRAY[g.id] AS path FROM applications a
    JOIN students s ON s.id=a.student_id AND s.deleted_at IS NULL
    JOIN agents g ON g.id=s.agent_id AND (a.agent_id IS NULL OR a.agent_id=s.agent_id) AND g.status='active' AND g.deleted_at IS NULL
    WHERE a.id=${input.applicationId} AND a.deleted_at IS NULL
    UNION ALL SELECT g.id,g.parent_agent_id,g.user_id,o.path||g.id FROM owners o
    JOIN agents g ON g.id=o.parent_agent_id AND g.status='active' AND g.deleted_at IS NULL
    WHERE cardinality(o.path)<32 AND NOT g.id=ANY(o.path)
  ), candidates AS (
    SELECT s.user_id AS id FROM applications a JOIN students s ON s.id=a.student_id AND s.deleted_at IS NULL WHERE a.id=${input.applicationId} AND a.deleted_at IS NULL
    UNION SELECT COALESCE(a.assigned_to_id,s.assigned_to_id) FROM applications a JOIN students s ON s.id=a.student_id AND s.deleted_at IS NULL WHERE a.id=${input.applicationId} AND a.deleted_at IS NULL
    UNION SELECT user_id FROM owners
  ) SELECT u.id,u.role,u.notification_preferences FROM users u JOIN candidates c ON c.id=u.id
    WHERE u.is_active=true AND u.deleted_at IS NULL AND u.id<>${input.actorId} ORDER BY u.id`);
  for (const user of result.rows as Array<{
    id: number;
    role: string;
    notification_preferences: unknown;
  }>) {
    if (
      !notificationPreferenceAllows(
        input.event,
        user.notification_preferences,
        "in_app",
      )
    )
      continue;
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`notice:${user.id}:${input.event}:${input.key}`},0))`,
    );
    const [existing] = await tx
      .select({ id: notificationsTable.id })
      .from(notificationsTable)
      .where(
        sql`${notificationsTable.userId}=${user.id} AND ${notificationsTable.type}=${input.event} AND ${notificationsTable.data}->>'eventKey'=${input.key}`,
      )
      .limit(1);
    if (existing) continue;
    const data = {
      _notificationRecipientRole:user.role,
      ...input.data,
      applicationId: input.applicationId,
      eventKey: input.key,
    };
    const url = notificationActionUrl(
      `/staff/applications/${input.applicationId}`,
      user.role,
      input.event,
      data,
    );
    const [row] = await tx
      .insert(notificationsTable)
      .values({
        userId: user.id,
        type: input.event,
        title: input.title,
        body: input.body,
        data,
        actionUrl: url,
        channel: "in_app",
      })
      .returning({ id: notificationsTable.id });
    await tx
      .insert(auditLogsTable)
      .values({
        userId: input.actorId,
        action: "notification_delivery",
        resource: "notification_delivery",
        resourceId: user.id,
        changes: JSON.stringify({
          version: 1,
          operationId: randomUUID(),
          event: input.event,
          channel: "in_app",
          status: "recorded",
          notificationId: row.id,
          binding: { kind: "application", id: input.applicationId },
        }),
      });
    await tx.execute(
      sql`SELECT pg_notify('notification_events',${JSON.stringify({ userId: user.id, notificationId: row.id, type: input.event, title: "", priority: notificationPriority(input.event), popup: notificationPreferenceAllows(input.event, user.notification_preferences, "popup") })})`,
    );
  }
}
