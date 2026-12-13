import { channelAccountsTable, conversationsTable, db, messagesTable } from "@workspace/db";
import { and, eq, exists, inArray, isNull, isNotNull, ne, or, sql } from "drizzle-orm";
import { activeSandboxInboxConversation, ordinaryInboxConversation } from "./zernioSandboxInbox";

export const inboxNonTestConversation = sql`NOT (
  COALESCE(${conversationsTable.title}, '') ILIKE 'Playwright Inbox%'
  OR COALESCE(${conversationsTable.title}, '') ILIKE 'automated e2e webhook%'
  OR (COALESCE(${conversationsTable.title}, '') ILIKE 'WhatsApp to %' AND ${conversationsTable.status} = 'queued')
)`;

export async function listAvailableInboxChannels(canSeeSandbox: boolean): Promise<string[]> {
  const activeAccount = and(eq(channelAccountsTable.isActive, true), eq(channelAccountsTable.status, "active"));
  const candidates = sql`(
    SELECT ${channelAccountsTable.channel} FROM ${channelAccountsTable} WHERE ${activeAccount}
    UNION VALUES ('web_chat'), ('web_form')${canSeeSandbox ? sql`, ('whatsapp')` : sql``}
  ) AS inbox_channels(channel)`;

  const channelWithConversation = db.select({ id: conversationsTable.id }).from(conversationsTable)
    .leftJoin(channelAccountsTable, and(
      eq(channelAccountsTable.id, conversationsTable.channelAccountId),
      eq(channelAccountsTable.channel, conversationsTable.channel),
      activeAccount,
    ))
    .where(and(
      sql`${conversationsTable.channel} = inbox_channels.channel`,
      ne(conversationsTable.channel, "internal"),
      inboxNonTestConversation,
      or(
        and(ordinaryInboxConversation, or(
          isNotNull(channelAccountsTable.id),
          and(isNull(conversationsTable.channelAccountId), inArray(conversationsTable.channel, ["web_chat", "web_form"])),
        )),
        canSeeSandbox ? and(eq(conversationsTable.channel, "whatsapp"), activeSandboxInboxConversation) : undefined,
      ),
      exists(db.select({ id: messagesTable.id }).from(messagesTable).where(and(
        eq(messagesTable.conversationId, conversationsTable.id),
        inArray(messagesTable.direction, ["inbound", "outbound"]),
      ))),
    ));

  const rows = await db.select({ channel: sql<string>`inbox_channels.channel` })
    .from(candidates).where(exists(channelWithConversation));
  return [...new Set(rows.map(({ channel }) => channel === "facebook" ? "messenger" : channel))];
}
