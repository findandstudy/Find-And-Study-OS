import assert from "node:assert/strict";
import { once } from "node:events";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { ADMIN_MFA_CHALLENGE_COOKIE, ADMIN_MFA_ORIGIN } from "../src/lib/adminMfaPolicy";
import { generateToken } from "../src/lib/apiToken";

// Run only on the staging runner's disposable, network-isolated PostgreSQL.
for (const [k, v] of Object.entries({
  STAGING_AUDIT_DISPOSABLE: "1", NODE_ENV: "test", ALLOW_LIVE_INTEGRATIONS: "false",
  EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false",
  DATABASE_URL: "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local",
})) assert.equal(process.env[k], v);
const { db, pool, usersTable, branchesTable, apiTokensTable, adminMfaCredentialsTable,
  adminMfaChallengesTable, sessionsTable, auditLogsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("select current_database() db, current_user u, inet_server_port() p")).rows[0],
  { db: "fasos_apply_local", u: "fas_migrator", p: 5433 });
const { authMiddleware, anonymousStudentPage } = await import("../src/middlewares/authMiddleware");
const { csrfProtection } = await import("../src/middlewares/csrf");
const { getSession } = await import("../src/lib/replitAuth");
const { fixtureSession } = await import("./privileged-write-fixture");
const { lockWriteActor, WriteAuthorityChanged } = await import("../src/lib/writeAuthority");
const app = express();
app.use(express.json(), cookieParser(), authMiddleware, csrfProtection);
for (const router of [await import("../src/routes/auth"), await import("../src/routes/apiTokens"),
  await import("../src/routes/users")]) app.use("/api", router.default);

