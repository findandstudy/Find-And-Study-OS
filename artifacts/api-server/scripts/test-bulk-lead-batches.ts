import test from "node:test";
import assert from "node:assert/strict";
import { importLeadBatches } from "../../edcons/src/lib/bulkLeadImport";

test("401 rows use sequential 200/200/1 requests and aggregate errors", async () => {
  const calls: number[][] = [];
  const accepted: number[] = [];
  let active = 0;
  const result = await importLeadBatches(Array.from({ length: 401 }, (_, i) => i), async batch => {
    assert.equal(active++, 0);
    await new Promise(resolve => setImmediate(resolve));
    calls.push(batch);
    active--;
    return { success: batch.length - 1, errors: ["synthetic duplicate"] };
  }, count => accepted.push(count));
  assert.deepEqual(calls.map(batch => batch.length), [200, 200, 1]);
  assert.deepEqual(calls.flat(), Array.from({ length: 401 }, (_, i) => i));
  assert.deepEqual(accepted, [200, 400, 401]);
  assert.deepEqual(result, { success: 398, errors: 3 });
});

test("transport failure stops further batches; retry excludes acknowledged rows", async () => {
  const rows = Array.from({ length: 401 }, (_, i) => i);
  let processed = 0, calls = 0;
  await assert.rejects(importLeadBatches(rows, async batch => {
    if (++calls === 2) throw new Error("connection interrupted");
    return { success: batch.length };
  }, count => { processed = count; }), /connection interrupted/);
  assert.equal(processed, 200);
  assert.equal(calls, 2);
  const retried: number[] = [];
  await importLeadBatches(rows.slice(processed), async batch => {
    retried.push(...batch);
    return { success: batch.length };
  });
  assert.deepEqual(retried, rows.slice(200));
});
