/** No live database, DNS or SMTP: actual queue functions execute against injected doubles. */
import assert from "node:assert/strict";
import { beforeEach, after, mock, test } from "node:test";
import dns from "node:dns/promises";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
import nodemailer from "nodemailer";

process.env.DATABASE_URL = "postgres://fixture:fixture@127.0.0.1:5433/fasos_apply_local";
process.env.ENCRYPTION_KEY = "synthetic-email-test-key-never-used-outside-tests";
process.env.NODE_ENV = "test";
process.env.EMAIL_DELIVERY_DISABLED = "true";
let beforeDnsReturn: (() => void) | undefined;
mock.method(net.Socket.prototype, "connect", () => { throw new Error("NETWORK_FORBIDDEN_IN_EMAIL_TEST"); });
mock.method(dns, "lookup", async (host: string) => {
  assert.equal(host, "smtp.example.test");
  beforeDnsReturn?.();
  return [{ address: "93.184.216.34", family: 4 }];
});
syncBuiltinESMExports();

const workspace = await import("@workspace/db");
const { pool, db } = workspace;
const { encryptConfig } = await import("../src/lib/encryption.js");
const email = await import("../src/lib/email.js");
const { ObjectStorageService } = await import("../src/lib/objectStorage.js");
const { Readable } = await import("node:stream");
const contractPdf = Buffer.from("%PDF-1.4 synthetic");
const contractOptions = {
  idempotencyKey:"signed-contract:41:signer:v1",
  attachments:[{filename:"signed.pdf",content:contractPdf,contentType:"application/pdf"}],
};
let mismatchedPdf = false, revoked = false;
mock.method(ObjectStorageService.prototype, "getObjectEntityFile", async (path:string) => {
  assert.equal(path, "/objects/signed-contracts/file-contract-72.pdf");
  return {createReadStream:()=>Readable.from([mismatchedPdf ? Buffer.from("%PDF-old") : contractPdf])} as any;
});
const fixtureContent = { subject: "Fixture", html: "<p>Fixture</p>", text: "Fixture" };
const recipient = "recipient@example.test";
type Row = Record<string, any>;
let rows: Row[] = [];
let sends: Row[] = [];
let queries: string[] = [];
let smtpOptions: any;
let smtpFailure: unknown;
let insertFailure = false;
let receiptFailure = false;
let receiptNoop = false;
let smtpReceipt: Row | undefined;
let acceptedRecipient = recipient;
let approved = true;
let disabledOnTransport = false;
let loseClaimOnTransport = false;
let insertHook: (() => Promise<unknown>) | undefined;
let diagnostics: unknown[][] = [];
let linkActive = true;
let senderRecord: Row | undefined;

