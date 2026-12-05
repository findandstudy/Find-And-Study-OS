import { pgTable, serial, integer, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { documentsTable } from "./documents";
import { studentsTable } from "./students";
import { usersTable } from "./users";

/** A durable request for student review, never verified evidence or AI consent. */
export const documentProfileReviewsTable = pgTable("document_profile_reviews", {
  id: serial("id").primaryKey(),
  studentId: integer("student_id").notNull().references(() => studentsTable.id, { onDelete: "cascade" }),
  documentId: integer("document_id").notNull().references(() => documentsTable.id, { onDelete: "cascade" }),
  requestedBy: integer("requested_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
}, table => [
  uniqueIndex("document_profile_reviews_document_student_uidx").on(table.studentId, table.documentId),
  index("document_profile_reviews_pending_idx").on(table.studentId, table.createdAt).where(sql`${table.approvedAt} IS NULL`),
]);
