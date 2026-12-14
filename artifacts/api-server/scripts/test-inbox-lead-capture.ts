/**
 * AI Agent FAZ 3 — lead capture, document tracking & re-engagement templates.
 *
 * Verifies the funnel-advancing behavior of the intake bot WITHOUT any live
 * Anthropic call or real WhatsApp send. Every external seam is mocked:
 *   - structured extraction  → __setStructuredExtractionOverrideForTests
 *   - free-form reply        → __setBotReplyOverrideForTests
 *   - text send              → __setBotSendOverrideForTests
 *   - template send          → __setBotTemplateSendOverrideForTests
 *
 * Coverage:
 *   - extractStructuredLead honors the override and nullifies blank fields.
 *   - captureLeadFromConversation creates a lead from extracted fields, links
 *     the contact + clears conversation.unmatched, and advances the stage.
 *   - A repeated self-declared email never grants access to the earlier lead.
 *   - Stage advancement is forward-only: a qualified/converted lead is never
 *     pulled back.
 *   - Inbound media parsing: WhatsApp and normalized inbox attachment metadata
 *     yield stable source references without creating placeholder documents.
 *   - Outside the 24h window: an approved re-engagement template is sent (text
 *     reply seam untouched); with no template configured the bot defers.
 *
 * Run with:
 *   pnpm --filter @workspace/api-server run test:inbox-lead-capture
 */
import test from "node:test";
import { installIntakeFixture } from "./inbox-intake-fixture";
import assert from "node:assert/strict";
import { __setAiAgentConfigOverrideForTests } from "../src/lib/inbox/aiAgentConfig";
import {
  db,
  branchesTable,
  conversationsTable,
  messagesTable,
  externalContactsTable,
  channelAccountsTable,
  leadsTable,
  messageTemplatesTable,
  applicationsTable,
  commissionsTable,
  documentsTable,
  programsTable,
  serviceFeesTable,
  studentsTable,
  universitiesTable,
} from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import {
  maybeAutoReply,
  isEligibleInboundBotTrigger,
  __setBotReplyOverrideForTests,
  __setBotSendOverrideForTests,
  __setBotTemplateSendOverrideForTests,
  type BotSendInput,
  type BotTemplateSendInput,
} from "../src/lib/inbox/botAutoReply";
import {
  extractStructuredLead,
  captureLeadFromConversation,
  parseInboundMedia,
  detectDocType,
  normalizeLevel,
  advanceStage,
  __setStructuredExtractionOverrideForTests,
  type StructuredLeadFields,
} from "../src/lib/inbox/leadCapture";
import {
  buildApplicationIntakeInstruction,
  syncApplicationIntakeState,
  readApplicationIntakeState,
  type ApplicationIntakeState,
} from "../src/lib/inbox/applicationIntakeOrchestrator";
import { executeApplicationIntakePendingActions } from "../src/lib/inbox/applicationIntakeActions";

const RUN_ID = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
installIntakeFixture(RUN_ID);

// ---------------------------------------------------------------------------
// Mocked external seams
// ---------------------------------------------------------------------------
let textSendCalls: BotSendInput[] = [];
let templateSendCalls: BotTemplateSendInput[] = [];
let sendSeq = 0;
let templateSendOk = true;

const EMPTY: StructuredLeadFields = {
  firstName: null,
  lastName: null,
  email: null,
  motherName: null,
  fatherName: null,
  program: null,
  language: null,
  country: null,
  budget: null,
  level: null,
};
let nextExtraction: StructuredLeadFields = { ...EMPTY };

assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
__setAiAgentConfigOverrideForTests({
  enabled: true, externalAutoReplyEnabled: true, scheduleEnabled: false, maxConsecutiveReplies: 6,
});
__setStructuredExtractionOverrideForTests(async () => ({ ...nextExtraction }));
__setBotReplyOverrideForTests(async () => "Mock intake reply");
__setBotSendOverrideForTests(async (input) => {
  textSendCalls.push(input);
  return { ok: true, externalMessageId: `mock_txt_${RUN_ID}_${sendSeq++}` };
});
__setBotTemplateSendOverrideForTests(async (input) => {
  templateSendCalls.push(input);
  return templateSendOk
    ? { ok: true, externalMessageId: `mock_tpl_${RUN_ID}_${sendSeq++}` }
    : { ok: false, error: "simulated_template_failure" };
});

