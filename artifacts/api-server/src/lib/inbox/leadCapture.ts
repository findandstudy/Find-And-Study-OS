import { intakeBranch } from "../branchAssignment";
// FAZ 3 — AI agent lead capture & document tracking.
//
// This module turns the inbox intake bot from a "replier" into a funnel
// advancer. On each handled inbound message (while the bot is enabled) the
// engine calls in here to:
//   1. Run a SEPARATE, confident-only structured extraction (own Claude call,
//      test-overridable) over the conversation transcript.
//   2. Idempotently create OR update a native Lead, matched by phone/email so a
//      duplicate is never produced, link it to the conversation, and advance
//      the pipeline stage forward (never downgrade).
//   3. Compute which level-appropriate documents are still missing so the bot
//      can prompt for them. Real inbound files are persisted by
//      inboundDocumentPersistence.ts after byte-level validation.
//
// Everything here is best-effort: callers wrap calls in try/catch so a capture
// or extraction failure never blocks the auto-reply.
import {
  db,
  conversationsTable,
  externalContactsTable,
  leadsTable,
  studentsTable,
  documentsTable,
} from "@workspace/db";
import { getCurrentSeason } from "../season";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { readInboxAiHistory } from "./aiHistory";
import { z } from "zod";
import { getAnthropicClient } from "@workspace/integrations-anthropic-ai";
import {
  getDocEquivalenceGroup,
  getRelevantGroupsForLevel,
  type DocEquivalenceGroupId,
} from "@workspace/doc-equivalence";
import { DEFAULT_BOT_MODEL } from "./aiAgentConfig";
import { validateStudentDocumentFile } from "@workspace/file-upload-validation";
import { resolveIdentity } from "./identityResolver";
import { directOrigin } from "../originHelper";
import { applyLeadAssignmentRules } from "../leadAssignment";
import { toLatinUpper, normalizePhoneField } from "../textNormalize";
import crypto from "node:crypto";

// Dedicated extraction model — cheap + structured. Independent of the reply
// model so cost is bounded.
const STRUCTURED_EXTRACTION_MODEL = DEFAULT_BOT_MODEL;

// How many transcript turns we feed the extractor. Intake is short-turn.
const EXTRACTION_HISTORY_LIMIT = 40;

// ---------------------------------------------------------------------------
// Structured extraction (separate Claude call + test seam)
// ---------------------------------------------------------------------------

export interface StructuredLeadFields {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  motherName: string | null;
  fatherName: string | null;
  program: string | null;
  language: string | null;
  country: string | null;
  city: string | null;
  university: string | null;
  department: string | null;
  campus: string | null;
  gender: string | null;
  checkInDate: string | null;
  duration: string | null;
  /** Free-form budget text as the student stated it (e.g. "5000 USD/year"). */
  budget: string | null;
  /** Raw study level as stated (e.g. "master", "lisans"); normalized later. */
  level: string | null;
  /** Student-profile fields collected explicitly in chat; never inferred. */
  dateOfBirth?: string | null;
  nationality?: string | null;
  passportNumber?: string | null;
  passportIssueDate?: string | null;
  passportExpiry?: string | null;
  address?: string | null;
  addressCity?: string | null;
  postalCode?: string | null;
  highSchool?: string | null;
  universityBachelor?: string | null;
  universityMaster?: string | null;
  graduationYear?: string | null;
  gpa?: string | null;
}

export interface StructuredExtractionInput {
  transcript: string;
}

const EMPTY_FIELDS: StructuredLeadFields = {
  firstName: null,
  lastName: null,
  email: null,
  motherName: null,
  fatherName: null,
  program: null,
  language: null,
  country: null,
  city: null,
  university: null,
  department: null,
  campus: null,
  gender: null,
  checkInDate: null,
  duration: null,
  budget: null,
  level: null,
  dateOfBirth: null,
  nationality: null,
  passportNumber: null,
  passportIssueDate: null,
  passportExpiry: null,
  address: null,
  addressCity: null,
  postalCode: null,
  highSchool: null,
  universityBachelor: null,
  universityMaster: null,
  graduationYear: null,
  gpa: null,
};

// Test seam: tests override the extractor to assert capture/upsert behavior
// without spending tokens or needing an API key.
let __structuredExtractionOverride:
  | ((input: StructuredExtractionInput) => Promise<StructuredLeadFields>)
  | null = null;
export function __setStructuredExtractionOverrideForTests(
  fn: ((input: StructuredExtractionInput) => Promise<StructuredLeadFields>) | null,
): void {
  __structuredExtractionOverride = fn;
}

