import { documentsTable } from "@workspace/db";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";

// Files received in a conversation may belong to several people. No bot
// may choose the owner. The staff save command creates a pending document.
// Before conversion, accept only reviewed files a human actually filed.
export function eligibleIntakeDocument() {
  return and(
    isNull(documentsTable.deletedAt),
    or(isNull(documentsTable.status), ne(documentsTable.status, "rejected")),
    or(
      and(isNull(documentsTable.sourceConversationId),
        sql`coalesce(${documentsTable.source}, '') not like 'inbox%'`),
      and(eq(documentsTable.status,"approved"),
        sql`${documentsTable.source} in ('inbox','inbox_manual')`),
    ),
  );
}
