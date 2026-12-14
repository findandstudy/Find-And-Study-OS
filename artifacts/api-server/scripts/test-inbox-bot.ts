/**
 * Inbox chatbot auto-reply (Claude intake brain) unit tests.
 *
 * Verifies the decision logic of the per-conversation auto-reply engine
 * without any live Anthropic call or real WhatsApp send — both seams are
 * mocked via __setBotReplyOverrideForTests / __setBotSendOverrideForTests.
 *
 * Coverage:
 *   - detectEscalation: contract / payment-fee / commission / partner-agency
 *     across TR/EN/AR/RU/FR, and a clean message returning null.
 *   - detectLanguage: TR/EN/AR/RU/FR selection.
 *   - maybeAutoReply engine, against a real DB row set:
 *       * bot OFF  → no send (per-conversation opt-in / human takeover gate)
 *       * normal   → exactly one send, outbound row recorded, bot stays ON
 *       * escalation → no send, needs_human=true, bot_enabled=false
 *       * idempotency → same inbound message answered at most once
 *       * outside 24h window → no send
 *
 * Run with:
 *   pnpm --filter @workspace/api-server run test:inbox-bot
 */
import test from "node:test";
import { installIntakeFixture } from "./inbox-intake-fixture";
import { readStaffInboxTranscript } from "../src/lib/inbox/staffInboxAssist";
import { signedWhatsAppSender } from "../src/lib/inbox/identityResolver";
import { processInboundMessage, reconcileOutboundThread } from "../src/lib/inbox/processInbound";
import { captureLeadFromConversation, __setStructuredExtractionOverrideForTests } from "../src/lib/inbox/leadCapture";
import assert from "node:assert/strict";
import {
  db,
  branchesTable,
  leadsTable,
  studentsTable,
  conversationsTable,
  messagesTable,
  externalContactsTable,
  channelAccountsTable,
} from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import {
  detectDormBookingEscalation,
  detectEscalation,
  detectLanguage,
  isAutoReplyChannelSupported,
  maybeAutoReply,
  __setBotReplyOverrideForTests,
  __setBotSendOverrideForTests,
  type BotSendInput,
} from "../src/lib/inbox/botAutoReply";
import { __setAiAgentConfigOverrideForTests } from "../src/lib/inbox/aiAgentConfig";
import {
  splitDormBookingRuntimeKnowledge,
  validateDormBookingBotOutput,
} from "../src/lib/inbox/botBrain";

const RUN_ID = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
installIntakeFixture(RUN_ID);

// Keep the engine regression suite independent from the live tenant's master
// switch and working-hours schedule. The tests exercise those gates separately;
// the scenarios below must be deterministic at every hour of the day.
__setAiAgentConfigOverrideForTests({
  enabled: true,
  externalAutoReplyEnabled: true,
  scheduleEnabled: false,
  maxConsecutiveReplies: 6,
});

// ---------------------------------------------------------------------------
// Mock send: record every call so tests can assert on count/text.
// ---------------------------------------------------------------------------
let sentCalls: BotSendInput[] = [];
let sendSeq = 0;
__setBotSendOverrideForTests(async (input) => {
  sentCalls.push(input);
  // Globally unique across tests — the messages table has a unique index on
  // (channel, external_message_id), so a per-test-reset counter would collide.
  return { ok: true, externalMessageId: `mock_${RUN_ID}_${sendSeq++}` };
});
// All extraction and replies in this suite stay offline.
__setStructuredExtractionOverrideForTests(async () => { throw new Error("synthetic empty extraction"); });
__setBotReplyOverrideForTests(async () => "Mock intake reply");

function resetMocks(): void {
  sentCalls = [];
}

// ---------------------------------------------------------------------------
// DB seeding helpers
// ---------------------------------------------------------------------------
const createdConvIds: number[] = [];
const createdContactIds: number[] = [];
let channelAccountId = 0;
let seedCounter = 0;

async function ensureChannelAccount(): Promise<number> {
  if (channelAccountId) return channelAccountId;
  const externalAccountId = `wa_bot_${RUN_ID}`;
  const [created] = await db
    .insert(channelAccountsTable)
    .values({ channel: "whatsapp", displayName: "Bot Test WA", externalAccountId, status: "active" })
    .returning({ id: channelAccountsTable.id });
  channelAccountId = created.id;
  return channelAccountId;
}

async function seedConversation(opts: {
  botEnabled: boolean;
  lastInboundAt?: Date;
  botReplyCount?: number;
}): Promise<{ conversationId: number; contactId: number }> {
  const accId = await ensureChannelAccount();
  const n = seedCounter++;
  const suffix = `${RUN_ID}_${n}_${Math.random().toString(36).slice(2, 7)}`;
  const phone = `+1555${String(n).padStart(3, "0")}${Math.floor(Math.random() * 9000 + 1000)}`;
  const [contact] = await db
    .insert(externalContactsTable)
    .values({
      channel: "whatsapp",
      externalId: `bot_contact_${suffix}`,
      displayName: `Bot Test ${suffix}`,
      phone,
      phoneE164: phone,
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
      externalThreadId: `bot_thread_${suffix}`,
      status: "open",
      botEnabled: opts.botEnabled,
      botReplyCount: opts.botReplyCount ?? 0,
      lastInboundAt: opts.lastInboundAt ?? new Date(),
    })
    .returning({ id: conversationsTable.id });
  createdConvIds.push(conv.id);
  return { conversationId: conv.id, contactId: contact.id };
}

