import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  installOperationalConsoleProtection,
  runWithOperationalTrace,
  setOperationalLogTestSink,
} from "../src/lib/operationalLog";

async function capture(run: (rows: Record<string, unknown>[]) => Promise<void>) {
  const rows: Record<string, unknown>[] = [];
  const restore = setOperationalLogTestSink(row => rows.push(row));
  const unprotect = installOperationalConsoleProtection();
  try { await run(rows); } finally { unprotect(); restore(); }
}

test("pool events only expose fixed counters, trace and route group", async () => {
  await capture(async rows => {
    const privateText = "SELECT private-SECRET@example.invalid";
    const data = Object.defineProperty({ waitingCount: 4, totalCount: -1, max: privateText,
      sql: privateText, area: privateText, traceId: privateText }, "idleCount", {
      get() { throw new Error("getter was called"); },
    });
    const id = runWithOperationalTrace(traceId => {
      console.warn("db.pool_pressure", data);
      console.warn("db.read_retry", { attempt: 1, code: privateText, message: privateText });
      return traceId;
    }, "/api/webinars/" + privateText);
    runWithOperationalTrace(() => console.warn("[csrf] " + privateText), "/api/webinars-SECRET");
    assert.deepEqual(rows[0], { event: "db.pool_pressure", waitingCount: 4, traceId: id, area: "webinars" });
    assert.deepEqual(rows[1], { event: "db.read_retry", attempt: 1, traceId: id, area: "webinars" });
    assert.equal(rows[2].component, "csrf");
    assert.equal(rows[2].area, undefined);
    assert.equal(JSON.stringify(rows).includes("SECRET"), false);
  });
});

test("disposable pg-pool distinguishes idle handoff, real exhaustion and retries", async t => {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
  const max = 6;
  process.env.DB_POOL_MAX = String(max);
  process.env.DB_POOL_WAIT_WARN = "3";
  process.env.DB_QUERY_RETRIES = "2";
  process.env.DB_RETRY_BASE_MS = "1";
  const { pool, runWithDbRequestMetrics, getDbRequestMetricsSnapshot } = await import("@workspace/db");
  t.after(() => pool.end());
  const warm = await Promise.all(Array.from({ length: max }, () => pool.connect()));
  warm.forEach(client => client.release());
  await capture(async rows => {
    const burst = Array.from({ length: max }, () => pool.query("select 1"));
    assert.ok(pool.waitingCount >= 3 && pool.idleCount === max, "reproduce the pg-pool handoff window");
    await Promise.all(burst);
    await nextTurn();
    assert.deepEqual(rows, [], "idle handoffs must not warn or consume the throttle");

    const held = await Promise.all(Array.from({ length: max }, () => pool.connect()));
    const waiting: Promise<unknown>[] = [];
    try {
      waiting.push(pool.query("select 1"), pool.query("select 2"));
      await nextTurn();
      assert.equal(rows.length, 0, "below the configured queue threshold");
      const traceId = await runWithDbRequestMetrics(async () => {
        const trace = runWithOperationalTrace(id => {
          waiting.push(pool.connect().then(client => client.release()));
          return id;
        }, "/api/course-finder");
        await nextTurn();
        assert.equal(getDbRequestMetricsSnapshot()?.poolPressure, true);
        return trace;
      });
      assert.equal(getDbRequestMetricsSnapshot(), null);
      assert.deepEqual(rows[0], { event: "db.pool_pressure", waitingCount: 3,
        totalCount: max, idleCount: 0, max, area: "course-finder", traceId });
      waiting.push(pool.query("select 3"));
      await nextTurn();
      assert.equal(rows.length, 1, "do not repeat the same warning inside 10 seconds");
    } finally {
      held.forEach(client => client.release());
      await Promise.all(waiting);
    }
    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, max);
  });

  await capture(async rows => {
    const connect = pool.connect;
    let failures = 0;
    // Fail a single checkout before any statement reaches PostgreSQL.
    function failOnce() {
      pool.connect = ((callback: (error: Error) => void) => {
        pool.connect = connect;
        failures++;
        process.nextTick(callback, Object.assign(new Error("connection terminated SECRET"), { code: "ECONNRESET" }));
      }) as typeof pool.connect;
    }
    try {
      failOnce();
      await runWithDbRequestMetrics(async () => {
        const result = await pool.query("select 1 as n /* SECRET */");
        assert.equal(result.rows[0].n, 1);
        assert.equal(getDbRequestMetricsSnapshot()?.retryCount, 1);
      });
      assert.equal(rows[0].event, "db.read_retry");
      assert.equal(rows[0].code, "ECONNRESET");
      assert.equal(rows[0].attempt, 1);
      assert.equal(JSON.stringify(rows).includes("SECRET"), false);
      failOnce();
      await assert.rejects(pool.query("insert into nonexistent_fixture values (1)"), { code: "ECONNRESET" });
      assert.equal(failures, 2);
      assert.equal(rows.length, 1, "writes must not be retried");
    } finally { pool.connect = connect; }
  });
});
