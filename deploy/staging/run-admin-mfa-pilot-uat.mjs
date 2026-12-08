import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { parseSetCookies } from "./run-staging-rbac-uat.mjs";

const apiRequire = createRequire(new URL("../../artifacts/api-server/package.json", import.meta.url));
const { Client } = apiRequire("pg");
const bcrypt = apiRequire("bcryptjs");
const origin = "https://staging.findandstudy.com";
const email = "mfa-pilot@example.invalid";
const identity = "staging-admin-mfa-pilot-v1";
const provenance = "staging-admin-mfa-proof";
const release = process.env.RELEASE_ID;
const dbUrl = new URL(process.env.DATABASE_URL ?? "");

assert.equal(process.env.ADMIN_MFA_UAT, "true");
assert.equal(process.env.ADMIN_MFA_STAGING_PILOT, "true");
assert.equal(process.env.NODE_ENV, "production");
assert.equal(process.env.APP_BASE_URL, origin);
assert.equal(process.env.BASE_URL, origin);
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");
assert.match(release ?? "", /^staging-\d{8}T\d{6}Z-[a-f0-9]{12}$/);
assert.equal(dbUrl.hostname, "db");
assert.equal(dbUrl.pathname, "/fasos_staging");
assert.equal(dbUrl.username, "fas_app");
assert.equal(dbUrl.port || "5432", "5432");
assert.equal(dbUrl.search, "");

async function request(jar, path, expected, method = "GET", body) {
  const headers = new Headers();
  if (jar.size) headers.set("cookie", Array.from(jar, ([name, value]) => name + "=" + value).join("; "));
  if (method !== "GET") {
    headers.set("origin", origin);
    headers.set("content-type", "application/json");
    headers.set("x-csrf-token", jar.get("csrf_token") ?? "");
  }
  const res = await fetch(origin + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(15_000),
  });
  assert.ok([expected].flat().includes(res.status), method + " " + path + " HTTP " + res.status);
  for (const raw of parseSetCookies(res.headers)) {
    const item = raw.split(";", 1)[0];
    const split = item.indexOf("=");
    if (split > 0) {
      const name = item.slice(0, split);
      const value = item.slice(split + 1);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
  }
  return res;
}

