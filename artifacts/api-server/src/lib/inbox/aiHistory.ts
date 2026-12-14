import { conversationsTable as conversation, db, messagesTable as message } from "@workspace/db";
import { and, desc, eq, inArray, lte, or, sql } from "drizzle-orm";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// A phone number, e-mail address or even a shared CRM contact does not bind
// two threads to the same audience. Filter before LIMIT and keep raw provider
// metadata, staff notes and unsent drafts out of all AI transcript projections.
export async function readInboxAiHistory(
  id: number,
  limit: 18 | 20 | 30 | 40 | 50,
  options: {
    internal?: boolean;
    throughId?: number;
    contactId?: number | null;
    channel?: string;
    executor?: Tx;
  } = {},
) {
  const published = inArray(message.status, ["sent", "delivered", "read"]);
  const rows = await (options.executor ?? db).select({
    id: message.id,
    direction: message.direction,
    content: message.content,
    createdAt: message.createdAt,
    senderId: message.senderId,
    status: message.status,
    botSent: sql<boolean>`coalesce(${message.metadata}->>'botSent','false') = 'true'`,
  }).from(message).innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(and(
      eq(message.conversationId, id),
      eq(message.channel, conversation.channel),
      options.channel === undefined ? undefined : eq(conversation.channel, options.channel),
      options.contactId === undefined ? undefined : sql`${conversation.externalContactId} is not distinct from ${options.contactId}::integer`,
      options.throughId == null ? undefined : lte(message.id, options.throughId),
      sql`coalesce(${message.metadata}->>'systemEvent','false') = 'false'`,
      sql`coalesce(${message.metadata}->>'simulated','false') = 'false'`,
      sql`coalesce(${message.metadata}->>'botHandoffNote','false') = 'false'`,
      options.internal
        ? and(eq(conversation.channel, "internal"), eq(message.direction, "internal"), published)
        : and(sql`${conversation.channel} <> 'internal'`, or(
          and(eq(message.direction, "inbound"), inArray(message.status, ["received", "read", "delivered", "sent"])),
          and(eq(message.direction, "outbound"), published),
        )),
    )).orderBy(desc(message.createdAt), desc(message.id)).limit(limit);
  return rows.reverse();
}
