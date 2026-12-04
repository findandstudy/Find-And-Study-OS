/** The UI displays stored history unchanged, or a cent-conserving 50/50 draft. */
export function serviceFeeInstallmentPreview(total: number, stored?: {
  total: number;
  first: string | null | undefined;
  second: string | null | undefined;
}): { first: number; second: number } | null {
  if (stored?.total === total && stored.first != null && stored.second != null
    && stored.first !== "" && stored.second !== ""
    && Number.isFinite(Number(stored.first)) && Number.isFinite(Number(stored.second))) {
    return { first: Number(stored.first), second: Number(stored.second) };
  }
  const cents = Math.round(total * 100);
  if (!Number.isFinite(total) || total <= 0 || !Number.isSafeInteger(cents) || cents < 1
    || Math.abs(total * 100 - cents) > Math.max(1e-7, Number.EPSILON * Math.abs(total * 100) * 4)) return null;
  const first = Math.round(cents / 2);
  return { first: first / 100, second: (cents - first) / 100 };
}