async function seedInbound(conversationId: number, content: string): Promise<number> {
  const [msg] = await db
    .insert(messagesTable)
    .values({
      conversationId,
      content,
      channel: "whatsapp",
      direction: "inbound",
      status: "received",
    })
    .returning({ id: messagesTable.id });
  return msg.id;
}

async function outboundCount(conversationId: number): Promise<number> {
  const rows = await db
    .select({ id: messagesTable.id })
    .from(messagesTable)
    .where(and(eq(messagesTable.conversationId, conversationId), eq(messagesTable.direction, "outbound")));
  return rows.length;
}

async function seedInternalConversation(): Promise<number> {
  const suffix = `${RUN_ID}_internal_${seedCounter++}`;
  const [conv] = await db
    .insert(conversationsTable)
    .values({
      type: "direct",
      title: `Internal AI ${suffix}`,
      channel: "internal",
      status: "open",
      botEnabled: true,
    })
    .returning({ id: conversationsTable.id });
  createdConvIds.push(conv.id);
  return conv.id;
}

async function seedInternalMessage(
  conversationId: number,
  content: string,
  metadata: Record<string, unknown> = {},
): Promise<number> {
  const [msg] = await db
    .insert(messagesTable)
    .values({
      conversationId,
      content,
      channel: "internal",
      direction: "internal",
      status: "sent",
      metadata,
    })
    .returning({ id: messagesTable.id });
  return msg.id;
}

// ---------------------------------------------------------------------------
// Escalation detection
// ---------------------------------------------------------------------------
test("detectEscalation flags contract topic (multilingual)", () => {
  assert.equal(detectEscalation("Can you send me the contract?"), "contract");
  assert.equal(detectEscalation("Sözleşme imzalayabilir miyim?"), "contract");
  assert.equal(detectEscalation("أريد توقيع العقد"), "contract");
  assert.equal(detectEscalation("где договор?"), "contract");
  assert.equal(detectEscalation("Je veux signer le contrat"), "contract");
});

test("detectEscalation flags payment/fee topic (multilingual)", () => {
  assert.equal(detectEscalation("How much is the fee?"), "payment");
  assert.equal(detectEscalation("Ödeme nasıl yapılır?"), "payment");
  assert.equal(detectEscalation("ما هي الرسوم؟"), "payment");
  assert.equal(detectEscalation("когда оплата?"), "payment");
  assert.equal(detectEscalation("Quels sont les frais ?"), "payment");
});

test("detectEscalation flags commission topic", () => {
  assert.equal(detectEscalation("What is your commission?"), "commission");
  assert.equal(detectEscalation("komisyon oranınız nedir"), "commission");
});

test("detectEscalation flags partner/agency topic", () => {
  assert.equal(detectEscalation("I want to become a partner agency"), "partner");
  assert.equal(detectEscalation("acente olmak istiyorum"), "partner");
});

test("detectEscalation flags human, visa and supplier handoff topics", () => {
  assert.equal(detectEscalation("I need a real person"), "human_request");
  assert.equal(detectEscalation("Vize reddi belgem var"), "visa_documents");
  assert.equal(detectEscalation("Yeni sezon fiyatlarımız hazır"), "supplier");
});

test("detectEscalation returns null for a clean intake message", () => {
  assert.equal(detectEscalation("Hello, I want to study computer science in Istanbul"), null);
  assert.equal(detectEscalation("Merhaba, üniversite okumak istiyorum"), null);
});

test("Dorm Booking answers ordinary price questions but hands payment actions to staff", () => {
  assert.equal(detectDormBookingEscalation("How much is the holding fee?"), null);
  assert.equal(detectDormBookingEscalation("Can I pay in instalments?"), null);
  assert.equal(detectDormBookingEscalation("What are the room charges?"), null);
  assert.equal(detectDormBookingEscalation("Please send me the IBAN"), "payment");
  assert.equal(detectDormBookingEscalation("I already paid, here is my receipt"), "payment");
  assert.equal(detectDormBookingEscalation("Can someone else pay on my behalf?"), "payment");
  assert.equal(detectDormBookingEscalation("Can you negotiate a discount?"), "payment");
});

test("Dorm Booking prompt excludes regression and loads detailed policy on demand", () => {
  const kb = [
    "# Dorm Booking Accommodation Assistant",
    "## 8. Payment Policy",
    "Thirty percent payment details.",
    "## 15. Dormitory Directory",
    "Stale static dorm list.",
    "## 20. Objection Handling",
    "Trust objection details.",
    "## 26. Regression Checks",
    "This is a test assertion, not runtime knowledge.",
  ].join("\n");
  const ordinary = splitDormBookingRuntimeKnowledge(kb, "I need a male dorm near my university");
  assert.doesNotMatch(ordinary.stable, /Stale static dorm list|test assertion|Thirty percent/);
  assert.equal(ordinary.dynamic, "");
  const payment = splitDormBookingRuntimeKnowledge(kb, "How is the payment plan?");
  assert.match(payment.dynamic, /Thirty percent payment details/);
  assert.doesNotMatch(payment.dynamic, /Regression|Stale static dorm list/);
});

