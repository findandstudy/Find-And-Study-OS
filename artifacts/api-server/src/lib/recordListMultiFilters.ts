import { inArray, sql, type SQL } from "drizzle-orm";

/** Optional JSON parameter so complete labels (including commas) round-trip. */
export function readRecordListFilters<K extends string>(raw: unknown, keys: readonly K[]): Partial<Record<K, string[]>> | null {
  if (raw === undefined) return {};
  if (typeof raw !== "string" || raw.length > 8192) return null;
  try {
    const input: unknown = JSON.parse(raw);
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const filters: Partial<Record<K, string[]>> = {};
    for (const [key, values] of Object.entries(input)) {
      if (!keys.includes(key as K) || !Array.isArray(values) || values.length > 100 ||
        values.some(value => typeof value !== "string" || !value.trim() || value.length > 250 || value.includes("\0"))) return null;
      if ((key === "assignment" || key === "universityId") && values.some(value => {
        if (key === "assignment" && ["mine", "unassigned", "mine_unassigned"].includes(value)) return false;
        return !/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2_147_483_647;
      })) return null;
      if (values.length) filters[key as K] = [...new Set<string>(values)];
    }
    return filters;
  } catch {
    return null;
  }
}

export function recordAssignmentOptions(values: string[], currentUserId: number, assignedTo: (id: number) => SQL, unassigned: () => SQL): SQL[] {
  const userIds = new Set(values.filter(value => /^\d+$/.test(value)).map(Number));
  if (values.includes("mine") || values.includes("mine_unassigned")) userIds.add(currentUserId);
  const options = [...userIds].map(assignedTo);
  if (values.includes("unassigned") || values.includes("mine_unassigned")) options.push(unassigned());
  return options;
}

/** Some older rows store multiple intakes or destination countries in one cell. */
export function matchesAnyStoredListValue(column: SQL, values: string[]): SQL {
  const exactValue = sql<string>`lower(btrim(entry.value))`;
  const loweredValues = values.map(value => value.toLowerCase());
  return sql`exists (select 1 from unnest(string_to_array(${column}, ',')) as entry(value)
    where ${inArray(exactValue, loweredValues)})`;
}

export function listFacetTokens(rows: { value: string | null }[]): string[] {
  const values = new Set<string>();
  for (const { value } of rows) {
    for (const token of value?.split(",") ?? []) {
      const label = token.trim();
      if (label) values.add(label);
    }
  }
  return [...values].sort((a, b) => a.localeCompare(b));
}