mock.method(console, "error", (...args: unknown[]) => { diagnostics.push(args); });
mock.method(pool, "connect", () => { throw new Error("DATABASE_FORBIDDEN_IN_EMAIL_TEST"); });
mock.method(db, "select", () => ({ from: (table: unknown) => {
  const result = table === workspace.integrationsTable
    ? [{ isEnabled: true, config: encryptConfig({ host: "smtp.example.test", port: "587", username: "sender@example.test", password: "synthetic-password", fromEmail: "sender@example.test" }) }]
    : table === workspace.settingsTable ? [{ emailSenderName: "Fixture Sender", emailSenderEmail: "sender@example.test" }]
      : table === workspace.channelAccountsTable && senderRecord ? [senderRecord] : [];
  return { limit: async () => result, where: () => ({ limit: async () => result, then: (resolve: any) => Promise.resolve(result).then(resolve) }),
    then: (resolve: any) => Promise.resolve(result).then(resolve) };
} }));
const renderMessage = nodemailer.createTransport({ streamTransport:true, buffer:true, newline:"unix", disableFileAccess:true, disableUrlAccess:true });
mock.method(nodemailer, "createTransport", (options: unknown) => {
  smtpOptions = options;
  if (disabledOnTransport) process.env.EMAIL_DELIVERY_DISABLED = "true";
  if (loseClaimOnTransport) { rows[0].status = "unknown"; rows[0].claim_token = null; }
  return { close() {}, async sendMail(value: Row) { sends.push(value); if (smtpFailure) throw smtpFailure; return smtpReceipt || { accepted: [acceptedRecipient], rejected: [], messageId: value.messageId, response: "250 2.0.0 TEST accepted" }; } };
});
mock.method(pool, "query", async (sql: string, args: any[] = []) => {
  queries.push(sql);
  if (sql.startsWith("SELECT 1 FROM email_verification_codes")) {
    assert.equal(args[0],acceptedRecipient);
    assert.match(args[1],/^[a-f0-9]{64}$/);
    assert.match(sql,/NOT used AND expires_at>clock_timestamp/);
    return {rows:linkActive?[{ok:1}]:[]};
  }
  if (sql.startsWith("SELECT id, signer_email, signed_at, delivery_requested_at")) {
    assert.equal(args[0],41);assert.match(sql,/ss.revoked_at IS NULL/);
    return {rows:revoked ? [] : [{id:41,signer_email:recipient,signed_at:new Date(),delivery_requested_at:new Date(),
      signing_session_id:72, pdf_object_key:"/objects/signed-contracts/file-contract-72.pdf",evidence_hash:"a".repeat(64)}]};
  }
  if (sql.startsWith("INSERT INTO email_queue")) {
    if (insertFailure) throw new Error("synthetic database failure");
    const [to_email, subject, html_body, text_body, sender_account_id, sender_revision, template_version_id, idempotency_key, attachments] = args;
    if (idempotency_key && rows.some(row => row.idempotency_key === idempotency_key)) return { rows: [] };
    const row = { id: rows.length + 1, to_email, subject, html_body, text_body, sender_account_id, sender_revision, template_version_id,
      idempotency_key, attachments: attachments === null ? null : JSON.parse(attachments), status: "pending", retry_count: 0, max_retries: 3 };
    rows.push(row);
    if (insertHook) { const hook = insertHook; insertHook = undefined; await hook(); }
    return { rows: [{ id: row.id }] };
  }
  if (sql.startsWith("UPDATE email_queue SET status = 'processing'")) {
    assert.match(sql, /FOR UPDATE SKIP LOCKED/);
    const row = rows.find(row => row.status === "pending" && !row.next_retry_at && (args[1] == null || row.id === args[1]));
    if (!row) return { rows: [] };
    row.status = "processing"; row.claim_token = args[0]; row.claimed_at = new Date();
    return { rows: [{ ...row }] };
  }
  if (sql.startsWith("SELECT id FROM email_queue")) return { rows: rows.filter(row => row.id === args[0] && row.status === "processing" && row.claim_token === args[1]).map(row => ({ id: row.id })) };
  if (sql.startsWith("UPDATE email_queue SET status=$3")) {
    if (receiptFailure) throw new Error("lost persistence receipt");
    if (receiptNoop) return { rows: [], rowCount: 0 };
    const row = rows.find(row => row.id === args[0] && row.status === "processing" && row.claim_token === args[1]);
    if (row) Object.assign(row, { status: args[2], retry_count: args[3], delivery_error_code: args[4], provider_message_id: args[5], next_retry_at: args[6], claim_token: null, claimed_at: null });
    return { rows: [], rowCount: row ? 1 : 0 };
  }
  if (sql.startsWith("UPDATE email_queue SET status='unknown'")) {
    for (const row of rows) if (row.status === "processing" && (!row.claimed_at || row.stale)) Object.assign(row, { status: "unknown", delivery_error_code: "EMAIL_CLAIM_STALE", claim_token: null });
    return { rows: [] };
  }
  if (sql.startsWith("SELECT id,status FROM email_queue")) {
    const row = rows.find(row => row.idempotency_key === args[0] && row.to_email === args[1] && row.subject === args[2]
      && row.html_body === args[3] && row.text_body === args[4] && row.sender_account_id === args[5] && row.sender_revision === args[6]
      && row.template_version_id === args[7] && JSON.stringify(row.attachments) === JSON.stringify(args[8] === null ? null : JSON.parse(args[8])));
    return { rows: row ? [{ id: row.id, status: row.status }] : [] };
  }
  if (sql.startsWith("SELECT v.id FROM message_template_email_versions")) return { rows: approved ? [{ id: args[0] }] : [] };
  if (sql.includes("FROM pipeline_stage_email_dispatches d")) return { rows: [] };
  throw new Error("UNEXPECTED_EMAIL_QUERY");
});

