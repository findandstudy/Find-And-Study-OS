import { pgTable, serial, integer, text, jsonb, timestamp, index, uniqueIndex, foreignKey, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { applicationsTable } from "./applications";
import { studentsTable } from "./students";
import { usersTable } from "./users";
// Immutable legacy-runtime assessment facts, not admission, consent, verified
// evidence, a relationship grant or authorization to contact/submit.
export const applicationEligibilityReceiptsTable = pgTable("application_eligibility_receipts", {
    id: serial("id").primaryKey(),
    applicationId: integer("application_id").notNull(),
    studentId: integer("student_id").notNull().references(() => studentsTable.id, { onDelete: "restrict" }),
    createdBy: integer("created_by").references(() => usersTable.id, { onDelete: "restrict" }),
    schemaVersion: integer("schema_version").notNull().default(1),
    purpose: text("purpose").notNull(),
    source: text("source").notNull(),
    decision: text("decision").notNull(),
    contentHash: text("content_hash").notNull(),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
    foreignKey({ name: "application_eligibility_receipts_subject_fk", columns: [table.applicationId, table.studentId], foreignColumns: [applicationsTable.id, applicationsTable.studentId] }).onDelete("restrict"),
    uniqueIndex("application_eligibility_receipts_fact_uidx").on(table.applicationId, table.purpose, table.contentHash),
    uniqueIndex("application_eligibility_receipts_subject_uidx").on(table.id, table.applicationId, table.studentId),
    index("application_eligibility_receipts_application_idx").on(table.applicationId, table.createdAt),
    index("application_eligibility_receipts_student_idx").on(table.studentId),
    check("application_eligibility_receipts_version_chk", sql `${table.schemaVersion} = 1`),
    check("application_eligibility_receipts_purpose_chk", sql `${table.purpose} IN ('creation', 'pre_submit', 'alternative_offer')`),
    check("application_eligibility_receipts_source_chk", sql `${table.source} IN ('course_finder', 'public_apply', 'embed', 'staff_application', 'portal_worker', 'manual_review')`),
    check("application_eligibility_receipts_decision_chk", sql `${table.decision} IN ('compatible', 'review_required', 'nationality_required', 'nationality_blocked')`),
    check("application_eligibility_receipts_hash_chk", sql `${table.contentHash} ~ '^[0-9a-f]{64}$'`),
    check("application_eligibility_receipts_snapshot_chk", sql `jsonb_typeof(${table.snapshot}) = 'object' AND octet_length(${table.snapshot}::text) <= 131072 AND coalesce(${table.snapshot}->>'authorizationEffect', '') = 'NONE'`),
]);
