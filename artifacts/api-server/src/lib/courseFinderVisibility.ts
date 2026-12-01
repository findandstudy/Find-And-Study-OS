export type CourseFinderProgramVisibility = {
  contacts: boolean;
  internalFees: boolean;
  serviceFee: boolean;
};

/**
 * Course Finder is rendered by Intl.NumberFormat in several clients. Legacy
 * catalog rows can contain an empty, lower-case, or non-ISO currency value;
 * letting that value cross the API boundary makes one bad card crash the
 * entire React tree with RangeError: Invalid currency code. Keep the catalog
 * row visible and use the platform's safe display currency instead.
 */
export function normalizeCourseFinderCurrency(value: unknown): string {
  const candidate = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!candidate) return "USD";
  try {
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: candidate,
    }).format(0);
    return candidate;
  } catch {
    return "USD";
  }
}

/**
 * Course Finder list rows must never inline the stored university logo.
 * Some legacy records keep a base64 data URL in the database; repeating that
 * payload for every program can turn a 24-row response into multiple megabytes.
 * The dedicated logo route streams or redirects the source once and lets the
 * browser cache it across every card for the same university.
 */
export function courseFinderUniversityLogoUrl(
  universityId: number,
  hasLogo: boolean,
  version?: Date | string | number | null,
): string | null {
  if (!hasLogo) return null;
  const path = `/api/universities/${universityId}/logo`;
  if (version === undefined || version === null || version === "") return path;
  const token = version instanceof Date ? version.getTime().toString(36) : String(version).trim();
  return token ? `${path}?v=${encodeURIComponent(token)}` : path;
}

const CONTACT_FIELDS = [
  "universityContactName",
  "universityContactPhone",
  "universityContactEmail",
] as const;

const INTERNAL_FEE_FIELDS = [
  "commissionRate",
  "applicationFee",
] as const;

/**
 * Removes private Course Finder fields before the response leaves the API.
 * The UI also applies role-based visibility, but this server-side boundary is
 * what prevents students and anonymous visitors from reading values directly.
 */
export function sanitizeCourseFinderProgram<T extends object>(
  row: T,
  visibility: CourseFinderProgramVisibility,
): Partial<T> {
  const result = { ...row } as Record<string, unknown>;
  if ("currency" in result) {
    result.currency = normalizeCourseFinderCurrency(result.currency);
  }
  if (!visibility.contacts) {
    for (const field of CONTACT_FIELDS) delete result[field];
  }
  if (!visibility.internalFees) {
    for (const field of INTERNAL_FEE_FIELDS) delete result[field];
  }
  if (!visibility.serviceFee) {
    delete result.serviceFeeAmount;
  }
  return result as Partial<T>;
}