beforeEach(() => {
  acceptedRecipient = recipient;
  linkActive = true;
  mismatchedPdf=false;revoked=false;
  delete process.env.SIGNED_CONTRACT_DELIVERY_MODE;
  email.invalidateSmtpCache(); rows = []; sends = []; queries = []; diagnostics = [];
  smtpFailure = undefined; smtpOptions = undefined; insertFailure = false; receiptFailure = false;
  receiptNoop = false; smtpReceipt = undefined;
  approved = true; disabledOnTransport = false; loseClaimOnTransport = false; insertHook = undefined;
  senderRecord = undefined; beforeDnsReturn = undefined;
  // The only enabled transport is the above fake. Socket and DNS guards remain installed.
  process.env.NODE_ENV = "production";
  process.env.ALLOW_LIVE_INTEGRATIONS = "true";
  process.env.EMAIL_DELIVERY_DISABLED = "false";
});
after(async () => { email.invalidateSmtpCache(); await pool.end(); mock.restoreAll(); syncBuiltinESMExports(); });

test("verification has one recipient, text fallback, distinct resend ID and header-only failure reports",async()=>{
  const first="a".repeat(43),second="b".repeat(43);
  assert.equal(await email.sendRegistrationVerification(recipient,first),true);
  assert.equal(await email.sendRegistrationVerification(recipient,second,true),true);
  assert.equal(sends.length,2);
  for(const [index,message] of sends.entries()){
    assert.equal(message.to,recipient);
    assert.equal(message.bcc,undefined);
    assert.equal(message.cc,undefined);
    assert.equal(message.dsn.ret,"HDRS");
    assert.deepEqual(message.dsn.notify,["FAILURE","DELAY"]);
    assert.ok(message.text.includes("/api/auth/verify-email-token/"+[first,second][index]));
    assert.match(message.text,/Find & Study/);
    assert.equal(message.text.split("/api/auth/verify-email-token/").length,2);
    assert.match(message.text,/24 hours/);
    assert.ok(!message.messageId.includes([first,second][index]));
  }
  assert.ok(sends[0].html.includes(first));
  assert.match(sends[0].text,/sign in .* while we review your documents/);
  assert.match(sends[1].text,/replaces the previous link/);
  assert.doesNotMatch(sends[0].html,/<img/i);
  assert.equal(sends[1].html,undefined);
  assert.ok(!sends[1].text.includes(first));
  assert.notEqual(sends[0].messageId,sends[1].messageId);
  assert.ok(queries.some(q=>q.includes("html_body=CASE") && q.includes("text_body=CASE")));
});
test("resend refuses an expired, replaced or consumed proof at handoff",async()=>{
  linkActive=false;
  assert.equal(await email.sendRegistrationVerification(recipient,"c".repeat(43),true),false);
  assert.equal(sends.length,0);
  assert.equal(rows[0].delivery_error_code,"VERIFICATION_LINK_INACTIVE");
});
test("staging MIME rendering preserves the exact link in both formats without contacting a relay", async()=>{
  const env = { ...process.env };
  try {
    Object.assign(process.env,{
      BASE_URL:"https://staging.findandstudy.com", APP_BASE_URL:"https://staging.findandstudy.com",
      WORK_PIPELINES_ENV:"staging",RELEASE_ID:"staging-20261215T150220Z-3a234f97be3d-guard",
      DATABASE_URL:"postgresql://fas_app@db/fasos_staging",ALLOW_LIVE_INTEGRATIONS:"false",
      BACKGROUND_JOBS_ENABLED:"false",EMAIL_DELIVERY_DISABLED:"false",
    });
    acceptedRecipient="applicant@staging.findandstudy.com";
    for (const retry of [false,true]){
      const token=(retry?"r":"f").repeat(43);
      assert.equal(await email.sendRegistrationVerification(acceptedRecipient,token,retry),true);
      const message=sends[retry?1:0];
      const rendered=await renderMessage.sendMail({...message});
      const mime=rendered.message.toString("utf8").replace(/=\r?\n/g,"");
      assert.match(mime,/Content-Type: text\/plain/i);
      assert.equal(/Content-Type: text\/html/i.test(mime),!retry);
      assert.ok(mime.includes("https://staging.findandstudy.com/api/auth/verify-email-token/"+token));
      assert.ok(!mime.includes("apply.findandstudy.com"));
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env,env);
  }
});
test("a relay rejection does not confirm a verification email",async()=>{
  smtpFailure=Object.assign(new Error("rejected"),{code:"EENVELOPE",responseCode:550});
  assert.equal(await email.sendRegistrationVerification(recipient,"d".repeat(43),true),false);
  assert.equal(sends.length,1);
  assert.notEqual(rows[0].status,"sent");
});

