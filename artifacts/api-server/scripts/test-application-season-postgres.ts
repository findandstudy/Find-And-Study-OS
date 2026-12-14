import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");

test("application season follows explicit selection, then source, then Istanbul business calendar", async () => {
  const { db, pool, branchesTable, usersTable, studentsTable, leadsTable, embedWidgetsTable, embedSubmissionsTable,
    universitiesTable, programsTable, countriesTable } = await import("@workspace/db");
  assert.deepEqual((await pool.query("SELECT current_database() db, current_user role, inet_server_port() port")).rows[0],
    { db: "fasos_apply_local", role: "fas_migrator", port: 5433 });
  const { businessDate } = await import("@workspace/i18n");
  const { activeSeason, resolveRecordSeason, normalizeYears } = await import("../src/lib/season");
  const { applicationCommandIdentity } = await import("../src/lib/applicationCommandIdentity");
  const { default: app } = await import("../src/app");
  const { createSession } = await import("../src/lib/replitAuth");
  const { feedBus } = await import("../src/lib/feedBus");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const origin = "http://127.0.0.1:" + addr.port;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url, options) => {
    assert.equal(new URL(String(url)).origin, origin);
    return realFetch(url, options);
  }) as typeof fetch;
  try {
    assert.equal(activeSeason([], businessDate(new Date("2026-12-31T20:59:59.999Z"))), "2026");
    assert.equal(activeSeason([], businessDate(new Date("2026-12-31T21:00:00.000Z"))), "2027");
    const details = normalizeYears([{ year: 2027, startDate: "2026-09-01", endDate: "2027-08-31" }]);
    assert.equal(activeSeason(details, "2026-09-01"), "2027");
    assert.equal(activeSeason(details, "2026-08-31"), "2026");
    assert.equal(await resolveRecordSeason("2025", "2027"), "2025");
    assert.equal(await resolveRecordSeason(null, "2027"), "2027");
    const legacy = applicationCommandIdentity({ actorUserId: 42, key: "key", studentId: 1, programId: 2, notes: null, uploadedDocumentIds: [4, 3] });
    assert.equal(legacy.requestHash, createHash("sha256").update("[1,1,2,null,[3,4]]").digest("hex"));

    const run = randomUUID();
    const [branch] = await db.insert(branchesTable).values({ name: "TEST SEASON " + run }).returning();
    const [admin] = await db.insert(usersTable).values({
      email: run + "@example.invalid", role: "super_admin", firstName: "TEST", lastName: "SEASON", isActive: true, emailVerified: true,
    }).returning();
    const sid = await createSession({ access_token: "local-season-test", user: { ...admin, replitId: "local-" + admin.id, language: "en" } }, admin.id);
    const csrf = randomUUID();
    async function post(path: string, body: object, status: number, key: string = randomUUID()) {
      const r = await fetch(origin + "/api/" + path, {
        method: "POST", body: JSON.stringify(body), headers: { cookie: "sid=" + sid + "; csrf_token=" + csrf,
          "content-type": "application/json", "x-csrf-token": csrf, "Idempotency-Key": key },
      });
      const data = await r.json() as any;
      assert.equal(r.status, status, path + " HTTP " + r.status + " " + (data.code ?? ""));
      return data;
    }
    await db.insert(countriesTable).values({ name: "Türkiye", code: "TR" }).onConflictDoNothing();
    const [university] = await db.insert(universitiesTable).values({ name: "TEST SEASON " + run, country: "Turkey", isActive: true, status: "open" }).returning();
    const [program] = await db.insert(programsTable).values({
      universityId: university.id, name: "TEST SEASON " + run, degree: "TEST-AUDIT", isActive: true,
      tuitionFee: 1001, currency: "EUR", commissionRate: 13, serviceFeeAmount: 3.33,
    }).returning();
    const identity = { firstName: "TEST", lastName: "YEAR", email: "student-" + run + "@example.invalid", phone: "+12025550110", nationality: "TR" };
    const [student] = await db.insert(studentsTable).values({ ...identity, branchId: branch.id, season: "2025", passportNumber: "A" + Date.now().toString().slice(-8) }).returning();
    const body = { studentId: student.id, programId: program.id };
    const key = randomUUID();
    const chosen = { ...body, season: "2027" };
    const first = await post("course-finder/apply", chosen, 201, key);
    assert.equal(first.application.season, "2027");
    assert.equal(first.application.branchId, branch.id);
    assert.equal("commission" in first, false);
    assert.equal("serviceFee" in first, false);
    const finance = await pool.query(
      `SELECT c.season AS commission, sf.season AS fee
       FROM commissions c JOIN service_fees sf ON sf.application_id = c.application_id
       WHERE c.application_id = $1`, [first.application.id],
    );
    assert.deepEqual(finance.rows, [{ commission: "2027", fee: "2027" }]);
    assert.deepEqual(await post("course-finder/apply", chosen, 200, key), first);
    await post("course-finder/apply", { ...body, season: "2025" }, 409, key);
    await post("course-finder/apply", { ...body, season: ["2025"] }, 400);
    assert.equal((await post("course-finder/apply", body, 201)).application.season, "2025");
    assert.equal((await post("applications", chosen, 201)).season, "2027");
    assert.equal((await post("applications", body, 201)).season, "2025");
    await post("applications", { ...body, season: "20xx" }, 400);

    const [widget] = await db.insert(embedWidgetsTable).values({ name: "TEST SEASON", slug: run }).returning();
    const leadIdentity = { ...identity, email: "lead-" + run + "@example.invalid" };
    for (const [index, expected] of ["2025", "2027"].entries()) {
      const [lead] = await db.insert(leadsTable).values({ ...leadIdentity, branchId: branch.id, season: "2025", source: "test-" + index }).returning();
      await db.insert(embedSubmissionsTable).values({ ...leadIdentity, leadId: lead.id, widgetId: widget.id, programId: program.id });
      const path = "leads/" + lead.id + "/convert";
      const input = index === 0 ? {} : { season: expected };
      const { student: converted } = await post(path, input, 200);
      assert.equal(converted.season, "2025", "a new application must not reassign an existing student's season");
      assert.equal((await post(path, input, 200)).alreadyConverted, true);
      const apps = await pool.query("select season, branch_id from applications where lead_id=$1", [lead.id]);
      assert.deepEqual(apps.rows, [{ season: expected, branch_id: branch.id }]);
    }
  } finally {
    globalThis.fetch = realFetch;
    await new Promise<void>(resolve => server.close(() => resolve()));
    await feedBus.shutdown();
    await pool.end();
  }
});