function resetMocks(): void {
  textSendCalls = [];
  templateSendCalls = [];
  templateSendOk = true;
  nextExtraction = { ...EMPTY };
}

// ---------------------------------------------------------------------------
// DB seeding
// ---------------------------------------------------------------------------
const createdConvIds: number[] = [];
const createdContactIds: number[] = [];
let channelAccountId = 0;
let seedCounter = 0;

async function ensureChannelAccount(): Promise<number> {
  if (channelAccountId) return channelAccountId;
  const [created] = await db
    .insert(channelAccountsTable)
    .values({
      channel: "whatsapp",
      displayName: "Lead Capture WA",
      externalAccountId: `wa_lc_${RUN_ID}`,
      status: "active",
    })
    .returning({ id: channelAccountsTable.id });
  channelAccountId = created.id;
  return channelAccountId;
}

async function seedConversation(opts: {
  botEnabled?: boolean;
  lastInboundAt?: Date;
  email?: string;
  phone?: string;
  displayName?: string;
}): Promise<{ conversationId: number; contactId: number; phone: string }> {
  const accId = await ensureChannelAccount();
  const n = seedCounter++;
  const suffix = `${RUN_ID}_${n}_${Math.random().toString(36).slice(2, 7)}`;
  const phone = opts.phone ?? `+1556${String(n).padStart(3, "0")}${Math.floor(Math.random() * 9000 + 1000)}`;
  const [contact] = await db
    .insert(externalContactsTable)
    .values({
      channel: "whatsapp",
      externalId: `lc_contact_${suffix}`,
      displayName: opts.displayName ?? `Lead Capture ${suffix}`,
      phone,
      phoneE164: phone,
      email: opts.email ?? null,
    })
    .returning({ id: externalContactsTable.id });
  createdContactIds.push(contact.id);

  const [conv] = await db
    .insert(conversationsTable)
    .values({
      type: "inbox",
      channel: "whatsapp",
      channelAccountId: accId,
      externalContactId: contact.id,
      externalThreadId: `lc_thread_${suffix}`,
      status: "open",
      unmatched: true,
      botEnabled: opts.botEnabled ?? true,
      lastInboundAt: opts.lastInboundAt ?? new Date(),
    })
    .returning({ id: conversationsTable.id });
  createdConvIds.push(conv.id);
  return { conversationId: conv.id, contactId: contact.id, phone };
}

async function seedInbound(
  conversationId: number,
  content: string,
  metadata?: Record<string, unknown>,
): Promise<number> {
  const [msg] = await db
    .insert(messagesTable)
    .values({
      conversationId,
      content,
      channel: "whatsapp",
      direction: "inbound",
      status: "received",
      ...(metadata ? { metadata } : {}),
    })
    .returning({ id: messagesTable.id });
  return msg.id;
}

async function leadCountByEmail(email: string): Promise<number> {
  const rows = await db.select({ id: leadsTable.id }).from(leadsTable).where(eq(leadsTable.email, email));
  return rows.length;
}

