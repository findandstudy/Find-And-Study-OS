import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");

test("self-profile revisions reject lost updates, serialize first creation and roll back audit failure", async () => {
  const { db, pool, usersTable, studentsTable, documentsTable } = await import("@workspace/db");
  const identity = await pool.query("SELECT current_database() name,current_user role");
  assert.deepEqual(identity.rows[0], { name: "fasos_apply_local", role: "fas_migrator" });
  const { default: app } = await import("../src/app");
  const { createSession } = await import("../src/lib/replitAuth");
  const { feedBus } = await import("../src/lib/feedBus");
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const run = randomUUID().replaceAll("-", "");
  const trigger = `self_profile_fault_${run}`;
  const checks: string[] = [];
  async function user() {
    const [u] = await db.insert(usersTable).values({ email: `profile-${randomUUID()}@findandstudy.com`,
      firstName: "SYNTHETIC", lastName: "PROFILE", role: "student", isActive: true, emailVerified: true }).returning();
    return u;
  }
  async function session(u: any) {
    const csrf = randomUUID();
    const sid = await createSession({ access_token: "synthetic-only", user: { ...u, replitId: `local-${u.id}`, language: "en" } }, u.id);
    return { cookie: `sid=${sid}; csrf_token=${csrf}`, csrf };
  }
  async function request(s: any, method = "GET", body?: any) {
    const response = await fetch(origin + "/api/students/me", { method,
      headers: { cookie: s.cookie, "x-csrf-token": s.csrf, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any, headers: response.headers };
  }
  let triggerCreated = false;
  try {
    const u = await user(), a = await session(u), b = await session(u);
    const [student] = await db.insert(studentsTable).values({ userId: u.id, firstName: "SYNTHETIC", lastName: "PROFILE", email: u.email,
      address: "ORIGINAL", passportNumber: "PRESERVED" }).returning();
    const [document] = await db.insert(documentsTable).values({ studentId: student.id, name: "SYNTHETIC PRESERVED DOCUMENT", type: "passport", status: "pending" }).returning();
    const documentBefore = (await pool.query("SELECT row_to_json(d)::text data FROM documents d WHERE id=$1", [document.id])).rows[0].data;
    await pool.query("UPDATE students SET updated_at='2026-12-04T00:00:00.123456Z' WHERE id=$1", [student.id]);
    const first = await request(a), second = await request(b);
    assert.equal(first.status, 200); assert.equal(first.body.profileVersion, "2026-12-04T00:00:00.123456Z");
    assert.equal(second.body.profileVersion, first.body.profileVersion);
    assert.equal(first.headers.get("cache-control"), "private, no-store");
    const before = await pool.query("SELECT row_to_json(s)::text data FROM students s WHERE id=$1", [student.id]);
    assert.equal((await request(a, "PUT", { address: "NO VERSION" })).status, 428);
    assert.equal((await request(a, "PUT", { address: "BAD VERSION", expectedProfileVersion: "yesterday" })).status, 400);
    assert.equal((await pool.query("SELECT row_to_json(s)::text data FROM students s WHERE id=$1", [student.id])).rows[0].data, before.rows[0].data);
    checks.push("missing-or-invalid-version-rejects-without-write");
    const results = await Promise.all([
      request(a, "PUT", { expectedProfileVersion: first.body.profileVersion, address: "SESSION A" }),
      request(b, "PUT", { expectedProfileVersion: second.body.profileVersion, address: "SESSION B" }),
    ]);
    assert.deepEqual(results.map(x => x.status).sort(), [200, 409]);
    let winner = results.find(x => x.status === 200)!.body;
    assert.notEqual(winner.profileVersion, first.body.profileVersion);
    assert.equal(winner.passportNumber, "PRESERVED");
    assert.equal((await request(a, "PUT", { expectedProfileVersion: first.body.profileVersion, address: "STALE RETRY" })).status, 409);
    const observed = await request(b); assert.equal(observed.body.address, winner.address);
    assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE user_id=$1 AND action='update_self_student_profile'", [u.id])).rows[0].n, 1);
    checks.push("two-authenticated-sessions-one-winner-and-stale-retry-no-overwrite");
    // A related command can hold the student while inserting an actor-bound
    // audit FK. The user-row creation mutex must permit that FK KEY SHARE check.
    const blocker = await pool.connect();
    let relatedSave: ReturnType<typeof request> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("SET LOCAL statement_timeout=2000");
      const pid = (await blocker.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      await blocker.query("SELECT id FROM students WHERE id=$1 FOR UPDATE", [student.id]);
      relatedSave = request(a, "PUT", { expectedProfileVersion: winner.profileVersion, address: "AFTER RELATED COMMAND" });
      let blocked = false;
      for (let i=0;i<80;i++) {
        const waiting = await pool.query("SELECT count(*)::int n FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query ILIKE '%students%'", [pid]);
        if (waiting.rows[0].n > 0) { blocked = true; break; }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(blocked, true, "self save must reach its student-row lock before the related FK probe");
      await blocker.query("INSERT INTO audit_logs(user_id,action,resource,resource_id) VALUES($1,'synthetic_profile_fk_probe','student',$2)", [u.id,student.id]);
      await blocker.query("COMMIT");
      const next = await relatedSave; assert.equal(next.status, 200); winner = next.body;
      checks.push("profile-mutex-does-not-deadlock-related-audit-foreign-key-check");
    } finally {
      await blocker.query("ROLLBACK"); blocker.release();
      if (relatedSave) await relatedSave;
    }

    await pool.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic self profile audit failure'; END $$`);
    await pool.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.user_id=${u.id} AND NEW.action='update_self_student_profile') EXECUTE FUNCTION ${trigger}()`);
    triggerCreated = true;
    const failed = await request(a, "PUT", { expectedProfileVersion: winner.profileVersion, address: "MUST ROLL BACK" });
    assert.equal(failed.status, 500);
    assert.equal((await request(a)).body.address, winner.address);
    assert.equal((await request(a)).body.profileVersion, winner.profileVersion);
    checks.push("audit-failure-rolls-back-profile-and-revision");
    const fresh = await user(), c = await session(fresh), d = await session(fresh);
    assert.equal((await request(c)).status, 404);
    const creates = await Promise.all([request(c, "PUT", { expectedProfileVersion: null, address: "FIRST A" }), request(d, "PUT", { expectedProfileVersion: null, address: "FIRST B" })]);
    assert.deepEqual(creates.map(x => x.status).sort(), [200, 409]);
    assert.equal((await pool.query("SELECT count(*)::int n FROM students WHERE user_id=$1", [fresh.id])).rows[0].n, 1);
    checks.push("concurrent-first-profile-intent-creates-exactly-one");
    assert.equal((await pool.query("SELECT row_to_json(d)::text data FROM documents d WHERE id=$1", [document.id])).rows[0].data, documentBefore);
    checks.push("existing-document-row-unchanged-through-save-conflict-and-rollback");
    console.log(JSON.stringify({ suite: "self-profile-concurrency", checks, passed: checks.length }));
  } finally {
    if (triggerCreated) await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON audit_logs`);
    await pool.query(`DROP FUNCTION IF EXISTS ${trigger}()`);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await feedBus.shutdown(); await pool.end();
  }
});
