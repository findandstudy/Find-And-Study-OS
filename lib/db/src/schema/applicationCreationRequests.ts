import { pgTable, serial, text, integer, jsonb, timestamp, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { studentsTable } from "./students";
import { applicationsTable } from "./applications";

// Legacy runtime-scoped command receipts. No capability grant or tenant adoption
// is implied; callers must revalidate current student/application authority.
export const applicationCreationRequestsTable = pgTable("application_creation_requests", {
  id: serial("id").primaryKey(),
  actorUserId: integer("actor_user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  receiptVersion: integer("receipt_version").notNull().default(1),
  keyHash: text("key_hash").notNull(),
  requestHash: text("request_hash").notNull(),
  studentId: integer("student_id").notNull().references(() => studentsTable.id, { onDelete: "restrict" }),
  applicationId: integer("application_id").notNull().references(() => applicationsTable.id, { onDelete: "restrict" }),
  response: jsonb("response").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex("application_creation_requests_actor_key_uidx").on(table.actorUserId, table.keyHash),
  uniqueIndex("application_creation_requests_application_uidx").on(table.applicationId),
  index("application_creation_requests_student_idx").on(table.studentId),
  check("application_creation_requests_version_chk", sql`${table.receiptVersion} = 1`),
  check("application_creation_requests_key_hash_chk", sql`${table.keyHash} ~ '^[0-9a-f]{64}$'`),
  check("application_creation_requests_request_hash_chk", sql`${table.requestHash} ~ '^[0-9a-f]{64}$'`),
  check("application_creation_requests_response_chk", sql`jsonb_typeof(${table.response}) = 'object' AND octet_length(${table.response}::text) <= 131072`),
]);
