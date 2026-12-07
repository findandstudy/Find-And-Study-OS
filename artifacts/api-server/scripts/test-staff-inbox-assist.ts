import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { staffInboxFeatures } from "../src/lib/inbox/staffInboxFeatures";

const database = new URL(process.env.DATABASE_URL ?? "invalid:");
assert.equal(database.host, "127.0.0.1:5433");
assert.equal(database.pathname, "/fasos_apply_local");
assert.equal(database.username, "fas_app");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");

const { db, pool, conversationsTable } = await import("@workspace/db");
const { eq } = await import("drizzle-orm");
const { inboxStaffWaitingSinceSql } = await import("../src/lib/inboxConversationIndicators");
const {
  normalizeStaffDraft, normalizeStaffReview, unansweredInbound, readStaffMissingDocumentRequests,
} = await import("../src/lib/inbox/staffInboxAssist");
const { changeStaffInboxSnooze, readStaffInboxSnooze } = await import("../src/lib/inbox/staffInboxSnooze");
const { staffInboxNameDifference } = await import("../src/lib/inbox/staffInboxSource");

test("Inbox feature flags default off and can be enabled independently", () => {
  assert.ok(Object.values(staffInboxFeatures({})).every(enabled => !enabled));
  const limited = staffInboxFeatures({ INBOX_STAFF_COVERAGE_ENABLED: "true", INBOX_STAFF_PROOFREADING_ENABLED: "1" });
  assert.equal(limited.coverage, true);
  assert.equal(limited.proofreading, false);
  assert.equal(limited.draft, false);
});

test("staff draft keeps checks out of the reply and rejects unsourced figures, dates and links", () => {
  assert.deepEqual(normalizeStaffDraft(
    JSON.stringify({ draft: "Tuition is EUR 6200.", checks: ["Confirm the deadline."] }),
    ["Published tuition EUR 6200"], ["Catalogue", "Catalogue"],
  ), { text: "Tuition is EUR 6200.", checks: ["Confirm the deadline."], sources: ["Catalogue"] });
  for (const draft of ["Tuition is EUR 9999.", "Apply by 12/12.", "Visit https://example.invalid", "Use [CHECK: verify]"]) {
    const candidate = normalizeStaffDraft(JSON.stringify({ draft, checks: [] }), [], []);
    assert.notEqual(candidate.text, draft);
    assert.equal(candidate.checks.length, 1);
  }
  assert.throws(() => normalizeStaffDraft("write directly to the database", [], []));
});

test("proofreading cannot alter a price or URL and question coverage is independent", () => {
  const advice = JSON.stringify({ unanswered: ["What is the deadline?"], correction: "We receive EUR 6200." });
  assert.equal(normalizeStaffReview(advice, "We recieve EUR 6200.", false, true).correction, "We receive EUR 6200.");
  assert.equal(normalizeStaffReview(advice, "We recieve EUR 6201.", true, true).correction, null);
  assert.equal(normalizeStaffReview(advice, "https://test.invalid", true, true).correction, null);
  assert.deepEqual(normalizeStaffReview(advice, "We recieve EUR 6200.", true, false), {
    unanswered: ["What is the deadline?"], correction: null,
  });
});

test("coverage ignores notes, bot responses, and failed human sends", () => {
  const turn = (direction: string, content: string, senderId: number | null, status = "sent") =>
    ({ direction, content, senderId, status });
  assert.deepEqual(unansweredInbound([
    turn("inbound", "Old question", null),
    turn("outbound", "An actual reply", 2),
    turn("inbound", "Which intake?", null),
    turn("internal", "A note", 2),
    turn("outbound", "Bot response", null),
    turn("outbound", "Delivery failed", 2, "failed"),
  ]), ["Which intake?"]);
  assert.equal(staffInboxNameDifference("Çakır Tülin", "Tulin Cakir"), null);
  assert.ok(staffInboxNameDifference("Sample Student", "Different Student"));
});