test("Dorm Booking output validator rejects long, praising and currency-inventing drafts", () => {
  const result = validateDormBookingBotOutput({
    text: "Great!\nLine 2?\nLine 3?\nLine 4?\nLine 5\nYour budget is $3000.",
    latestMessage: "My budget is 3000",
    language: "en",
    isFirstReply: true,
  });
  assert.equal(result.valid, false);
  assert.ok(result.rules.includes("max_lines_4"));
  assert.ok(result.rules.includes("praise_opener"));
  assert.ok(result.rules.includes("invented_currency"));
});

// ---------------------------------------------------------------------------
// Language detection
// ---------------------------------------------------------------------------
test("detectLanguage picks the student's language", () => {
  assert.equal(detectLanguage("Merhaba, nasıl başvuru yapabilirim?"), "tr");
  assert.equal(detectLanguage("Hello, I would like to apply"), "en");
  assert.equal(detectLanguage("مرحبا أريد الدراسة في تركيا"), "ar");
  assert.equal(detectLanguage("Здравствуйте, я хочу учиться"), "ru");
  assert.equal(detectLanguage("Bonjour, je veux étudier en Turquie"), "fr");
  assert.equal(detectLanguage("سلام، می‌خواهم در دانشگاه تحصیل کنم"), "fa");
  assert.equal(detectLanguage("Hola, quiero estudiar en la universidad"), "es");
  assert.equal(detectLanguage("你好，我想申请大学"), "zh");
  assert.equal(detectLanguage("नमस्ते, मैं विश्वविद्यालय में पढ़ना चाहता हूँ"), "hi");
  assert.equal(detectLanguage("Halo, saya ingin kuliah di universitas"), "id");
  assert.equal(detectLanguage("হ্যালো, আমি বিশ্ববিদ্যালয়ে পড়তে চাই"), "bn");
  assert.equal(detectLanguage("Olá, quero estudar na universidade"), "pt");
  assert.equal(detectLanguage("नमस्ते, म विश्वविद्यालयमा पढ्न चाहन्छु"), "ne");
  assert.equal(detectLanguage("Xin chào, tôi muốn học đại học"), "vi");
  assert.equal(detectLanguage("안녕하세요, 대학교에서 공부하고 싶어요"), "ko");
  assert.equal(detectLanguage("Вітаю, я хочу навчатися в університеті"), "uk");
  assert.equal(detectLanguage("Ciao, vorrei studiare all'università"), "it");
  assert.equal(detectLanguage("Business administration", "es"), "es");
  assert.equal(detectLanguage("سلام"), "ar");
});

test("auto-reply transport capability is fail-closed and Zernio-aware", () => {
  assert.equal(isAutoReplyChannelSupported("internal"), true);
  assert.equal(isAutoReplyChannelSupported("web_chat"), true);
  assert.equal(isAutoReplyChannelSupported("instagram"), true);
  assert.equal(isAutoReplyChannelSupported("messenger"), true);
  assert.equal(isAutoReplyChannelSupported("telegram"), false);
  assert.equal(isAutoReplyChannelSupported("telegram", "zernio"), true);
  assert.equal(isAutoReplyChannelSupported("email"), false);
  assert.equal(isAutoReplyChannelSupported("sms"), false);
});

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------
test("maybeAutoReply: bot OFF → no send", async () => {
  resetMocks();
  const { conversationId } = await seedConversation({ botEnabled: false });
  const msgId = await seedInbound(conversationId, "Hi, I want to study in Istanbul");
  const outcome = await maybeAutoReply({ conversationId, inboundMessageId: msgId });
  assert.equal(outcome.reason, "bot_disabled");
  assert.equal(sentCalls.length, 0);
  assert.equal(await outboundCount(conversationId), 0);
});

test("without an intake branch there is no CRM link, reply or outbound message", async () => {
  resetMocks();
  const previous = process.env.PUBLIC_INTAKE_BRANCH_ID!;
  const { conversationId, contactId } = await seedConversation({ botEnabled: true });
  const inboundMessageId = await seedInbound(conversationId, "What programmes are available?");
  try {
    delete process.env.PUBLIC_INTAKE_BRANCH_ID;
    const result = await maybeAutoReply({ conversationId, inboundMessageId });
    assert.equal(result.acted, false);
    assert.equal(sentCalls.length, 0);
    assert.equal(await outboundCount(conversationId), 0);
    const [row] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, contactId));
    assert.equal(row.leadId, null);
    assert.equal(row.studentId, null);
    assert.equal((await db.select().from(leadsTable).where(eq(leadsTable.phoneE164, row.phoneE164!))).length, 0);
  } finally {
    process.env.PUBLIC_INTAKE_BRANCH_ID = previous;
  }
});

