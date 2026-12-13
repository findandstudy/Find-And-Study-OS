import { fixtureSession } from "./privileged-write-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");

test("staff payouts serialize balances, replay exact requests and roll back on audit failure", { timeout: 60000 }, async (t) => {
  const { db, pool, usersTable, commissionsTable } = await import("@workspace/db");
  const { rows } = await pool.query("SELECT current_database() name,current_user role");
  assert.deepEqual(rows[0], { name: "fasos_apply_local", role: "fas_migrator" });
  const [actor] = await db.insert(usersTable).values({ email: `payout-actor-${randomUUID()}@findandstudy.com`, role: "super_admin", isActive: true }).returning();
  const session = await fixtureSession(actor);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = actor as any; req.cookies = session.cookies; next(); });
  app.use("/api", (await import("../src/routes/finance")).default);
  app.use((_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(500).json({ error: "fixture_failure" }); });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  async function fixture() {
    const [staff] = await db.insert(usersTable).values({ email: `payout-staff-${randomUUID()}@findandstudy.com`, role: "staff", isActive: true }).returning();
    const [commission] = await db.insert(commissionsTable).values({ staffUserId: staff.id, staffCommissionAmount: "100.00", staffCommissionCurrency: "USD", currency: "USD", universityCommissionAmount: "200.00", status: "confirmed", season: "TEST-PAYOUT-2099", confirmedAt: new Date("2099-01-01") }).returning();
    return { staff, commission };
  }
  async function request(staffUserId: number, amount: number, key?: string, transactionDate = "2099-01-02") {
    const response = await fetch(origin + "/api/finance/staff-commission-payment", { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify({ staffUserId, amount, currency: "USD", transactionDate }) });
    return { status: response.status, body: await response.json() as any };
  }
  async function balance(commissionId: number) {
    return (await pool.query("SELECT count(*)::int count,coalesce(sum(amount),0)::text paid FROM staff_commission_payouts WHERE commission_id=$1 AND deleted_at IS NULL", [commissionId])).rows[0];
  }
  try {
    await t.test("different concurrent keys cannot pay 120 against entitlement 100", async () => {
      const { staff, commission } = await fixture();
      // Controlled interleaving: hold the first ledger insert briefly after
      // the balance read. Without a business lock both callers see 100 due.
      const name = "test_payout_delay_" + randomUUID().replaceAll("-", "");
      await pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.15); RETURN NEW; END $$; CREATE TRIGGER ${name} BEFORE INSERT ON staff_commission_payouts FOR EACH ROW WHEN (NEW.created_by=${actor.id}) EXECUTE FUNCTION ${name}()`);
      try {
        const values = await Promise.all([request(staff.id, 60, randomUUID()), request(staff.id, 60, randomUUID())]);
        const ledger = await balance(commission.id);
        t.diagnostic(JSON.stringify({ scenario: "different-concurrent-keys", statuses: values.map(row => row.status).sort(), ledger }));
        assert.deepEqual(values.map(row => row.status).sort(), [201, 400]);
        assert.deepEqual(ledger, { count: 1, paid: "60.00" });
      } finally {
        await pool.query(`DROP TRIGGER ${name} ON staff_commission_payouts; DROP FUNCTION ${name}()`);
      }
    });
    await t.test("exact concurrent retry pays once; changed payload with same key is 409", async () => {
      const { staff, commission } = await fixture();
      const key = randomUUID();
      const values = await Promise.all([request(staff.id, 20, key), request(staff.id, 20, key)]);
      t.diagnostic(JSON.stringify({ scenario: "same-key-retry", statuses: values.map(row => row.status).sort(), ledger: await balance(commission.id) }));
      assert.deepEqual(values.map(row => row.status).sort(), [200, 201]);
      assert.equal(values.filter(row => row.body.replayed === true).length, 1);
      assert.deepEqual(await balance(commission.id), { count: 1, paid: "20.00" });
      assert.equal((await request(staff.id, 21, key)).status, 409);
      assert.deepEqual(await balance(commission.id), { count: 1, paid: "20.00" });
    });
    await t.test("audit failure rolls money and replay receipt back; retry succeeds once", async () => {
      const { staff, commission } = await fixture();
      const name = "test_payout_" + randomUUID().replaceAll("-", "");
      const key = randomUUID();
      const before = Number((await pool.query("SELECT count(*)::int count FROM finance_mutation_requests WHERE created_by=$1", [actor.id])).rows[0].count);
      await pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TEST_PAYOUT_AUDIT_FAILURE'; END $$; CREATE TRIGGER ${name} BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.user_id=${actor.id} AND NEW.action='create_staff_commission_payment') EXECUTE FUNCTION ${name}()`);
      try {
        const failure = await request(staff.id, 25, key);
        const ledger = await balance(commission.id);
        t.diagnostic(JSON.stringify({ scenario: "audit-failure", status: failure.status, ledger }));
        assert.equal(failure.status, 500);
        assert.deepEqual(ledger, { count: 0, paid: "0" });
        assert.equal(Number((await pool.query("SELECT count(*)::int count FROM finance_mutation_requests WHERE created_by=$1", [actor.id])).rows[0].count), before);
      } finally {
        await pool.query(`DROP TRIGGER ${name} ON audit_logs; DROP FUNCTION ${name}()`);
      }
      assert.equal((await request(staff.id, 25, key)).status, 201);
      assert.deepEqual(await balance(commission.id), { count: 1, paid: "25.00" });
    });
    await t.test("invalid date and subcent amount cannot leave money or audit rows", async () => {
      const { staff, commission } = await fixture();
      const before = Number((await pool.query("SELECT count(*)::int count FROM audit_logs WHERE user_id=$1", [actor.id])).rows[0].count);
      assert.equal((await request(staff.id, 1, randomUUID(), "bad-date")).status, 400);
      assert.equal((await request(staff.id, 0.001, randomUUID())).status, 400);
      assert.deepEqual(await balance(commission.id), { count: 0, paid: "0" });
      assert.equal(Number((await pool.query("SELECT count(*)::int count FROM audit_logs WHERE user_id=$1", [actor.id])).rows[0].count), before);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await session.close();
    await pool.end();
  }
});
