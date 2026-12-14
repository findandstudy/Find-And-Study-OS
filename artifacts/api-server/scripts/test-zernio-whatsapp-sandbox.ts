import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activateZernioSandbox, readZernioSandbox, readZernioSandboxAttachment, readZernioSandboxChat, sendZernioSandboxChat, validateSandboxUpload, zernioSandboxAllowed,
} from "../src/lib/inbox/zernioWhatsAppSandbox";

const staging = {
  NODE_ENV: "production",
  APP_BASE_URL: "https://staging.findandstudy.com",
  BASE_URL: "https://staging.findandstudy.com",
  RELEASE_ID: "staging-20261208T123456Z-0123456789ab",
  DATABASE_URL: "postgresql://fas_app:fixture@db:5432/fasos_staging",
  ALLOW_LIVE_INTEGRATIONS: "false",
  EMAIL_DELIVERY_DISABLED: "true",
  BACKGROUND_JOBS_ENABLED: "false",
  AI_EXTERNAL_AUTO_REPLY_KILL_SWITCH: "true",
};
// The database pool is not used here. Model an eligible staging runtime
// only for the lifetime of each isolated transport test with mocked fetch.
test.beforeEach(t => {
  const original = process.env;
  process.env = { ...original, ...staging };
  t.after(() => { process.env = original; });
});

const key = "zrk_synthetic_fixture_only";
const phone = "+12025550152";
const differentPhone = "+12025550154";
const expiry = () => new Date(Date.now() + 60_000).toISOString();
const number = {
  phoneNumber: "+12025550153", accountId: "shared-123",
  template: { name: "sandbox_start", language: "en" }, isSandbox: true,
};

test("transport denies requests before fetch outside the isolated setup and checks again before sending", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url:string, init:RequestInit) => {
    calls++;
    assert.equal(init.method, "GET");
    return Response.json(url.endsWith("/phone-numbers") ? { sandbox:number } : { sessions:[] });
  });
  process.env.BACKGROUND_JOBS_ENABLED = "true";
  await assert.rejects(readZernioSandbox(key, phone), { code:"sandbox_unavailable" });
  assert.equal(calls, 0);
  process.env.BACKGROUND_JOBS_ENABLED = "false";
  await assert.rejects(activateZernioSandbox(key, phone, async () => {
    delete process.env.AI_EXTERNAL_AUTO_REPLY_KILL_SWITCH;
    return true;
  }), { code:"sandbox_unavailable" });
  assert.equal(calls,2);
});

test("the real test path is bound to staging with all general sends disabled", () => {
  assert.equal(zernioSandboxAllowed(staging), true);
  assert.equal(zernioSandboxAllowed({ ...staging, RELEASE_ID: staging.RELEASE_ID + "-seo-priorities" }), true);
  assert.equal(zernioSandboxAllowed({ ...staging, RELEASE_ID: "production-" + staging.RELEASE_ID }), false);
  assert.equal(zernioSandboxAllowed({ ...staging, RELEASE_ID: staging.RELEASE_ID + "/other" }), false);
  for (const name of Object.keys(staging)) {
    assert.equal(zernioSandboxAllowed({ ...staging, [name]: undefined }), false, name);
  }
  assert.equal(zernioSandboxAllowed({ ...staging, DATABASE_URL: "postgres://fas_app@db:5432/fasos_apply" }), false);
  assert.equal(zernioSandboxAllowed({ ...staging, DATABASE_URL: staging.DATABASE_URL + "?service=other" }), false);
  assert.equal(zernioSandboxAllowed({ ...staging, APP_BASE_URL: "https://apply.findandstudy.com" }), false);
});