test("maybeAutoReply: normal inbound → one send, outbound recorded, bot stays ON", async () => {
  resetMocks();
  const { conversationId } = await seedConversation({ botEnabled: true });
  const msgId = await seedInbound(conversationId, "Hello, I want to study computer science");
  const outcome = await maybeAutoReply({ conversationId, inboundMessageId: msgId });
  assert.equal(outcome.reason, "sent");
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].text, "Mock intake reply");
  assert.equal(await outboundCount(conversationId), 1);
  const [conv] = await db
    .select({ botEnabled: conversationsTable.botEnabled, marker: conversationsTable.botLastHandledMessageId })
    .from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId));
  assert.equal(conv.botEnabled, true);
  assert.equal(conv.marker, msgId);
});

test("maybeAutoReply: a new inbound resets a stale reply-limit counter", async () => {
  resetMocks();
  const { conversationId } = await seedConversation({
    botEnabled: true,
    botReplyCount: 6,
  });
  const msgId = await seedInbound(
    conversationId,
    "I study at Beykent University, Computer Engineering, male.",
  );
  const outcome = await maybeAutoReply({ conversationId, inboundMessageId: msgId });
  assert.equal(outcome.reason, "sent");
  assert.equal(sentCalls.length, 1);
  const [conv] = await db
    .select({ replyCount: conversationsTable.botReplyCount, needsHuman: conversationsTable.needsHuman })
    .from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId));
  assert.equal(conv.replyCount, 1);
  assert.equal(conv.needsHuman, false);
});

test("maybeAutoReply: three answered qualification turns reach the options turn", async () => {
  resetMocks();
  const { conversationId } = await seedConversation({ botEnabled: true });
  const turns = [
    "Beykent University",
    "Computer Engineering",
    "Male",
  ];
  for (const content of turns) {
    const msgId = await seedInbound(conversationId, content);
    const outcome = await maybeAutoReply({ conversationId, inboundMessageId: msgId });
    assert.equal(outcome.reason, "sent");
  }
  assert.equal(sentCalls.length, 3);
  const [conv] = await db
    .select({ replyCount: conversationsTable.botReplyCount, botEnabled: conversationsTable.botEnabled, needsHuman: conversationsTable.needsHuman })
    .from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId));
  assert.equal(conv.replyCount, 1);
  assert.equal(conv.botEnabled, true);
  assert.equal(conv.needsHuman, false);
});

test("maybeAutoReply: escalation → localized handoff sent, needs_human set, bot OFF", async () => {
  resetMocks();
  const { conversationId } = await seedConversation({ botEnabled: true });
  const msgId = await seedInbound(conversationId, "Can you send me the contract to sign?");
  const outcome = await maybeAutoReply({ conversationId, inboundMessageId: msgId });
  assert.equal(outcome.reason, "escalated");
  assert.equal(outcome.topic, "contract");
  assert.equal(sentCalls.length, 1);
  assert.ok(sentCalls[0].text.trim().length > 0);
  assert.equal(await outboundCount(conversationId), 1);
  const [conv] = await db
    .select({ botEnabled: conversationsTable.botEnabled, needsHuman: conversationsTable.needsHuman })
    .from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId));
  assert.equal(conv.botEnabled, false);
  assert.equal(conv.needsHuman, true);
});

test("maybeAutoReply: idempotent — same inbound answered at most once", async () => {
  resetMocks();
  const { conversationId } = await seedConversation({ botEnabled: true });
  const msgId = await seedInbound(conversationId, "Hi, what programs do you offer?");
  const [a, b] = await Promise.all([
    maybeAutoReply({ conversationId, inboundMessageId: msgId }),
    maybeAutoReply({ conversationId, inboundMessageId: msgId }),
  ]);
  const reasons = [a.reason, b.reason].sort();
  assert.deepEqual(reasons, ["already_handled", "sent"]);
  assert.equal(sentCalls.length, 1);
  assert.equal(await outboundCount(conversationId), 1);
});

test("maybeAutoReply: outside 24h window → no send", async () => {
  resetMocks();
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const { conversationId } = await seedConversation({ botEnabled: true, lastInboundAt: old });
  const msgId = await seedInbound(conversationId, "Hi, can I still apply?");
  const outcome = await maybeAutoReply({ conversationId, inboundMessageId: msgId });
  assert.equal(outcome.reason, "outside_window");
  assert.equal(sentCalls.length, 0);
  assert.equal(await outboundCount(conversationId), 0);
});

