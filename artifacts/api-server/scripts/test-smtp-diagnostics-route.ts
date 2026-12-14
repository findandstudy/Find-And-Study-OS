/** Actual router/auth/SMTP construction with synthetic DB + transport; real sockets forbidden. */
import test, { mock, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import dns from "node:dns/promises";
import net from "node:net";
import nodemailer from "nodemailer";
const prior = { ...process.env };
Object.assign(process.env, { NODE_ENV: "production", DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:1/fasos_apply_local",
  ENCRYPTION_KEY: "synthetic-smtp-diagnostics-only", ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", SMTP_CONNECTION_TEST_ENABLED: "true" });
mock.method(net.Socket.prototype, "connect", () => { throw new Error("REAL_NETWORK_FORBIDDEN"); });
let probes = 0, closes = 0, id = 9000, reads = 0, stale = false, sends = 0;
mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }]);
syncBuiltinESMExports();
mock.method(nodemailer, "createTransport", () => ({ async verify() { probes++; }, close() { closes++; }, async sendMail(mail: any) {
  sends++; return {accepted:[mail.to],rejected:[],response:"250 queued",messageId:mail.messageId};
} }));
const { db, pool, channelAccountsTable, auditLogsTable, usersTable } = await import("@workspace/db");
const { serializeAccountConfig } = await import("../src/lib/inbox/channelAccountConfig");
const config = serializeAccountConfig({ host: "smtp.example.test", port: 587, username: "fixture@example.test", password: "synthetic-password" });
mock.method(pool, "connect", () => { throw new Error("REAL_DATABASE_FORBIDDEN"); });
mock.method(pool, "query", () => { throw new Error("REAL_DATABASE_FORBIDDEN"); });
mock.method(db, "select", () => ({ from: (table: unknown) => ({ where: () => {
  if (table === usersTable) return { limit: async () => [{ id:7,role:"super_admin",isActive:true }] };
  if (table !== channelAccountsTable) return Promise.resolve([{ userId: 7, sess: { user: { id: 7, role: "super_admin" }, issued_at: Date.now() }, expire: new Date(Date.now()+60_000) }]);
  return { limit: async () => {
    reads++;
    return [{ id, channel: "email", provider: "smtp", displayName: "Synthetic", configEncrypted: config, isActive: false, status: "inactive",
      metadata: { emailSender: { revision: stale && reads > 1 ? 2 : 1, fromEmail: "fixture@example.test", fromName: "Test", replyTo: "",
        verified: false, createdById: 7, lastChangedById: 7 } } }];
  } };
} }) }));
mock.method(db,"insert",(table:unknown)=>{ if(table!==auditLogsTable)throw new Error("QUEUE_OR_DATA_MUTATION_FORBIDDEN");return {values:()=>Promise.resolve([])}; });
for (const name of ["update", "delete", "execute", "transaction"] as const)
  mock.method(db, name, () => { throw new Error("DATABASE_MUTATION_FORBIDDEN"); });