const STRUCTURED_EXTRACTION_SYSTEM =
  "You are a CRM intake data extractor for an international study-abroad agency. " +
  "Read the WhatsApp conversation and extract ONLY the fields you are CONFIDENT about. " +
  "If a field is not explicitly and clearly stated, return null for it — never guess, never infer.\n" +
  "Return ONLY valid JSON with this exact shape — no markdown, no explanation:\n" +
  '{ "firstName": string|null, "lastName": string|null, "email": string|null, ' +
  '"motherName": string|null, "fatherName": string|null, "program": string|null, ' +
  '"language": string|null, "country": string|null, "budget": string|null, "level": string|null }\n' +
  'Also include: "city", "university", "department", "campus", "gender", "checkInDate", "duration", ' +
  '"dateOfBirth", "nationality", "passportNumber", "passportIssueDate", "passportExpiry", "address", ' +
  '"addressCity", "postalCode", "highSchool", "universityBachelor", "universityMaster", "graduationYear", "gpa" as string|null.\n' +
  '- "program": the field/program of study they want (e.g. "Computer Engineering").\n' +
  '- "language": preferred language of instruction (e.g. "English").\n' +
  '- "country": destination country they want to study in.\n' +
  '- "budget": yearly budget exactly as stated.\n' +
  '- "level": study level as stated (e.g. "bachelor", "master", "phd", "associate").';

const extractionSchema = z.object({
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  email: z.string().nullable(),
  motherName: z.string().nullable(),
  fatherName: z.string().nullable(),
  program: z.string().nullable(),
  language: z.string().nullable(),
  country: z.string().nullable(),
  city: z.string().nullable(),
  university: z.string().nullable(),
  department: z.string().nullable(),
  campus: z.string().nullable(),
  gender: z.string().nullable(),
  checkInDate: z.string().nullable(),
  duration: z.string().nullable(),
  budget: z.string().nullable(),
  level: z.string().nullable(),
  dateOfBirth: z.string().nullable().optional(),
  nationality: z.string().nullable().optional(),
  passportNumber: z.string().nullable().optional(),
  passportIssueDate: z.string().nullable().optional(),
  passportExpiry: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  addressCity: z.string().nullable().optional(),
  postalCode: z.string().nullable().optional(),
  highSchool: z.string().nullable().optional(),
  universityBachelor: z.string().nullable().optional(),
  universityMaster: z.string().nullable().optional(),
  graduationYear: z.string().nullable().optional(),
  gpa: z.string().nullable().optional(),
});

/** Normalize "" / whitespace-only model output to null. */
function nullifyBlank(v: string | null): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t ? t : null;
}

function sanitizeFields(raw: StructuredLeadFields): StructuredLeadFields {
  return {
    firstName: nullifyBlank(raw.firstName),
    lastName: nullifyBlank(raw.lastName),
    email: nullifyBlank(raw.email),
    motherName: nullifyBlank(raw.motherName),
    fatherName: nullifyBlank(raw.fatherName),
    program: nullifyBlank(raw.program),
    language: nullifyBlank(raw.language),
    country: nullifyBlank(raw.country),
    city: nullifyBlank(raw.city),
    university: nullifyBlank(raw.university),
    department: nullifyBlank(raw.department),
    campus: nullifyBlank(raw.campus),
    gender: nullifyBlank(raw.gender),
    checkInDate: nullifyBlank(raw.checkInDate),
    duration: nullifyBlank(raw.duration),
    budget: nullifyBlank(raw.budget),
    level: nullifyBlank(raw.level),
    dateOfBirth: nullifyBlank(raw.dateOfBirth ?? null),
    nationality: nullifyBlank(raw.nationality ?? null),
    passportNumber: nullifyBlank(raw.passportNumber ?? null),
    passportIssueDate: nullifyBlank(raw.passportIssueDate ?? null),
    passportExpiry: nullifyBlank(raw.passportExpiry ?? null),
    address: nullifyBlank(raw.address ?? null),
    addressCity: nullifyBlank(raw.addressCity ?? null),
    postalCode: nullifyBlank(raw.postalCode ?? null),
    highSchool: nullifyBlank(raw.highSchool ?? null),
    universityBachelor: nullifyBlank(raw.universityBachelor ?? null),
    universityMaster: nullifyBlank(raw.universityMaster ?? null),
    graduationYear: nullifyBlank(raw.graduationYear ?? null),
    gpa: nullifyBlank(raw.gpa ?? null),
  };
}

/**
 * Run the confident-only structured extraction over a transcript. Honors the
 * test override. Throws on a malformed model response (caller wraps).
 */
export async function extractStructuredLead(
  input: StructuredExtractionInput,
): Promise<StructuredLeadFields> {
  if (__structuredExtractionOverride) {
    return sanitizeFields(await __structuredExtractionOverride(input));
  }
  const anthropic = await getAnthropicClient();
  const aiResponse = await anthropic.messages.create({
    model: STRUCTURED_EXTRACTION_MODEL,
    max_tokens: 400,
    system: STRUCTURED_EXTRACTION_SYSTEM,
    messages: [{ role: "user", content: `Conversation:\n${input.transcript}` }],
  });
  const textBlock = aiResponse.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") throw new Error("AI returned no text");
  return sanitizeFields(extractionSchema.parse(JSON.parse(textBlock.text.trim())));
}

// ---------------------------------------------------------------------------
// Study-level normalization → doc-equivalence level keys.
// ---------------------------------------------------------------------------