test("maybeAutoReply: internal human message gets one internal AI reply without recursion", async () => {
  resetMocks();
  const conversationId = await seedInternalConversation();
  const humanMessageId = await seedInternalMessage(
    conversationId,
    "Please summarize the next action for this application.",
  );

  const outcome = await maybeAutoReply({
    conversationId,
    inboundMessageId: humanMessageId,
  });
  assert.equal(outcome.reason, "sent");
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].channel, "internal");

  const internalRows = await db
    .select({
      id: messagesTable.id,
      direction: messagesTable.direction,
      senderId: messagesTable.senderId,
      metadata: messagesTable.metadata,
    })
    .from(messagesTable)
    .where(eq(messagesTable.conversationId, conversationId));
  const botRows = internalRows.filter((row) => {
    const metadata = row.metadata && typeof row.metadata === "object"
      ? row.metadata as Record<string, unknown>
      : {};
    return metadata.botSent === true;
  });
  assert.equal(botRows.length, 1);
  assert.equal(botRows[0].direction, "internal");
  assert.equal(botRows[0].senderId, null);

  const recursiveOutcome = await maybeAutoReply({
    conversationId,
    inboundMessageId: botRows[0].id,
  });
  assert.equal(recursiveOutcome.reason, "not_inbound_text");
  assert.equal(sentCalls.length, 1);
});

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------
test("AI history belongs to one thread, excludes private/unsent messages and is ordered and bounded", async () => {
  resetMocks();
  const a = await seedConversation({ botEnabled: true });
  const b = await seedConversation({ botEnabled: true });
  const c = await seedConversation({ botEnabled: true });
  const email = RUN_ID + "@example.invalid";
  for (const { contactId } of [a, b]) {
    await db.update(externalContactsTable).set({ email }).where(eq(externalContactsTable.id, contactId));
  }
  await db.update(conversationsTable).set({ externalContactId: a.contactId })
    .where(eq(conversationsTable.id, c.conversationId));
  const { conversationId } = a;
  const turns = Array.from({ length: 44 }, (_, i) => ({
    conversationId, channel: "whatsapp", direction: "inbound", status: "received",
    content: "visible-" + i, createdAt: new Date(Date.now() - 30_000),
  }));
  await db.insert(messagesTable).values(turns);
  await seedInbound(b.conversationId, "secret-same-email");
  await seedInbound(c.conversationId, "secret-same-contact");
  await seedInternalMessage(conversationId, "secret-private-note");
  const draft = { conversationId, channel: "whatsapp", direction: "outbound", status: "sent" };
  await db.insert(messagesTable).values([
    { ...draft, content: "secret-failed", status: "failed" },
    { ...draft, content: "secret-template", status: "pending" },
    { ...draft, content: "secret-simulated", metadata: { simulated: true } },
    { ...draft, content: "secret-event", metadata: { systemEvent: true } },
    { ...draft, content: "secret-channel", channel: "web_chat" },
    { ...draft, content: "secret-internal", direction: "internal" },
    { ...draft, content: "delivered", status: "delivered" },
  ]);
  const inboundMessageId = await seedInbound(conversationId, "I would like to study music");
  let turnsSeen: string[] = [];
  let transcriptSeen = "";
  __setBotReplyOverrideForTests(async ({ messages }) => {
    turnsSeen = messages.map(m => m.content);
    return "Mock intake reply";
  });
  __setStructuredExtractionOverrideForTests(async ({ transcript }) => {
    transcriptSeen = transcript;
    throw new Error("synthetic empty extraction");
  });
  try {
    const result = await maybeAutoReply({ conversationId, inboundMessageId });
    assert.equal(result.reason, "sent");
    assert.equal(sentCalls.length, 1);
    assert.deepEqual(turnsSeen, [...turns.slice(-18).map(row => row.content), "delivered", "I would like to study music"]);
    assert.equal(transcriptSeen.split("\n").length, 40);
    assert.doesNotMatch(transcriptSeen, /secret-/);
    const staff = await readStaffInboxTranscript(conversationId);
    assert.ok(staff.length > 0 && staff.length <= 18);
    assert.doesNotMatch(JSON.stringify(staff), /secret-/);
  } finally {
    __setStructuredExtractionOverrideForTests(async () => { throw new Error("synthetic empty extraction"); });
    __setBotReplyOverrideForTests(async () => "Mock intake reply");
  }
});

for (const [why, invalidate] of [
  ["contact block", async (id: number, contactId: number) => {
    await db.update(externalContactsTable).set({ isBlocked: true }).where(eq(externalContactsTable.id, contactId));
  }],
  ["new recipient", async (id: number, contactId: number) => {
    await db.update(externalContactsTable).set({ phoneE164: "+15550010000" }).where(eq(externalContactsTable.id, contactId));
  }],
  ["staff takeover", async (id: number) => {
    await db.update(conversationsTable).set({ botEnabled: false, needsHuman: true }).where(eq(conversationsTable.id, id));
  }],
  ["newer turn", async (id: number) => {
    const next = await seedInbound(id, "next");
    await db.update(conversationsTable).set({botLastHandledMessageId: next}).where(eq(conversationsTable.id, id));
  }],
  ["changed channel thread", async (id: number) => {
    await db.update(conversationsTable).set({ externalThreadId: "moved-" + id }).where(eq(conversationsTable.id, id));
  }],
  ["CRM owner unlinked", async (_id: number, contactId: number) => {
    const [contact] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, contactId));
    assert.ok(contact.leadId);
    await db.update(externalContactsTable).set({ leadId: null }).where(eq(externalContactsTable.id, contactId));
  }],
  ["customer message retracted", async (id: number) => {
    await db.update(messagesTable).set({ content: "" }).where(eq(messagesTable.conversationId, id));
  }],
  ["customer message marked private", async (id: number) => {
    await db.update(messagesTable).set({ metadata: { systemEvent: true } }).where(eq(messagesTable.conversationId, id));
  }],
  ["thread closed", async (id: number) => {
    await db.update(conversationsTable).set({ status: "closed" }).where(eq(conversationsTable.id, id));
  }],
  ["global approval revoked", async () => {
    __setAiAgentConfigOverrideForTests({ enabled: true, externalAutoReplyEnabled: false, scheduleEnabled: false });
  }],
] as const) {
  test("reply is discarded after generation on " + why, async () => {
    resetMocks();
    const { conversationId, contactId } = await seedConversation({ botEnabled: true });
    const inboundMessageId = await seedInbound(conversationId, "What are the study options?");
    let generated = 0;
    __setBotReplyOverrideForTests(async () => {
      generated++;
      await invalidate(conversationId, contactId);
      return "must not leave the process";
    });
    try {
      const result = await maybeAutoReply({ conversationId, inboundMessageId });
      assert.equal(generated, 1);
      assert.equal(result.acted, false);
      assert.equal(sentCalls.length, 0);
      assert.equal(await outboundCount(conversationId), 0);
    } finally {
      __setBotReplyOverrideForTests(async () => "Mock intake reply");
      __setAiAgentConfigOverrideForTests({ enabled: true, externalAutoReplyEnabled: true, scheduleEnabled: false, maxConsecutiveReplies: 6 });
    }
  });
}

