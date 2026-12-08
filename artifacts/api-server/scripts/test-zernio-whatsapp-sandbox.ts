import assert from "node:assert/strict";
import { test } from "node:test";
import { activateZernioSandbox, readZernioSandbox, zernioSandboxAllowed } from "../src/lib/inbox/zernioWhatsAppSandbox";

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
const key = "zrk_synthetic_fixture_only";
const phone = "+12025550152";
const differentPhone = "+12025550154";
const expiry = () => new Date(Date.now() + 60_000).toISOString();
const number = {
  phoneNumber: "+12025550153", accountId: "shared-123",
  template: { name: "sandbox_start", language: "en" }, isSandbox: true,
};

test("the real test path is bound to staging with all general sends disabled", () => {
  assert.equal(zernioSandboxAllowed(staging), true);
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
