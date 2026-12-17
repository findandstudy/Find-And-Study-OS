/** Actual router middleware/handlers, in-memory DB, mocked providers; no HTTP/DB/provider sockets. */
import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import { syncBuiltinESMExports } from "node:module";
import dns from "node:dns/promises";
import net from "node:net";
import nodemailer from "nodemailer";
import type { NextFunction, Request, Response } from "express";

const previous = {
  NODE_ENV: process.env.NODE_ENV, ALLOW_LIVE_INTEGRATIONS: process.env.ALLOW_LIVE_INTEGRATIONS,
  SMTP_CONNECTION_TEST_ENABLED: process.env.SMTP_CONNECTION_TEST_ENABLED,
  DATABASE_URL: process.env.DATABASE_URL, ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
};
process.env.NODE_ENV = "test";
process.env.ALLOW_LIVE_INTEGRATIONS = "false";
process.env.DATABASE_URL = "postgres://fixture:fixture@127.0.0.1:1/fasos_apply_local";
process.env.ENCRYPTION_KEY = "synthetic-integration-connection-fixture";

let providerCalls = 0, dnsCalls = 0, smtpCreates = 0, smtpVerifies = 0, configReads = 0, dbReads = 0;
let denyProvider = false;
let allowProviderDouble = false, integrationExists = true;
const config = {
  apiKey: "synthetic-only-token", model: "fixture-model", host: "smtp.fixture.test", port: "587",
  username: "sender@example.test", password: "synthetic-only-password", phoneNumberId: "fixture-phone",
  accessToken: "synthetic-only-token", pageId: "fixture-page", pageAccessToken: "synthetic-only-token",
  igBusinessAccountId: "fixture-ig", webhookSecret: "synthetic-only-webhook", formId: "fixture-form", secret: "fixture-webform-secret",
};

mock.method(net.Socket.prototype, "connect", () => { throw new Error("REAL_NETWORK_FORBIDDEN"); });
mock.method(dns, "lookup", async () => {
  dnsCalls++;
  assert.equal(allowProviderDouble, true, "disabled verification must not resolve a provider");
  return [{ address: "93.184.216.34", family: 4 }];
});
syncBuiltinESMExports();
mock.method(nodemailer, "createTransport", () => {
  smtpCreates++;
  assert.equal(allowProviderDouble, true, "disabled verification must not create SMTP transports");
  return { async verify() { smtpVerifies++; return true; }, close() {} };
});
mock.method(globalThis, "fetch", async () => {
  providerCalls++;
  assert.equal(allowProviderDouble, true, "disabled verification must not call providers");
  if (denyProvider) return new Response(JSON.stringify({ error: { message: "private-provider-detail" } }),
    { status: 429, headers: { "Content-Type": "application/json" } });
  return new Response(JSON.stringify({
    id: "msg_fixture", type: "message", role: "assistant", model: "fixture-model",
    content: [{ type: "text", text: "Fixture" }], stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }), { headers: { "Content-Type": "application/json" } });
});

const { db, pool } = await import("@workspace/db");
mock.method(pool, "connect", () => { throw new Error("REAL_DATABASE_FORBIDDEN"); });
mock.method(pool, "query", () => { throw new Error("REAL_DATABASE_FORBIDDEN"); });
mock.method(db, "select", () => ({ from: () => ({ where: async () => {
  dbReads++;
  return integrationExists ? [{ id: 1, isEnabled: false, get config() { configReads++; return config; } }] : [];
} }) }));
for (const method of ["insert", "update", "delete", "execute", "transaction"] as const) {
  mock.method(db, method, () => { throw new Error("DATABASE_MUTATION_FORBIDDEN"); });
}
const { default: router } = await import("../src/routes/integrations");
type Handler = (req: Request, res: Response, next: NextFunction) => unknown;
const stack = (router as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: Handler }> } }> }).stack;
async function invoke(key: string, path = "/integrations/:key/test", user: unknown = { id: 7, role: "super_admin", isActive: true }) {
  const route = stack.find(layer => layer.route?.path === path)?.route;
  assert.ok(route);
  let body: any, status = 200;
  const req = { params: { key }, user } as unknown as Request;
  const res = {
    setHeader() {},
    status(code: number) { status = code; return this; },
    json(value: unknown) { body = value; return this; },
  } as unknown as Response;
  for (const layer of route.stack) {
    let advanced = false;
    await layer.handle(req, res, ((error?: unknown) => { if (error) throw error; advanced = true; }) as NextFunction);
    if (body !== undefined) break;
    assert.equal(advanced, true, "middleware must terminate or advance");
  }
  return { status, body };
}