test("waiting and snooze distinguish a human reply, user scope, expiry and new inbound", async () => {
  const id = randomUUID();
  const { rows: [owner, other] } = await pool.query(
    "INSERT INTO users (email,first_name,last_name,role) VALUES ($1,'TEST','A','admin'),($2,'TEST','B','admin') RETURNING id",
    ["staff-inbox-" + id + "-a@example.invalid", "staff-inbox-" + id + "-b@example.invalid"],
  );
  const { rows: [conversation] } = await pool.query(
    "INSERT INTO conversations(channel,title) VALUES('web_chat','Synthetic personal snooze') RETURNING id",
  );
  const insert = (direction: string, status: string, sender: number | null, age: string, simulated = false) => pool.query(
    "INSERT INTO messages(conversation_id,channel,content,direction,status,sender_id,created_at,metadata) VALUES($1,'web_chat','TEST',$2,$3,$4,now()-$5::interval,$6) RETURNING id,created_at",
    [conversation.id, direction, status, sender, age, JSON.stringify({ simulated })],
  );
  const waiting = async () => (await db.select({ since: inboxStaffWaitingSinceSql() }).from(conversationsTable).where(eq(conversationsTable.id, conversation.id)))[0].since;
  const { rows: [inbound] } = await insert("inbound", "sent", null, "13 hours");
  await insert("outbound", "sent", null, "12 hours");
  await insert("internal", "sent", owner.id, "11 hours");
  await insert("outbound", "failed", owner.id, "10 hours");
  await insert("outbound", "sent", owner.id, "9 hours", true);
  assert.equal((await waiting())?.toISOString(), inbound.created_at.toISOString());
  const snoozed = await changeStaffInboxSnooze(owner.id, conversation.id, { kind: "hour", lastInboundId: inbound.id });
  assert.ok(snoozed?.until);
  assert.equal((await readStaffInboxSnooze(owner.id, conversation.id)).until?.toISOString(), snoozed.until.toISOString());
  assert.equal((await readStaffInboxSnooze(other.id, conversation.id)).until, null);
  await insert("outbound", "sent", owner.id, "8 hours");
  assert.equal(await waiting(), null);
  const { rows: [newInbound] } = await insert("inbound", "sent", null, "0 seconds");
  assert.equal((await readStaffInboxSnooze(owner.id, conversation.id)).until, null);
  assert.equal(await changeStaffInboxSnooze(owner.id, conversation.id, { kind: "hour", lastInboundId: inbound.id }), null);
  const tomorrow = await changeStaffInboxSnooze(owner.id, conversation.id, { kind: "tomorrow", lastInboundId: newInbound.id });
  assert.ok(tomorrow?.until && tomorrow.until > new Date());
  await pool.query("UPDATE inbox_staff_snoozes SET snoozed_until=now()-interval '1 second' WHERE user_id=$1 AND conversation_id=$2", [owner.id, conversation.id]);
  assert.equal((await readStaffInboxSnooze(owner.id, conversation.id)).until, null);
  assert.deepEqual(await changeStaffInboxSnooze(owner.id, conversation.id, { kind: "resume" }), { until: null });
});

test("document drafts use active staff requests, including the waiting stage, and omit fulfilled or responded records", async () => {
  const { rows: [operator] } = await pool.query(
    "INSERT INTO users (email,first_name,last_name,role) VALUES ($1,'TEST','Reviewer','admin') RETURNING id",
    ["staff-inbox-" + randomUUID() + "@example.invalid"],
  );
  const { rows: [student] } = await pool.query("INSERT INTO students (first_name,last_name) VALUES ('TEST','Inbox') RETURNING id");
  const { rows: [application] } = await pool.query(
    "INSERT INTO applications (student_id,stage,program_name) VALUES ($1,'waiting_docs','TEST Course') RETURNING id", [student.id],
  );
  await pool.query(
    `INSERT INTO application_stage_documents (
      application_id,stage,file_name,uploaded_by,uploaded_by_role,is_missing_doc_note,
      is_custom,action_target_stage_key,fulfilled_at,responded_at
    ) VALUES
      ($1,'inquiry','Outstanding document',$2,'admin',true,true,'waiting_docs',NULL,NULL),
      ($1,'waiting_docs','Already fulfilled',$2,'admin',true,true,NULL,now(),NULL),
      ($1,'waiting_docs','Waiting review',$2,'admin',true,true,NULL,NULL,now()),
      ($1,'old','Previous stage',$2,'admin',true,true,NULL,NULL,NULL),
      ($1,'waiting_docs','Student upload',$2,'student',false,false,NULL,NULL,NULL)`,
    [application.id, operator.id],
  );
  assert.deepEqual(await readStaffMissingDocumentRequests(student.id, null), {
    applications: [{ id: application.id, program: "TEST Course", university: null, documents: ["Outstanding document"] }],
    tooMany: false,
  });
});

test.after(async () => { await pool.end(); });
