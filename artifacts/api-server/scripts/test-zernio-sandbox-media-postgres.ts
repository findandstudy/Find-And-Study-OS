import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { eq } from "drizzle-orm";

// Run only in the network-isolated disposable PostgreSQL gate. Pin the
// connection pool before simulating a staging request in this test process.
assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
for (const [name, value] of Object.entries({
  STAGING_AUDIT_DISPOSABLE: "1", ALLOW_LIVE_INTEGRATIONS: "false", NODE_ENV: "test",
  EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false",
})) assert.equal(process.env[name], value);
const { db, pool, branchesTable, usersTable, conversationsTable, messagesTable, integrationsTable, sessionsTable, adminMfaCredentialsTable,
  studentsTable, externalContactsTable, documentsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("select current_database() db, current_user u, inet_server_port() p")).rows[0],
  { db: "fasos_apply_local", u: "fas_migrator", p: 5433 });

test("verified chat stores a single private copy, plays byte ranges and isolates the recipient", async t => {
  const { default: sandbox } = await import("../src/routes/zernioWhatsAppSandbox");
  const { default: inbox } = await import("../src/routes/inbox");
  const { ZERNIO_SANDBOX_STAGING_ORIGIN: origin, ZERNIO_SANDBOX_KEY } = await import("../src/lib/inbox/zernioWhatsAppSandbox");
  const { encryptString } = await import("../src/lib/encryption");
  const { presentSandboxInboxAttachments, sandboxInboxAttachment } = await import("../src/lib/inbox/zernioSandboxInbox");
  const { handleWriteAuthorityError } = await import("../src/lib/writeAuthority");
  const localFetch = globalThis.fetch;
  const directory = await mkdtemp(join(tmpdir(), "inbox-media-test-"));
  const prior = { ...process.env };
  t.after(async () => {
    process.env = prior;
    await pool.end();
    await rm(directory, { recursive: true, force: true });
  });

  const setupId = randomUUID();
  const accountId = "test-line";
  const participantId = "12025550152";
  const thread = { id: "test-chat", accountId, platform: "whatsapp", participantId };
  const baseRow = { accountId, platform: "whatsapp", conversationId: thread.id, createdAt: new Date().toISOString() };
  let sent = 0;
  let revokeBeforeSync = false;
  const sid = randomUUID();
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const testPdf = new Uint8Array(await pdf.save());
  let downloads = 0;
  const audio = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("OpusHead"), Buffer.alloc(32)]);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/phone-numbers")) return Response.json({ sandbox: {
      phoneNumber: "+12025550153", accountId, template: { name: "sandbox_start", language: "en" }, isSandbox: true,
    } });
    if (path.endsWith("/sandbox/sessions")) return Response.json({ sessions: [{
      phoneE164: participantId, status: "active", expiresAt: new Date(Date.now() + 120_000).toISOString(),
    }] });
    if (path.endsWith("/inbox/conversations")) {
      if (revokeBeforeSync) await db.delete(sessionsTable).where(eq(sessionsTable.sid, sid));
      return Response.json({ data: [thread], pagination: { hasMore: false } });
    }
    if (path.endsWith("/whatsapp/media/test-pdf")) {
      assert.equal(new URL(url).searchParams.get("accountId"), accountId);
      downloads++;
      return new Response(testPdf, { headers: { "content-type": "application/pdf" } });
    }
    assert.equal(path, "/api/v1/inbox/conversations/" + thread.id + "/messages");
    if (init.method === "GET") return Response.json({ messages: [
      { ...baseRow, conversationId:thread.id, direction: "incoming", id: "test-in", message: "Hello",
        attachments: [{ type: "document", filename: "sample.pdf", mimeType: "application/pdf", payload: { id: "test-pdf" } }] },
      ...(sent ? [{ ...baseRow, conversationId:thread.id, direction: "outgoing", id: "test-out", message: null, platformMessageId: "test-receipt" }] : []),
    ] });
    assert.ok(init.body instanceof FormData);
    assert.equal(init.body.get("voiceNote"), "true");
    assert.equal(init.body.get("accountId"), accountId);
    const part = init.body.get("attachment");
    assert.ok(part instanceof File);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), audio);
    sent++;
    return Response.json({ success: true, data: { messageId: "test-receipt", conversationId: thread.id } });
  });
  // Only the in-process sandbox policy sees these synthetic settings.
  // No connection to this placeholder URL is opened.
  process.env = {
    ...prior, NODE_ENV: "production", APP_BASE_URL: origin, BASE_URL: origin,
    RELEASE_ID: "staging-20261208T123456Z-0123456789ab", AI_EXTERNAL_AUTO_REPLY_KILL_SWITCH: "true",
    DATABASE_URL: "postgresql://fas_app:fixture@db:5432/fasos_staging",
    STORAGE_DRIVER: "local", STORAGE_LOCAL_DIR: directory, ENCRYPTION_KEY: randomUUID(),
  };
  const [branch] = await db.insert(branchesTable).values({ name: "TEST MEDIA " + randomUUID() }).returning();
  const [admin] = await db.insert(usersTable).values({
    role: "super_admin", firstName: "Synthetic", lastName: "Test", email: randomUUID() + "@example.invalid",
    branchId: branch.id, isActive: true, emailVerified: true, passwordHash: randomUUID(),
  }).returning();
  const version = randomUUID();
  await db.insert(adminMfaCredentialsTable).values({
    userId: admin.id, version, lastTotpCounter: 1, recoveryHashes: [], secretEncrypted: encryptString(randomUUID()),
  });
  await db.insert(sessionsTable).values({
    sid, userId: admin.id, expire: new Date(Date.now() + 120_000),
    sess: { user: { id: admin.id, email: admin.email, role: admin.role, branchId: branch.id },
      issued_at: Date.now(), adminMfaVersion: version },
  });
  await db.insert(integrationsTable).values({
    key: ZERNIO_SANDBOX_KEY, name: "TEST SANDBOX", category: "communication", isEnabled: false,
    config: { setupId, apiKey: encryptString("zrk_synthetic_fixture_only"), phone: encryptString("+" + participantId) },
  });
  const app = express();
  app.use(express.json());
  let role = admin.role;
  app.use((req, _res, next) => { req.user = { ...admin, role }; req.cookies = { sid }; next(); });
  app.use("/sandbox", sandbox);
  app.use("/api", inbox);
  app.use(handleWriteAuthorityError);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const root = "http://127.0.0.1:" + address.port;
  const post = (path: string, body?: FormData) => localFetch(root + "/sandbox/chat" + path,
    { method: "POST", redirect: "error", headers: { origin }, body });
  const sync = async () => {
    const response = await post("/sync");
    assert.equal(response.status, 200);
    return (await response.json()).inbox.id;
  };
  const id = await sync();
  const body = new FormData();
  body.set("setupId", setupId);
  body.set("requestId", randomUUID());
  body.set("message", "");
  body.set("attachment", new Blob([new Uint8Array(audio)], { type: "audio/ogg" }), "voice-note-1.ogg");
  body.set("conversationId", String(id + 1));
  assert.equal((await post("", body)).status, 409);
  assert.equal(sent, 0);
  body.set("conversationId", String(id));
  assert.equal((await post("", body)).status, 200);
  assert.equal(sent, 1);
  assert.equal(await sync(), id);
  const rows = await db.select().from(messagesTable).where(eq(messagesTable.conversationId, id));
  assert.equal(rows.length, 2);
  const incoming = rows.find(row => row.direction === "inbound")!;
  const docId = sandboxInboxAttachment(incoming.metadata, 0)!.id;
  const [person] = await db.insert(studentsTable).values({
    firstName: "Synthetic", lastName: "Media", email: randomUUID() + "@example.invalid", branchId: branch.id,
  }).returning();
  const legacyPath = "/sandbox/chat/attachments/" + docId + "/save-as-document";
  const regularPath = "/api/inbox/conversations/" + id + "/messages/" + incoming.id + "/attachments/0/save-as-document";
  const save = (path: string, source: string = origin) => localFetch(root + path, {
    method: "POST", headers: { origin: source, "content-type": "application/json" },
    body: JSON.stringify({ ownerId: person.id, ownerType: "student", setupId, documentType: "diploma" }),
  });
  assert.equal((await save(legacyPath, "https://example.invalid")).status, 403);
  assert.equal((await save(legacyPath)).status, 403);
  assert.equal(downloads, 0);
  await db.update(externalContactsTable).set({ studentId: person.id })
    .where(eq(externalContactsTable.externalId, "zernio-sandbox:" + setupId));
  const saved = await save(legacyPath);
  assert.equal(saved.status, 201);
  assert.equal((await saved.json()).alreadySaved, false);
  assert.equal((await save(regularPath)).status, 409);
  assert.equal(downloads, 1);
  const documents = await db.select().from(documentsTable).where(eq(documentsTable.studentId, person.id));
  assert.equal(documents.length, 1);
  assert.equal(documents[0].status, "pending");
  assert.equal(documents[0].sourceMessageId, incoming.id);
  const outbound = rows.find(row => row.direction === "outbound")!;
  const view = presentSandboxInboxAttachments(outbound.id, outbound.metadata);
  assert.equal(view.attachments[0].type, "audio");
  assert.doesNotMatch(JSON.stringify(view), /objects|encryptedMedia|localKey/);
  const url = root + view.attachments[0].url;
  const played = await localFetch(url, { headers: { range: "bytes=0-3" } });
  assert.equal(played.status, 206);
  assert.equal(played.headers.get("content-type"), "audio/ogg");
  assert.equal(played.headers.get("content-range"), "bytes 0-3/" + audio.length);
  assert.match(played.headers.get("cache-control") || "", /no-store/);
  assert.equal(await played.text(), "OggS");
  assert.deepEqual(Buffer.from(await (await localFetch(url)).arrayBuffer()), audio);
  assert.equal((await localFetch(url, { headers: { range: "bytes=999-" } })).status, 416);
  thread.id = "test-other";
  assert.equal((await post("/sync")).status,409);
  assert.equal((await post("",body)).status,409);
  thread.id = "test-chat";
  assert.equal(sent,1);
  role = "staff";
  assert.equal((await localFetch(url)).status, 404);
  role = admin.role;
  await db.update(conversationsTable).set({ isArchived: true }).where(eq(conversationsTable.id, id));
  assert.equal((await post("", body)).status, 409);
  assert.equal(sent, 1);
  await db.update(conversationsTable).set({ isArchived: false }).where(eq(conversationsTable.id, id));
  revokeBeforeSync = true;
  assert.equal((await post("/sync")).status, 403);
  assert.equal((await post("", body)).status, 403);
  assert.equal((await localFetch(url)).status, 404);
  assert.equal(sent, 1);
});
