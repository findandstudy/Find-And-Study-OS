/** Parse an entire positive int4 key. Never truncate, round or coerce a list. */
export function recordId(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? id : null;
}

export function recordIds(values: unknown, max = 2000): number[] | null {
  if (!Array.isArray(values) || !values.length || values.length > max) return null;
  const ids = new Set<number>();
  for (const value of values) {
    const id = recordId(value);
    if (id === null) return null;
    ids.add(id);
  }
  return [...ids].sort((a, b) => a - b);
}