async function outboundRows(conversationId: number) {
  return db
    .select()
    .from(messagesTable)
    .where(and(eq(messagesTable.conversationId, conversationId), eq(messagesTable.direction, "outbound")));
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------
test("normalizeLevel maps EN/TR study levels to doc-equivalence keys", () => {
  assert.equal(normalizeLevel("master"), "masters");
  assert.equal(normalizeLevel("Yüksek Lisans"), "masters");
  assert.equal(normalizeLevel("bachelor"), "bachelors");
  assert.equal(normalizeLevel("lisans"), "bachelors");
  assert.equal(normalizeLevel("PhD"), "phd");
  assert.equal(normalizeLevel("associate degree"), "pre_bachelors");
  assert.equal(normalizeLevel("something weird"), null);
  assert.equal(normalizeLevel(null), null);
});

test("advanceStage is forward-only and never pulls back terminal stages", () => {
  assert.equal(advanceStage("new", "interested"), "interested");
  assert.equal(advanceStage("qualified", "interested"), "qualified");
  assert.equal(advanceStage("contacted", "qualified"), "qualified");
  assert.equal(advanceStage("converted", "qualified"), "converted");
  assert.equal(advanceStage("lost", "interested"), "lost");
});

test("detectDocType recognizes common documents from filename", () => {
  assert.equal(detectDocType("passport_scan.pdf", null), "passport");
  assert.equal(detectDocType("my-photo.jpg", null), "photo");
  assert.equal(detectDocType(null, "Here is my IELTS result"), "ielts_pte_gre_gmat_toefl_duolingo");
  assert.equal(detectDocType("random.bin", null), "other_certificates_documents");
});

// ---------------------------------------------------------------------------
// Structured extraction
// ---------------------------------------------------------------------------
test("extractStructuredLead honors override and nullifies blank fields", async () => {
  __setStructuredExtractionOverrideForTests(async () => ({
    ...EMPTY,
    firstName: "  Ali  ",
    lastName: "",
    email: "ALI@example.com",
    program: "Computer Engineering",
  }));
  const out = await extractStructuredLead({ transcript: "hi" });
  assert.equal(out.firstName, "Ali");
  assert.equal(out.lastName, null);
  assert.equal(out.email, "ALI@example.com");
  assert.equal(out.program, "Computer Engineering");
  // restore default override for the remaining tests
  __setStructuredExtractionOverrideForTests(async () => ({ ...nextExtraction }));
});

// ---------------------------------------------------------------------------
// Lead upsert
// ---------------------------------------------------------------------------
test("captureLeadFromConversation creates a lead, links contact, advances stage", async () => {
  resetMocks();
  const email = `new.${RUN_ID}@example.com`;
  const { conversationId, contactId } = await seedConversation({});
  await seedInbound(conversationId, "I want to study Computer Engineering in Turkey");
  nextExtraction = {
    ...EMPTY,
    firstName: "Sara",
    lastName: "Khan",
    email,
    program: "Computer Engineering",
    country: "Turkey",
    level: "bachelor",
    language: "English",
  };

  const result = await captureLeadFromConversation({ conversationId });
  assert.equal(result.created, true);
  assert.ok(result.leadId);
  assert.equal(result.stage, "qualified");
  assert.equal(result.level, "bachelors");

  const [lead] = await db.select().from(leadsTable).where(eq(leadsTable.id, result.leadId!));
  assert.equal(lead.email, email);
  assert.equal(lead.interestedProgram, "Computer Engineering");
  assert.equal(lead.interestedLevel, "bachelor");
  assert.equal(lead.preferredLanguage, "English");
  assert.equal(lead.status, "qualified");

  const [contact] = await db
    .select()
    .from(externalContactsTable)
    .where(eq(externalContactsTable.id, contactId));
  assert.equal(contact.leadId, result.leadId);
  const [conv] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, conversationId));
  assert.equal(conv.unmatched, false);
});

test("captureLeadFromConversation is idempotent across conversations (same email → one lead)", async () => {
  resetMocks();
  const email = `dup.${RUN_ID}@example.com`;
  nextExtraction = { ...EMPTY, firstName: "Omar", lastName: "Ali", email, program: "Medicine", level: "bachelor" };

  const a = await seedConversation({});
  await seedInbound(a.conversationId, "I want Medicine");
  const first = await captureLeadFromConversation({ conversationId: a.conversationId });
  assert.equal(first.created, true);

  // Second, different conversation + contact, but the extractor returns the SAME email.
  const b = await seedConversation({});
  await seedInbound(b.conversationId, "Medicine please");
  const second = await captureLeadFromConversation({ conversationId: b.conversationId });
  assert.equal(second.created, false, "second capture must NOT create a duplicate lead");
  assert.equal(second.leadId, null);
  const [review] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, b.conversationId));
  assert.ok(review.unmatched && review.needsHuman && !review.botEnabled);
  const [newContact] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, b.contactId));
  assert.equal(newContact.leadId, null);
  assert.equal(await leadCountByEmail(email), 1);
});