test("activation submits only the saved test phone and confirms only a matching provider result", async t => {
  const expiresAt = expiry();
  let reserved = false;
  let sends = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    assert.deepEqual((init.headers as Record<string, string>).Authorization, "Bearer " + key);
    assert.ok(init.signal);
    if (url === "https://zernio.com/api/v1/phone-numbers" && init.method === "GET") {
      return Response.json({ sandbox: number });
    }
    assert.equal(url, "https://zernio.com/api/v1/whatsapp/sandbox/sessions");
    if (init.method === "GET") return Response.json({ sessions: [] });
    assert.equal(init.method, "POST");
    assert.equal(reserved, true);
    sends++;
    assert.deepEqual(JSON.parse(String(init.body)), { phone });
    return Response.json({ session: { phoneE164: phone.slice(1), status: "pending", expiresAt } });
  });
  const result = await activateZernioSandbox(key, phone, async () => { reserved = true; return true; });
  assert.deepEqual(result, { status: "pending", expiresAt });
  assert.equal(sends, 1);
});

test("existing sessions never resend and another phone does not expose its value", async t => {
  let current = phone;
  let sessionStatus = "pending";
  const expiresAt = expiry();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "GET");
    return Response.json(url.endsWith("/phone-numbers") ? { sandbox: number }
      : { sessions: [{ phoneE164: current.slice(1), status: sessionStatus, expiresAt }] });
  });
  const reserve = async () => assert.fail("An existing session must not send a second message");
  assert.deepEqual(await activateZernioSandbox(key, phone, reserve), { status: "pending", expiresAt });
  sessionStatus = "active";
  assert.deepEqual(await readZernioSandbox(key, phone), { status: "active", expiresAt });
  current = differentPhone;
  assert.deepEqual(await activateZernioSandbox(key, phone, reserve), { status: "other_phone" });
});

test("a regular WhatsApp sender, the shared sender itself and an exhausted reservation all refuse activation", async t => {
  let advertisedNumber = { ...number, isSandbox: false };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "GET");
    return Response.json(url.endsWith("/phone-numbers") ? { sandbox: advertisedNumber } : { sessions: [] });
  });
  const reserve = async () => false;
  await assert.rejects(activateZernioSandbox(key, phone, reserve), { code: "sandbox_unavailable" });
  advertisedNumber = number;
  await assert.rejects(activateZernioSandbox(key, number.phoneNumber, reserve), { code: "sandbox_phone_invalid" });
  await assert.rejects(activateZernioSandbox(key, phone, reserve), { code: "sandbox_rate_limited" });
});

test("an ambiguous activation response is never reported as verified or retried automatically", async t => {
  let sends = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (init.method === "POST") {
      sends++;
      return Response.json({ session: { phoneE164: differentPhone.slice(1), status: "active", expiresAt: expiry() } });
    }
    return Response.json(url.endsWith("/phone-numbers") ? { sandbox: number } : { sessions: [] });
  });
  await assert.rejects(activateZernioSandbox(key, phone, async () => true), { code: "sandbox_activation_unknown" });
  assert.equal(sends, 1);
});

const thread = {
  id: "sandbox-chat", platform: "whatsapp", accountId: number.accountId, participantId: phone.slice(1),
};
const visibleReply = {
  id: "verified-reply", conversationId: thread.id, accountId: thread.accountId, platform: thread.platform,
  message: "Sandbox hello", direction: "incoming", createdAt: new Date(Date.now() - 5000).toISOString(),
};

test("partial conversation pages, duplicate message IDs and changed thread bindings never send", async t => {
  let partial = true;
  let duplicate = false;
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (raw:string, init:RequestInit) => {
    if (init.method !== "GET") { posts++; return Response.json({}); }
    const path = new URL(raw).pathname;
    if (path.endsWith("/phone-numbers")) return Response.json({sandbox:number});
    if (path.endsWith("/sandbox/sessions")) return Response.json({sessions:[
      {phoneE164:thread.participantId,status:"active",expiresAt:expiry()},
    ]});
    if (path.endsWith("/inbox/conversations")) return Response.json({data:[thread],pagination:{hasMore:partial}});
    return Response.json({messages:duplicate ? [visibleReply,visibleReply] : [visibleReply]});
  });
  const send = () => sendZernioSandboxChat(key, phone, {action:"reply", message:"Test only", requestId:"test"},
    async () => false, { setupId:"synthetic", identity:"0".repeat(64) });
  await assert.rejects(send(), {code:"provider_unavailable"});
  partial = false;
  duplicate = true;
  await assert.rejects(send(), {code:"provider_unavailable"});
  duplicate = false;
  await assert.rejects(send(), {code:"sandbox_setup_required"});
  assert.equal(posts,0);
});