test("a profile name can route to staff but cannot reclassify a linked lead or contact", async () => {
  resetMocks();
  const { conversationId, contactId } = await seedConversation({ botEnabled: true });
  const [branch] = await db.insert(branchesTable).values({ name: "Profile hint " + RUN_ID }).returning();
  const [lead] = await db.insert(leadsTable).values({
    firstName: "Synthetic", lastName: "Example", branchId: branch.id, contactType: "student",
  }).returning();
  try {
    const [original] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, contactId));
    await db.update(externalContactsTable).set({ leadId: lead.id, displayName: "Synthetic Student Hostel" })
      .where(eq(externalContactsTable.id, contactId));
    const inboundMessageId = await seedInbound(conversationId, "Can someone help?");
    const capture = await captureLeadFromConversation({ conversationId, expectedOwner: original });
    assert.equal(capture.leadId, null);
    assert.equal((await maybeAutoReply({ conversationId, inboundMessageId })).reason, "handoff");
    const [current] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, contactId));
    assert.equal(current.contactType, original.contactType);
    const [row] = await db.select().from(leadsTable).where(eq(leadsTable.id, lead.id));
    assert.equal(row.contactType, "student");
    const [thread] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, conversationId));
    assert.equal(thread.needsHuman, true);
    assert.equal(thread.botEnabled, false);
  } finally {
    await db.delete(leadsTable).where(eq(leadsTable.id, lead.id));
    await db.delete(branchesTable).where(eq(branchesTable.id, branch.id));
  }
});

test("a private or wrong-channel trigger cannot start an external reply", async () => {
  resetMocks();
  const { conversationId } = await seedConversation({ botEnabled: true });
  for (const values of [
    { channel: "internal", metadata: {} },
    { channel: "whatsapp", metadata: { systemEvent: true } },
    { channel: "whatsapp", metadata: { simulated: true } },
  ]) {
    const [message] = await db.insert(messagesTable).values({
      ...values, conversationId, content: "private", direction: "inbound", status: "received",
    }).returning();
    assert.equal((await maybeAutoReply({ conversationId, inboundMessageId: message.id })).acted, false);
  }
  assert.equal(sentCalls.length, 0);
  assert.equal(await outboundCount(conversationId), 0);
});

test("an email matching a lead and a student in different branches pauses the bot without modifying either", async () => {
  const { conversationId, contactId } = await seedConversation({ botEnabled: true });
  const email = `shared-${RUN_ID}@example.invalid`;
  const [a,b] = await db.insert(branchesTable).values([
    { name: `Bot A ${RUN_ID}` }, { name: `Bot B ${RUN_ID}` },
  ]).returning();
  const [lead] = await db.insert(leadsTable).values({
    firstName: "Synthetic", lastName: "Lead", email, branchId: a.id,
  }).returning();
  const [student] = await db.insert(studentsTable).values({
    firstName: "Synthetic", lastName: "Student", email, branchId: b.id,
  }).returning();
  try {
    await db.update(externalContactsTable).set({ email }).where(eq(externalContactsTable.id, contactId));
    await seedInbound(conversationId, "I need help with a course");
    const result = await captureLeadFromConversation({ conversationId });
    assert.equal(result.created, false);
    assert.equal(result.leadId, null);
    assert.equal(result.studentId, null);
    const [current] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, contactId));
    assert.equal(current.leadId, null);
    assert.equal(current.studentId, null);
    const [thread] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, conversationId));
    assert.equal(thread.needsHuman, true);
    assert.equal(thread.unmatched, true);
    assert.equal(thread.botEnabled, false);
    assert.deepEqual((await db.select().from(leadsTable).where(eq(leadsTable.id, lead.id)))[0], lead);
    assert.deepEqual((await db.select().from(studentsTable).where(eq(studentsTable.id, student.id)))[0], student);
  } finally {
    await db.delete(leadsTable).where(eq(leadsTable.id, lead.id));
    await db.delete(studentsTable).where(eq(studentsTable.id, student.id));
    await db.delete(branchesTable).where(inArray(branchesTable.id, [a.id, b.id]));
  }
});

