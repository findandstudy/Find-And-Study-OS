import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { emailDeliveryAllowed } from "../src/lib/emailDeliveryPolicy";
const old = { ...process.env };
Object.assign(process.env, { NODE_ENV: "production", SMTP_CONNECTION_TEST_ENABLED: "true", SMTP_TEST_EMAIL_ENABLED: "true",
  DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:1/fasos_apply_local", SMTP_TEST_EMAIL_ALLOWED_DOMAINS: "example.test", ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true" });
const { smtpTestEmailAllowed, smtpTestDomains, smtpTestToken, sendSmtpTestEmail } = await import("../src/lib/notifications/smtpTestEmail");
after(() => { for (const key of ["NODE_ENV", "DATABASE_URL", "SMTP_CONNECTION_TEST_ENABLED", "SMTP_TEST_EMAIL_ENABLED", "SMTP_TEST_EMAIL_ALLOWED_DOMAINS", "ALLOW_LIVE_INTEGRATIONS", "EMAIL_DELIVERY_DISABLED"])
  if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]; });
const context = { token: smtpTestToken("encrypted-fixture"), config: { host: "smtp.example.test", port: 587, username: "fixture", password: "synthetic-password", fromEmail: "sender@example.test", fromName: "Test" } };
const input = () => ({ recipient: "recipient@example.test", requestId: randomUUID(), expectedToken: context.token });
let actor = 100;
test("test lane is explicit and cannot enable normal email delivery", () => {
  assert.equal(smtpTestEmailAllowed(), true); assert.equal(emailDeliveryAllowed(), false);
  for (const overrides of [{ SMTP_TEST_EMAIL_ENABLED: undefined }, { SMTP_TEST_EMAIL_ENABLED: "TRUE" }, { NODE_ENV: "test" }, { NODE_ENV: "development" }, { SMTP_CONNECTION_TEST_ENABLED: "false" }, { SMTP_TEST_EMAIL_ALLOWED_DOMAINS: "*" }, { SMTP_TEST_EMAIL_ALLOWED_DOMAINS: "example.test," }])
    assert.equal(smtpTestEmailAllowed({ ...process.env, ...overrides }), false);
  assert.deepEqual(smtpTestDomains({ SMTP_TEST_EMAIL_ALLOWED_DOMAINS: "EXAMPLE.test,other.test" }), ["example.test", "other.test"]);
});
test("one fixed message, explicit envelope, matching SMTP receipt and duplicate request sends once", async () => {
  let sends = 0, closes = 0; const request = input(), id = actor++;
  const create = async () => ({ close() { closes++; }, async sendMail(mail: any) {
    sends++; assert.equal(mail.to, request.recipient); assert.deepEqual(mail.envelope, { from: context.config.fromEmail, to: [request.recipient] });
    assert.equal(mail.attachments, undefined); assert.equal(mail.html, undefined); assert.equal(mail.disableUrlAccess, true);
    assert.match(mail.subject, /SMTP test/); assert.doesNotMatch(mail.text, /synthetic-password/);
    return { accepted: [mail.to], rejected: [], response: "250 queued", messageId: mail.messageId };
  } });
  const [a,b] = await Promise.all([sendSmtpTestEmail(id, request, async () => context, create), sendSmtpTestEmail(id, request, async () => context, create)]);
  assert.equal(a.status, "accepted"); assert.deepEqual(a,b); assert.deepEqual([sends,closes],[1,1]);
  await assert.rejects(sendSmtpTestEmail(id, { ...request, recipient: "other@example.test" }, async () => context, create), /SMTP_TEST_REQUEST_CONFLICT/);
  await assert.rejects(sendSmtpTestEmail(id, input(), async () => context, create), /SMTP_TEST_RATE_LIMITED/);
});
test("multiple recipients, CRLF, foreign domains and malformed requests fail before transport", async () => {
  for (const recipient of ["a@example.test,b@example.test", "a@example.test\r\nBcc:b@example.test", "a@other.test", "a@sub.example.test", ""]) {
    await assert.rejects(sendSmtpTestEmail(actor++, { ...input(), recipient }, async () => { throw new Error("SHOULD_NOT_RESOLVE"); }), /SMTP_TEST_RECIPIENT_INVALID/);
  }
  await assert.rejects(sendSmtpTestEmail(actor++, { ...input(), requestId: "bad" }, async () => context), /SMTP_TEST_REQUEST_INVALID/);
});
test("save/config changes before and during connection abort without submitting", async () => {
  await assert.rejects(sendSmtpTestEmail(actor++, { ...input(), expectedToken: "a".repeat(64) }, async () => context), /SMTP_TEST_CONFIG_CHANGED/);
  let reads = 0, closes = 0;
  await assert.rejects(sendSmtpTestEmail(actor++, input(), async () => ++reads === 1 ? context : { ...context, token: "b".repeat(64) },
    async () => ({ close() { closes++; }, async sendMail() { throw new Error("MUST_NOT_SEND"); } })), /SMTP_TEST_CONFIG_CHANGED/);
  assert.equal(closes,1);
});
test("refusal and ambiguous receipts never claim inbox delivery", async () => {
  const refused = await sendSmtpTestEmail(actor++, input(), async () => context, async () => ({ close() {}, async sendMail(mail: any) { return { accepted: [], rejected: [mail.to] }; } }));
  assert.equal(refused.status,"rejected");
  const ambiguous = await sendSmtpTestEmail(actor++, input(), async () => context, async () => ({ close() {}, async sendMail() { return { accepted: [], rejected: [], response: "250 unknown" }; } }));
  assert.equal(ambiguous.status,"unknown");
});
test("timeout retains the attempt, closes once and never auto-retries", async () => {
  let sends=0, closes=0, finish!: (x: unknown) => void;
  const id=actor++, request=input();
  const factory=async () => ({ close() { closes++; }, async sendMail() { sends++; return new Promise(resolve => { finish=resolve; }); } });
  assert.equal((await sendSmtpTestEmail(id,request,async () => context,factory,5)).status,"unknown");
  assert.equal((await sendSmtpTestEmail(id,request,async () => context,factory,5)).status,"unknown");
  finish({}); await new Promise(resolve=>setTimeout(resolve,1)); assert.deepEqual([sends,closes],[1,1]);
});
test("policy revoked during DNS and raw SMTP errors are safe", async () => {
  let sends=0;
  await assert.rejects(sendSmtpTestEmail(actor++,input(),async()=>context,async()=>{ process.env.SMTP_TEST_EMAIL_ENABLED="false";return { close(){},async sendMail(){sends++;} }; }),/SMTP_TEST_EMAIL_DISABLED/);
  process.env.SMTP_TEST_EMAIL_ENABLED="true"; assert.equal(sends,0);
  const result=await sendSmtpTestEmail(actor++,input(),async()=>context,async()=>({close(){},async sendMail(){throw Object.assign(new Error("password=secret"),{code:"EAUTH"});}}));
  assert.equal(result.status,"rejected");assert.equal(result.code,"SMTP_AUTH_FAILED");assert.doesNotMatch(JSON.stringify(result),/secret/);
});
