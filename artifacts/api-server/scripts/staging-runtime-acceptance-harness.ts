/** Temporary, loopback-only real-router acceptance host. Not imported by runtime.
 * SMTP is real; all recipients and socket destinations are fenced independently.
 * Never import index.ts (seeds/coordinator) or drain an existing global queue. */
import assert from "node:assert/strict";
import { lookup } from "node:dns/promises";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import net from "node:net";
import nodemailer from "nodemailer";

assert.equal(process.env.ALLOW_STAGING_RUNTIME_ACCEPTANCE, "true");
assert.equal(process.env.RUNTIME_ACCEPTANCE_TARGET, "staging.findandstudy.com");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");
assert.equal(process.env.NODE_ENV, "production");
const target = new URL(process.env.DATABASE_URL || "");
assert.equal(target.pathname, "/fasos_staging");
assert.equal(target.hostname, "db");
const run = process.env.RUNTIME_ACCEPTANCE_RUN || "";
assert.match(run, /^e2e-20261202-[a-f0-9]{6}$/);
const recipients = (process.env.RUNTIME_ACCEPTANCE_RECIPIENTS || "").split(",");
assert.ok(recipients.length >= 2 && recipients.length <= 8);
assert.ok(recipients.every(x => (x.startsWith(run + "-") || x.startsWith("info+" + run + "-")) && /^(?:info\+)?[a-z0-9-]+@findandstudy\.com$/.test(x)));
assert.equal(new Set(recipients).size, recipients.length);
const expires = Date.parse(process.env.RUNTIME_ACCEPTANCE_EXPIRES || "");
assert.ok(expires > Date.now() && expires <= Date.now() + 2 * 3600_000);
const artifactDir = "/acceptance";
mkdirSync(artifactDir, { recursive: true, mode: 0o700 });
const record = (event: object) => appendFileSync(artifactDir + "/events.ndjson", JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n", { mode: 0o600 });
const { pool } = await import("@workspace/db");
assert.equal((await pool.query("SELECT current_database() AS name")).rows[0].name, "fasos_staging");
const originalQuery = pool.query.bind(pool);
(pool as any).query = (sql: any, params: any, ...rest: any[]) => {
  if (typeof sql === "string" && /INSERT\s+INTO\s+email_queue\s*\(\s*to_email/i.test(sql)
    && (!Array.isArray(params) || !recipients.includes(params[0]))) {
    record({ type: "queue_recipient_denied" });
    throw new Error("ACCEPTANCE_QUEUE_RECIPIENT_DENIED");
  }
  if (typeof sql === "string" && /UPDATE email_queue SET status = 'processing'/i.test(sql)
    && (!Array.isArray(params) || !Number.isSafeInteger(params[1]) || params[1] <= 0)) throw new Error("ACCEPTANCE_GLOBAL_DRAIN_DENIED");
  return (originalQuery as any)(sql, params, ...rest);
};
const { legacySmtpSnapshot } = await import("../src/lib/notifications/legacySmtpSender");
const smtp = await legacySmtpSnapshot();
assert.ok(smtp?.enabled && smtp.input.host && smtp.input.username && smtp.input.password);
const { assertSafeTenantSmtpDestination } = await import("../src/lib/email");
await assertSafeTenantSmtpDestination(String(smtp.input.host), Number(smtp.input.port));
const databaseAddresses = new Set((await lookup(target.hostname, { all: true })).map(x => x.address));
const smtpAddresses = new Set((await lookup(String(smtp.input.host), { all: true })).map(x => x.address));
const originalConnect = net.Socket.prototype.connect;
(net.Socket.prototype as any).connect = function (...supplied: any[]) {
  const args = Array.isArray(supplied[0]) ? supplied[0] : supplied;
  const options = typeof args[0] === "object" ? args[0] : { port: args[0], host: typeof args[1] === "string" ? args[1] : "localhost" };
  const port = Number(options.port), host = String(options.host || "localhost");
  const local = ["127.0.0.1", "::1", "localhost"].includes(host) && port >= 1024;
  const database = port === Number(target.port || 5432) && (host === target.hostname || databaseAddresses.has(host));
  const mail = port === Number(smtp!.input.port) && (host === String(smtp!.input.host) || smtpAddresses.has(host));
  if (options.path || (!local && !database && !mail) || Date.now() >= expires) {
    record({ type: "egress_denied", port });
    throw new Error("ACCEPTANCE_EGRESS_DENIED");
  }
  return originalConnect.apply(this, supplied as any);
};
const originalTransport = nodemailer.createTransport.bind(nodemailer);
let messages = existsSync(artifactDir + "/events.ndjson")
  ? readFileSync(artifactDir + "/events.ndjson", "utf8").split("\n").filter(x => x && JSON.parse(x).type === "smtp_attempt").length : 0;
(nodemailer as any).createTransport = (...args: any[]) => {
  const transport: any = (originalTransport as any)(...args);
  const originalSend = transport.sendMail.bind(transport);
  transport.sendMail = async (input: any) => {
    assert.ok(Date.now() < expires, "ACCEPTANCE_EXPIRED");
    assert.ok(typeof input.to === "string" && recipients.includes(input.to), "ACCEPTANCE_RECIPIENT_DENIED");
    assert.ok(!input.cc && !input.bcc && !input.list, "ACCEPTANCE_EXTRA_RECIPIENT_DENIED");
    if (input.envelope) assert.deepEqual(input.envelope.to, [input.to]);
    assert.ok(++messages <= 16, "ACCEPTANCE_MAIL_BUDGET_EXCEEDED");
    record({ type: "smtp_attempt", recipient: input.to, subject: input.subject, messageId: input.messageId,
      attachments: (input.attachments || []).map((a: any) => ({ filename: a.filename, bytes: a.content?.length,
        sha256: Buffer.isBuffer(a.content) ? createHash("sha256").update(a.content).digest("hex") : null })) });
    const receipt = await originalSend(input);
    record({ type: "smtp_receipt", recipient: input.to, messageId: receipt.messageId,
      accepted: receipt.accepted, rejected: receipt.rejected, responseHash: createHash("sha256").update(String(receipt.response)).digest("hex") });
    return receipt;
  };
  return transport;
};
const { default: app } = await import("../src/app");
let operation = false;
app.post("/api/__acceptance/stage/:id", async (req, res) => {
  if (req.user?.role !== "super_admin" || operation) { res.status(403).json({ error: "ACCEPTANCE_DENIED" }); return; }
  const id = Number(req.params.id);
  const row = Number.isSafeInteger(id) && id > 0 ? (await pool.query("SELECT s.email,a.program_name FROM applications a JOIN students s ON s.id=a.student_id WHERE a.id=$1", [id])).rows[0] : null;
  if (!row || !recipients.includes(row.email) || row.program_name !== "TEST " + run) { res.status(403).json({ error: "ACCEPTANCE_SCOPE_DENIED" }); return; }
  if ((await pool.query("SELECT id FROM pipeline_stage_email_dispatches WHERE status='pending' AND email_queue_id IS NULL AND application_id<>$1 LIMIT 1", [id])).rowCount) { res.status(409).json({ error: "ACCEPTANCE_UNRELATED_OUTBOX_DENIED" }); return; }
  operation = true;
  const oldEnabled = process.env.PIPELINE_EMAIL_AUTOMATION_ENABLED, oldSince = process.env.PIPELINE_EMAIL_AUTOMATION_SINCE;
  try {
    process.env.PIPELINE_EMAIL_AUTOMATION_ENABLED = "true";
    process.env.PIPELINE_EMAIL_AUTOMATION_SINCE = new Date(expires - 2 * 3600_000).toISOString();
    const { processStageEmailOutbox } = await import("../src/lib/notifications/stageEmailAutomation");
    await processStageEmailOutbox();
    const dispatch = (await pool.query("SELECT * FROM pipeline_stage_email_dispatches WHERE application_id=$1 ORDER BY id DESC LIMIT 1", [id])).rows[0];
    const mail = dispatch?.email_queue_id ? (await pool.query("SELECT * FROM email_queue WHERE id=$1", [dispatch.email_queue_id])).rows[0] : null;
    let accepted = false;
    if (mail) {
      assert.equal(mail.to_email, row.email);
      const { sendEmail } = await import("../src/lib/email");
      accepted = await sendEmail(mail.to_email, { subject: mail.subject, html: mail.html_body, text: mail.text_body }, { senderAccountId: mail.sender_account_id, senderRevision: mail.sender_revision, templateVersionId: mail.template_version_id, idempotencyKey: mail.idempotency_key });
    }
    record({ type: "stage_operation", id, accepted, status: dispatch?.status, code: dispatch?.error_code });
    res.json({ id, accepted, status: dispatch?.status, code: dispatch?.error_code });
  } catch { res.status(500).json({ error: "ACCEPTANCE_STAGE_FAILED" }); }
  finally {
    oldEnabled === undefined ? delete process.env.PIPELINE_EMAIL_AUTOMATION_ENABLED : process.env.PIPELINE_EMAIL_AUTOMATION_ENABLED = oldEnabled;
    oldSince === undefined ? delete process.env.PIPELINE_EMAIL_AUTOMATION_SINCE : process.env.PIPELINE_EMAIL_AUTOMATION_SINCE = oldSince;
    operation = false;
  }
});
// Test-only host, real authenticated admin + CSRF middleware, exact new fixture
// recipient. No public port and no generic worker/queue drain entry point.
app.post("/api/__acceptance/contracts/:id", async (req, res) => {
  if (req.user?.role !== "super_admin" || operation) { res.status(403).json({ error: "ACCEPTANCE_DENIED" }); return; }
  const id = Number(req.params.id), mode = req.body?.mode;
  const row = Number.isSafeInteger(id) && id > 0 ? (await pool.query("SELECT signer_email FROM signed_contracts WHERE id=$1", [id])).rows[0] : null;
  if (!row || !recipients.includes(row.signer_email) || !["off", "prepare", "send"].includes(mode)) { res.status(403).json({ error: "ACCEPTANCE_SCOPE_DENIED" }); return; }
  if (mode === "prepare" && (await pool.query("SELECT id FROM signed_contracts WHERE id<>$1 AND emailed_at IS NULL LIMIT 1", [id])).rowCount) {
    res.status(409).json({ error: "ACCEPTANCE_UNRELATED_PREPARATION_DENIED" }); return;
  }
  operation = true;
  const keys = ["SIGNED_CONTRACT_DELIVERY_MODE", "SIGNED_CONTRACT_SMTP_ENABLED", "SIGNED_CONTRACT_SMTP_SCOPE", "SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID", "SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT"];
  const previous = keys.map(k => process.env[k]);
  try {
    Object.assign(process.env, { SIGNED_CONTRACT_DELIVERY_MODE: mode, SIGNED_CONTRACT_SMTP_ENABLED: "true", SIGNED_CONTRACT_SMTP_SCOPE: "canary", SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID: String(id), SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT: row.signer_email });
    const { deliverPendingSignedContracts } = await import("../src/lib/signedContractDelivery");
    await deliverPendingSignedContracts();
    const status = (await pool.query("SELECT id,pdf_object_key IS NOT NULL AS pdf_ready,emailed_at IS NOT NULL AS delivered FROM signed_contracts WHERE id=$1", [id])).rows[0];
    record({ type: "contract_operation", mode, ...status });res.json(status);
  } catch { res.status(500).json({ error: "ACCEPTANCE_OPERATION_FAILED" }); }
  finally { keys.forEach((k, i) => previous[i] === undefined ? delete process.env[k] : process.env[k] = previous[i]); operation = false; }
});
const server = app.listen(24680, "127.0.0.1", () => {
  writeFileSync(artifactDir + "/ready.json", JSON.stringify({ run, recipients, expires: new Date(expires).toISOString(), release: process.env.RELEASE_ID }), { mode: 0o600 });
  record({ type: "ready", run });
});
const stop = async () => { record({ type: "stopped", messages }); server.close(); await pool.end(); process.exit(0); };
process.once("SIGTERM", () => void stop());
setTimeout(() => void stop(), Math.max(1, expires - Date.now())).unref();