test("late contact block cancels student capture, an active linked contact can still fill its own empty field", async () => {
  const { conversationId, contactId } = await seedConversation({ botEnabled: true });
  const [branch] = await db.insert(branchesTable).values({ name: `Capture ${RUN_ID}` }).returning();
  const [student] = await db.insert(studentsTable).values({
    firstName: "Synthetic", lastName: "Capture", branchId: branch.id,
  }).returning();
  const empty = async () => { throw new Error("synthetic empty extraction"); };
  try {
    await db.update(externalContactsTable).set({ studentId: student.id }).where(eq(externalContactsTable.id, contactId));
    await seedInbound(conversationId, "I have a question");
    __setStructuredExtractionOverrideForTests(async () => {
      await db.update(externalContactsTable).set({ isBlocked: true }).where(eq(externalContactsTable.id, contactId));
      return empty();
    });
    const denied = await captureLeadFromConversation({ conversationId });
    assert.equal(denied.studentId, null);
    assert.deepEqual((await db.select().from(studentsTable).where(eq(studentsTable.id, student.id)))[0], student);
    __setStructuredExtractionOverrideForTests(empty);
    const [contact] = await db.update(externalContactsTable).set({ isBlocked: false })
      .where(eq(externalContactsTable.id, contactId)).returning();
    const allowed = await captureLeadFromConversation({ conversationId });
    assert.equal(allowed.studentId, student.id);
    const [after] = await db.select().from(studentsTable).where(eq(studentsTable.id, student.id));
    assert.equal(after.phoneE164, contact.phoneE164);
    assert.equal(after.branchId, branch.id);
  } finally {
    __setStructuredExtractionOverrideForTests(empty);
    await db.delete(studentsTable).where(eq(studentsTable.id, student.id));
    await db.delete(branchesTable).where(eq(branchesTable.id, branch.id));
  }
});

test("outbound reconciliation is limited to one matching account and owner, leaving other history intact", async () => {
  const { contactId, conversationId } = await seedConversation({ botEnabled: false });
  const [contact] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, contactId));
  const [other] = await db.insert(channelAccountsTable).values({
    channel: "whatsapp", displayName: "Other synthetic line", externalAccountId: `other_${RUN_ID}`,
  }).returning();
  const [branch] = await db.insert(branchesTable).values({ name: `Reconcile ${RUN_ID}` }).returning();
  const [owner] = await db.insert(leadsTable).values({
    firstName: "Synthetic", lastName: "Contact", branchId: branch.id, phoneE164: contact.phoneE164,
  }).returning();
  const [source] = await db.insert(externalContactsTable).values({
    channel: "whatsapp", externalId: "wa_out:" + contact.phoneE164!.slice(1),
    phoneE164: contact.phoneE164, leadId: owner.id,
  }).returning();
  createdContactIds.push(source.id);
  const [first, second] = await db.insert(conversationsTable).values([channelAccountId, other.id].map(id => ({
    channel: "whatsapp", channelAccountId: id, externalContactId: source.id, type: "external",
    externalThreadId: null, status: "open", botEnabled: false,
  }))).returning();
  const input = {
    accountId: channelAccountId, contactId, phoneE164: contact.phoneE164!,
    externalId: contact.externalId, threadId: `reply_${RUN_ID}`,
  };
  try {
    assert.equal(await reconcileOutboundThread(input), false, "do not inherit an outbound owner by phone");
    await db.update(externalContactsTable).set({ leadId: owner.id }).where(eq(externalContactsTable.id, contactId));
    await db.update(externalContactsTable).set({ isBlocked: true }).where(eq(externalContactsTable.id, source.id));
    assert.equal(await reconcileOutboundThread(input), false);
    await db.update(externalContactsTable).set({ isBlocked: false }).where(eq(externalContactsTable.id, source.id));
    assert.equal(await reconcileOutboundThread(input), true);
    assert.equal(await reconcileOutboundThread(input), false);
    const [moved] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, first.id));
    assert.equal(moved.externalContactId, contactId);
    assert.equal(moved.externalThreadId, input.threadId);
    assert.notEqual(moved.id, conversationId);
    assert.deepEqual((await db.select().from(conversationsTable).where(eq(conversationsTable.id, second.id)))[0], second);
  } finally {
    await db.delete(conversationsTable).where(inArray(conversationsTable.id, [first.id, second.id]));
    await db.delete(channelAccountsTable).where(eq(channelAccountsTable.id, other.id));
    await db.delete(leadsTable).where(eq(leadsTable.id, owner.id));
    await db.delete(branchesTable).where(eq(branchesTable.id, branch.id));
  }
});

