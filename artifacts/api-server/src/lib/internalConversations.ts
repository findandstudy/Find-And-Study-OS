import {
  conversationsTable as conversations,
  conversationParticipantsTable as members,
  messagesTable as messages,
  usersTable as users,
  db,
} from "@workspace/db";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";

// The list, read-state filter and badge share the same membership and read marker.
// Compare in Postgres to preserve timestamp precision, including at the read boundary.
function unreadBy(userId: number) {
  return and(
    eq(members.userId, userId),
    sql`${messages.senderId} IS DISTINCT FROM ${userId}`,
    sql`(${members.lastReadAt} IS NULL OR ${messages.createdAt} > ${members.lastReadAt})`,
  );
}

export function unreadInThread(userId: number) {
  return db.select({ id: messages.id }).from(members)
    .innerJoin(messages, eq(messages.conversationId, members.conversationId))
    .where(and(eq(members.conversationId, conversations.id), unreadBy(userId)));
}

// Count the full visible scope without loading conversation, profile or message payloads.
export async function internalUnreadSummary(userId: number, filter?: SQL) {
  const [result] = await db.select({
    total: sql<number>`count(*)`.mapWith(Number),
    mine: sql<number>`count(*) filter (where ${conversations.assignedToId} = ${userId})`.mapWith(Number),
  }).from(members)
    .innerJoin(conversations, eq(conversations.id, members.conversationId))
    .innerJoin(messages, eq(messages.conversationId, members.conversationId))
    .where(and(eq(conversations.channel, "internal"), unreadBy(userId), filter));
  return result;
}

export async function unreadByThread(userId: number, ids: number[]) {
  if (!ids.length) return new Map<number, number>();
  const counts = await db.select({
    id: members.conversationId,
    count: sql<number>`count(*)`.mapWith(Number),
  }).from(members)
    .innerJoin(messages, eq(messages.conversationId, members.conversationId))
    .where(and(inArray(members.conversationId, ids), unreadBy(userId)))
    .groupBy(members.conversationId);
  return new Map(counts.map(row => [row.id, row.count]));
}

// Student and agency portals both list all internal threads they participate in.
// Keep their existing archive policy and response shape. Staff use a filtered page.
export async function portalThreads(userId: number) {
  const membership = db.select({ id: members.conversationId }).from(members).where(eq(members.userId, userId));
  const threads = await db.select().from(conversations)
    .where(and(eq(conversations.channel, "internal"), inArray(conversations.id, membership)))
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id));
  if (!threads.length) return { data: [] };

  const ids = threads.map(thread => thread.id);
  const rows = await db.select({
    conversationId: members.conversationId, userId: members.userId,
    firstName: users.firstName, lastName: users.lastName, role: users.role, avatarUrl: users.avatarUrl,
  }).from(members)
    .innerJoin(users, eq(members.userId, users.id))
    .where(inArray(members.conversationId, ids));

  const participants = new Map<number, Omit<typeof rows[number], "conversationId">[]>();
  for (const { conversationId, ...person } of rows) {
    const group = participants.get(conversationId) ?? [];
    group.push(person);
    participants.set(conversationId, group);
  }
  const latest = await db.selectDistinctOn([messages.conversationId]).from(messages)
    .where(inArray(messages.conversationId, ids))
    .orderBy(messages.conversationId, desc(messages.createdAt), desc(messages.id));
  const lastMessage = new Map(latest.map(message => [message.conversationId, message]));
  const unread = await unreadByThread(userId, ids);
  return {
    data: threads.map(thread => ({
      ...thread,
      participants: participants.get(thread.id) ?? [],
      lastMessage: lastMessage.get(thread.id) ?? null,
      unreadCount: unread.get(thread.id) ?? 0,
    })),
  };
}
