/** Split the existing 50/50 service-fee schedule on its numeric(12,2) scale.
 * Allocate the indivisible cent to the first installment and retain the exact
 * total in the second. Rounding each half independently can overcharge a cent.
 */
export function splitEvenMoneyInstallments(total: number): {
  firstAmount: string;
  secondAmount: string;
} {
  const cents = Math.round(total * 100);
  const tolerance = Math.max(1e-7, Number.EPSILON * Math.abs(total * 100) * 4);
  if (!Number.isFinite(total) || total <= 0 || !Number.isSafeInteger(cents) || cents < 1 || Math.abs(total * 100 - cents) > tolerance) {
    throw new RangeError("A positive representable two-decimal total is required");
  }
  const first = Math.round(cents / 2);
  return {
    firstAmount: (first / 100).toFixed(2),
    secondAmount: ((cents - first) / 100).toFixed(2),
  };
}