test("staging verification uses the durable SMTP path, excluding test recipients and honoring the stop switch", async () => {
  const env = { ...process.env };
  try {
    Object.assign(process.env, {
      BASE_URL: "https://staging.findandstudy.com", APP_BASE_URL: "https://staging.findandstudy.com",
      WORK_PIPELINES_ENV: "staging", RELEASE_ID: "staging-20261215T141827Z-d879a2ff59ec-guard",
      DATABASE_URL: "postgresql://fas_app@db/fasos_staging", ALLOW_LIVE_INTEGRATIONS: "false",
      BACKGROUND_JOBS_ENABLED: "false", EMAIL_DELIVERY_DISABLED: "false",
    });
    const address = "new-applicant@staging.findandstudy.com";
    const url = email.getAppBaseUrl() + "/api/auth/verify-email-token/fixture";
    const content = await email.buildVerificationEmail({ firstName: "<Student>", verifyEmailUrl: url });
    assert.ok(content.html.includes(url) && content.text.includes(url));
    assert.ok(!content.html.includes("<Student>"));
    assert.equal(await email.sendEmail("old@example.invalid", content), false);
    assert.equal(rows.length, 0);
    smtpReceipt = { accepted: [address], rejected: [], messageId: "<fas-email-1@example.test>", response: "250 TEST" };
    assert.equal(await email.sendEmail(address, content), true);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].to, address);
    assert.equal(rows[0].status, "sent");
    process.env.EMAIL_DELIVERY_DISABLED = "true";
    assert.equal(await email.sendEmail(address, content), false);
    assert.equal(sends.length, 1);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  }
});

function contractCanary() {
  Object.assign(process.env,{SIGNED_CONTRACT_DELIVERY_MODE:"send",SIGNED_CONTRACT_SMTP_ENABLED:"true",SIGNED_CONTRACT_SMTP_SCOPE:"canary",SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID:"41",SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT:recipient});
}
test("contract canary uses the existing queue and module stop does not stop unrelated mail",async()=>{
  contractCanary();assert.equal(await email.sendEmail(recipient,fixtureContent,contractOptions),true);assert.equal(sends.length,1);
  process.env.SIGNED_CONTRACT_DELIVERY_MODE="off";
  assert.equal(await email.sendEmail(recipient,fixtureContent,{idempotencyKey:"unrelated:1"}),true);assert.equal(sends.length,2);
});
test("contract scope is checked again after DNS and leaves paused work pending",async()=>{
  contractCanary();beforeDnsReturn=()=>{process.env.SIGNED_CONTRACT_DELIVERY_MODE="off";};
  assert.equal(await email.sendEmail(recipient,fixtureContent,contractOptions),false);
  assert.equal(sends.length,0);assert.equal(rows[0].status,"pending");assert.equal(rows[0].delivery_error_code,"SIGNED_CONTRACT_ROLLOUT_BLOCKED");
});
test("wrong canary contract or recipient cannot reach SMTP",async()=>{
  contractCanary();process.env.SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT="different@example.test";
  assert.equal(await email.sendEmail(recipient,fixtureContent,contractOptions),false);assert.equal(sends.length,0);
});

test("durable insertion precedes SMTP; encrypted legacy secret is decrypted; pinned TLS stays enforced", async () => {
  assert.equal(await email.sendEmail(recipient, fixtureContent), true);
  assert.equal(rows[0].status, "sent"); assert.equal(sends.length, 1);
  assert.equal(smtpOptions.auth.pass, "synthetic-password");
  assert.equal(smtpOptions.host, "93.184.216.34"); assert.equal(smtpOptions.tls.servername, "smtp.example.test");
  assert.equal(smtpOptions.tls.rejectUnauthorized, true); assert.equal(smtpOptions.requireTLS, true);
  assert.equal(smtpOptions.disableFileAccess, true); assert.equal(smtpOptions.disableUrlAccess, true);
  assert.ok(queries[0].startsWith("INSERT INTO email_queue"));
});

