/** Safe display fallback only: this does not convert prices or mutate catalog rows. */
export function normalizeCourseFinderCurrency(value: unknown): string {
  const candidate = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!candidate) return "USD";
  try {
    new Intl.NumberFormat("en-US", { style: "currency", currency: candidate }).format(0);
    return candidate;
  } catch {
    return "USD";
  }
}