beforeEach(() => {
  providerCalls = dnsCalls = smtpCreates = smtpVerifies = configReads = dbReads = 0;
  allowProviderDouble = false; integrationExists = true;
  process.env.NODE_ENV = "production";
  process.env.ALLOW_LIVE_INTEGRATIONS = "false";
  delete process.env.SMTP_CONNECTION_TEST_ENABLED;
});
after(async () => {
  await pool.end();
  mock.restoreAll(); syncBuiltinESMExports();
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

for (const flag of ["false", "FALSE", "", "unknown", "TRUE", " true "]) {
  test(`explicit ${JSON.stringify(flag)} blocks write-capable integration checks before secrets, DNS or provider creation`, async () => {
    process.env.ALLOW_LIVE_INTEGRATIONS = flag;
    for (const key of ["smtp", "whatsapp", "facebook_messenger", "instagram", "zernio", "web_form"]) {
      const result = await invoke(key);
      assert.equal(result.status, 200, key);
      assert.equal(result.body.success, false, key);
      assert.equal(result.body.verified, false, key);
      assert.equal(result.body.simulated, true, key);
      assert.equal(result.body.status, "simulated", key);
    }
    assert.deepEqual({ configReads, providerCalls, dnsCalls, smtpCreates, smtpVerifies },
      { configReads: 0, providerCalls: 0, dnsCalls: 0, smtpCreates: 0, smtpVerifies: 0 });
  });
}

test("auth and role rejection still precede any integration lookup", async () => {
  for (const [user, expected] of [[undefined, 401], [{ id: 8, role: "student", isActive: true }, 403], [{ id: 7, role: "super_admin", isActive: false }, 403]] as const) {
    const result = await invoke("smtp", "/integrations/:key/test", user === undefined ? null : user);
    assert.equal(result.status, expected);
  }
  assert.equal(dbReads, 0); assert.equal(providerCalls, 0); assert.equal(smtpCreates, 0);
});

test("missing and unsupported integrations retain their non-success responses", async () => {
  integrationExists = false;
  assert.equal((await invoke("smtp")).status, 404);
  integrationExists = true;
  const unsupported = await invoke("not_a_provider");
  assert.equal(unsupported.body.status, "not_supported");
  assert.equal(unsupported.body.success, false);
  assert.equal(providerCalls + dnsCalls + smtpCreates, 0);
});

test("mixed-case toggle cannot bypass the explicit deployment disable", async () => {
  for (const key of ["whatsapp", "WhatsApp", "INSTAGRAM", "Zernio"]) {
    const result = await invoke(key, "/integrations/:key/toggle");
    assert.equal(result.status, 403, key);
    assert.equal(result.body.error, "live_integrations_disabled");
  }
  assert.equal(configReads, 0); assert.equal(providerCalls + dnsCalls + smtpCreates, 0);
});

test("read-only Anthropic model lookup remains available under the documented existing policy", async () => {
  process.env.ALLOW_LIVE_INTEGRATIONS = "false";
  allowProviderDouble = true;
  assert.equal((await invoke("claude:fixture")).body.success, true);
  assert.equal(providerCalls, 1); assert.equal(dnsCalls, 0);
  assert.equal(smtpCreates, 0); assert.equal(smtpVerifies, 0);
});

test("SMTP-only diagnostic flag permits verify while other live checks stay disabled", async () => {
  process.env.SMTP_CONNECTION_TEST_ENABLED = "true";
  allowProviderDouble = true;
  assert.equal((await invoke("smtp")).body.success, true);
  assert.equal(smtpCreates, 1); assert.equal(smtpVerifies, 1); assert.equal(dnsCalls, 1);
  assert.equal(providerCalls, 0);
  for (const key of ["whatsapp", "instagram", "facebook_messenger", "zernio"])
    assert.equal((await invoke(key)).body.simulated, true);
  assert.equal(providerCalls, 0);
});

test("provider errors cannot report success or disclose upstream payloads", async () => {
  allowProviderDouble = true;
  denyProvider = true;
  try {
    const result = await invoke("claude:fixture");
    assert.equal(result.body.success, false);
    assert.ok(!JSON.stringify(result.body).includes("private-provider-detail"));
    assert.equal(providerCalls, 1);
  } finally { denyProvider = false; }
});

test("HeyGen validates only public avatar read access on an explicit admin test", async () => {
  const requests: Array<{url:string; init?:RequestInit}> = [];
  const stub = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({url:String(url),init});
    return Response.json({data:[{id:"fixture-avatar"}],has_more:true});
  });
  try {
    const denied = await invoke("heygen", "/integrations/:key/test", null);
    assert.equal(denied.status,401);
    assert.equal(requests.length,0);
    const {body} = await invoke("heygen");
    assert.equal(body.status,"verified");
    assert.equal(body.verified,true);
    assert.equal(body.success,true);
    assert.equal(body.simulated,false);
    assert.equal(requests.length,1);
    const {url,init} = requests[0];
    assert.equal(url,"https://api.heygen.com/v3/avatars?ownership=public&limit=1");
    assert.equal(init?.method,"GET");
    assert.equal(init?.redirect,"error");
    assert.ok(init?.signal);
    assert.equal(init?.body,undefined);
    assert.ok(new Headers(init?.headers).get("X-Api-Key") === config.apiKey);
    assert.ok(!JSON.stringify(body).includes("fixture-avatar"));
    assert.ok(!JSON.stringify(body).includes(config.apiKey));
  } finally { stub.mock.restore(); }
});