test("captureLeadFromConversation never downgrades a qualified lead", async () => {
  resetMocks();
  const email = `qual.${RUN_ID}@example.com`;
  // This test exercises an already linked owner, not a self-declared match.
  const [branch] = await db.insert(branchesTable).values({ name: "Existing " + RUN_ID }).returning();
  const [seeded] = await db
    .insert(leadsTable)
    .values({ branchId: branch.id, firstName: "PRE", lastName: "QUAL", email, status: "qualified", source: "whatsapp" })
    .returning({ id: leadsTable.id });

  const { conversationId, contactId } = await seedConversation({ email });
  await db.update(externalContactsTable).set({ leadId: seeded.id }).where(eq(externalContactsTable.id, contactId));
  await seedInbound(conversationId, "hello");
  // Minimal extraction → would otherwise compute "contacted".
  nextExtraction = { ...EMPTY, email };
  const result = await captureLeadFromConversation({ conversationId });
  assert.equal(result.leadId, seeded.id);
  assert.equal(result.stage, "qualified", "stage must not regress");
  await db.delete(leadsTable).where(eq(leadsTable.id, seeded.id));
  await db.delete(branchesTable).where(eq(branchesTable.id, branch.id));
});

test("two concurrent captures with mixed identity (email vs phone-only) create ONE lead", async () => {
  resetMocks();
  // maybeAutoReply is fire-and-forget, so two inbound messages for the same
  // person can run captureLeadFromConversation in parallel. They share a phone
  // but only one extracts an email — the advisory lock + recheck must still
  // collapse them into a single lead.
  const sharedPhone = "+14155550194";
  const sharedEmail = `race.${RUN_ID}@example.com`;
  const marker = `EMAILMARK_${RUN_ID}`;

  // Custom override: only the conversation whose transcript carries the marker
  // yields an email; the other yields nothing (phone-only identity).
  __setStructuredExtractionOverrideForTests(async ({ transcript }) =>
    transcript.includes(marker)
      ? { ...EMPTY, firstName: "Race", lastName: "Test", email: sharedEmail, level: "bachelor" }
      : { ...EMPTY, level: "bachelor" },
  );

  const a = await seedConversation({ phone: sharedPhone });
  await seedInbound(a.conversationId, `${marker} I want to apply`);
  const b = await seedConversation({ phone: sharedPhone });
  await seedInbound(b.conversationId, "I want to apply too");

  const [ra, rb] = await Promise.all([
    captureLeadFromConversation({ conversationId: a.conversationId }),
    captureLeadFromConversation({ conversationId: b.conversationId }),
  ]);

  // Restore the default extraction override for subsequent tests.
  __setStructuredExtractionOverrideForTests(async () => ({ ...nextExtraction }));

  const rows = await db
    .select({ id: leadsTable.id })
    .from(leadsTable)
    .where(eq(leadsTable.phoneE164, sharedPhone));
  assert.equal(rows.length, 1, "concurrent captures must collapse into exactly one lead");
  // Only the winning contact is linked. The second needs staff review.
  assert.deepEqual([ra.leadId, rb.leadId].filter(id => id != null), [rows[0].id]);
  const heldId = ra.leadId == null ? a.conversationId : b.conversationId;
  const [held] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, heldId));
  assert.ok(held.needsHuman && held.unmatched && !held.botEnabled);
  // Exactly one of the two reports created:true.
  assert.equal([ra.created, rb.created].filter(Boolean).length, 1);
});

