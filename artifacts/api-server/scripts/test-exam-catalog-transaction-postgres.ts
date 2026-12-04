import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.DB_POOL_MAX, "1");
// A regression must fail quickly instead of hanging behind its own transaction.
process.env.DB_CONNECT_TIMEOUT_MS = "750";

test("catalog validation uses the active transaction with a single-connection pool", { timeout: 10_000 }, async () => {
  const { db, pool, catalogOptionsTable } = await import("@workspace/db");
  const { rejectInvalidExamScores } = await import("../src/lib/examCatalog");
  const { EXAM_DEFAULTS } = await import("@workspace/api-zod/exams");
  const identity = await pool.query("SELECT current_database() name,current_user role");
  assert.deepEqual(identity.rows[0], { name: "fasos_apply_local", role: "fas_migrator" });
  assert.equal(pool.options.max, 1);
  const run = randomUUID(), rollback = new Error("synthetic rollback after checks");
  let status = 200, payload: any;
  const res = { status(code: number) { status = code; return this; }, json(body: any) { payload = body; return this; } } as any;
  try {
    await assert.rejects(db.transaction(async tx => {
      await tx.insert(catalogOptionsTable).values([
        { category: "grading_systems", value: `TEST-TX-GRADE-${run}`, isActive: true, metadata: { schemaVersion: 1, scale: 7, min: 0, max: 7, step: 0.01 } },
        { category: "exams", value: `TEST-TX-EXAM-${run}`, isActive: true, metadata: { ...EXAM_DEFAULTS[0].metadata, code: "TEST_TX_SCORE" } },
      ]);
      // These rules are uncommitted. A global DB read would both miss them and
      // wait for the only connection, which is already owned by this tx.
      assert.equal(await rejectInvalidExamScores(res, { gpa: "6.5 / 7", languageScore: "TEST_TX_SCORE 7.5" }, undefined, tx), false);
      assert.equal(status, 200); assert.equal(payload, undefined);
      assert.equal(await rejectInvalidExamScores(res, { gpa: "7.01 / 7" }, undefined, tx), true);
      assert.equal(status, 422); assert.equal(payload.code, "GPA_INVALID");
      assert.equal(await rejectInvalidExamScores(res, { languageScore: "TEST_TX_SCORE 19" }, undefined, tx), true);
      assert.equal(status, 422); assert.equal(payload.code, "EXAM_SCORE_INVALID");
      assert.equal(pool.waitingCount, 0, "validation must not request a second connection");
      throw rollback;
    }), error => error === rollback);
    const leftover = await pool.query("SELECT count(*)::int n FROM catalog_options WHERE value IN ($1,$2)", [`TEST-TX-GRADE-${run}`, `TEST-TX-EXAM-${run}`]);
    assert.equal(leftover.rows[0].n, 0);
  } finally { await pool.end(); }
});
