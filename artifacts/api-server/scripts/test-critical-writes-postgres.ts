import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import express from "express";
import { fixtureSession } from "./privileged-write-fixture";

test("critical writes and session binding on isolated PostgreSQL", { timeout: 60000 }, async t => {
  // Verifies the disposable database identity and outbound switches before seeding.
  const owner = await fixtureSession();
  const other = await fixtureSession();
  const { db, pool, usersTable, sessionsTable, universitiesTable, programsTable, studentsTable,
    catalogOptionsTable, degreeDocumentRequirementsTable: degrees, programDocumentRequirementsTable: programs,
    contractTemplatesTable: templates } = await import("@workspace/db");
  const auth = await import("../src/lib/replitAuth");
  const { authMiddleware } = await import("../src/middlewares/authMiddleware");
  const run = randomUUID();
  const [uni] = await db.insert(universitiesTable).values({ name: run, country: "Turkey" }).returning();
  const [program] = await db.insert(programsTable).values({ name: run, universityId: uni.id, degree: "TEST", currency: "USD" }).returning();
  const [degree] = await db.insert(catalogOptionsTable).values({ category: "degree", value: run }).returning();
  const [student] = await db.insert(studentsTable).values({ firstName: "Test", lastName: run, email: run + "@example.invalid" }).returning();
  const key = run.slice(0, 12);
  for (const suffix of ["a", "b", "inactive"]) {
    await db.insert(catalogOptionsTable).values({ category: "documents", value: key + suffix, isActive: suffix !== "inactive" });
  }
  const app = express();
  app.use(express.json());
  let cookie = owner.cookies.sid;
  let actor = owner.user;
  app.use((req, res, next) => {
    req.cookies = { sid: cookie };
    if (req.path === "/identity") return authMiddleware(req, res, next);
    // Simulate permissions captured at request entry before a concurrent revocation.
    req.user = { ...actor, effectivePermissions: ["catalog.edit", "students.edit", "documents.view",
      "settings.view", "settings.edit", "contract_templates.manage", "contract_templates.view",
      "company_contracts.manage", "university_contracts.manage"] } as any;
    next();
  });
  app.all("/identity", (req, res) => { res.sendStatus(req.user ? 200 : 401); });
  for (const route of ["programDocumentRequirements", "degreeDocumentRequirements", "companyContracts", "universityContracts",
    "portalProgramFallbacks", "portalUniversityExclusions", "contractTemplates", "contractBrands", "integrations",
    "channelAccounts", "studentVerifiedSat"]) app.use("/api", (await import("../src/routes/" + route)).default);
  app.use((_e: unknown, _r: express.Request, res: express.Response, _next: express.NextFunction) => res.sendStatus(500));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + (path === "/identity" ? "" : "/api") + path,
      { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const docPath = "/programs/" + program.id + "/document-requirements";
  const degreePath = "/catalog-options/" + degree.id + "/document-requirements";
  const doc = (suffix: string) => ({ documentType: key + suffix, mandatory: true });
  const template = { name: run, bodyHtml: "<p>Terms</p>" };
  try {
    for (const path of [docPath, degreePath]) await t.test("safe full replacement " + path, async () => {
      const read = async () => (path === docPath
        ? await db.select().from(programs).where(eq(programs.programId, program.id))
        : await db.select().from(degrees).where(eq(degrees.catalogOptionId, degree.id))).map(r => r.documentType);
      const put = async (...requirements: unknown[]) => (await call("PUT", path, { requirements })).status;
      assert.equal(await put(doc("a")), 200);
      for (const bad of [doc("a"), doc("missing"), doc("inactive"), {}, null, { ...doc("b"), mandatory: "false" }]) {
        assert.equal(await put(doc("a"), bad), 400);
        assert.deepEqual(await read(), [key + "a"]);
      }
      cookie = other.cookies.sid;
      try { assert.equal(await put(), 403); } finally { cookie = owner.cookies.sid; }
      assert.deepEqual(await read(), [key + "a"]);
      assert.deepEqual(await Promise.all([put(doc("a")), put(doc("b"))]), [200, 200]);
      const after = await read();
      assert.equal(after.length, 1);
      assert.ok([key + "a", key + "b"].includes(after[0]));
      assert.equal(await put(), 200);
      assert.deepEqual(await read(), []);
    });

    const writes: [string, string, unknown][] = [
      ["POST", "/company-contracts", { companyName: "Synthetic", country: "Turkey" }],
      ["POST", "/university-contracts", { universityId: uni.id }],
      ["POST", "/contract-brands", { key: "qa" + key, name: "Synthetic" }],
      ["POST", "/contract-templates", template],
      ["POST", "/portal-program-fallbacks", { universityKey: "topkapi", sourceProgramId: 10, fallbackProgramIds: [20] }],
      ["POST", "/portal-automation/university-exclusions", { universityKey: "topkapi", nationality: "Testland" }],
      ["PUT", "/integrations/custom", { name: "Custom", category: "communication", config: {}, isEnabled: false }],
      ["POST", "/channel-accounts", { channel: "telegram", displayName: "Test", config: { botToken: "123456789:synthetic_BOT_token_0123456789" } }],
      ["POST", "/students/" + student.id + "/sat-score/revoke", { expectedVersion: new Date().toISOString() }],
    ];
    for (const [method, path, body] of writes) await t.test("mismatched session denied " + path, async () => {
      cookie = other.cookies.sid;
      try { assert.equal((await call(method, path, body)).status, 403); } finally { cookie = owner.cookies.sid; }
    });

    await t.test("revoked grants beat stale claims with a valid cookie", async () => {
      const [admin] = await db.insert(usersTable).values({ role: "admin", isActive: true,
        email: "admin-" + run + "@example.invalid", permissionOverrides: { "catalog.edit": false, "students.edit": false,
          "contract_templates.manage": false, "settings.edit": false } }).returning();
      const limited = await fixtureSession(admin);
      actor = limited.user;
      cookie = limited.cookies.sid;
      try {
        assert.equal((await call("PUT", docPath, { requirements: [doc("a")] })).status, 403);
        assert.equal((await call("POST", "/contract-templates", template)).status, 403);
        assert.equal((await call(...writes[5])).status, 403);
        assert.equal((await call(...writes[8])).status, 403);
      } finally { cookie = owner.cookies.sid; actor = owner.user; await limited.close(); }
    });

    await t.test("an authorized administrator can create and deactivate a brand", async () => {
      const created = await call(...writes[2]);
      assert.equal(created.status, 201);
      assert.equal((await call("DELETE", "/contract-brands/" + JSON.parse(created.text).data.id)).status, 200);
    });

    await t.test("published content is immutable and signature data stays private", async () => {
      const created = await call("POST", "/contract-templates", template);
      assert.equal(created.status, 201);
      const id = JSON.parse(created.text).data.id;
      const path = "/contract-templates/" + id;
      const marker = "data:image/png;base64," + Buffer.from(run).toString("base64");
      await db.update(templates).set({ publicationStatus: "published",
        signingPageConfig: { companySignatureDataUrl: marker } }).where(eq(templates.id, id));
      const response = await call("GET", path);
      assert.equal(response.status, 200);
      assert.ok(!response.text.includes(marker));
      assert.ok(!(await call("GET", "/contract-templates")).text.includes(marker));
      assert.equal((await call("PATCH", path, { bodyHtml: "<p>New</p>" })).status, 409);
      const [row] = await db.select().from(templates).where(eq(templates.id, id));
      assert.equal(row.bodyHtml, template.bodyHtml);
    });

    await t.test("session identity, lifetime, quota, read-only impersonation and revocation", async () => {
      const make = (user: typeof owner.user) => ({ user: user as any, access_token: "fixture" });
      const id = owner.user.id;
      await assert.rejects(auth.createSession(make(other.user), id));
      await Promise.all(Array.from({ length: 6 }, () => auth.createSession(make(owner.user), id)));
      const active = await db.select().from(sessionsTable).where(eq(sessionsTable.userId, id));
      assert.equal(active.length, auth.MAX_SESSIONS_PER_USER);
      cookie = await auth.createSession(make(owner.user), id);
      const parent = (await auth.getSession(cookie))!;
      assert.equal((await call("GET", "/identity")).status, 200);
      await auth.updateSession(cookie, { ...parent, access_token: "refreshed" });
      await auth.updateSession(cookie, { ...parent, adminMfaVersion: "stale" });
      assert.equal((await auth.getSession(cookie))?.access_token, "refreshed");
      const parentSid = cookie;
      cookie = await auth.createSession({ ...make(other.user), originalSid: parentSid, issued_at: parent.issued_at });
      assert.equal((await call("GET", "/identity")).status, 200);
      assert.equal((await call("POST", "/identity", {})).status, 403);
      await db.update(usersTable).set({ role: "staff" }).where(eq(usersTable.id, id));
      assert.equal((await call("GET", "/identity")).status, 401);
      cookie = parentSid;
      assert.equal((await call("GET", "/identity")).status, 401);
      const sid = eq(sessionsTable.sid, other.cookies.sid);
      const valid = (await auth.getSession(other.cookies.sid))!;
      await db.update(sessionsTable).set({ userId: id }).where(sid);
      assert.equal(await auth.getSession(other.cookies.sid), null);
      await db.update(sessionsTable).set({ userId: other.user.id, sess: { user: other.user, issued_at: Date.now() + 60000 } }).where(sid);
      assert.equal(await auth.getSession(other.cookies.sid), null);
      await db.update(sessionsTable).set({ sess: { ...valid }, expire: new Date(0) }).where(sid);
      await auth.touchSession(other.cookies.sid, valid.issued_at!, valid);
      assert.equal(await auth.getSession(other.cookies.sid), null);
      await db.update(sessionsTable).set({ sess: { user: { id: "invalid" } } }).where(sid);
      await auth.deleteSessionsForUser(other.user.id);
      assert.equal((await db.select().from(sessionsTable).where(sid)).length, 0);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.end();
  }
});
