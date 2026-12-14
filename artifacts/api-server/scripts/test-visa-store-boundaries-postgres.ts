import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { emptyVisaWorkflow } from "@workspace/api-zod";
import { emptyVisaCatalog } from "../src/lib/visaPreparation/catalog";

test("isolated visa database protects tenant, revision and rollback", async t => {
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
  assert.equal(process.env.DATABASE_URL, "postgresql://fas_app@127.0.0.1:5437/fasos_visa_workflow_test");
  const { readVisaCatalog, writeVisaCatalog, visaTransaction, visaDisposableWorkflowEnvironment } =
    await import("../src/lib/visaPreparation/store");
  assert.equal(visaDisposableWorkflowEnvironment(process.env), true);
  const { readVisaWorkflow, writeVisaWorkflow } = await import("../src/lib/visaPreparation/workflowStore");
  const { pool } = await import("@workspace/db");
  t.after(async () => { await pool.end(); });
  const a = randomUUID(), b = randomUUID();
  process.env.WORK_PIPELINES_TENANT_ID = a;
  const state = emptyVisaWorkflow(), catalog = emptyVisaCatalog();
  await t.test("a bare connection cannot use the stores or supply an alternate tenant", async () => {
    const raw = await pool.connect();
    try {
      await assert.rejects(readVisaCatalog(raw, a), /visa_scope_mismatch/);
      await assert.rejects(writeVisaWorkflow(raw, a, 0, state, 1, "rules"), /visa_scope_mismatch/);
    } finally { raw.release(); }
    await visaTransaction(async (c, tenant) => {
      assert.equal(tenant, a);
      await assert.rejects(writeVisaCatalog(c, b, 0, catalog), /visa_scope_mismatch/);
      await assert.rejects(readVisaWorkflow(c, b), /visa_scope_mismatch/);
      await assert.rejects(writeVisaWorkflow(c, b, 0, state, 1, "rules"), /visa_scope_mismatch/);
      await assert.rejects(writeVisaWorkflow(c, a, 0, state, 0, "rules"), /forbidden/);
      assert.equal(await writeVisaCatalog(c, a, 0, catalog), 1);
      assert.equal(await writeVisaWorkflow(c, a, 0, state, 1, "rules"), 1);
    });
  });
  await t.test("a different tenant sees no rows and cannot overwrite the first with a direct statement", async () => {
    process.env.WORK_PIPELINES_TENANT_ID = b;
    try {
      await visaTransaction(async (c, tenant) => {
        assert.equal(tenant, b);
        assert.equal((await readVisaCatalog(c, b)).revision, 0);
        assert.equal((await readVisaWorkflow(c, b)).revision, 0);
        assert.equal((await c.query("UPDATE visa_preparation.catalogs SET revision=9 WHERE tenant_id=$1", [a])).rowCount, 0);
        assert.equal((await c.query("SELECT * FROM visa_preparation.workflow_receipts")).rowCount, 0);
        assert.equal(await writeVisaWorkflow(c, b, 0, state, 2, "rules"), 1);
      });
    } finally { process.env.WORK_PIPELINES_TENANT_ID = a; }
    assert.equal((await pool.query("SELECT * FROM visa_preparation.workflow_states")).rowCount, 0);
  });
  await t.test("a single concurrent update wins and receipt failure rolls back both stores", async () => {
    const result = await Promise.allSettled([1, 2].map(id =>
      visaTransaction((c, tenant) => writeVisaWorkflow(c, tenant, 1, state, id, "rules"))));
    assert.equal(result.filter(r => r.status === "fulfilled" && r.value === 2).length, 1);
    assert.equal(result.filter(r => r.status === "rejected" && r.reason?.code === "stale_revision").length, 1);
    await assert.rejects(visaTransaction(async (c, tenant) => {
      await writeVisaCatalog(c, tenant, 1, catalog);
      return writeVisaWorkflow(c, tenant, 2, state, 1, "invalid_operation");
    }), { code: "23514" });
    await visaTransaction(async (c, tenant) => {
      assert.equal((await readVisaCatalog(c, tenant)).revision, 1);
      assert.equal((await readVisaWorkflow(c, tenant)).revision, 2);
      assert.equal((await c.query("SELECT revision FROM visa_preparation.workflow_receipts")).rowCount, 2);
    });
  });
});
