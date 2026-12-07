import { pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { inboxOuterConversationIdSql } from "../inboxConversationIndicators";
import { inboxBus } from "./eventBus";
import { classifyStaffInboxUrgency, readStaffUrgencyResult } from "./staffInboxAssist";
import { STAFF_INBOX_TEST_CONTACT, staffInboxAiMode, staffInboxFeatures, staffInboxWorkflowUatEnabled } from "./staffInboxFeatures";

export type StaffUrgency = { messageId: number; category: "payment" | "visa_deadline" | "complaint" | "cancellation"; priority: 1 | 2 };

export function staffInboxUrgencySql() {
  return sql<StaffUrgency | null>`(
    SELECT jsonb_build_object('messageId', u.message_id, 'category', u.category, 'priority', u.priority)
    FROM inbox_staff_urgency_reviews u
    WHERE u.message_id = (
      SELECT m.id FROM messages m WHERE m.conversation_id = ${inboxOuterConversationIdSql} AND m.direction = 'inbound'
      ORDER BY m.created_at DESC, m.id DESC LIMIT 1
    ) AND u.outcome = 'classified' AND u.dismissed_at IS NULL AND u.priority > 0
  )`;
}

const startup = new Date();
const syntheticMessages = new Map([
  ["staff-inbox-uat-urgency-payment", { category: "payment", level: "attention" }],
  ["staff-inbox-uat-urgency-visa", { category: "visa_deadline", level: "urgent" }],
  ["staff-inbox-uat-urgency-complaint", { category: "complaint", level: "attention" }],
  ["staff-inbox-uat-urgency-cancel", { category: "cancellation", level: "urgent" }],
]);

export async function runStaffInboxUrgencyTick() {
  const synthetic = staffInboxWorkflowUatEnabled();
  const provider = staffInboxAiMode(null) === "provider";
  if (!staffInboxFeatures().urgency || !(synthetic || provider)) return;
  const configured = process.env.INBOX_STAFF_URGENCY_SINCE;
  const since = configured ? new Date(configured) : startup;
  if (!Number.isFinite(since.getTime())) return;
  const { rows } = await pool.query<{
    id: number; conversation_id: number; body: string; external_message_id: string | null; synthetic: boolean;
  }>(`
    WITH ready AS (
      SELECT m.id, m.conversation_id, left(m.content, 1200) AS body, m.external_message_id,
        coalesce(ec.email = $2, false) AS synthetic
      FROM messages m JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN external_contacts ec ON ec.id = c.external_contact_id
      WHERE m.direction = 'inbound' AND m.created_at >= greatest($1::timestamptz, now() - interval '2 days')
        AND m.content <> '' AND c.is_archived = false AND c.channel <> 'internal'
        AND coalesce(ec.is_blocked, false) = false
        AND ($3 OR ($4 AND ec.email = $2 AND ec.external_id LIKE 'staff-inbox-uat-%'))
        AND NOT EXISTS (SELECT 1 FROM inbox_staff_urgency_reviews reviewed WHERE reviewed.message_id = m.id)
      ORDER BY m.created_at, m.id LIMIT 12
    ), claimed AS (
      INSERT INTO inbox_staff_urgency_reviews (message_id)
      SELECT id FROM ready ON CONFLICT DO NOTHING RETURNING message_id
    )
    SELECT ready.* FROM ready JOIN claimed ON claimed.message_id = ready.id
  `, [since, STAFF_INBOX_TEST_CONTACT, provider, synthetic]);
  for (const row of rows) {
    try {
      const result = synthetic && row.synthetic
        ? readStaffUrgencyResult(JSON.stringify(syntheticMessages.get(row.external_message_id ?? "") ?? { category: "normal", level: "normal" }))
        : await classifyStaffInboxUrgency(row.conversation_id, row.body);
      await pool.query("UPDATE inbox_staff_urgency_reviews SET outcome='classified', category=$2, priority=$3 WHERE message_id=$1 AND outcome='processing'",
        [row.id, result.category, result.priority]);
      if (result.priority) await inboxBus.publish({ type: "pipeline", conversationId: row.conversation_id });
    } catch {
      await pool.query("UPDATE inbox_staff_urgency_reviews SET outcome='unavailable' WHERE message_id=$1 AND outcome='processing'", [row.id]);
      console.warn("[staff-inbox-urgency] classification unavailable", row.id);
    }
  }
}

export async function dismissStaffInboxUrgency(conversationId: number, messageId: number, userId: number) {
  const result = await pool.query(`
    UPDATE inbox_staff_urgency_reviews u
    SET dismissed_at=coalesce(u.dismissed_at, now()), dismissed_by=coalesce(u.dismissed_by, $3)
    WHERE u.message_id=$2 AND u.priority > 0 AND u.message_id=(
      SELECT m.id FROM messages m WHERE m.conversation_id=$1 AND m.direction='inbound'
      ORDER BY m.created_at DESC, m.id DESC LIMIT 1
    )
  `, [conversationId, messageId, userId]);
  if (result.rowCount) await inboxBus.publish({ type: "pipeline", conversationId });
  return Boolean(result.rowCount);
}
