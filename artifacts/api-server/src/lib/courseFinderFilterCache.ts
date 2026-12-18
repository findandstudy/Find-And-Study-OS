import { createHash } from "node:crypto";

const COURSE_FINDER_FILTER_KEYS = [
  "country",
  "city",
  "universityType",
  "universityId",
  "level",
  "language",
  "field",
  "publicCollection",
  "feeMin",
  "feeMax",
  "feePeriod",
  "enrollmentFee",
  "search",
] as const;

export function courseFinderFilterCacheKey(
  params: Record<string, string | undefined>,
): string {
  return courseFinderParameterCacheKey(COURSE_FINDER_FILTER_KEYS, params);
}

export function courseFinderParameterCacheKey(keys: readonly string[], params: Record<string, string | undefined>): string {
  return keys.map((key) => [
    key,
    (params[key] ?? "").trim(),
  ])
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}=${value.length <= 300 ? encodeURIComponent(value)
      : "#" + createHash("sha256").update(value).digest("hex")}`)
    .join("&");
}
const multiValueFilters = ["country", "city", "universityType", "universityId", "level", "language", "field"];
const singleValueFilters = ["programId", "locale", "search", "intake", "universityStatus", "feeMin", "feeMax", "feePeriod", "enrollmentFee", "sort", "page", "limit", "scope", "publicCollection"];
const maxMultiValueLength = 4096;

function isCatalogueId(value: string) {
  return /^\d{1,10}$/.test(value) && Number(value) > 0 && Number(value) <= 2_147_483_647;
}

/** Parse once so query validation, cache keys and SQL use the same input. */
export function parseCourseFinderFilters(query: Record<string, unknown>): Record<string, string | undefined> | null {
  const result: Record<string, string | undefined> = {};
  for (const key of multiValueFilters) {
    const input = query[key];
    if (input === undefined) continue;
    const parts = Array.isArray(input) ? input : [input];
    if (parts.length > 500 || parts.some(value => typeof value !== "string")) return null;
    const csv = parts.join(",");
    if (csv.length > maxMultiValueLength) return null;
    const values = [...new Set(csv.split(",").map(value => value.trim()).filter(Boolean))].sort();
    if (values.length > 500 || (key === "universityId" && values.some(value => !isCatalogueId(value)))) return null;
    if (values.length) result[key] = values.join(",");
  }
  for (const key of singleValueFilters) {
    const input = query[key];
    if (input === undefined) continue;
    if (typeof input !== "string" || input.length > (key === "search" ? 1000 : 300)) return null;
    const value = input.trim();
    if (value && key === "programId" && !isCatalogueId(value)) return null;
    if (value) result[key] = value;
  }
  if (result.feePeriod !== undefined && result.feePeriod !== "full-program") return null;
  if (result.publicCollection !== undefined &&
      (result.publicCollection !== "medicine-dentistry" || result.scope?.toLowerCase() !== "public")) return null;
  return result;
}
