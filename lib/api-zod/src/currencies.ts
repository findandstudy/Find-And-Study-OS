/** Optional catalogue currency: never invent USD for missing/invalid values. */
export function normalizeCatalogCurrency(value: unknown): string | null {
    const code = typeof value === "string" ? value.trim() : "";
    return /^[A-Za-z]{3}$/.test(code) ? code.toUpperCase() : null;
}
