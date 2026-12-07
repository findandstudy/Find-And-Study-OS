import { pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { inboxOuterConversationIdSql } from "../inboxConversationIndicators";
import { isValidTimeZone } from "./botSchedule";

const noNewInbound = sql`NOT EXISTS (
  SELECT 1 FROM messages m WHERE m.conversation_id = sn.conversation_id
    AND m.direction = 'inbound' AND m.id > sn.last_inbound_id
)`;

export function staffInboxSnoozedUntilSql(userId: number) {
  return sql<Date | null>`(
    SELECT sn.snoozed_until FROM inbox_staff_snoozes sn
    WHERE sn.user_id = ${userId} AND sn.conversation_id = ${inboxOuterConversationIdSql}
      AND sn.snoozed_until > now() AND ${noNewInbound}
  )`.mapWith(value => value == null ? null : new Date(value));
}

export async function nextStaffInboxWake(userId: number) {
  const { rows: [row] } = await pool.query<{ next: Date | null }>(
    "SELECT min(snoozed_until) AS next FROM inbox_staff_snoozes WHERE user_id=$1 AND snoozed_until>now()",
    [userId],
  );
  return row?.next ?? null;
}

export async function readStaffInboxSnooze(userId: number, conversationId: number) {
  const result = await pool.query<{ until: Date | null; lastInboundId: number }>(`
    SELECT
      (SELECT sn.snoozed_until FROM inbox_staff_snoozes sn
        WHERE sn.user_id = $1 AND sn.conversation_id = $2
          AND sn.snoozed_until > now() AND NOT EXISTS (
            SELECT 1 FROM messages m WHERE m.conversation_id = sn.conversation_id
              AND m.direction = 'inbound' AND m.id > sn.last_inbound_id
          )) AS until,
      (SELECT coalesce(max(id), 0) FROM messages
        WHERE conversation_id = $2 AND direction = 'inbound') AS "lastInboundId"
  `, [userId, conversationId]);
  return result.rows[0];
}

const inboundId = z.number().int().min(0).max(2147483647);
export const staffInboxSnoozeInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("resume") }).strict(),
  z.object({ kind: z.literal("hour"), lastInboundId: inboundId }).strict(),
  z.object({ kind: z.literal("tomorrow"), lastInboundId: inboundId }).strict(),
  z.object({ kind: z.literal("custom"), lastInboundId: inboundId, until: z.string().datetime() }).strict(),
]);

export async function changeStaffInboxSnooze(
  userId: number,
  conversationId: number,
  input: z.infer<typeof staffInboxSnoozeInput>,
) {
  if (input.kind === "resume") {
    await pool.query("DELETE FROM inbox_staff_snoozes WHERE user_id=$1 AND conversation_id=$2", [userId, conversationId]);
    return { until: null };
  }
  const until = input.kind === "custom" ? new Date(input.until) : null;
  if (until && (!Number.isFinite(until.getTime()) || until.getTime() <= Date.now())) return null;
  const timezone = input.kind === "tomorrow"
    ? (await pool.query<{ timezone: string | null }>("SELECT timezone FROM users WHERE id=$1", [userId])).rows[0]?.timezone
    : null;
  const zone = timezone && isValidTimeZone(timezone) ? timezone : "Europe/Istanbul";
  const result = await pool.query<{ until: Date }>(`
    INSERT INTO inbox_staff_snoozes (user_id, conversation_id, snoozed_until, last_inbound_id)
    SELECT $1, c.id,
      CASE $3 WHEN 'custom' THEN $4::timestamptz
        WHEN 'tomorrow' THEN (date_trunc('day', now() AT TIME ZONE $5) + interval '1 day 9 hours') AT TIME ZONE $5
        ELSE now() + interval '1 hour' END,
      $6
    FROM conversations c WHERE c.id=$2 AND c.is_archived=false
      AND $6 = (SELECT coalesce(max(m.id), 0) FROM messages m WHERE m.conversation_id=c.id AND m.direction='inbound')
    ON CONFLICT (user_id, conversation_id) DO UPDATE SET
      snoozed_until=excluded.snoozed_until, last_inbound_id=excluded.last_inbound_id
    RETURNING snoozed_until AS until
  `, [userId, conversationId, input.kind, until, zone, input.lastInboundId]);
  return result.rows[0] ?? null;
}
