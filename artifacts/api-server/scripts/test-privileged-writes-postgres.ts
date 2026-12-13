import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import express from "express";
import { fixtureSession } from "./privileged-write-fixture";

test("transactional authority on an isolated PostgreSQL database", { timeout: 45000 }, async t => {
  const owner = await fixtureSession();
  const other = await fixtureSession();
  const { db, pool, usersTable, apiTokensTable, sessionsTable } = await import("@workspace/db");
  const [admin] = await db.insert(usersTable).values({ role: "admin", isActive: true,
    permissionOverrides: { "documents.download": false, "finance.commissions_manage": false },
    email: `limited-${randomUUID()}@example.invalid` }).returning();
  const limited = await fixtureSession(admin);
  const app = express();
  app.use(express.json());
  let current = owner;
  app.use((req, _res, next) => {
    // Stale claims model a revocation after authentication.
    req.user = { ...current.user, effectivePermissions: ["users.edit", "users.view", "users.delete", "documents.view", "documents.download", "finance.view",
      "finance.commissions_view", "finance.commissions_manage"] } as any;
    req.cookies = current.cookies;
    next();
  });
  for (const router of [await import("../src/routes/apiTokens"), await import("../src/routes/roles"), await import("../src/routes/finance"), await import("../src/routes/users")]) {
    app.use("/api", router.default);
  }
  app.use((_e: unknown, _r: express.Request, res: express.Response, _next: express.NextFunction) =>
    res.status(500).json({ error: "fixture_failure" }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const request = async (path: string, body: unknown = {}, method = "POST") => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body) });
    return { status: res.status, cache: res.headers.get("cache-control"), data: res.status === 204 ? {} : await res.json() as any };
  };
  const create = () => request("/api-tokens", { name: "rotation-fixture", scopes: ["students:read"] });
  try {
    await t.test("verification link reissue serializes by email, never consumes other addresses or manual codes", async () => {
      const { issueEmailVerificationToken, findEmailVerificationRecipient, consumeEmailVerificationToken } =
        await import("../src/lib/emailVerificationToken");
      const { emailVerificationCodesTable: codes } = await import("@workspace/db");
      const email = `check-${randomUUID()}@example.invalid`;
      await db.insert(codes).values({email, code:"012345", expiresAt: new Date(Date.now() + 60000)});
      const links = await Promise.all(Array.from({ length: 8 }, (_, n) =>
        issueEmailVerificationToken(n % 2 ? email : " " + email.toUpperCase() + " ")));
      const rows = await db.select().from(codes).where(eq(codes.email, email));
      assert.equal(rows.filter(row => row.token && !row.used).length, 1);
      assert.equal(rows.filter(row => !row.token && !row.used).length, 1);
      assert.ok(rows.every(row => !row.token || !links.includes(row.token)));
      const recipients = await Promise.all(links.map(link => findEmailVerificationRecipient(link)));
      assert.equal(recipients.filter(value => value === email).length, 1);
      const valid = links[recipients.indexOf(email)];
      assert.equal(await db.transaction(tx => consumeEmailVerificationToken(valid, "other@example.invalid", tx)), false);
      const wins = await Promise.all(Array.from({ length: 6 }, () => db.transaction(tx =>
        consumeEmailVerificationToken(valid, email, tx))));
      assert.equal(wins.filter(Boolean).length, 1);
      assert.equal(await findEmailVerificationRecipient(valid), null);
    });
    await t.test("one concurrent rotation wins and only one active credential survives", async () => {
      const issued = await create();
      assert.equal(issued.status, 201); assert.match(issued.cache ?? "", /no-store/);
      const path = `/api-tokens/${issued.data.id}/rotate`;
      current = other;
      assert.equal((await request(path)).status, 404);
      current = owner;
      const results = await Promise.all(Array.from({ length: 6 }, () => request(path)));
      assert.deepEqual(results.map(r => r.status).sort(), [201, 404, 404, 404, 404, 404]);
      const rows = await db.select().from(apiTokensTable).where(eq(apiTokensTable.userId, owner.user.id));
      assert.equal(rows.length, 2); assert.equal(rows.filter(r => !r.revokedAt).length, 1);
      assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE user_id=$1 AND resource='api_token' AND action='rotate'", [owner.user.id])).rows[0].n, 1);
      const listed = await request("/api-tokens", undefined, "GET");
      assert.equal(listed.status, 200);
      assert.ok(listed.data.data.every((r: any) => !("token" in r) && !("tokenHash" in r)));
    });
    await t.test("expired and malformed grants cannot be renewed, revocation remains possible", async () => {
      const issued = await create();
      assert.equal(issued.status, 201);
      const id = issued.data.id;
      const path = `/api-tokens/${id}`;
      await db.update(apiTokensTable).set({ expiresAt: new Date(0) }).where(eq(apiTokensTable.id, id));
      assert.equal((await request(path + "/rotate")).status, 404);
      await db.update(apiTokensTable).set({ expiresAt: new Date(Date.now() + 30000), scopes: ["*"] }).where(eq(apiTokensTable.id, id));
      assert.equal((await request(path + "/rotate")).status, 404);
      assert.equal((await request(path + "junk/revoke")).status, 400);
      assert.equal((await request(path + "/revoke")).status, 200);
      assert.equal((await request(path + "/revoke")).status, 200);
    });
    await t.test("stale permission projection cannot mint a forbidden scope or mutate commission data", async () => {
      current = limited;
      assert.equal((await request("/api-tokens", { name: "denied", scopes: ["documents:read"] })).status, 403);
      assert.equal((await request("/commissions/2147483647", {}, "DELETE")).status, 403);
      assert.equal((await request("/roles", { name: "forbidden", displayName: "test" })).status, 403);
      current = owner;
    });
    await t.test("reserved roles, unknown grants and assigned custom roles are protected", async () => {
      const role = { name: "qa_" + randomUUID().replaceAll("-", ""), displayName: "QA" };
      assert.equal((await request("/roles", { ...role, name: "super admin" })).status, 409);
      assert.equal((await request("/roles", { ...role, permissions: ["unknown.grant"] })).status, 400);
      const created = await request("/roles", role);
      assert.equal(created.status, 201);
      const path = "/roles/" + created.data.id;
      assert.equal((await request(path, { name: "super admin" }, "PATCH")).status, 409);
      const [assigned] = await db.insert(usersTable).values({ email: `role-${randomUUID()}@example.invalid`, role: role.name, isActive: true }).returning();
      assert.equal((await request(path, { name: "other_name" }, "PATCH")).status, 409);
      assert.equal((await request(path, {}, "DELETE")).status, 409);
      await db.delete(usersTable).where(eq(usersTable.id, assigned.id));
      assert.equal((await request(path, {}, "DELETE")).status, 204);
    });
    await t.test("account reads never expose credentials and account suspension revokes sessions and API tokens", async () => {
      const [target] = await db.insert(usersTable).values({role:"staff",isActive:true,
        email:`account-${randomUUID()}@example.invalid`, passwordHash:randomUUID(), replitId:randomUUID(),
        passwordResetToken:randomUUID(), passwordResetExpires:new Date(Date.now()+60_000), emailVerificationToken:randomUUID()}).returning();
      const targetSession = await fixtureSession(target);
      const path = "/users/" + target.id;
      await db.insert(apiTokensTable).values({
        userId:target.id,createdBy:target.id,name:"fixture",tokenHash:randomUUID().replaceAll("-","").repeat(2),
        tokenPrefix:"fixture",scopes:["students:read"],
      });
      const get = await request(path, {}, "GET");
      assert.equal(get.status, 200); assert.match(get.cache ?? "", /no-store/);
      const edited = await request(path,{firstName:"Scoped"},"PATCH");
      assert.equal(edited.status, 200);
      for (const result of [get.data, edited.data]) {
        assert.equal(result.id, target.id);
        for (const key of ["passwordHash","passwordResetToken","passwordResetExpires","emailVerificationToken","replitId"])
          assert.equal(key in result, false, key);
      }
      assert.equal((await request(path,{permissionOverrides:{"documents.view":"false"}},"PATCH")).status,400);
      assert.equal((await request(path,{permissionOverrides:{"arbitrary.action":true}},"PATCH")).status,400);
      assert.equal((await request("/users/"+owner.user.id,{isActive:false},"PATCH")).status,403);
      assert.equal((await request(path+"/purge")).status,403);
      assert.equal((await request(path,{isActive:false},"PATCH")).status,200);
      const [token] = await db.select({revokedAt:apiTokensTable.revokedAt}).from(apiTokensTable).where(eq(apiTokensTable.userId,target.id));
      assert.ok(token.revokedAt);
      assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,targetSession.cookies.sid))).length,0);
      assert.equal((await request(path,{isActive:true},"PATCH")).status,200);
      const [again] = await db.select().from(apiTokensTable).where(eq(apiTokensTable.userId,target.id));
      assert.ok(again.revokedAt);
    });

    await t.test("stale administrative grants cannot change users or open a child session", async () => {
      const [target] = await db.insert(usersTable).values({role:"staff",isActive:true,email:`deny-${randomUUID()}@example.invalid`}).returning();
      const path = "/users/" + target.id;
      const [sid] = await db.select().from(sessionsTable).where(eq(sessionsTable.sid,owner.cookies.sid));
      await db.update(sessionsTable).set({expire:new Date(0)}).where(eq(sessionsTable.sid,owner.cookies.sid));
      try {
        assert.equal((await request(path,{firstName:"rejected"},"PATCH")).status,403);
        assert.equal((await request(path,{},"DELETE")).status,403);
        assert.equal((await request(path+"/impersonate")).status,403);
        const [untouched] = await db.select().from(usersTable).where(eq(usersTable.id,target.id));
        assert.equal(untouched.firstName,target.firstName);
        assert.equal(untouched.deletedAt,null);
      } finally {
        await db.update(sessionsTable).set({expire:sid.expire}).where(eq(sessionsTable.sid,owner.cookies.sid));
      }
    });

    await t.test("expired, impersonated, reassigned or revoked sessions lose access before write", async () => {
      const sid = eq(sessionsTable.sid, owner.cookies.sid);
      await db.update(sessionsTable).set({ expire: new Date(0) }).where(sid);
      assert.equal((await create()).status, 403);
      await db.update(sessionsTable).set({ expire: new Date(Date.now() + 60000),
        sess: { user: owner.user, issued_at: Date.now(), originalSid: other.cookies.sid } }).where(sid);
      assert.equal((await create()).status, 403);
      await db.update(sessionsTable).set({ userId: other.user.id, sess: { user: owner.user, issued_at: Date.now() } }).where(sid);
      assert.equal((await create()).status, 403);
      await db.delete(sessionsTable).where(sid);
      assert.equal((await create()).status, 403);
      assert.equal((await request("/roles", { name: "gone", displayName: "test" })).status, 403);
      current = other;
      await db.update(usersTable).set({ isActive: false }).where(eq(usersTable.id, other.user.id));
      assert.equal((await create()).status, 403);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.end();
  }
});
