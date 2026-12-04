import assert from "node:assert/strict";
import { test } from "node:test";
import { serviceFeeInstallmentPreview } from "../src/lib/serviceFeeInstallmentPreview";

test("new fee previews retain the total when a cent cannot be divided", () => {
  assert.deepEqual(serviceFeeInstallmentPreview(3.33), { first: 1.67, second: 1.66 });
  assert.deepEqual(serviceFeeInstallmentPreview(0.01), { first: 0.01, second: 0 });
  assert.deepEqual(serviceFeeInstallmentPreview(100), { first: 50, second: 50 });
  assert.equal(serviceFeeInstallmentPreview(0.001), null);
});

test("stored historical installments, including zero, are shown without being rewritten", () => {
  assert.deepEqual(serviceFeeInstallmentPreview(3.33, { total: 3.33, first: "1.67", second: "1.67" }), { first: 1.67, second: 1.67 });
  assert.deepEqual(serviceFeeInstallmentPreview(10, { total: 10, first: "0.00", second: "10.00" }), { first: 0, second: 10 });
  assert.deepEqual(serviceFeeInstallmentPreview(3.35, { total: 3.33, first: "1.67", second: "1.67" }), { first: 1.68, second: 1.67 });
});