// ---------------------------------------------------------------------------
// Inbound attachment parsing
// ---------------------------------------------------------------------------
test("parseInboundMedia returns stable references for WhatsApp and normalized inbox attachments", () => {
  const mediaId = `wamedia_${RUN_ID}`;
  const whatsapp = parseInboundMedia({
    raw: { type: "document", document: { id: mediaId, filename: "passport.pdf", mime_type: "application/pdf" } },
  });
  assert.equal(whatsapp.length, 1);
  assert.equal(whatsapp[0].sourceKey, `wa:${mediaId}`);
  assert.equal(whatsapp[0].filename, "passport.pdf");

  const genericMetadata = {
    attachments: [{
      id: `zernio_${RUN_ID}`,
      url: `https://zernio.com/media/${RUN_ID}`,
      fileName: "transcript.pdf",
      mimeType: "application/pdf",
    }],
  };
  const genericA = parseInboundMedia(genericMetadata);
  const genericB = parseInboundMedia(genericMetadata);
  assert.equal(genericA.length, 1);
  assert.equal(genericA[0].sourceKey, genericB[0].sourceKey);
  assert.match(genericA[0].sourceKey, /^inbox-ref:/);
  assert.equal(genericA[0].filename, "transcript.pdf");
});

test("attachment-only inbound messages remain eligible bot triggers", () => {
  assert.equal(isEligibleInboundBotTrigger({
    conversationChannel: "whatsapp",
    messageDirection: "inbound",
    content: "",
    metadata: {
      attachments: [{
        id: `zernio_attachment_only_${RUN_ID}`,
        url: `https://zernio.com/media/attachment-only-${RUN_ID}`,
        fileName: "passport.pdf",
        mimeType: "application/pdf",
      }],
    },
  }), true);

  assert.equal(isEligibleInboundBotTrigger({
    conversationChannel: "whatsapp",
    messageDirection: "inbound",
    content: "   ",
    metadata: {},
  }), false);

  assert.equal(isEligibleInboundBotTrigger({
    conversationChannel: "internal",
    messageDirection: "internal",
    content: "staff-authored internal note",
    metadata: { botSent: true },
  }), false);
});