test("the inbox reads only the active phone's exact sandbox account and thread", async t => {
  let responseAccount = thread.accountId;
  const accesses: string[] = [];
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    assert.equal(init.method, "GET");
    const url = new URL(raw);
    accesses.push(url.pathname);
    if (url.pathname.endsWith("/phone-numbers")) return Response.json({ sandbox: number });
    if (url.pathname.endsWith("/sandbox/sessions")) {
      return Response.json({ sessions: [{ phoneE164: thread.participantId, status: "active", expiresAt: expiry() }] });
    }
    assert.equal(url.searchParams.get("accountId"), number.accountId);
    if (url.pathname.endsWith("/inbox/conversations")) {
      return Response.json({
        data: [{ ...thread, id: "regular-account", accountId: "non-sandbox" },
          { ...thread, id: "other-phone", participantId: differentPhone.slice(1) }, thread],
        pagination: { hasMore: false },
      });
    }
    assert.equal(url.pathname, "/api/v1/inbox/conversations/sandbox-chat/messages");
    return Response.json({ messages: [{ ...visibleReply, accountId: responseAccount }] });
  });
  const chat = await readZernioSandboxChat(key, phone);
  assert.equal(chat.senderNumber, number.phoneNumber);
  assert.equal(chat.conversation?.replyAllowed, true);
  assert.deepEqual(chat.conversation?.messages.map(message => message.text), ["Sandbox hello"]);
  assert.equal(accesses.length, 4);
  responseAccount = "non-sandbox";
  await assert.rejects(readZernioSandboxChat(key, phone), { code: "provider_unavailable" });
});

test("file-only inbound messages expose safe document metadata and fetch the exact account's PDF", async t => {
  const mediaId = "123456789";
  const pdf = Buffer.from("%PDF-1.7\n% Synthetic WhatsApp receipt\n%%EOF");
  let downloads = 0;
  let expired = false;
  const mediaUrl = "https://zernio.com/api/v1/whatsapp/media/" + mediaId + "?accountId=" + thread.accountId;
  const attachment = { type: "file", filename: "Admission sample.pdf", mimeType: "application/pdf", url: mediaUrl };
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    const url = new URL(raw);
    assert.equal(url.origin, "https://zernio.com");
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer " + key);
    if (url.pathname.endsWith("/phone-numbers")) return Response.json({ sandbox: number });
    if (url.pathname.endsWith("/sandbox/sessions")) {
      return Response.json({ sessions: [{ phoneE164: thread.participantId, status: "active", expiresAt: expiry() }] });
    }
    assert.equal(url.searchParams.get("accountId"), thread.accountId);
    if (url.pathname.endsWith("/inbox/conversations")) {
      return Response.json({ data: [thread], pagination: { hasMore: false } });
    }
    if (url.pathname.endsWith("/sandbox-chat/messages")) return Response.json({ messages: [
      { ...visibleReply, id: "file-only", message: "", createdAt: "2020-01-01T00:00:00Z", attachments: [
        attachment,
        { ...attachment, url: mediaUrl.replace(thread.accountId, "different-account") },
        { ...attachment, url: "https://example.invalid/sample.pdf" },
      ] },
      { ...visibleReply, id: "outgoing-file", direction: "outgoing", createdAt: "2020-01-01T00:00:01Z", attachments: [attachment] },
      { ...visibleReply, id: "not-retained", contentNotRetained: true, message: "", createdAt: "2020-01-01T00:00:02Z", attachments: [attachment] },
    ] });
    assert.equal(url.pathname, "/api/v1/whatsapp/media/" + mediaId);
    downloads++;
    return expired ? Response.json({ error: "Media expired" }, { status: 400 }) : new Response(pdf, {
      headers: { "Content-Type": "application/octet-stream" },
    });
  });
  const chat = await readZernioSandboxChat(key, phone);
  assert.equal(chat.conversation?.replyAllowed, false);
  const [incoming, outgoing, notRetained] = chat.conversation?.messages ?? [];
  assert.ok(incoming?.attachments && incoming.attachments.length === 1);
  const [file] = incoming.attachments;
  assert.match(file.id, /^[a-f0-9]{64}$/);
  assert.deepEqual(file, { id: file.id, name: "Admission sample.pdf", mimeType: "application/pdf", kind: "file" });
  assert.equal(outgoing?.attachments, undefined);
  assert.equal(notRetained?.attachments, undefined);
  assert.equal(downloads, 0);
  await assert.rejects(readZernioSandboxAttachment(key, phone, "0".repeat(64)), { code: "sandbox_attachment_missing" });
  assert.equal(downloads, 0);
  assert.deepEqual(await readZernioSandboxAttachment(key, phone, file.id), {
    bytes: pdf, name: "Admission sample.pdf", mimeType: "application/pdf",
  });
  assert.equal(downloads, 1);
  expired = true;
  await assert.rejects(readZernioSandboxAttachment(key, phone, file.id), { code: "sandbox_attachment_expired", httpStatus: 410 });
});