test("queue insert failure never falls through to SMTP", async () => {
  insertFailure = true;
  assert.equal(await email.sendEmail(recipient, fixtureContent), false); assert.equal(sends.length, 0);
});

test("worker winning after insert cannot duplicate the immediate send", async () => {
  insertHook = () => email.processEmailQueue();
  await email.sendEmail(recipient, fixtureContent);
  assert.equal(sends.length, 1); assert.equal(rows[0].status, "sent");
});

test("same-key concurrent calls send once and changed content cannot replay", async () => {
  const options = { idempotencyKey: "fixture:one" };
  await Promise.all([email.sendEmail(recipient, fixtureContent, options), email.sendEmail(recipient, fixtureContent, options)]);
  assert.equal(sends.length, 1); assert.equal(rows.length, 1);
  assert.equal(await email.sendEmail(recipient, fixtureContent, options), true);
  assert.equal(await email.sendEmail(recipient, { ...fixtureContent, subject: "Changed" }, options), false);
  assert.equal(sends.length, 1);
});

test("temporary failure retries exact attachments; ambiguous failure never retries", async () => {
  smtpFailure = { responseCode: 451, command: "DATA", message: "provider includes recipient and secret" };
  const attachment = { filename: "signed.pdf", content: Buffer.from([1, 255, 4]), contentType: "application/pdf" };
  assert.equal(await email.sendEmail(recipient, fixtureContent, { attachments: [attachment] }), false);
  assert.equal(rows[0].status, "pending"); assert.equal(rows[0].retry_count, 1);
  smtpFailure = undefined; rows[0].next_retry_at = null;
  assert.equal(await email.processEmailQueue(), 1);
  assert.deepEqual(sends[1].attachments, [attachment]);
  assert.equal(sends[0].messageId, sends[1].messageId);
  smtpFailure = { code: "ETIMEDOUT", command: "DATA", message: "private recipient/subject" };
  await email.sendEmail(recipient, fixtureContent);
  assert.equal(rows[1].status, "unknown");
  assert.equal(await email.processEmailQueue(), 0); assert.equal(sends.length, 3);
  assert.ok(!JSON.stringify(diagnostics).includes("private recipient"));
});

test("SMTP acceptance with lost receipt is never blindly requeued on restart", async () => {
  receiptFailure = true;
  assert.equal(await email.sendEmail(recipient, fixtureContent), false);
  assert.equal(rows[0].status, "processing"); rows[0].stale = true;
  receiptFailure = false;
  assert.equal(await email.processEmailQueue(), 0);
  assert.equal(rows[0].status, "unknown"); assert.equal(sends.length, 1);
});

test("SMTP acceptance with a replaced receipt claim cannot report confirmed delivery", async () => {
  receiptNoop = true;
  assert.equal(await email.sendEmail(recipient, fixtureContent), false);
  assert.equal(rows[0].status, "processing"); assert.equal(sends.length, 1);
  rows[0].stale = true; receiptNoop = false;
  assert.equal(await email.processEmailQueue(), 0);
  assert.equal(rows[0].status, "unknown"); assert.equal(sends.length, 1);
});

for (const mismatch of ["recipient", "multiple", "message", "response", "incomplete"] as const) {
  test(`actual SMTP ${mismatch} receipt is unconfirmed and never automatically resent`, async () => {
    smtpReceipt = { accepted: [recipient], rejected: [], messageId: "<fas-email-1@example.test>", response: "250 TEST" };
    if (mismatch === "recipient") smtpReceipt.accepted = ["other@example.test"];
    if (mismatch === "multiple") smtpReceipt.accepted.push("other@example.test");
    if (mismatch === "message") smtpReceipt.messageId = "<another@example.test>";
    if (mismatch === "response") smtpReceipt.response = "451 Please retry";
    if (mismatch === "incomplete") delete smtpReceipt.messageId;
    assert.equal(await email.sendEmail(recipient, fixtureContent), false);
    assert.equal(rows[0].status, "unknown");
    assert.equal(await email.processEmailQueue(), 0); assert.equal(sends.length, 1);
  });
}

test("actual-send kill switch after resolving transport blocks SMTP and consumes no retry", async () => {
  disabledOnTransport = true;
  assert.equal(await email.sendEmail(recipient, fixtureContent), false);
  assert.equal(rows[0].status, "pending"); assert.equal(rows[0].retry_count, 0); assert.equal(sends.length, 0);
});

