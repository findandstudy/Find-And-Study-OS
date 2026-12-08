import { sql } from "drizzle-orm";
import { check, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { applicationsTable } from "./applications";
import { leadsTable } from "./leads";

export const embedAttributionReceiptsTable = pgTable("embed_attribution_receipts", {
  id: serial("id").primaryKey(),
  leadId: integer("lead_id").unique().references(() => leadsTable.id, { onDelete: "cascade" }),
  applicationId: integer("application_id").unique().references(() => applicationsTable.id, { onDelete: "cascade" }),
  widgetSlug: text("widget_slug").notNull(),
  siteOrigin: text("site_origin").notNull(),
  landingPage: text("landing_page").notNull(),
  referrerOrigin: text("referrer_origin"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  formLanguage: text("form_language"),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
}, (row) => [
  check("embed_attribution_single_record", sql`num_nonnulls(${row.leadId}, ${row.applicationId}) = 1`),
]);