test("opening a chat sends only the locked template to the verified phone", async t => {
  let opened = false;
  let activePhone = differentPhone;
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    const url = new URL(raw);
    if (url.pathname.endsWith("/phone-numbers")) return Response.json({ sandbox: number });
    if (url.pathname.endsWith("/sandbox/sessions")) {
      return Response.json({ sessions: [{ phoneE164: activePhone.slice(1), status: "active", expiresAt: expiry() }] });
    }
    if (url.pathname.endsWith("/sandbox-chat/messages")) return Response.json({ messages: [] });
    assert.equal(url.pathname, "/api/v1/inbox/conversations");
    if (init.method === "GET") return Response.json({ data: opened ? [thread] : [], pagination: { hasMore: false } });
    posts++;
    assert.deepEqual(JSON.parse(String(init.body)), {
      accountId: number.accountId, participantId: phone.slice(1),
      templateName: "sandbox_start", templateLanguage: "en", templateParams: [],
    });
    opened = true;
    return Response.json({ success: true, data: { conversationId: thread.id, messageId: "first" } }, { status: 201 });
  });
  const start = () => sendZernioSandboxChat(key, phone, { action: "start" }, async () => true);
  await assert.rejects(start(), { code: "sandbox_session_inactive" });
  activePhone = phone;
  await start();
  await assert.rejects(start(), { code: "sandbox_chat_exists" });
  assert.equal(posts, 1);
});

test("replies require a current inbound message and pass a stable provider idempotency key", async t => {
  let posts = 0;
  let inboundAt = "2020-01-01T00:00:00Z";
  const requestId = "0192f653-2867-7497-9d3a-0d786b33779d";
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    const url = new URL(raw);
    if (url.pathname.endsWith("/phone-numbers")) return Response.json({ sandbox: number });
    if (url.pathname.endsWith("/sandbox/sessions")) {
      return Response.json({ sessions: [{ phoneE164: thread.participantId, status: "active", expiresAt: expiry() }] });
    }
    if (url.pathname.endsWith("/inbox/conversations")) {
      return Response.json({ data: [thread], pagination: { hasMore: false } });
    }
    assert.equal(url.pathname, "/api/v1/inbox/conversations/sandbox-chat/messages");
    if (init.method === "GET") return Response.json({ messages: [{ ...visibleReply, createdAt: inboundAt }] });
    posts++;
    assert.equal(new Headers(init.headers).get("Idempotency-Key"), "fas-staging-sandbox-" + requestId);
    assert.deepEqual(JSON.parse(String(init.body)), { accountId: number.accountId, message: "Test reply" });
    return Response.json({ success: true, data: { messageId: "reply", conversationId: thread.id } });
  });
  const reply = () => sendZernioSandboxChat(key, phone, { action: "reply", message: "Test reply", requestId },
    async () => assert.fail("Replies must not reserve a template send"));
  await assert.rejects(reply(), { code: "sandbox_reply_window_closed" });
  assert.equal(posts, 0);
  inboundAt = visibleReply.createdAt;
  await reply();
  assert.equal(posts, 1);
});