test("a single email extracted from chat does not attach or modify an existing student", async () => {
  const { conversationId, contactId } = await seedConversation({ botEnabled: true });
  const email = "only-" + RUN_ID + "@example.invalid";
  const [branch] = await db.insert(branchesTable).values({ name: "Extract " + RUN_ID }).returning();
  const [student] = await db.insert(studentsTable).values({
    firstName: "Synthetic", lastName: "Existing", email, branchId: branch.id,
  }).returning();
  try {
    await seedInbound(conversationId, "My email is " + email);
    __setStructuredExtractionOverrideForTests(async () => ({ email, firstName: "Other" } as any));
    const capture = await captureLeadFromConversation({ conversationId });
    assert.equal(capture.studentId, null);
    assert.equal(capture.leadId, null);
    const [thread] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, conversationId));
    const [contact] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, contactId));
    assert.equal(contact.studentId, null);
    assert.equal(contact.leadId, null);
    assert.ok(thread.needsHuman && thread.unmatched && !thread.botEnabled);
    assert.deepEqual((await db.select().from(studentsTable).where(eq(studentsTable.id, student.id)))[0], student);
  } finally {
    __setStructuredExtractionOverrideForTests(async () => { throw new Error("synthetic empty extraction"); });
    await db.delete(studentsTable).where(eq(studentsTable.id, student.id));
    await db.delete(branchesTable).where(eq(branchesTable.id, branch.id));
  }
});

for (const [i, mode] of ["verified", "typed email", "metadata only", "other line", "email only match",
  "two candidates", "no branch", "wrong account", "archived branch", "disabled account", "zernio"].entries()) {
  test("webhook owner binding: " + mode, async () => {
    const phone = "+141555501" + String(i).padStart(2, "0");
    const email = "match-" + i + "-" + RUN_ID + "@example.invalid";
    const inboxId = "signed-" + i + "-" + RUN_ID;
    const provider = mode === "zernio" ? "zernio" : "direct";
    const channel = mode === "typed email" ? "web_form" : "whatsapp";
    const [account] = await db.insert(channelAccountsTable).values({
      channel, displayName: "Isolated " + i, externalAccountId: inboxId, provider, isActive: mode !== "disabled account",
    }).returning();
    const [branch] = await db.insert(branchesTable).values({ name: "Match " + inboxId,
      archivedAt: mode === "archived branch" ? new Date() : null }).returning();
    const [student] = await db.insert(studentsTable).values({
      firstName: "Synthetic", lastName: "Match", email, phoneE164: mode === "email only match" ? null : phone,
      branchId: mode === "no branch" ? null : branch.id,
    }).returning();
    const [duplicate] = mode === "two candidates" ? await db.insert(leadsTable).values({
      firstName: "Synthetic", lastName: "Second", phoneE164: phone, branchId: branch.id,
    }).returning() : [];
    try {
      const proof = signedWhatsAppSender(provider, mode === "wrong account" ? account.id + 1 : account.id,
        mode === "other line" ? "unrelated" : inboxId, phone, phone);
      assert.ok(proof);
      assert.equal(signedWhatsAppSender(provider, account.id, inboxId, "opaque-id", phone), undefined);
      const result = await processInboundMessage({
        channel, channelAccountId: account.id,
        verifiedSender: mode === "typed email" || mode === "metadata only" ? undefined : proof,
        contact: { externalId: mode === "typed email" ? inboxId : phone, email,
          phone: mode === "typed email" ? null : phone, metadata: { verifiedSender: proof } },
        message: { externalMessageId: inboxId, text: "Hello", metadata: { verifiedSender: proof } },
      });
      const [contact] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id, result.externalContactId));
      const [thread] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, result.conversationId));
      const authorized = mode === "verified" || mode === "zernio";
      assert.equal(contact.studentId, authorized ? student.id : null);
      assert.equal(contact.leadId, null);
      assert.equal(thread.unmatched, !authorized);
      assert.equal(thread.needsHuman, !authorized);
      if (!authorized) assert.equal(thread.botEnabled, false);
    } finally {
      await db.delete(conversationsTable).where(eq(conversationsTable.channelAccountId, account.id));
      await db.delete(externalContactsTable).where(and(eq(externalContactsTable.channel, channel), eq(externalContactsTable.email, email)));
      await db.delete(channelAccountsTable).where(eq(channelAccountsTable.id, account.id));
      if (duplicate) await db.delete(leadsTable).where(eq(leadsTable.id, duplicate.id));
      await db.delete(studentsTable).where(eq(studentsTable.id, student.id));
      await db.delete(branchesTable).where(eq(branchesTable.id, branch.id));
    }
  });
}

test("cleanup seeded rows", async () => {
  for (const id of createdConvIds) {
    await db.delete(conversationsTable).where(eq(conversationsTable.id, id)).catch(() => {});
  }
  for (const id of createdContactIds) {
    await db.delete(externalContactsTable).where(eq(externalContactsTable.id, id)).catch(() => {});
  }
  if (channelAccountId) {
    await db.delete(channelAccountsTable).where(eq(channelAccountsTable.id, channelAccountId)).catch(() => {});
  }
  __setBotReplyOverrideForTests(null);
  __setBotSendOverrideForTests(null);
  __setAiAgentConfigOverrideForTests(null);
});
