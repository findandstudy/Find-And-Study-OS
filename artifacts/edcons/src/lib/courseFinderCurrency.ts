export function normalizeCourseFinderCurrency(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim();
  return /^[A-Za-z]{3}$/.test(code) ? code.toUpperCase() : null;
}

export function formatCourseFinderCurrency(
  amount: number | null | undefined,
  value: unknown,
): string {
  const currency = normalizeCourseFinderCurrency(value);
  if (!currency || amount == null || !Number.isFinite(amount)) return "—";

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}