function otpAt(key, step) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = Array.from(key, char => chars.indexOf(char).toString(2).padStart(5, "0")).join("");
  const bytes = Buffer.from(bits.match(/.{8}/g).map(byte => Number.parseInt(byte, 2)));
  const counter = Buffer.from(BigInt(step).toString(16).padStart(16, "0"), "hex");
  const digest = createHmac("sha1", bytes).update(counter).digest();
  return String((digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const health = await (await request(new Map(), "/api/health", 200)).json();
assert.equal(health.releaseId, release);
assert.equal(health.dbConnected, true);
const client = new Client({ connectionString: dbUrl.href, statement_timeout: 5000 });
await client.connect();
let userId;
try {
  const { rows: [target] } = await client.query("SELECT current_database() AS db, current_user AS actor");
  assert.equal(target.db, "fasos_staging");
  assert.equal(target.actor, "fas_app");
  const password = randomBytes(30).toString("base64url") + "aA9!";
  const passwordHash = await bcrypt.hash(password, 12);
  const result = await client.query(
    "INSERT INTO users (email,replit_id,role,first_name,last_name,is_active,email_verified,password_hash,created_from_source) " +
    "VALUES ($1,$2,'super_admin','TEST','Authenticator Pilot',true,true,$3,$4) " +
    "ON CONFLICT (email) DO UPDATE SET is_active=true,password_hash=EXCLUDED.password_hash " +
    "WHERE users.replit_id=$2 AND users.created_from_source=$4 AND users.role='super_admin' AND NOT users.is_active " +
    "AND users.password_hash IS NULL AND users.deleted_at IS NULL RETURNING id",
    [email, identity, passwordHash, provenance],
  );
  assert.equal(result.rowCount, 1, "Pilot needs the reserved, disposable identity");
  userId = result.rows[0].id;

  async function passwordStep() {
    const jar = new Map();
    await request(jar, "/api/auth/me", 401);
    const res = await request(jar, "/api/auth/login", 200, "POST", { email, password });
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    const prompt = (await res.json()).mfa;
    assert.ok(prompt && !jar.has("sid") && jar.has("__Host-fas-admin-mfa"), "Password step issued a privileged session");
    await request(jar, "/api/auth/me", 401);
    return { jar, prompt };
  }
  const verify = (jar, method, code, expected) => request(jar, "/api/auth/mfa/verify", expected, "POST", { method, code });
  const logout = jar => request(jar, "/api/auth/logout", 204, "POST");

  const first = await passwordStep();
  assert.equal(first.prompt.step, "setup");
  assert.equal(new URL(first.prompt.uri).searchParams.get("secret"), first.prompt.setupKey);
  // Choose adjacent valid time steps so replay and a fresh code can be checked immediately.
  const initialStep = Math.floor(Date.now() / 30_000) - 1;
  const enrollmentOtp = otpAt(first.prompt.setupKey, initialStep);
  const confirmed = await (await verify(first.jar, "totp", enrollmentOtp, 200)).json();
  assert.equal(confirmed.user.id, userId);
  assert.equal(new Set(confirmed.recoveryCodes).size, 10);
  assert.deepEqual(Object.keys(await (await request(first.jar, "/api/auth/me", 200)).json()).includes("adminMfaVersion"), false);
  await logout(first.jar);

  const next = await passwordStep();
  assert.equal(next.prompt.step, "verify");
  assert.equal("setupKey" in next.prompt, false);
  assert.equal((await (await verify(next.jar, "totp", enrollmentOtp, 401)).json()).error, "MFA_CODE_INVALID");
  const nextOtp = otpAt(first.prompt.setupKey, Math.floor(Date.now() / 30_000));
  const competing = await Promise.all([
    verify(next.jar, "totp", nextOtp, [200, 401]),
    verify(new Map(next.jar), "totp", nextOtp, [200, 401]),
  ]);
  assert.deepEqual(competing.map(res => res.status).sort(), [200, 401]);
  if (next.jar.has("sid")) await logout(next.jar);

  const recovery = await passwordStep();
  await verify(recovery.jar, "recovery", confirmed.recoveryCodes[0], 200);
  await request(recovery.jar, "/api/auth/me", 200);
  await logout(recovery.jar);
  const retry = await passwordStep();
  for (let failed = 0; failed < 5; failed++) {
    await verify(retry.jar, "recovery", confirmed.recoveryCodes[0], 401);
  }
  await verify(retry.jar, "recovery", confirmed.recoveryCodes[1], 429);
  await request(retry.jar, "/api/auth/me", 401);

  const { rows: [record] } = await client.query(
    "SELECT secret_encrypted LIKE 'enc::v1::%' AS encrypted, jsonb_array_length(recovery_hashes) AS remaining " +
    "FROM admin_mfa_credentials WHERE user_id=$1", [userId],
  );
  assert.deepEqual(record, { encrypted: true, remaining: 9 });
  console.log("ADMIN_MFA_STAGING_PASS: setup, password gate, Authenticator login, concurrent proof, single-use recovery, rate limit");
} finally {
  try {
    if (userId !== undefined) {
      await client.query("BEGIN");
      await client.query("DELETE FROM sessions WHERE user_id=$1", [userId]);
      await client.query("DELETE FROM admin_mfa_challenges WHERE user_id=$1", [userId]);
      await client.query("DELETE FROM admin_mfa_credentials WHERE user_id=$1", [userId]);
      await client.query("DELETE FROM pg_rate_limits WHERE key=$1", ["admin-mfa-verification:" + userId]);
      await client.query("UPDATE users SET is_active=false,password_hash=NULL WHERE id=$1 AND replit_id=$2 AND created_from_source=$3",
        [userId, identity, provenance]);
      await client.query("COMMIT");
    }
  } finally {
    await client.end();
  }
}
