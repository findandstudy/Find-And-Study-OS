import { catalogOptionsTable, db, universitiesTable, type CatalogOption } from "@workspace/db";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { AuditTransaction } from "./transactionAudit";

type UniversityTypeOption = Pick<CatalogOption, "value" | "metadata" | "isActive">;

function typeKey(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function universityTypeOptions(executor: Pick<typeof db, "select"> = db, includeInactive = false) {
  return executor.select({
    id: catalogOptionsTable.id,
    value: catalogOptionsTable.value,
    sortOrder: catalogOptionsTable.sortOrder,
    metadata: catalogOptionsTable.metadata,
    isActive: catalogOptionsTable.isActive,
  }).from(catalogOptionsTable).where(and(
    eq(catalogOptionsTable.category, "university_type"),
    includeInactive ? undefined : eq(catalogOptionsTable.isActive, true),
  )).orderBy(catalogOptionsTable.sortOrder, catalogOptionsTable.id);
}

export function createUniversityTypeCatalog(options: readonly UniversityTypeOption[]) {
  const knownKeys = new Set(options.map(option => typeKey(option.value)));
  const names = new Map<string, string>();
  for (const option of options) {
    const key = typeKey(option.value);
    if (option.isActive && key && !names.has(key)) names.set(key, option.value);
  }

  // An explicit catalogue name takes precedence over an alias, including
  // inactive types. An alias shared by several types is unresolved.
  const byKey = new Map<string, string | null>(names);
  for (const option of options) {
    if (!option.isActive || names.get(typeKey(option.value)) !== option.value) continue;
    const aliases = option.metadata?.aliases;
    if (!Array.isArray(aliases)) continue;
    for (const alias of aliases) {
      const key = typeKey(alias);
      if (!key || knownKeys.has(key)) continue;
      const current = byKey.get(key);
      byKey.set(key, current === undefined || current === option.value ? option.value : null);
    }
  }

  return { values: [...names.values()], byKey };
}

export type UniversityTypeCatalog = ReturnType<typeof createUniversityTypeCatalog>;

export async function loadUniversityTypeCatalog(tx?: AuditTransaction): Promise<UniversityTypeCatalog> {
  const query = universityTypeOptions(tx, true);
  return createUniversityTypeCatalog(await (tx ? query.for("share") : query));
}

export function resolveUniversityType(value: unknown, catalog: UniversityTypeCatalog): string | null {
  return catalog.byKey.get(typeKey(value)) ?? null;
}

export class UniversityTypeSelectionError extends Error {
  readonly code = "INVALID_UNIVERSITY_TYPE";

  constructor() {
    super("Select a university type from the catalog.");
  }
}

export function universityTypeForWrite(value: unknown, catalog: UniversityTypeCatalog): string | null {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  const selected = resolveUniversityType(value, catalog);
  if (selected === null) throw new UniversityTypeSelectionError();
  return selected;
}

export async function universityTypeFilter(values: readonly string[], catalog: UniversityTypeCatalog) {
  const selected = new Set(values.map(value => resolveUniversityType(value, catalog)).filter((value): value is string => value !== null));
  if (selected.size === 0) return sql`false`;

  // Use the same Unicode matching for filters and display, regardless of the
  // database collation. The results still filter on the stored column in SQL.
  const storedTypes = await db.selectDistinct({ value: universitiesTable.universityType }).from(universitiesTable)
    .where(isNotNull(universitiesTable.universityType));
  const matching = new Set(selected);
  for (const { value } of storedTypes) {
    const canonical = resolveUniversityType(value, catalog);
    if (value !== null && canonical !== null && selected.has(canonical)) matching.add(value);
  }
  return inArray(universitiesTable.universityType, [...matching]);
}