test("lease lost while resolving SMTP cannot later send after stale recovery", async () => {
  loseClaimOnTransport = true;
  assert.equal(await email.sendEmail(recipient, fixtureContent), false);
  assert.equal(rows[0].status, "unknown"); assert.equal(sends.length, 0);
});

test("disabled worker makes no DB/provider calls even with copied queue rows", async () => {
  process.env.ALLOW_LIVE_INTEGRATIONS = "false";
  assert.equal(await email.processEmailQueue(), 0);
  assert.equal(await email.sendEmail(recipient, fixtureContent), false);
  assert.equal(queries.length, 0); assert.equal(sends.length, 0);
});

test("retired template, inactive pinned sender and stage without intent fail closed without fallback", async () => {
  approved = false;
  await email.sendEmail(recipient, fixtureContent, { templateVersionId: 42 });
  assert.equal(rows[0].delivery_error_code, "EMAIL_TEMPLATE_NOT_APPROVED");
  await email.sendEmail(recipient, fixtureContent, { senderAccountId: 2, senderRevision: 1 });
  assert.equal(rows[1].delivery_error_code, "EMAIL_SENDER_UNAVAILABLE");
  await email.sendEmail(recipient, fixtureContent, { idempotencyKey: "stage-email:42" });
  assert.equal(rows[2].delivery_error_code, "STAGE_INTENT_NOT_FOUND");
  assert.equal(sends.length, 0);
});

function approvedSender(): Row {
  return { id: 2, displayName: "Fixture Sender", channel: "email", provider: "smtp", isActive: true, status: "active",
    configEncrypted: JSON.stringify(encryptConfig({ host: "smtp.example.test", port: 587, username: "sender@example.test", password: "synthetic-password" })),
    metadata: { emailSender: { revision: 1, fromEmail: "sender@example.test", fromName: "Fixture Sender", replyTo: "",
      verified: true, createdById: 1, lastChangedById: 1, approvedById: 2 } } };
}

test("work Email without a current scoped campaign never reaches SMTP, even with an approved sender", async () => {
  senderRecord = approvedSender();
  assert.equal(await email.sendEmail(recipient, fixtureContent, { senderAccountId: 2, senderRevision: 1, idempotencyKey: "work-email:42" }), false);
  assert.equal(rows[0].delivery_error_code, "WORK_EMAIL_SCOPE_CHANGED");
  assert.equal(sends.length, 0);
});

test("unchanged approved pinned sender survives last-boundary verification", async () => {
  senderRecord = approvedSender();
  assert.equal(await email.sendEmail(recipient, fixtureContent, { senderAccountId: 2, senderRevision: 1 }), true);
  assert.equal(sends.length, 1);
});

test("sender deactivation, revision or metadata change during DNS blocks generic SMTP without fallback", async () => {
  for (const mutate of [() => { senderRecord!.isActive = false; },
    () => { senderRecord!.metadata.emailSender.revision = 2; },
    () => { senderRecord!.metadata.emailSender.fromName = "Changed identity"; }]) {
    senderRecord = approvedSender(); beforeDnsReturn = mutate;
    assert.equal(await email.sendEmail(recipient, fixtureContent, { senderAccountId: 2, senderRevision: 1 }), false);
    assert.equal(rows.at(-1)?.delivery_error_code, "EMAIL_SENDER_CHANGED_OR_UNVERIFIED");
  }
  assert.equal(sends.length, 0);
});

test("pending signed documents stop on revocation after DNS even without a rollout flag", async()=>{
  beforeDnsReturn=()=>{revoked=true;};
  assert.equal(await email.sendEmail(recipient,fixtureContent,contractOptions),false);
  assert.equal(sends.length,0);
});
test("an obsolete PDF cannot be submitted to the mail transport",async()=>{
  mismatchedPdf=true;
  assert.equal(await email.sendEmail(recipient,fixtureContent,contractOptions),false);
  assert.equal(sends.length,0);
});
test("the signed document queue refuses an attachment-free message",async()=>{
  assert.equal(await email.sendEmail(recipient,fixtureContent,{idempotencyKey:contractOptions.idempotencyKey}),false);
  assert.equal(sends.length,0);
});
