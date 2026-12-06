import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { documentsTable } from "./documents";
import { studentsTable } from "./students";
import { usersTable } from "./users";

export const studentVerifiedSatScoresTable = pgTable("student_verified_sat_scores", {
  studentId: integer("student_id").primaryKey().references(() => studentsTable.id, { onDelete: "cascade" }),
  documentId: integer("document_id").references(() => documentsTable.id, { onDelete: "set null" }),
  documentVersion: text("document_version").notNull(),
  total: integer("total").notNull(),
  verifiedBy: integer("verified_by").references(() => usersTable.id, { onDelete: "set null" }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});