test("persistent intake state asks for exactly the next server-owned item", () => {
  const state: ApplicationIntakeState = {
    version: 1,
    phase: "collecting_documents",
    lastProcessedInboundMessageId: 44,
    leadId: 12,
    studentId: null,
    applicationId: null,
    level: "masters",
    missingIdentityFields: [],
    missingProfileFields: ["motherName", "fatherName"],
    missingDocumentGroups: ["passport", "bachelors_certificate"],
    currentDocumentGroup: "passport",
    currentDocumentType: "passport",
    programCandidate: null,
    pendingAction: null,
    reviewReason: null,
    updatedAt: new Date(0).toISOString(),
  };
  const instruction = buildApplicationIntakeInstruction(state);
  assert.match(instruction, /Ask only for the passport/);
  assert.doesNotMatch(instruction, /mother's full name/);
  assert.equal(
    readApplicationIntakeState({ aiApplicationIntake: state })?.lastProcessedInboundMessageId,
    44,
  );
});

test("guarded intake action creates one Student and one exact Application idempotently", async () => {
  const suffix = `AI Intake ${RUN_ID}`;
  const { conversationId, contactId, phone } = await seedConversation({
    email: `ai-intake-${RUN_ID}@example.test`,
    displayName: suffix,
  });
  const [university] = await db.insert(universitiesTable).values({
    name: `${suffix} University`,
    country: "Turkey",
  }).returning();
  const [program] = await db.insert(programsTable).values({
    universityId: university.id,
    name: `${suffix} Computer Engineering`,
    degree: "Bachelor",
    language: "English",
    tuitionFee: 5000,
    discountedFee: 4000,
    commissionRate: 10,
    currency: "USD",
    isActive: true,
  }).returning();
  const [lead] = await db.insert(leadsTable).values({
    branchId: Number(process.env.PUBLIC_INTAKE_BRANCH_ID),
    firstName: "TEST",
    lastName: "STUDENT",
    email: `ai-intake-${RUN_ID}@example.test`,
    phone,
    phoneE164: phone,
    interestedLevel: "bachelors",
    interestedUniversity: university.name,
    interestedProgram: program.name,
    motherName: "TEST MOTHER",
    fatherName: "TEST FATHER",
    educationData: {
      applicationIntake: {
        gender: "female",
        nationality: "Testland",
        dateOfBirth: "2004-02-03",
        passportNumber: `P${RUN_ID.toUpperCase()}`,
        passportIssueDate: "2024-01-01",
        passportExpiry: "2034-01-01",
        highSchool: "Test High School",
        graduationYear: "2022",
        gpa: "88/100",
      },
    },
  }).returning();

  const docTypes = [
    "passport",
    "photo",
    "class_12th_hsc_certificate",
    "class_12th_hsc_marks_sheet",
    "ielts_pte_gre_gmat_toefl_duolingo",
  ];
  const docs = await db.insert(documentsTable).values(docTypes.map((type) => ({
    leadId: lead.id,
    name: `${type}.pdf`,
    type,
    status: "pending",
    fileKey: `local-test/${RUN_ID}/${type}.pdf`,
    mimeType: "application/pdf",
    sizeBytes: 128,
    source: "inbox_ai",
    sourceConversationId: conversationId,
  }))).returning({ id: documentsTable.id });

  const inboundMessageId = await seedInbound(conversationId, "Ready for review");
  const initialState: ApplicationIntakeState = {
    version: 1,
    phase: "ready_for_student",
    lastProcessedInboundMessageId: inboundMessageId,
    leadId: lead.id,
    studentId: null,
    applicationId: null,
    level: "bachelors",
    missingIdentityFields: [],
    missingProfileFields: [],
    missingDocumentGroups: [],
    currentDocumentGroup: null,
    currentDocumentType: null,
    programCandidate: {
      programId: program.id,
      universityId: university.id,
      programName: program.name,
      universityName: university.name,
    },
    pendingAction: "create_student",
    reviewReason: null,
    updatedAt: new Date().toISOString(),
  };
  await db.update(externalContactsTable).set({ leadId: lead.id }).where(eq(externalContactsTable.id, contactId));
  await db.update(conversationsTable).set({ botLastHandledMessageId: inboundMessageId, metadata: { aiApplicationIntake: initialState } })
    .where(eq(conversationsTable.id, conversationId));

  let studentId: number | null = null;
  let applicationId: number | null = null;
  const previous = process.env.AI_APPLICATION_INTAKE_AUTO_COMMIT;
  try {
    process.env.AI_APPLICATION_INTAKE_AUTO_COMMIT = "true";
    const execute = () => executeApplicationIntakePendingActions({ conversationId, inboundMessageId });
    await assert.rejects(executeApplicationIntakePendingActions({ conversationId, inboundMessageId: inboundMessageId + 1 }));
    await db.update(externalContactsTable).set({ isBlocked: true }).where(eq(externalContactsTable.id, contactId));
    await assert.rejects(execute());
    await db.update(externalContactsTable).set({ isBlocked: false }).where(eq(externalContactsTable.id, contactId));
    await db.update(leadsTable).set({ branchId: null }).where(eq(leadsTable.id, lead.id));
    await assert.rejects(execute(), { code: "BRANCH_REQUIRED" });
    await db.update(leadsTable).set({ branchId: lead.branchId }).where(eq(leadsTable.id, lead.id));
    const [existing] = await db.insert(studentsTable).values({
      branchId: lead.branchId, firstName: "Prior", lastName: "Student", email: lead.email!.toUpperCase(), phone: "+12025550003",
    }).returning();
    try {
      for (const field of ["email", "passport"]) {
        if (field === "passport") {
          await db.update(studentsTable).set({
            email: `prior-${RUN_ID}@example.test`, passportNumber: `P${RUN_ID.toUpperCase()}`,
          }).where(eq(studentsTable.id, existing.id));
        }
        const review = await execute();
        assert.equal(review.state.phase, "needs_review");
        assert.equal(review.state.pendingAction, null);
        assert.equal(review.createdStudentId, null);
        assert.equal(review.createdApplicationId, null);
        const [stored] = await db.select().from(studentsTable).where(eq(studentsTable.id, existing.id));
        assert.equal(stored.originLeadId, null);
        assert.equal(stored.motherName, null);
        const [unchanged] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, contactId));
        assert.equal(unchanged.studentId, null);
        const [original] = await db.select().from(leadsTable).where(eq(leadsTable.id, lead.id));
        assert.equal(original.convertedStudentId, null);
        const before = await db.select().from(documentsTable).where(eq(documentsTable.leadId, lead.id));
        assert.equal(before.length, docs.length);
        assert.ok(before.every(doc => doc.studentId === null));
        await db.update(conversationsTable).set({ metadata: { aiApplicationIntake: initialState } })
          .where(eq(conversationsTable.id, conversationId));
      }
    } finally {
      await db.delete(studentsTable).where(eq(studentsTable.id, existing.id));
    }
    const first = await executeApplicationIntakePendingActions({
      conversationId,
      inboundMessageId,
    });
    studentId = first.createdStudentId;
    assert.ok(studentId, "ready intake must create/link a Student");
    assert.equal(first.createdApplicationId, null);
    assert.equal(first.state.phase, "needs_review");
    assert.equal(first.state.pendingAction, null);
    const [created] = await db.select().from(studentsTable).where(eq(studentsTable.id, studentId));
    assert.equal(created.branchId, lead.branchId);
    const evidence = docs.map(row => row.id);
    await db.update(documentsTable).set({ status: "approved" }).where(inArray(documentsTable.id, evidence));
    const ready = await syncApplicationIntakeState({
      conversationId, inboundMessageId, expectedState: first.state,
      capture: { leadId: lead.id, studentId, stage: null, created: false, capturedFields: EMPTY, level: "bachelors" },
    });
    assert.equal(ready.pendingAction, "create_application");
    await db.update(documentsTable).set({ status: "pending" }).where(eq(documentsTable.id, evidence[0]));
    await assert.rejects(execute());
    await db.update(documentsTable).set({ status: "approved" }).where(eq(documentsTable.id, evidence[0]));
    await db.update(universitiesTable).set({ status: "closed" }).where(eq(universitiesTable.id, university.id));
    await assert.rejects(execute());
    await db.update(universitiesTable).set({ status: "open" }).where(eq(universitiesTable.id, university.id));
    const beforeApproval = await db.select().from(applicationsTable).where(eq(applicationsTable.studentId, studentId));
    assert.equal(beforeApproval.length, 0);
    const confirmed = await execute();
    applicationId = confirmed.createdApplicationId;
    assert.ok(applicationId, "approved intake must create the exact catalogue Application");
    assert.equal(confirmed.state.phase, "application_created");
    assert.equal(confirmed.state.applicationId, applicationId);
    const [application] = await db.select().from(applicationsTable).where(eq(applicationsTable.id, applicationId));
    assert.equal(application.branchId, lead.branchId);

    const second = await executeApplicationIntakePendingActions({
      conversationId,
      inboundMessageId,
    });
    assert.equal(second.createdStudentId, null);
    assert.equal(second.createdApplicationId, null);
    const matchingApplications = await db.select({ id: applicationsTable.id })
      .from(applicationsTable)
      .where(and(
        eq(applicationsTable.studentId, studentId!),
        eq(applicationsTable.programId, program.id),
      ));
    assert.equal(matchingApplications.length, 1, "retries must not duplicate the Application");
    const financeRows = await db.select({ status: commissionsTable.status })
      .from(commissionsTable)
      .where(eq(commissionsTable.applicationId, applicationId!));
    assert.equal(financeRows.length, 1, "central finance sync must create one commission row");
    assert.equal(financeRows[0].status, "potential");
  } finally {
    if (previous === undefined) delete process.env.AI_APPLICATION_INTAKE_AUTO_COMMIT;
    else process.env.AI_APPLICATION_INTAKE_AUTO_COMMIT = previous;
    if (applicationId) {
      await db.delete(commissionsTable).where(eq(commissionsTable.applicationId, applicationId));
      await db.delete(serviceFeesTable).where(eq(serviceFeesTable.applicationId, applicationId));
      await db.delete(applicationsTable).where(eq(applicationsTable.id, applicationId));
    }
    for (const doc of docs) await db.delete(documentsTable).where(eq(documentsTable.id, doc.id));
    if (studentId) await db.delete(studentsTable).where(eq(studentsTable.id, studentId));
    await db.delete(leadsTable).where(eq(leadsTable.id, lead.id));
    await db.delete(programsTable).where(eq(programsTable.id, program.id));
    await db.delete(universitiesTable).where(eq(universitiesTable.id, university.id));
  }
});