/**
 * Map a free-form study-level string (English/Turkish, any case) to the
 * normalized level keys used by APPLY_FORM_GROUPS_BY_LEVEL
 * (pre_bachelors | bachelors | masters | phd | others). Returns null when it
 * can't confidently classify — callers treat null as "no doc requirements".
 */
export function normalizeLevel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (/(phd|ph\.d|doctor|doktora|doctora)/.test(s)) return "phd";
  if (/(master|yüksek lisans|yuksek lisans|m\.?sc|m\.?a\b|graduate)/.test(s)) return "masters";
  if (/(associate|önlisans|onlisans|ön lisans|on lisans|foundation|pre[- ]?bachelor)/.test(s)) {
    return "pre_bachelors";
  }
  if (/(bachelor|undergrad|lisans|b\.?sc|b\.?a\b|licence|license)/.test(s)) return "bachelors";
  return null;
}

// ---------------------------------------------------------------------------
// Pipeline stage advancement (forward-only).
// ---------------------------------------------------------------------------

// Advisory-lock namespaces (arbitrary, file-local) used to serialize concurrent
// bot writes. maybeAutoReply runs fire-and-forget, so two inbound messages can
// reach capture concurrently; these locks prevent duplicate leads / document rows.
const LEAD_CAPTURE_LOCK_NS = 7311;

const STAGE_RANK: Record<string, number> = {
  new: 0,
  contacted: 1,
  interested: 2,
  qualified: 3,
  converted: 4,
  lost: 5,
};

/**
 * Decide the stage the bot's gathered information justifies. The bot never
 * jumps past "qualified" — converting / losing a lead is a human/finance
 * decision.
 */
export function computeTargetStage(fields: StructuredLeadFields, hasContact: boolean): string {
  const hasName = Boolean(fields.firstName || fields.lastName);
  const hasIntent = Boolean(fields.program || fields.level);
  const hasReach = Boolean(fields.email || hasContact);
  if (hasName && hasIntent && hasReach) return "qualified";
  if (
    fields.program ||
    fields.level ||
    fields.country ||
    fields.budget ||
    fields.language ||
    fields.email
  ) {
    return "interested";
  }
  return "contacted";
}

/**
 * Return the further-along of two stages. Terminal stages (converted/lost) and
 * any unknown custom stage are never overwritten by the bot.
 */
export function advanceStage(current: string | null | undefined, target: string): string {
  const cur = current ?? "new";
  const curRank = STAGE_RANK[cur];
  const tgtRank = STAGE_RANK[target];
  // Unknown current stage (custom pipeline) — leave it untouched.
  if (curRank === undefined) return cur;
  if (tgtRank === undefined) return cur;
  // Never pull a converted/lost lead back into the active funnel.
  if (cur === "converted" || cur === "lost") return cur;
  return tgtRank > curRank ? target : cur;
}

type AccommodationSlotKey = "city" | "university" | "department" | "campus" | "gender" | "checkInDate" | "duration" | "budget";

function mergeAccommodationSlots(
  educationData: unknown,
  fields: StructuredLeadFields,
): { value: Record<string, unknown>; changed: boolean } {
  const root = educationData && typeof educationData === "object"
    ? { ...(educationData as Record<string, unknown>) }
    : {};
  const current = root.accommodationSlots && typeof root.accommodationSlots === "object"
    ? { ...(root.accommodationSlots as Record<string, unknown>) }
    : {};
  const candidates: Record<AccommodationSlotKey, string | null> = {
    city: fields.city,
    university: fields.university,
    department: fields.department,
    campus: fields.campus,
    gender: fields.gender,
    checkInDate: fields.checkInDate,
    duration: fields.duration,
    budget: fields.budget,
  };
  let changed = false;
  for (const [key, value] of Object.entries(candidates)) {
    if (value && !current[key]) {
      current[key] = value;
      changed = true;
    }
  }
  if (changed) root.accommodationSlots = current;

  // Keep the richer admissions profile in the Lead's existing JSON payload so
  // the normal Lead -> Student conversion can consume it later. Values are
  // fill-only: staff edits and earlier verified extraction always win.
  const profile = root.applicationIntake && typeof root.applicationIntake === "object"
    ? { ...(root.applicationIntake as Record<string, unknown>) }
    : {};
  const profileCandidates: Record<string, string | null | undefined> = {
    gender: fields.gender,
    dateOfBirth: fields.dateOfBirth,
    nationality: fields.nationality,
    passportNumber: fields.passportNumber?.toUpperCase(),
    passportIssueDate: fields.passportIssueDate,
    passportExpiry: fields.passportExpiry,
    address: fields.address,
    addressCity: fields.addressCity,
    postalCode: fields.postalCode,
    highSchool: fields.highSchool,
    universityBachelor: fields.universityBachelor,
    universityMaster: fields.universityMaster,
    graduationYear: fields.graduationYear,
    gpa: fields.gpa,
  };
  for (const [key, value] of Object.entries(profileCandidates)) {
    if (value && !profile[key]) {
      profile[key] = value;
      changed = true;
    }
  }
  if (Object.keys(profile).length > 0) root.applicationIntake = profile;
  return { value: root, changed };
}