function otp(key: string, step: number) {
  const bits = [...key].map(c => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map(bit => Number.parseInt(bit, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", bytes).update(counter).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("a limited student can load a page and its assets without opening protected routes", () => {
  for (const path of ["/", "/en/login", "/student", "/admin", "/assets/App.js", "/api/settings/branding/logo"]) {
    assert.equal(anonymousStudentPage("GET", path), true);
    assert.equal(anonymousStudentPage("HEAD", path), true);
    assert.equal(anonymousStudentPage("POST", path), false);
  }
  for (const path of ["/api", "/api/students/me", "/API/students", "/api/auth/me", "/api/users", "/api/documents",
    "/api/settings/branding/private", "/admin/agent-team-preview/", "//api/users"]) {
    assert.equal(anonymousStudentPage("GET", path), false);
  }
});

test("administrator two-step login on isolated staging fixtures", { timeout: 45_000 }, async t => {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port + "/api";
  const before = process.env;
  t.after(async () => {
    process.env = before;
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await pool.end();
  });
  const password = randomBytes(32).toString("hex") + "Te1!";
  const passwordHash = await bcrypt.hash(password, 5);
  const [main, away] = await db.insert(branchesTable).values([{ name: "MFA " + randomUUID() }, { name: "MFA " + randomUUID() }]).returning();
  const accounts = await db.insert(usersTable).values(["admin", "super_admin", "staff"].map(role => ({
    role, email: randomUUID() + "@example.invalid", replitId: randomUUID(), passwordHash,
    branchId: main.id, isActive: true, emailVerified: true,
  }))).returning();
  const old = await fixtureSession(accounts[1]);
  const token = generateToken();
  await db.insert(apiTokensTable).values({ userId: accounts[1].id, createdBy: accounts[1].id,
    name: "test-only", tokenHash: token.hash, tokenPrefix: token.prefix, scopes: ["students:read"] });

  // Only the policy sees this synthetic configuration. The pool was initialized
  // and verified above and remains pinned to the disposable loopback instance.
  process.env = { ...before, NODE_ENV: "production", APP_BASE_URL: ADMIN_MFA_ORIGIN, BASE_URL: ADMIN_MFA_ORIGIN,
    RELEASE_ID: "staging-20261214T000000Z-0123456789ab-guard", ADMIN_MFA_STAGING_PILOT: "false",
    ENCRYPTION_KEY: randomBytes(32).toString("hex"), DATABASE_URL: "postgresql://fas_app@db:5432/fasos_staging" };
  const jar = () => new Map([["csrf_token", randomBytes(32).toString("hex")]]);
  type Jar = ReturnType<typeof jar>;
  async function request(j: Jar, path: string, body?: object, extra: Record<string, string> = {}) {
    const res = await fetch(url + path, { method: body ? "POST" : "GET", redirect: "error",
      headers: { origin: ADMIN_MFA_ORIGIN, "content-type": "application/json", "x-csrf-token": j.get("csrf_token")!,
        cookie: [...j].map(([k, v]) => k + "=" + v).join("; "), ...extra }, body: body ? JSON.stringify(body) : undefined });
    for (const cookie of res.headers.getSetCookie()) {
      const [key, value] = cookie.split(";")[0].split("=");
      if (key === ADMIN_MFA_CHALLENGE_COOKIE && value) {
        assert.ok(cookie.includes("HttpOnly") && cookie.includes("Secure") && cookie.includes("SameSite=Strict"));
      }
      if (value) j.set(key, value); else j.delete(key);
    }
    const data = res.status === 204 ? {} : await res.json() as any;
    return { status: res.status, data, cache: res.headers.get("cache-control") };
  }
  const login = (j: Jar, email: string, headers?: Record<string, string>) =>
    request(j, "/auth/login", { email, password }, headers);
  const verify = (j: Jar, code: string, method = "totp") => request(j, "/auth/mfa/verify", { method, code });
  await t.test("existing password sessions and personal keys no longer authenticate, staff login unchanged", async () => {
    assert.ok(await getSession(old.cookies.sid) === null);
    const oldJar = jar(); oldJar.set("sid", old.cookies.sid);
    assert.equal((await request(oldJar, "/auth/me")).status, 401);
    assert.equal((await request(jar(), "/auth/me", undefined, { authorization: "Bearer " + token.plain })).status, 401);
    const staff = jar();
    assert.equal((await login(staff, accounts[2].email!)).data.user?.role, "staff");
    assert.ok(staff.has("sid") && !staff.has(ADMIN_MFA_CHALLENGE_COOKIE));
    assert.equal((await request(staff, "/auth/me")).status, 200);
  });
  await t.test("origin, missing prerequisites and changed branch fail closed before verification", async () => {
    const user = accounts[0];
    const j = jar();
    assert.equal((await login(j, user.email!, { origin: "https://example.invalid" })).status, 403);
    process.env.RELEASE_ID += "-unexpected";
    assert.equal((await login(j, user.email!)).status, 403);
    process.env.RELEASE_ID = process.env.RELEASE_ID.replace("-unexpected", "");
    const prompt = (await login(j, user.email!)).data.mfa;
    assert.ok(prompt?.step === "setup");
    await db.update(usersTable).set({ branchId: away.id }).where(eq(usersTable.id, user.id));
    assert.equal((await verify(j, otp(prompt.setupKey, Math.floor(Date.now() / 30000)))).status, 401);
    assert.ok(!j.has("sid"));
    await db.update(usersTable).set({ branchId: main.id }).where(eq(usersTable.id, user.id));
  });
  for (const user of accounts.slice(0, 2)) {
    await t.test(user.role + " enrollment, recovery, rate limit and revocation", async () => {
      const start = async () => {
        const j = jar();
        const res = await login(j, user.email!);
        assert.equal(res.status, 200);
        assert.match(res.cache ?? "", /no-store/);
        assert.ok(!j.has("sid") && j.has(ADMIN_MFA_CHALLENGE_COOKIE) && !res.data.user);
        assert.equal((await request(j, "/auth/me")).status, 401);
        return { j, prompt: res.data.mfa };
      };
      const stale = await start();
      const current = await start();
      assert.equal(current.prompt.step, "setup");
      const key = current.prompt.setupKey;
      assert.ok(new URL(current.prompt.uri).searchParams.get("secret") === key);
      const step = Math.floor(Date.now() / 30000);
      assert.equal((await verify(stale.j, otp(stale.prompt.setupKey, step))).status, 401);
      const code = otp(key, step);
      const result = await verify(current.j, code);
      assert.equal(result.status, 200);
      assert.equal(result.data.user?.id, user.id);
      assert.match(result.cache ?? "", /no-store/);
      assert.equal(new Set(result.data.recoveryCodes).size, 10);
      assert.ok(current.j.has("sid") && !current.j.has(ADMIN_MFA_CHALLENGE_COOKIE));
      const me = await request(current.j, "/auth/me");
      assert.equal(me.status, 200);
      assert.ok(!me.data.adminMfaVersion && !me.data.recoveryCodes);
      assert.equal((await request(current.j, "/api-tokens", { name: "x", scopes: ["students:read"] })).status, 403);
      if (user.role === "super_admin") {
        assert.equal((await request(current.j, "/users/" + accounts[0].id + "/impersonate", {})).status, 403);
      }
      const next = await start();
      assert.deepEqual(Object.keys(next.prompt), ["step"]);
      assert.equal(next.prompt.step, "verify");
      assert.equal((await verify(next.j, code)).status, 401);
      const fresh = otp(key, step + 1);
      const pair = await Promise.all([verify(new Map(next.j), fresh), verify(new Map(next.j), fresh)]);
      assert.deepEqual(pair.map(r => r.status).sort(), [200, 401]);
      const recovery = await start();
      const saved = result.data.recoveryCodes[0];
      assert.equal((await verify(recovery.j, saved, "recovery")).status, 200);
      const blocked = await start();
      for (let i = 0; i < 5; i++) assert.equal((await verify(blocked.j, saved, "recovery")).status, 401);
      assert.equal((await verify(blocked.j, result.data.recoveryCodes[1], "recovery")).status, 429);
      assert.ok(!blocked.j.has("sid"));
      const [factor] = await db.select().from(adminMfaCredentialsTable).where(eq(adminMfaCredentialsTable.userId, user.id));
      assert.ok(factor.secretEncrypted.startsWith("enc::v1::") && !factor.secretEncrypted.includes(key));
      assert.equal(factor.recoveryHashes.length, 9);
      assert.ok(!factor.recoveryHashes.includes(saved));
      const audit = (await db.select().from(auditLogsTable).where(eq(auditLogsTable.userId, user.id)))
        .filter(entry => entry.action.startsWith("auth.mfa."));
      for (const name of ["enrolled", "recovery_used", "challenge.success"]) {
        assert.equal(audit.filter(entry => entry.action === "auth.mfa." + name).length, 1);
      }
      assert.ok(audit.some(entry => entry.action === "auth.mfa.challenge.failure"));
      assert.ok(audit.every(entry => entry.resourceId === user.id && entry.changes == null));
      assert.ok(!JSON.stringify(audit).includes(key) && !JSON.stringify(audit).includes(saved));
      const sid = recovery.j.get("sid")!;
      const locked = () => db.transaction(tx => lockWriteActor(tx, { user, cookies: { sid }, headers: {} } as any, []));
      await locked();
      await db.update(adminMfaCredentialsTable).set({ version: randomUUID() }).where(eq(adminMfaCredentialsTable.userId, user.id));
      await assert.rejects(locked, WriteAuthorityChanged);
      assert.ok(await getSession(sid) === null);
      assert.equal((await request(recovery.j, "/auth/me")).status, 401);
      assert.equal((await db.select({ id: sessionsTable.userId }).from(sessionsTable).where(eq(sessionsTable.sid, sid))).length, 0);
      await db.delete(adminMfaChallengesTable).where(eq(adminMfaChallengesTable.userId, user.id));
    });
  }
});