for (const [status,expected] of [
  [401,/invalid or expired/i], [403,/Avatars Read/], [429,/rate limit/i],
  [503,/unavailable/i], [200,/unexpected/i], [0,/network/i],
] as const) {
  test("HeyGen rejects " + (status || "network failure") + " without exposing provider details",async()=>{
    let count=0;
    const stub=mock.method(globalThis,"fetch",async()=>{
      count++;
      if (!status) throw new Error("private-provider-detail");
      return Response.json({error:{message:"private-provider-detail"}},{status});
    });
    try {
      const {body}=await invoke("heygen");
      assert.equal(count,1);
      assert.equal(body.status,"failed");
      assert.equal(body.success,false);
      assert.equal(body.verified,false);
      assert.match(body.message,expected);
      if (status===403) assert.doesNotMatch(body.message,/invalid|expired/i);
      assert.ok(!JSON.stringify(body).includes("private-provider-detail"));
      assert.ok(!JSON.stringify(body).includes(config.apiKey));
    } finally { stub.mock.restore(); }
  });
}

test("HeyGen missing key makes no provider request",async()=>{
  const original=config.apiKey;
  try {
    config.apiKey="";
    const {body}=await invoke("heygen");
    assert.equal(body.status,"failed");
    assert.match(body.message,/not configured/i);
    assert.equal(providerCalls,0);
  } finally {config.apiKey=original;}
});

test("HeyGen rejects oversized or non-JSON replies and accepts an empty list", async () => {
  const responses = [
    Response.json({data:[],has_more:false,padding:"x".repeat(65536)}),
    new Response("<html>Unavailable</html>",{headers:{"Content-Type":"text/html"}}),
    new Response("{",{headers:{"Content-Type":"application/json"}}),
    Response.json({data:[],has_more:false}),
  ];
  const stub = mock.method(globalThis,"fetch",async()=>responses.shift()!);
  try {
    for (const verified of [false,false,false,true])
      assert.equal((await invoke("heygen")).body.verified,verified);
    assert.equal(responses.length,0);
  } finally { stub.mock.restore(); }
});

test("Meta Ads requires administrator access and honors disabled outbound checks", async () => {
  assert.equal((await invoke("meta_ads", "/integrations/:key/test", null)).status, 401);
  assert.equal((await invoke("meta_ads", "/integrations/:key/test", {id: 9, role:"student", isActive:true})).status, 403);
  assert.equal(dbReads, 0);
  assert.equal((await invoke("META_ADS")).body.status, "simulated");
  assert.equal(configReads + providerCalls, 0);
});