// ---------------------------------------------------------------------------
// Outside-24h-window re-engagement template
// ---------------------------------------------------------------------------
test("outside 24h window → approved re-engagement template is sent (not a free-form reply)", async () => {
  resetMocks();
  const templateName = `reengage_${RUN_ID}`;
  await db.insert(messageTemplatesTable).values({
    name: `Re-engage ${RUN_ID}`,
    category: "reengagement",
    content: "We'd love to continue helping with your application!",
    channel: "whatsapp",
    language: "en",
    externalTemplateName: templateName,
    isActive: true,
  });

  const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const { conversationId } = await seedConversation({ lastInboundAt: past });
  const msgId = await seedInbound(conversationId, "still interested?");
  nextExtraction = { ...EMPTY, firstName: "Lina", lastName: "Park" };

  const outcome = await maybeAutoReply({ conversationId, inboundMessageId: msgId });
  assert.equal(outcome.reason, "template_sent");
  assert.equal(outcome.acted, true);
  assert.equal(templateSendCalls.length, 1);
  assert.equal(templateSendCalls[0].templateName, templateName);
  assert.equal(textSendCalls.length, 0, "no free-form text send outside the window");

  const out = await outboundRows(conversationId);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, "sent");
  assert.equal((out[0].metadata as Record<string, unknown>)?.botTemplate, true);
});