export async function getAccommodationSlotInstruction(leadId: number | null): Promise<string> {
  if (!leadId) return "";
  const [lead] = await db.select({ educationData: leadsTable.educationData })
    .from(leadsTable)
    .where(eq(leadsTable.id, leadId));
  const root = lead?.educationData && typeof lead.educationData === "object"
    ? lead.educationData as Record<string, unknown>
    : {};
  const slots = root.accommodationSlots && typeof root.accommodationSlots === "object"
    ? root.accommodationSlots as Record<string, unknown>
    : {};
  const filled = Object.entries(slots).filter(([, value]) => typeof value === "string" && value.trim());
  if (!filled.length) return "";
  return [
    "## Persisted accommodation intake slots",
    ...filled.map(([key, value]) => `- ${key}: ${value}`),
    "- Treat these as already supplied. Never ask for them again unless the student explicitly gives a conflicting value; then ask which value is correct.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Lead upsert (idempotent by phone/email).
// ---------------------------------------------------------------------------

export interface CaptureResult {
  leadId: number | null;
  studentId: number | null;
  /** true when a NEW lead row was created (vs. an existing one updated). */
  created: boolean;
  /** The lead's stage after capture (null when no lead was touched). */
  stage: string | null;
  /** Normalized study level resolved for this contact, if any. */
  level: string | null;
  /** Confident-only values extracted from the conversation in this pass. */
  capturedFields: StructuredLeadFields;
}

const NO_CAPTURE: CaptureResult = {
  leadId: null,
  studentId: null,
  created: false,
  stage: null,
  level: null,
  capturedFields: { ...EMPTY_FIELDS },
};

async function buildTranscript(conv: typeof conversationsTable.$inferSelect, throughId?: number): Promise<string> {
  const rows = await readInboxAiHistory(conv.id, EXTRACTION_HISTORY_LIMIT, {
    channel: conv.channel, contactId: conv.externalContactId, throughId,
  });
  return rows
    .map((m) => `[${m.direction === "inbound" ? "Customer" : "Agent"}] ${m.content}`)
    .join("\n");
}

/**
 * Extract from the conversation transcript and idempotently create/update the
 * linked Lead. Matched by phone/email via resolveIdentity so a contact who
 * writes from a new conversation never produces a duplicate lead. Advances the
 * pipeline stage forward and links the lead to the conversation's contact.
 *
 * When the contact is already a Student, no lead is created — we return the
 * student id so document tracking can still attach to it.
 */
export async function captureLeadFromConversation(opts: {
  conversationId: number;
  throughId?: number;
  expectedContactId?: number | null;
}): Promise<CaptureResult> {
  const { conversationId } = opts;

  const [conv] = await db
    .select()
    .from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId));
  if (!conv || !conv.externalContactId || conv.channel === "internal" ||
      (opts.expectedContactId !== undefined && conv.externalContactId !== opts.expectedContactId)) return NO_CAPTURE;

  const [contact] = await db
    .select()
    .from(externalContactsTable)
    .where(eq(externalContactsTable.id, conv.externalContactId));
  if (!contact || contact.isBlocked) return NO_CAPTURE;

  // Extract before resolving Lead vs Student. The old early-return for an
  // already-linked student meant that useful facts supplied later in chat
  // (email, parents' names, level, passport/profile fields) were discarded.
  const transcript = await buildTranscript(conv, opts.throughId);
  let fields: StructuredLeadFields = { ...EMPTY_FIELDS };
  if (transcript.trim()) {
    try {
      fields = await extractStructuredLead({ transcript });
    } catch {
      fields = { ...EMPTY_FIELDS };
    }
  }

  const patchStudentFromFields = async (studentId: number) => {
    const [student] = await db
      .select()
      .from(studentsTable)
      .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
    if (!student) return null;
    const patch: Record<string, unknown> = {};
    const fill = (column: keyof typeof student, value: string | null | undefined) => {
      if (value && !student[column]) patch[column as string] = value;
    };
    fill("email", fields.email?.toLowerCase());
    fill("phone", contact.phone ? normalizePhoneField(contact.phone) : null);
    fill("phoneE164", contact.phoneE164);
    fill("motherName", fields.motherName ? toLatinUpper(fields.motherName) : null);
    fill("fatherName", fields.fatherName ? toLatinUpper(fields.fatherName) : null);
    fill("interestedLevel", fields.level);
    fill("gender", fields.gender?.toLowerCase());
    fill("dateOfBirth", fields.dateOfBirth);
    fill("nationality", fields.nationality);
    fill("passportNumber", fields.passportNumber?.toUpperCase());
    fill("passportIssueDate", fields.passportIssueDate);
    fill("passportExpiry", fields.passportExpiry);
    fill("address", fields.address);
    fill("addressCity", fields.addressCity);
    fill("postalCode", fields.postalCode);
    fill("highSchool", fields.highSchool);
    fill("universityBachelor", fields.universityBachelor);
    fill("universityMaster", fields.universityMaster);
    fill("gpa", fields.gpa);
    if (fields.graduationYear && !student.graduationYear) {
      const year = Number.parseInt(fields.graduationYear, 10);
      if (Number.isInteger(year) && year >= 1900 && year <= 2200) patch.graduationYear = year;
    }
    if (Object.keys(patch).length > 0) {
      await db.update(studentsTable).set(patch).where(eq(studentsTable.id, student.id));
    }
    return { ...student, ...patch };
  };

  // Already a student — never create a duplicate Lead, but continue filling
  // only empty Student fields from explicit chat facts.
  if (contact.studentId != null) {
    const stu = await patchStudentFromFields(contact.studentId);
    if (stu) {
      return {
        ...NO_CAPTURE,
        studentId: stu.id,
        level: normalizeLevel(fields.level) ?? normalizeLevel(stu.interestedLevel),
        capturedFields: fields,
      };
    }
  }

  const email = fields.email?.toLowerCase() || contact.email?.toLowerCase() || null;
  const phone = contact.phoneE164 || contact.phone || null;
  const phoneE164 = contact.phoneE164 || null;
  const normalizedLevel = normalizeLevel(fields.level);

  // Find an existing live lead: prefer the one already linked to this contact,
  // else resolve by phone/email.
  let existingLeadId: number | null = null;
  if (contact.leadId != null) {
    const [row] = await db
      .select({ id: leadsTable.id })
      .from(leadsTable)
      .where(and(eq(leadsTable.id, contact.leadId), isNull(leadsTable.deletedAt)));
    if (row) existingLeadId = row.id;
  }
  if (existingLeadId == null) {
    const resolution = await resolveIdentity({ phone, email });
    const leadCandidate = resolution.candidates.find((c) => c.type === "lead");
    if (leadCandidate) existingLeadId = leadCandidate.id;
    const studentCandidate = resolution.candidates.find((c) => c.type === "student");
    // If they're already a student (matched by phone/email), link + skip lead.
    if (!leadCandidate && studentCandidate) {
      await db
        .update(externalContactsTable)
        .set({ studentId: studentCandidate.id })
        .where(eq(externalContactsTable.id, contact.id));
      await db
        .update(conversationsTable)
        .set({ unmatched: false })
        .where(eq(conversationsTable.id, conversationId));
      const stu = await patchStudentFromFields(studentCandidate.id);
      return {
        ...NO_CAPTURE,
        studentId: studentCandidate.id,
        level: normalizedLevel ?? normalizeLevel(stu?.interestedLevel),
        capturedFields: fields,
      };
    }
  }

  const budgetNumeric = parseBudget(fields.budget);

  if (existingLeadId != null) {
    // ---- UPDATE: fill empty columns only (never clobber human edits) -------
    const [lead] = await db
      .select()
      .from(leadsTable)
      .where(eq(leadsTable.id, existingLeadId));
    if (!lead) return NO_CAPTURE;

    const patch: Record<string, unknown> = {};
    const fillIfEmpty = (col: keyof typeof lead, value: string | null) => {
      if (value && !lead[col]) patch[col as string] = value;
    };
    fillIfEmpty("email", email);
    fillIfEmpty("interestedProgram", fields.program);
    fillIfEmpty("interestedUniversity", fields.university);
    fillIfEmpty("interestedCountry", fields.country);
    fillIfEmpty("interestedLevel", fields.level);
    fillIfEmpty("preferredLanguage", fields.language);
    fillIfEmpty("motherName", fields.motherName ? toLatinUpper(fields.motherName) : null);
    fillIfEmpty("fatherName", fields.fatherName ? toLatinUpper(fields.fatherName) : null);
    if (budgetNumeric != null && (lead.estimatedValue == null || lead.estimatedValue === "")) {
      patch.estimatedValue = budgetNumeric;
    }
    if (phone && !lead.phone) patch.phone = normalizePhoneField(phone);
    if (contact.phoneE164 && !lead.phoneE164) patch.phoneE164 = contact.phoneE164;
    const slotMerge = mergeAccommodationSlots(lead.educationData, fields);
    if (slotMerge.changed) patch.educationData = slotMerge.value;

    const target = computeTargetStage(fields, Boolean(phone || email));
    const nextStage = advanceStage(lead.status, target);
    if (nextStage !== lead.status) patch.status = nextStage;

    if (Object.keys(patch).length > 0) {
      await db.update(leadsTable).set(patch).where(eq(leadsTable.id, lead.id));
    }

    // Ensure the contact + conversation are linked to this lead.
    if (contact.leadId !== lead.id) {
      await db
        .update(externalContactsTable)
        .set({ leadId: lead.id })
        .where(eq(externalContactsTable.id, contact.id));
    }
    if (conv.unmatched) {
      await db
        .update(conversationsTable)
        .set({ unmatched: false })
        .where(eq(conversationsTable.id, conversationId));
    }

    return {
      leadId: lead.id,
      studentId: null,
      created: false,
      stage: nextStage,
      level: normalizedLevel ?? normalizeLevel(lead.interestedLevel),
      capturedFields: fields,
    };
  }

  // ---- CREATE (serialized by identity to prevent duplicate leads) ---------
  // maybeAutoReply is fire-and-forget, so two inbound messages can run this path
  // concurrently. Lock on EVERY identifier this capture can be deduped by, in a deterministic
  // (sorted) order so concurrent workers acquire them in the same order → no
  // deadlock. Two workers that share ANY identifier — even when one extracted an
  // email and the other only has the phone — serialize on the shared lock, and
  // the in-lock recheck (below) dedups by the same identifiers.
  const normalizedPhone = phone ? normalizePhoneField(phone) : null;
  const identityKeys = Array.from(
    new Set(
      [
        email ? `email:${email}` : null,
        phoneE164 ? `phone:${phoneE164}` : null,
        normalizedPhone ? `phone:${normalizedPhone}` : null,
      ].filter((k): k is string => k != null),
    ),
  ).sort();
  const lockKeys = identityKeys.length > 0 ? identityKeys : [`contact:${contact.id}`];
  const firstNameRaw = fields.firstName || (contact.displayName || "").split(/\s+/)[0] || "Lead";
  const lastNameRaw =
    fields.lastName ||
    (contact.displayName || "").split(/\s+/).slice(1).join(" ") ||
    "Contact";
  const stage = computeTargetStage(fields, Boolean(phone || email));

  const result = await db.transaction(async (tx) => {
    for (const key of lockKeys) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(${LEAD_CAPTURE_LOCK_NS}, hashtext(${key}))`,
      );
    }

    // Re-check under the lock by all known identifiers (phoneE164, email, and
    // the normalized phone fallback when phoneE164 is absent).
    const dupConds = [
      phoneE164 ? eq(leadsTable.phoneE164, phoneE164) : null,
      email ? eq(sql`lower(${leadsTable.email})`, email) : null,
      normalizedPhone ? eq(leadsTable.phone, normalizedPhone) : null,
    ].filter((c): c is NonNullable<typeof c> => c != null);
    const [dup] = dupConds.length
      ? await tx
          .select()
          .from(leadsTable)
          .where(and(isNull(leadsTable.deletedAt), or(...dupConds)))
          .limit(1)
      : [undefined];

    if (dup) {
      const patch: Record<string, unknown> = {};
      const fillIfEmpty = (col: keyof typeof dup, value: string | null) => {
        if (value && !dup[col]) patch[col as string] = value;
      };
      fillIfEmpty("email", email);
      fillIfEmpty("interestedProgram", fields.program);
      fillIfEmpty("interestedUniversity", fields.university);
      fillIfEmpty("interestedCountry", fields.country);
      fillIfEmpty("interestedLevel", fields.level);
      fillIfEmpty("preferredLanguage", fields.language);
      fillIfEmpty("motherName", fields.motherName ? toLatinUpper(fields.motherName) : null);
      fillIfEmpty("fatherName", fields.fatherName ? toLatinUpper(fields.fatherName) : null);
      if (budgetNumeric != null && (dup.estimatedValue == null || dup.estimatedValue === "")) {
        patch.estimatedValue = budgetNumeric;
      }
      if (phone && !dup.phone) patch.phone = normalizePhoneField(phone);
      if (contact.phoneE164 && !dup.phoneE164) patch.phoneE164 = contact.phoneE164;
      const slotMerge = mergeAccommodationSlots(dup.educationData, fields);
      if (slotMerge.changed) patch.educationData = slotMerge.value;
      const nextStage = advanceStage(dup.status, stage);
      if (nextStage !== dup.status) patch.status = nextStage;
      if (Object.keys(patch).length > 0) {
        await tx.update(leadsTable).set(patch).where(eq(leadsTable.id, dup.id));
      }
      await tx
        .update(externalContactsTable)
        .set({ leadId: dup.id })
        .where(eq(externalContactsTable.id, contact.id));
      await tx
        .update(conversationsTable)
        .set({ unmatched: false })
        .where(eq(conversationsTable.id, conversationId));
      return { lead: dup, created: false, stage: nextStage };
    }

    const [inserted] = await tx
      .insert(leadsTable)
      .values({
        branchId: await intakeBranch(tx),
        season: await getCurrentSeason(tx),
        firstName: toLatinUpper(firstNameRaw).slice(0, 100),
        lastName: toLatinUpper(lastNameRaw).slice(0, 100),
        email: email || null,
        phone: phone ? normalizePhoneField(phone) : null,
        phoneE164: contact.phoneE164 || null,
        country: fields.country || null,
        interestedProgram: fields.program || null,
        interestedUniversity: fields.university || null,
        interestedCountry: fields.country || null,
        interestedLevel: fields.level || null,
        preferredLanguage: fields.language || null,
        motherName: fields.motherName ? toLatinUpper(fields.motherName) : null,
        fatherName: fields.fatherName ? toLatinUpper(fields.fatherName) : null,
        estimatedValue: budgetNumeric != null ? budgetNumeric : null,
        educationData: mergeAccommodationSlots(null, fields).value,
        source: conv.channel,
        status: stage,
        ...directOrigin(),
      })
      .returning();

    await tx
      .update(externalContactsTable)
      .set({ leadId: inserted.id })
      .where(eq(externalContactsTable.id, contact.id));
    await tx
      .update(conversationsTable)
      .set({ unmatched: false })
      .where(eq(conversationsTable.id, conversationId));
    return { lead: inserted, created: true, stage };
  });

  if (result.created) {
    await applyLeadAssignmentRules({
      ...result.lead,
      channelAccountId: conv.channelAccountId,
    });
  }

  return {
    leadId: result.lead.id,
    studentId: null,
    created: result.created,
    stage: result.stage,
    level: normalizedLevel ?? normalizeLevel(result.lead.interestedLevel),
    capturedFields: fields,
  };
}

/** Parse a free-form budget string to a numeric string (or null). */
function parseBudget(raw: string | null): string | null {
  if (!raw) return null;
  // Keep digits and a single decimal separator; strip currency words/symbols.
  const cleaned = raw.replace(/[, ]/g, "").match(/\d+(\.\d+)?/);
  if (!cleaned) return null;
  const n = Number(cleaned[0]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return String(n);
}

// ---------------------------------------------------------------------------
// Document tracking.
// ---------------------------------------------------------------------------

// Filename/caption keyword → canonical doc type. Best-effort: an unrecognized
// file still gets recorded as a generic document so staff see it.
const DOC_KEYWORD_RULES: Array<{ re: RegExp; type: string }> = [
  { re: /passport|pasaport|جواز/i, type: "passport" },
  { re: /photo|photograph|foto|fotoğraf|vesikalık|vesikalik/i, type: "photo" },
  { re: /(high.?school|lise).*(diploma|certificate)|hs.?diploma|lise.?diploma/i, type: "class_12th_hsc_certificate" },
  { re: /(high.?school|lise).*(transcript|marks)|hs.?transcript/i, type: "class_12th_hsc_marks_sheet" },
  { re: /bachelor.*(transcript|marks)|lisans.*(transkript|not)/i, type: "bachelors_transcript" },
  { re: /bachelor.*(diploma|certificate)|lisans.*(diploma|mezuniyet)/i, type: "bachelors_certificate" },
  { re: /master.*(transcript|marks)|yüksek.?lisans.*(transkript|not)/i, type: "masters_transcript" },
  { re: /master.*(diploma|certificate)|yüksek.?lisans.*(diploma|mezuniyet)/i, type: "masters_certificate" },
  { re: /ielts|toefl|duolingo|pte|gre|gmat|language|dil.?belge/i, type: "ielts_pte_gre_gmat_toefl_duolingo" },
  { re: /recognition|denklik|equivalen/i, type: "diploma_recognition" },
  { re: /\bcv\b|resume|özgeçmiş|ozgecmis/i, type: "cv" },
  { re: /\bsop\b|statement.?of.?purpose|motivation/i, type: "sop" },
];

const WA_MEDIA_TYPES = ["document", "image", "video", "audio"] as const;

interface ParsedMedia {
  mediaId: string;
  sourceKey: string;
  waType: string;
  filename: string | null;
  caption: string | null;
  mimeType: string | null;
}

/**
 * Pull media descriptors out of a stored inbound message's raw WhatsApp
 * payload (`metadata.raw`). Returns [] for text-only messages.
 */
export function parseInboundMedia(metadata: unknown): ParsedMedia[] {
  const meta = metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>) : {};
  const raw = meta.raw && typeof meta.raw === "object" ? (meta.raw as Record<string, unknown>) : null;
  const out: ParsedMedia[] = [];
  if (raw) {
    for (const t of WA_MEDIA_TYPES) {
      const obj = raw[t];
      if (obj && typeof obj === "object") {
        const o = obj as Record<string, unknown>;
        const mediaId = typeof o.id === "string" ? o.id : null;
        if (!mediaId) continue;
        out.push({
          mediaId,
          sourceKey: `wa:${mediaId}`,
          waType: t,
          filename: typeof o.filename === "string" ? o.filename : null,
          caption: typeof o.caption === "string" ? o.caption : null,
          mimeType: typeof o.mime_type === "string" ? o.mime_type : null,
        });
      }
    }
  }

  // Zernio/web-chat normalize media into metadata.attachment(s), not
  // metadata.raw.<type>. Preserve a stable reference so the same webhook is
  // idempotent even when it is retried.
  const generic = [
    ...(isObjectRecord(meta.attachment) ? [meta.attachment] : []),
    ...(Array.isArray(meta.attachments) ? meta.attachments.filter(isObjectRecord) : []),
  ];
  generic.forEach((attachment, index) => {
    const url = typeof attachment.url === "string"
      ? attachment.url
      : typeof attachment.fileUrl === "string"
        ? attachment.fileUrl
        : null;
    const externalId = typeof attachment.id === "string" ? attachment.id : url;
    if (!externalId) return;
    const digest = crypto.createHash("sha256").update(externalId).digest("hex").slice(0, 32);
    const sourceKey = `inbox-ref:${digest}`;
    if (out.some((item) => item.sourceKey === sourceKey)) return;
    out.push({
      mediaId: digest,
      sourceKey,
      waType: typeof attachment.type === "string" ? attachment.type : "document",
      filename: typeof attachment.name === "string"
        ? attachment.name
        : typeof attachment.fileName === "string"
          ? attachment.fileName
          : typeof attachment.filename === "string"
            ? attachment.filename
            : null,
      caption: typeof attachment.caption === "string" ? attachment.caption : null,
      mimeType: typeof attachment.mimeType === "string"
        ? attachment.mimeType
        : typeof attachment.mime_type === "string"
          ? attachment.mime_type
          : null,
    });
  });
  return out;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Best-effort canonical doc type from a filename + caption. */
export function detectDocType(filename: string | null, caption: string | null): string {
  const hay = `${filename || ""} ${caption || ""}`;
  const matches = new Set(
    DOC_KEYWORD_RULES.filter((rule) => rule.re.test(hay)).map((rule) => rule.type),
  );
  return matches.size === 1 ? [...matches][0] : "other_certificates_documents";
}

// ---------------------------------------------------------------------------
// Missing-document computation + bot prompt instruction.
// ---------------------------------------------------------------------------

const DOC_GROUP_LABEL: Record<DocEquivalenceGroupId, string> = {
  passport: "passport",
  photo: "passport-style photo",
  hs_certificate: "high-school diploma",
  hs_transcript: "high-school transcript",
  ssc_marks_sheet: "secondary-school marks sheet",
  bachelors_certificate: "bachelor's diploma",
  bachelors_transcript: "bachelor's transcript",
  masters_certificate: "master's diploma",
  masters_transcript: "master's transcript",
  language_proof: "language proof (IELTS/TOEFL etc.)",
  cv: "CV / resume",
  sop: "statement of purpose",
  equivalency_letter: "recognition (denklik) document",
  diploma_certificate: "diploma certificate",
  diploma_transcript: "diploma transcript",
  lor: "letter of recommendation",
  essay: "essay",
  experience_letters: "experience letters",
  other_certificates_documents: "supporting documents",
};

/**
 * Compute which level-appropriate document groups the lead/student has not yet
 * provided. Returns [] when the level is unknown (no requirements to check) or
 * nothing is linked.
 */
export async function computeMissingDocGroups(opts: {
  leadId: number | null;
  studentId: number | null;
  level: string | null;
}): Promise<DocEquivalenceGroupId[]> {
  const { leadId, studentId, level } = opts;
  if (!level) return [];
  if (leadId == null && studentId == null) return [];
  const relevant = getRelevantGroupsForLevel(level);
  if (!relevant) return [];

  const rows = await db
    .select({
      type: documentsTable.type,
      status: documentsTable.status,
      mimeType: documentsTable.mimeType,
      sizeBytes: documentsTable.sizeBytes,
      fileKey: documentsTable.fileKey,
      fileUrl: documentsTable.fileUrl,
      fileData: documentsTable.fileData,
    })
    .from(documentsTable)
    .where(
      and(
        leadId != null ? eq(documentsTable.leadId, leadId) : eq(documentsTable.studentId, studentId!),
        isNull(documentsTable.deletedAt),
      ),
    );
  const uploadedGroups = new Set<DocEquivalenceGroupId>();
  for (const r of rows) {
    if (r.status === "rejected" || !r.mimeType) continue;
    const hasStoredContent = Boolean(r.fileKey || r.fileUrl || r.fileData);
    if (!hasStoredContent) continue;
    const decodedBytes = r.fileData
      ? Math.max(0, Math.floor((r.fileData.replace(/\s/g, "").length * 3) / 4))
      : 0;
    const sizeBytes = Number(r.sizeBytes) || decodedBytes;
    const ext = r.mimeType === "application/pdf"
      ? ".pdf"
      : r.mimeType === "image/png"
        ? ".png"
        : r.mimeType === "image/jpeg"
          ? ".jpg"
          : ".bin";
    if (validateStudentDocumentFile(r.type, `document${ext}`, r.mimeType, sizeBytes)) continue;
    const g = getDocEquivalenceGroup(r.type);
    if (g) uploadedGroups.add(g);
  }
  return [...relevant].filter((g) => !uploadedGroups.has(g));
}

/**
 * Build a short system-prompt addendum instructing the bot to remind the
 * student which documents are still missing. Returns null when nothing is
 * missing.
 */
export function buildMissingDocsInstruction(missing: DocEquivalenceGroupId[]): string | null {
  if (missing.length === 0) return null;
  const labels = missing.map((g) => DOC_GROUP_LABEL[g] ?? g).join(", ");
  return (
    "## Documents still needed\n" +
    `Based on the student's study level, these documents are still missing: ${labels}. ` +
    "Ask for the first missing document, then continue one item at a time. Remind the student that every document " +
    "must be uploaded separately in the correct slot and may be at most 5 MB. Do not repeat documents that the " +
    "system has already validated."
  );
}
