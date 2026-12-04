/** Monetary projections never imply an exchange rate. Missing staff currency
 * retains the historical commission-currency fallback. */
export type CurrencyAmounts = Record<string, number>;
export function financeCurrency(value: unknown): string {
  const code = String(value ?? "USD").trim().toUpperCase();
  return /^[A-Z]{2,5}$/.test(code) ? code : "USD";
}
export function addCurrencyAmount(target: CurrencyAmounts, currency: unknown, amount: number): void {
  const code = financeCurrency(currency);
  target[code] = (target[code] ?? 0) + amount;
}
export function mergeCurrencyAmounts(target: CurrencyAmounts, source: CurrencyAmounts): CurrencyAmounts {
  for (const [code, amount] of Object.entries(source)) addCurrencyAmount(target, code, amount);
  return target;
}
export function singleCurrencyAmount(amounts: CurrencyAmounts): number | null {
  const values = Object.values(amounts);
  return values.length > 1 ? null : values[0] ?? 0;
}
export function commissionNetByCurrency(commission: {
  currency?: unknown; staffCommissionCurrency?: unknown;
  universityCommissionAmount?: unknown; agentCommissionAmount?: unknown;
  subAgentCommissionAmount?: unknown; staffCommissionAmount?: unknown;
}): CurrencyAmounts {
  const number = (value: unknown) => parseFloat(String(value ?? 0)) || 0;
  const result: CurrencyAmounts = {};
  addCurrencyAmount(result, commission.currency, number(commission.universityCommissionAmount)
    - number(commission.agentCommissionAmount) - number(commission.subAgentCommissionAmount));
  const staff = number(commission.staffCommissionAmount);
  if (staff !== 0) addCurrencyAmount(result, commission.staffCommissionCurrency || commission.currency, -staff);
  return result;
}
/** Currency signatures sort before amounts: unlike currencies are never ranked
 * by summing their nominal values. */
export function compareCurrencyAmounts(a: CurrencyAmounts, b: CurrencyAmounts): number {
  const keysA = Object.keys(a).sort(), keysB = Object.keys(b).sort();
  const signature = keysA.join(",").localeCompare(keysB.join(","));
  if (signature) return signature;
  for (const code of keysA) if (a[code] !== b[code]) return a[code] - b[code];
  return 0;
}
