import { courseFinderParameterCacheKey } from "./courseFinderFilterCache";

const COURSE_FINDER_LIST_KEYS = [
  "programId",
  "country",
  "city",
  "universityType",
  "universityId",
  "level",
  "language",
  "field",
  "publicCollection",
  "intake",
  "universityStatus",
  "feeMin",
  "feeMax",
  "feePeriod",
  "enrollmentFee",
  "search",
  "sort",
  "page",
  "limit",
  "projection",
] as const;

/** Stable, bounded key for role-scoped Course Finder list caching. */
export function courseFinderListCacheKey(
  params: Record<string, string | undefined>,
): string {
  return courseFinderParameterCacheKey(COURSE_FINDER_LIST_KEYS, params);
}

/** Keep cached response shapes isolated across every private-field boundary. */
export function courseFinderVisibilityCacheKey(visibility: {
  contacts: boolean;
  internalFees: boolean;
  serviceFee: boolean;
}): string {
  return [
    visibility.contacts,
    visibility.internalFees,
    visibility.serviceFee,
  ].map(value => value ? "1" : "0").join("");
}