test("outside 24h window with NO template configured → bot defers", async () => {
  resetMocks();
  // Deactivate any re-engagement template so resolution finds none.
  await db
    .update(messageTemplatesTable)
    .set({ isActive: false })
    .where(eq(messageTemplatesTable.name, `Re-engage ${RUN_ID}`));

  const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const { conversationId } = await seedConversation({ lastInboundAt: past });
  const msgId = await seedInbound(conversationId, "hello again");
  nextExtraction = { ...EMPTY };

  const outcome = await maybeAutoReply({ conversationId, inboundMessageId: msgId });
  assert.equal(outcome.reason, "outside_window");
  assert.equal(templateSendCalls.length, 0);
  assert.equal(textSendCalls.length, 0);
});

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------
test("cleanup", async () => {
  for (const id of createdConvIds) {
    await db.delete(messagesTable).where(eq(messagesTable.conversationId, id));
    await db.delete(conversationsTable).where(eq(conversationsTable.id, id));
  }
  for (const id of createdContactIds) {
    await db.delete(externalContactsTable).where(eq(externalContactsTable.id, id));
  }
  await db.delete(messageTemplatesTable).where(eq(messageTemplatesTable.name, `Re-engage ${RUN_ID}`));
  __setAiAgentConfigOverrideForTests(null);
  __setStructuredExtractionOverrideForTests(null);
  __setBotReplyOverrideForTests(null);
  __setBotSendOverrideForTests(null);
  __setBotTemplateSendOverrideForTests(null);
});
