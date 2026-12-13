import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { eq } from "drizzle-orm";
import { operationalQueueSummarySql } from "../src/lib/queueObservations";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
const { db, pool, usersTable, apiTokensTable } = await import("@workspace/db");
after(() => pool.end());
const { requireAgentStaffPermission, requireRole, requirePermission, requireScope } = await import("../src/lib/auth");
const { tokenScopeGuard } = await import("../src/middlewares/tokenScopeGuard");
const { applyPermissionOverrides, getEffectivePermissionSet } = await import("../src/lib/permissions");
const { lookupApiToken } = await import("../src/lib/apiTokenAuth");
const { generateToken } = await import("../src/lib/apiToken");
const { studentPhotoSignatureInput } = await import("../src/lib/studentPhoto");

test("photo signature input accepts only the two scalar fields", () => {
  assert.deepEqual(studentPhotoSignatureInput({ query: { sig: "ok", exp: "12345", api_key: "ignored" } }), { sig: "ok", exp: 12345 });
  assert.deepEqual(studentPhotoSignatureInput({ query: { sig: ["ok"], exp: ["12345"] } }), { sig: "", exp: NaN });
});

test("queue summary includes 1, 7, 8 and 30 day work, excludes completed PDFs and retains the oldest date", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TEMP TABLE signed_contracts (pdf_object_key text, signed_at timestamptz, evidence_hash text) ON COMMIT DROP`);
    await client.query(`INSERT INTO signed_contracts SELECT NULL, now() - d*interval '1 day', NULL FROM unnest('{1,7,8,30}'::int[]) d`);
    await client.query(`INSERT INTO signed_contracts VALUES ('ready',now()-interval '40 days','fixed')`);
    const stats = async () => (await client.query(operationalQueueSummarySql)).rows[0].signedPdfs;
    const oldest = (await client.query("SELECT now()-interval '30 days' AS t")).rows[0].t;
    const summary = await stats();
    assert.equal(summary.pending, 4);
    assert.equal(new Date(summary.oldest_wait).getTime(), oldest.getTime());
    await client.query(`UPDATE signed_contracts SET evidence_hash='immutable' WHERE signed_at < now()-interval '25 days'`);
    assert.equal((await stats()).immutable_missing, 1);
    await client.query("UPDATE signed_contracts SET pdf_object_key = 'complete'");
    assert.equal((await stats()).pending, 0);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

async function check(gate: Function, request: object) {
  let status = 0, body: any, passed = false;
  await gate(request, { status(code: number) { status = code; return this; }, json(value: object) { body = value; } },
    () => { passed = true; });
  assert.equal(passed, status === 0);
  assert.equal(body?.granted, undefined);
  return status;
}

test("malformed projections and revoked actors never inherit a grant", async () => {
  for (const overrides of [{ view: "false" }, [], { view: 1 }]) {
    assert.equal(applyPermissionOverrides(["view"], overrides as any).size, 0);
  }
  for (const isActive of [false, undefined, "true"]) {
    for (const gate of [requireRole("staff"), requirePermission("view"), requireAgentStaffPermission("messages")]) {
      assert.equal(await check(gate, { user: { id: 1, role: "staff", isActive, effectivePermissions: ["view"] } }), 403);
    }
  }
  for (const tokenScopes of [null, "students:read", ["students:read", "*"], ["students:read", 1]]) {
    for (const gate of [requireScope("students:read"), tokenScopeGuard]) {
      assert.equal(await check(gate, { apiTokenAuth: true, tokenScopes, method: "GET", path: "/students" }), 403);
    }
  }
});

test("fresh agent switches, explicit revocation and token telemetry remain bound to the active owner", async () => {
  const [user] = await db.insert(usersTable).values({ role: "agent_staff", isActive: true,
    email: `test-${randomUUID()}@example.invalid`, agentStaffPermissions: ["messages"], emailVerified: true }).returning();
  const gate = requireAgentStaffPermission("messages");
  const { plain, prefix, hash } = generateToken();
  try {
    const [token] = await db.insert(apiTokensTable).values({ userId: user.id, name: "disposable",
      tokenHash: hash, tokenPrefix: prefix, scopes: ["students:read"] }).returning();
    assert.equal(await check(gate, { user }), 0);
    assert.equal((await lookupApiToken(plain))?.dbUser.id, user.id);
    const read = async () => (await db.select().from(apiTokensTable).where(eq(apiTokensTable.id, token.id)))[0];
    for (let i = 0; i < 40 && !(await read()).lastUsedAt; i++) await delay(25);
    const first = (await read()).lastUsedAt;
    assert.ok(first);
    assert.ok(await lookupApiToken(plain));
    await delay(50);
    assert.deepEqual((await read()).lastUsedAt, first);
    await db.update(usersTable).set({ permissionOverrides: { messages: false } }).where(eq(usersTable.id, user.id));
    assert.equal(await check(gate, { user }), 403);
    await db.update(usersTable).set({ permissionOverrides: {}, role: "agent" }).where(eq(usersTable.id, user.id));
    assert.equal(await check(gate, { user }), 403);
    assert.equal((await getEffectivePermissionSet(user)).size, 0);
    await db.update(usersTable).set({ role: "agent_staff", isActive: false }).where(eq(usersTable.id, user.id));
    assert.equal(await check(gate, { user }), 403);
    assert.equal(await lookupApiToken(plain), null);
    await db.update(usersTable).set({ isActive: true, deletedAt: new Date() }).where(eq(usersTable.id, user.id));
    assert.equal(await check(gate, { user }), 403);
    assert.equal(await lookupApiToken(plain), null);
  } finally {
    await db.delete(usersTable).where(eq(usersTable.id, user.id));
  }
});

test("a delayed usage write cannot touch a changed credential or a second owner's token", async () => {
  const owners = await db.insert(usersTable).values([1, 2].map(() => ({
    role: "staff", isActive: true, email: `test-${randomUUID()}@example.invalid`, emailVerified: true,
  }))).returning({ id: usersTable.id });
  const ownerIds = owners.map(u => u.id);
  const client = await pool.connect();
  let inTransaction = false;
  try {
    const issue = async (userId: number, scopes = ["students:read"]) => {
      const { plain, prefix, hash } = generateToken();
      const [row] = await db.insert(apiTokensTable).values({
        userId, name: "disposable", tokenHash: hash, tokenPrefix: prefix, scopes,
      }).returning({ id: apiTokensTable.id });
      return { id: row.id, plain };
    };
    await issue(ownerIds[1]);
    for (const scopes of [[], ["documents:read", "invalid"]]) {
      const invalid = await issue(ownerIds[0], scopes);
      assert.equal(await lookupApiToken(invalid.plain), null);
    }
    const edits = {
      revoke: ["revoked_at = now()"],
      expire: ["expires_at = now() - interval '1 day'"],
      rotate: ["token_hash = $2", generateToken().hash],
      transfer: ["user_id = $2", ownerIds[1]],
    } as const;
    for (const [change, [assignment, ...args]] of Object.entries(edits)) {
      const token = await issue(ownerIds[0]);
      await client.query("BEGIN");
      inTransaction = true;
      await client.query("SET LOCAL lock_timeout = '2s'");
      // The lookup sees the pre-commit version. Force its deferred UPDATE to
      // wait for this transaction and re-evaluate the predicate on the new row.
      await client.query("UPDATE api_tokens SET " + assignment + " WHERE id = $1", [token.id, ...args]);
      assert.equal((await lookupApiToken(token.plain))?.dbUser.id, ownerIds[0]);
      let blocked = false;
      for (let i = 0; i < 80 && !blocked; i++) {
        await delay(15);
        const wait = await client.query(`SELECT EXISTS (
          SELECT FROM pg_stat_activity WHERE datname = current_database()
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        ) AS blocked`);
        blocked = wait.rows[0].blocked;
      }
      assert.ok(blocked, `usage update was not queued for ${change}`);
      await client.query("COMMIT");
      inTransaction = false;
      const result = await client.query("SELECT last_used_at FROM api_tokens WHERE id=$1 FOR UPDATE", [token.id]);
      assert.equal(result.rows[0].last_used_at, null, change);
      if (change !== "transfer") assert.equal(await lookupApiToken(token.plain), null);
    }
    const touched = await client.query("SELECT count(*)::int AS n FROM api_tokens WHERE user_id = ANY($1) AND last_used_at IS NOT NULL", [ownerIds]);
    assert.equal(touched.rows[0].n, 0);
  } finally {
    if (inTransaction) await client.query("ROLLBACK");
    client.release();
    for (const id of ownerIds) await db.delete(usersTable).where(eq(usersTable.id, id));
  }
});