test("test media stays on the verified thread with binary uploads and only a current window", async t => {
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLztAAAAABJRU5ErkJggg==", "base64");
  const pdf = Buffer.from("%PDF-1.4\n" + "0".repeat(64) + "\n%%EOF");
  const voice = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("OpusHead"), Buffer.alloc(32)]);
  const upload = (bytes: Buffer, name: string, type: string) =>
    validateSandboxUpload(new File([new Uint8Array(bytes)], name, { type }));
  await assert.rejects(upload(pdf, "spoof.png", "image/png"));
  await assert.rejects(upload(Buffer.alloc(0), "empty.pdf", "application/pdf"));
  await assert.rejects(upload(Buffer.alloc(5 * 1024 * 1024 + 1), "large.pdf", "application/pdf"), { statusCode: 413 });
  const uploads = [
    await upload(image, "photo.png", "image/png"),
    await upload(pdf, "document.pdf", "application/pdf"),
    await upload(voice, "voice-note-1.ogg", "audio/ogg"),
  ];
  let inboundAt = "2020-01-01T00:00:00Z";
  const sent: FormData[] = [];
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    const url = new URL(raw);
    if (url.pathname.endsWith("/phone-numbers")) return Response.json({ sandbox: number });
    if (url.pathname.endsWith("/sandbox/sessions")) {
      return Response.json({ sessions: [{ phoneE164: thread.participantId, status: "active", expiresAt: expiry() }] });
    }
    if (url.pathname.endsWith("/inbox/conversations")) {
      return Response.json({ data: [thread], pagination: { hasMore: false } });
    }
    assert.equal(url.pathname, "/api/v1/inbox/conversations/sandbox-chat/messages");
    if (init.method === "GET") return Response.json({ messages: [{
      ...visibleReply, createdAt: inboundAt, message: null, attachments: [
        { type: "audio", payload: { id: "voice123", mime_type: "audio/ogg; codecs=opus" } },
        { type: "audio", url: "https://example.invalid/untrusted" },
      ],
    }] });
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("Idempotency-Key"), "fas-staging-sandbox-media-" + sent.length);
    assert.ok(init.body instanceof FormData);
    sent.push(init.body);
    return Response.json({ success: true, data: { messageId: "receipt", conversationId: thread.id } });
  });
  const reply = (i: number) => sendZernioSandboxChat(key, phone, {
    action: "reply", message: i === 0 ? "Photo" : "", requestId: "media-" + i, media: uploads[i],
  }, async () => assert.fail("Media must not open a window"));
  await assert.rejects(reply(0), { code: "sandbox_reply_window_closed" });
  assert.equal(sent.length, 0);
  inboundAt = visibleReply.createdAt;
  const chat = await readZernioSandboxChat(key, phone);
  const inbound = chat.conversation?.messages[0].attachments;
  assert.equal(inbound?.length, 1);
  assert.equal(inbound?.[0].kind, "audio");
  assert.equal(inbound?.[0].mimeType, "audio/ogg");
  assert.ok(!JSON.stringify(inbound).includes("voice123"));
  for (const [i, original] of [image, pdf, voice].entries()) {
    await reply(i);
    const body = sent[i];
    assert.equal(body.get("accountId"), number.accountId);
    assert.equal(body.has("attachmentUrl"), false);
    assert.equal(body.get("attachmentType"), ["image", "file", "audio"][i]);
    assert.equal(body.get("message"), i === 0 ? "Photo" : null);
    assert.equal(body.get("voiceNote"), i === 2 ? "true" : null);
    const part = body.get("attachment");
    assert.ok(part && typeof part !== "string");
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), original);
  }
});