const { default: router } = await import("../src/routes/emailAutomation");
const stack = (router as any).stack;
async function invoke(suffix = "test-connection", role = "super_admin", revision = 1) {
  let body: any, status = 200;
  const req = { headers: {}, user: { id: 7, role, isActive: true }, cookies: { sid: "synthetic-sid" }, params: { id: String(id) }, body: { expectedRevision: revision } };
  const res = { set() { return this; }, status(n: number) { status=n; return this; }, json(data: unknown) { body=data; return this; } };
  for (const layer of stack.filter((layer: any) => !layer.route)) {
    await layer.handle(req,res,() => {}); if (body) return {status,body};
  }
  const route = stack.find((layer: any) => layer.route?.path === `/notification-email/senders/:id/${suffix}`).route;
  await route.stack[0].handle(req,res,() => {});
  return { status, body };
}
beforeEach(() => { id++; reads=probes=closes=sends=0; stale=false; });
after(async () => { await pool.end(); mock.restoreAll(); syncBuiltinESMExports();
  for (const k of ["NODE_ENV", "DATABASE_URL", "ENCRYPTION_KEY", "ALLOW_LIVE_INTEGRATIONS", "EMAIL_DELIVERY_DISABLED", "SMTP_CONNECTION_TEST_ENABLED", "SMTP_TEST_EMAIL_ENABLED", "SMTP_TEST_EMAIL_ALLOWED_DOMAINS"])
    if (prior[k] === undefined) delete process.env[k]; else process.env[k]=prior[k];
});
test("same creator can probe SMTP without mutation, activation, mail sending or queue writes", async () => {
  const response = await invoke();
  assert.equal(response.status,200); assert.equal(response.body.success,true); assert.equal(response.body.senderActivated,false);
  assert.deepEqual([probes,closes], [1,1]);
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");
});
test("student cannot reach credentials or SMTP", async () => {
  assert.equal((await invoke("test-connection","student")).status,403);
  assert.deepEqual([reads,probes], [0,0]);
});
test("stale revision blocks before network and concurrent edit invalidates probe result", async () => {
  assert.equal((await invoke("test-connection","super_admin",99)).status,409); assert.equal(probes,0);
  reads=0; stale=true;
  const response=await invoke(); assert.equal(response.status,409); assert.equal(response.body.error,"EMAIL_SENDER_REVISION_CONFLICT");
});
test("connection permission never bypasses activation policy or second reviewer", async () => {
  assert.equal((await invoke("verify")).body.error,"EMAIL_VERIFICATION_DISABLED");
  process.env.EMAIL_DELIVERY_DISABLED="false"; process.env.ALLOW_LIVE_INTEGRATIONS="true";
  try { const response=await invoke("verify"); assert.equal(response.status,403); assert.equal(response.body.error,"EMAIL_SECOND_REVIEWER_REQUIRED"); }
  finally { process.env.EMAIL_DELIVERY_DISABLED="true"; process.env.ALLOW_LIVE_INTEGRATIONS="false"; }
  assert.equal(probes,0);
});

async function invokeMail(method: "get" | "post", role="super_admin", data: object={}) {
  let body:any,status=200;
  const req={headers:{},user:{id:7,role,isActive:true},cookies:{sid:"synthetic-sid"},query:{senderAccountId:String(id)},body:{senderAccountId:id,...data}};
  const res={set(){return this;},status(n:number){status=n;return this;},json(value:unknown){body=value;return this;}};
  for(const layer of stack.filter((layer:any)=>!layer.route)){await layer.handle(req,res,()=>{});if(body)return {status,body};}
  await stack.find((layer:any)=>layer.route?.path==="/notification-email/smtp-test"&&layer.route.methods[method]).route.stack[0].handle(req,res,()=>{});
  return {status,body};
}
test("actual test-mail route denies student and disabled delivery before SMTP", async()=>{
  assert.equal((await invokeMail("post","student")).status,403);assert.equal(reads,0);
  delete process.env.SMTP_TEST_EMAIL_ENABLED;
  assert.equal((await invokeMail("post")).body.error,"SMTP_TEST_EMAIL_DISABLED");assert.equal(sends,0);
});
test("actual route submits only saved config with explicit recipient, without activating or queuing",async()=>{
  process.env.SMTP_TEST_EMAIL_ENABLED="true";process.env.SMTP_TEST_EMAIL_ALLOWED_DOMAINS="example.test";
  const preview=await invokeMail("get");assert.equal(preview.status,200);assert.equal(preview.body.fromEmail,"fixture@example.test");
  assert.doesNotMatch(JSON.stringify(preview.body),/synthetic-password|configEncrypted/);
  const result=await invokeMail("post","super_admin",{recipient:"receiver@example.test",requestId:"12345678-1234-4123-8123-123456789abc",expectedToken:preview.body.token});
  assert.equal(result.status,200);assert.equal(result.body.status,"accepted");assert.deepEqual([sends,closes],[1,1]);
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");
});
