import { pgTable, serial, integer, text, uuid, timestamp, uniqueIndex, index, foreignKey, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { applicationEligibilityReceiptsTable } from "./applicationEligibilityReceipts";
import { usersTable } from "./users";
import { programsTable } from "./universities";

export const applicationAlternativeDecisionsTable = pgTable("application_alternative_decisions", {
  id: serial("id").primaryKey(), offerId: integer("offer_id").notNull(),
  applicationId: integer("application_id").notNull(), studentId: integer("student_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  requestKey: uuid("request_key").notNull(), decision: text("decision").notNull(),
  programId: integer("program_id").references(() => programsTable.id, { onDelete: "restrict" }),
  offerHash: text("offer_hash").notNull(), authorizationEffect: text("authorization_effect").notNull().default("NONE"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  foreignKey({name:"application_alternative_decisions_subject_fk",columns:[table.offerId,table.applicationId,table.studentId],foreignColumns:[applicationEligibilityReceiptsTable.id,applicationEligibilityReceiptsTable.applicationId,applicationEligibilityReceiptsTable.studentId]}).onDelete("restrict"),
  uniqueIndex("application_alternative_decisions_request_uidx").on(table.userId,table.requestKey),
  index("application_alternative_decisions_offer_idx").on(table.offerId,table.id),
  check("application_alternative_decisions_choice_chk",sql`(${table.decision} = 'interested' AND ${table.programId} IS NOT NULL) OR (${table.decision} <> 'interested' AND ${table.programId} IS NULL)`),
  check("application_alternative_decisions_decision_check",sql`${table.decision} IN ('interested','request_adviser','not_interested')`),
  check("application_alternative_decisions_offer_hash_check",sql`${table.offerHash} ~ '^[0-9a-f]{64}$'`),
  check("application_alternative_decisions_authorization_effect_check",sql`${table.authorizationEffect} = 'NONE'`),
]);
