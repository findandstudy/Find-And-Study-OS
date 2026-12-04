import assert from "node:assert/strict";
import { test } from "node:test";
import { splitEvenMoneyInstallments } from "../src/lib/moneyInstallments";

for (const [total, firstAmount, secondAmount] of [
  [0.01, "0.01", "0.00"],
  [0.02, "0.01", "0.01"],
  [0.03, "0.02", "0.01"],
  [3.33, "1.67", "1.66"],
  [100, "50.00", "50.00"],
  [100.01, "50.01", "50.00"],
  [1000.55, "500.28", "500.27"],
] as const) {
  test(`50/50 installments conserve ${total} without independently rounding both halves`, () => {
    const actual = splitEvenMoneyInstallments(total);
    assert.deepEqual(actual, { firstAmount, secondAmount });
    assert.equal(
      Math.round(Number(actual.firstAmount) * 100) + Math.round(Number(actual.secondAmount) * 100),
      Math.round(total * 100),
    );
  });
}

test("invalid or unrepresentable amounts cannot create a misleading schedule", () => {
  for (const value of [0, -1, NaN, Infinity, -Infinity, Number.MAX_VALUE, 0.001, 1.005, 3.333]) {
    assert.throws(() => splitEvenMoneyInstallments(value), RangeError);
  }
});
