import { integer, jsonb, pgTable, serial, text, timestamp, unique } from "drizzle-orm/pg-core";
import { universitiesTable } from "./universities";

export type UniversityOnboardingDocument = { key: string; name: string; type: string; bytes: number };
export type UniversityOnboardingEntry = {
  value: string;
  source: string;
  baseline: string | null;
  actor: "partner" | "staff";
  actorId: number | null;
  draft?: boolean;
  document?: UniversityOnboardingDocument;
  documentPage?: number;
  reviewerId?: number;
  decision?: "approve" | "keep";
};

export const universityOnboardingTable = pgTable("university_onboarding", {
  id: serial("id").primaryKey(),
  universityId: integer("university_id").notNull().references(() => universitiesTable.id, { onDelete: "cascade" }),
  academicYear: integer("academic_year").notNull(),
  revision: integer("revision").notNull().default(1),
  entries: jsonb("entries").notNull().default({}).$type<Record<string, UniversityOnboardingEntry>>(),
  requestedFields: jsonb("requested_fields").notNull().default([]).$type<string[]>(),
  tokenHash: text("token_hash").unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [unique("university_onboarding_school_year_uq").on(table.universityId, table.academicYear)]);
