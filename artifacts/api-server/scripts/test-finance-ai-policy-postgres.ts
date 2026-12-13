import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");

test("staging policy reads are fresh and transaction-bound", async t => {
  const { db, pool, integrationsTable, pipelineStagesTable, studentsTable, applicationsTable,
    serviceFeesTable, commissionsTable } = await import("@workspace/db");
  assert.deepEqual((await pool.query("SELECT current_database() name,current_user role")).rows[0],
    { name: "fasos_apply_local", role: "fas_migrator" });
  const { loadStageFinance, shouldAutoCancelSiblings } = await import("../src/lib/stageFinance");
  const { syncApplicationFinance } = await import("@workspace/portal-runner");
  const key = "audit_" + randomUUID();
  const [stage] = await db.insert(pipelineStagesTable).values({
    entityType: "application", key, label: "TEST policy", variant: "won", sortOrder: 9971,
    commissionFinanceStatus: "confirmed", serviceFeeFinanceStatus: "potential",
    autoCancelSiblingsOnWon: true,
  }).returning();

  try {
    await t.test("a rollback cannot publish a new policy or hide a committed revocation", async () => {
      const first = (await loadStageFinance())(key);
      assert.deepEqual(first, { commission: "confirmed", serviceFee: "potential", cancelSiblings: true });
      const changes = { commissionFinanceStatus: "excluded", serviceFeeFinanceStatus: "confirmed",
        autoCancelSiblingsOnWon: false };
      const expected = { commission: "excluded", serviceFee: "confirmed", cancelSiblings: false };
      await assert.rejects(db.transaction(async tx => {
        await tx.update(pipelineStagesTable).set(changes).where(eq(pipelineStagesTable.id, stage.id));
        assert.deepEqual((await loadStageFinance(tx, key))(key), expected);
        assert.deepEqual((await loadStageFinance())(key), first);
        throw new Error("TEST ROLLBACK");
      }), /TEST ROLLBACK/);
      assert.deepEqual((await loadStageFinance())(key), first);
      await db.update(pipelineStagesTable).set(changes).where(eq(pipelineStagesTable.id, stage.id));
      assert.deepEqual((await loadStageFinance())(key), expected);
      assert.equal(await shouldAutoCancelSiblings(key), false);
      await assert.rejects(loadStageFinance({ select() { throw new Error("TEST READ FAILURE"); } } as any), /TEST READ FAILURE/);
    });
    await t.test("one projection survives simultaneous retries and preserves collected money", async () => {
      await db.update(pipelineStagesTable).set({ commissionFinanceStatus: "confirmed", serviceFeeFinanceStatus: "confirmed" })
        .where(eq(pipelineStagesTable.id, stage.id));
      const [student] = await db.insert(studentsTable).values({ firstName: "TEST", lastName: key }).returning();
      const [application] = await db.insert(applicationsTable).values({ studentId: student.id, stage: key,
        serviceFeeAmount: 100, commissionRate: 10, tuitionFee: 5000 }).returning();
      const id = application.id;
      const attempts = await Promise.all([1,2,3].map(() => syncApplicationFinance(id)));
      assert.equal(attempts.filter(row => row?.commissionCreated).length, 1);
      assert.equal(attempts.filter(row => row?.serviceFeeCreated).length, 1);
      const read = async () => ({
        commissions: await db.select().from(commissionsTable).where(eq(commissionsTable.applicationId, id)),
        fees: await db.select().from(serviceFeesTable).where(eq(serviceFeesTable.applicationId, id)),
      });
      const before = await read();
      assert.equal(before.commissions.length, 1); assert.equal(before.fees.length, 1);
      assert.equal(Number(before.commissions[0].universityCommissionAmount), 500);
      assert.equal(Number(before.fees[0].totalAmount), 100);
      await db.update(pipelineStagesTable).set({ commissionFinanceStatus: "excluded", serviceFeeFinanceStatus: "excluded" })
        .where(eq(pipelineStagesTable.id, stage.id));
      await assert.rejects(db.transaction(async tx => {
        const changes = await syncApplicationFinance(id, tx);
        assert.equal(changes?.commissionUpdated, true);
        assert.equal(changes?.serviceFeeUpdated, true);
        throw new Error("TEST ROLLBACK");
      }), /TEST ROLLBACK/);
      assert.deepEqual(await read(), before);
      await db.update(commissionsTable).set({ status: "collected_full" }).where(eq(commissionsTable.applicationId, id));
      await db.update(serviceFeesTable).set({ firstInstallmentPaidAt: new Date() }).where(eq(serviceFeesTable.applicationId, id));
      const paid = await read();
      await syncApplicationFinance(id);
      assert.deepEqual(await read(), paid);
    });
    await t.test("rotated and disabled document credentials are checked without any provider calls", async () => {
      process.env.ENCRYPTION_KEY = randomUUID();
      process.env.ANTHROPIC_API_KEY = "test-only-" + randomUUID();
      const { encryptConfig } = await import("../src/lib/encryption");
      const { getDocumentAiConnection } = await import("../src/lib/documentAiConnection");
      const name = "anthropic:" + key;
      const connection = () => getDocumentAiConnection(name, { fallbackToDefault: true });
      await assert.rejects(getDocumentAiConnection(name), /not configured/);
      const [record] = await db.insert(integrationsTable).values({
        name: "TEST credentials", key: name, category: "ai", isEnabled: true,
        config: encryptConfig({ apiKey: randomUUID(), model: "test-first" }),
      }).returning({ id: integrationsTable.id });
      assert.equal((await connection()).model, "test-first");
      const where = eq(integrationsTable.id, record.id);
      await db.update(integrationsTable).set({ config: encryptConfig({ apiKey: randomUUID(), model: "test-second" }) }).where(where);
      assert.equal((await connection()).model, "test-second");
      await db.update(integrationsTable).set({ isEnabled: false }).where(where);
      await assert.rejects(connection(), /unavailable or disabled/);
      await db.update(integrationsTable).set({ isEnabled: true, config: { apiKey: "enc::v1::invalid" } }).where(where);
      await assert.rejects(connection(), /unavailable or disabled/);
      await db.update(integrationsTable).set({ category: "other", config: { apiKey: randomUUID() } }).where(where);
      await assert.rejects(connection(), /unavailable or disabled/);
    });
  } finally { await pool.end(); }
});