const fixtureId = "90071992547409931234";
const account = {id: "act_" + fixtureId, account_id: fixtureId};
const graphError = (code: number) => ({error: {code, message:"fixture-private-detail"}});
const cases: [string, number, unknown, RegExp][] = [
  ["exact account", 200, account, /read access verified/i],
  ["wrong token", 400, graphError(190), /token/i],
  ["permission denied", 400, graphError(10), /permission/i],
  ["account access denied", 403, graphError(200), /permission/i],
  ["inaccessible or invalid account", 400, graphError(100), /account ID or access/i],
  ["rate limit", 429, null, /rate limit/i],
  ["Graph throttle", 400, graphError(80004), /rate limit/i],
  ["network failure", 0, null, /network/i],
  ["malformed JSON", 200, "{", /unexpected/i],
  ["unrelated response", 200, {success:true}, /unexpected/i],
  ["wrong account", 200, {...account,id:"act_42"}, /mismatch/i],
  ["wrong numeric ID", 200, {...account,account_id:"42"}, /mismatch/i],
  ["error in 200", 200, {...account,...graphError(10)}, /permission/i],
  ["oversized", 200, {...account,padding:"x".repeat(65536)}, /unexpected/i],
  ["upstream unavailable", 503, null, /unavailable/i],
];
for (const [name, status, payload, expected] of cases) {
  test("Meta Ads read-only test: " + name, async () => {
    const calls: Array<{url:string; init?:RequestInit}> = [];
    const stub = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({url:String(url),init});
      if (!status) throw new Error("fixture-private-detail");
      if (typeof payload === "string") return new Response(payload,{headers:{"Content-Type":"application/json"}});
      return Response.json(payload,{status});
    });
    try {
      process.env.ALLOW_LIVE_INTEGRATIONS = "true"; // Mock transport only, sockets forbidden.
      for (const adAccountId of [fixtureId, account.id]) {
        Object.assign(config,{adAccountId});
        const {body}=await invoke("meta_ads");
        const ok=payload===account;
        assert.equal(body.status,ok?"verified":"failed");
        assert.equal(body.success,ok);
        assert.equal(body.verified,ok);
        assert.equal(body.simulated,false);
        assert.match(body.message,expected);
        assert.doesNotMatch(JSON.stringify(body),/fixture-private-detail|synthetic-only|90071992547409931234/i);
      }
      assert.equal(calls.length,2);
      for (const {url,init} of calls) {
        assert.equal(url,"https://graph.facebook.com/v27.0/"+account.id+"?fields=id,account_id");
        assert.equal(init?.method,"GET");
        assert.equal(init?.redirect,"error");
        assert.ok(init?.signal);
        assert.equal(init?.body,undefined);
        assert.ok(new Headers(init?.headers).get("Authorization")==="Bearer "+config.accessToken);
      }
    } finally {
      Reflect.deleteProperty(config,"adAccountId");
      stub.mock.restore();
      process.env.ALLOW_LIVE_INTEGRATIONS="false";
    }
  });
}

test("Meta Ads rejects missing token and invalid local IDs before fetch",async()=>{
  const original=config.accessToken;
  try {
    process.env.ALLOW_LIVE_INTEGRATIONS="true";
    for (const adAccountId of ["","act_","act_1/ads","1?fields=name","act_act_1","0","-1",42]) {
      Object.assign(config,{adAccountId});
      assert.equal((await invoke("meta_ads")).body.status,"failed");
    }
    config.accessToken="";
    Object.assign(config,{adAccountId:fixtureId});
    assert.match((await invoke("meta_ads")).body.message,/token/i);
    assert.equal(providerCalls,0);
  } finally {
    Reflect.deleteProperty(config,"adAccountId");
    config.accessToken=original;
    process.env.ALLOW_LIVE_INTEGRATIONS="false";
  }
});

test("Meta Ads times out without retrying or exposing the transport error",async (t)=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let calls=0;
  const stub=mock.method(globalThis,"fetch",async (_url: string | URL | Request,init?:RequestInit)=>{
    calls++;
    t.mock.timers.tick(10001);
    if (init?.signal?.aborted) throw new Error("private transport failure");
    return Response.json(account);
  });
  try {
    Object.assign(config,{adAccountId:fixtureId});
    process.env.ALLOW_LIVE_INTEGRATIONS="true";
    const {body}=await invoke("meta_ads");
    assert.equal(body.status,"failed");
    assert.equal(calls,1);
    assert.match(body.message,/timed out/i);
    assert.doesNotMatch(body.message,/private transport/);
  } finally {
    Reflect.deleteProperty(config,"adAccountId");
    stub.mock.restore();
    process.env.ALLOW_LIVE_INTEGRATIONS="false";
  }
});
