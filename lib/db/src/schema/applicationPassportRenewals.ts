import { integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { applicationsTable } from "./applications";
import { documentsTable } from "./documents";
import { tasksTable } from "./tasks";

export const applicationPassportRenewalsTable = pgTable("application_passport_renewals", {
  applicationId: integer("application_id").primaryKey().references(() => applicationsTable.id, { onDelete: "cascade" }),
  taskId: integer("task_id").references(() => tasksTable.id, { onDelete: "set null" }),
  reason: text("reason").$type<"expired" | "needs_review">().notNull(),
  resumeStage: text("resume_stage").notNull(),
  channelConsent: jsonb("channel_consent").$type<Partial<{ email: boolean; whatsapp: boolean }>>().notNull().default({}),
  requestKeyHash: text("request_key_hash").unique(),
  requestBodyHash: text("request_body_hash"),
  replacementDocumentId: integer("replacement_document_id").references(() => documentsTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
});

export const applicationPassportRenewalDeliveriesTable = pgTable("application_passport_renewal_deliveries", {
  applicationId: integer("application_id").notNull().references(() => applicationPassportRenewalsTable.applicationId, { onDelete: "cascade" }),
  channel: text("channel").$type<"email" | "whatsapp">().notNull(),
  state: text("state").$type<"queued" | "attempting" | "accepted" | "review">().notNull().default("queued"),
  operationId: uuid("operation_id").notNull().unique(),
  providerReceipt: text("provider_receipt"),
}, (t) => [primaryKey({ columns: [t.applicationId, t.channel] })]);
