import { createHash } from "node:crypto";

export const assignmentFields = ["nationality", "residenceCountry", "residenceCity", "targetCountry", "targetCity"] as const;
export type AssignmentField = typeof assignmentFields[number];
export type AssignmentCriteria = { version: 2; filters: Partial<Record<AssignmentField, string[]>> };
export type AssignmentMapping = { countries: "nationality" | "residenceCountry" | "targetCountry"; cities: "residenceCity" | "targetCity" };

export function parseAssignmentCriteria(value: unknown): AssignmentCriteria {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_ASSIGNMENT_CRITERIA");
  const input = value as Record<string, unknown>;
  if (input.version !== 2 || Object.keys(input).some(key => !["version", "filters"].includes(key))) throw new Error("INVALID_ASSIGNMENT_CRITERIA");
  if (!input.filters || typeof input.filters !== "object" || Array.isArray(input.filters)) throw new Error("INVALID_ASSIGNMENT_CRITERIA");
  const filters: AssignmentCriteria["filters"] = {};
  for (const [field, values] of Object.entries(input.filters)) {
    if (!(assignmentFields as readonly string[]).includes(field) || !Array.isArray(values) || values.length > 200 ||
      values.some(value => typeof value !== "string" || !value.trim() || value.length > 200)) throw new Error("INVALID_ASSIGNMENT_CRITERIA");
    filters[field as AssignmentField] = [...new Set(values.map(value => value.trim()))];
  }
  return { version: 2, filters };
}

export function mapLegacyAssignment(rule: { countries: string[]; cities: string[]; criteria?: unknown }, mapping: unknown): AssignmentCriteria {
  if (rule.criteria != null) throw new Error("ASSIGNMENT_ALREADY_CONVERTED");
  const map = mapping as AssignmentMapping | undefined;
  if (!map || !["nationality", "residenceCountry", "targetCountry"].includes(map.countries) ||
    !["residenceCity", "targetCity"].includes(map.cities)) throw new Error("INVALID_ASSIGNMENT_MAPPING");
  return parseAssignmentCriteria({ version: 2, filters: { [map.countries]: rule.countries, [map.cities]: rule.cities } });
}

/** Optimistic preview binding, not an authorization token. Authority is checked by the route. */
export function assignmentPreviewHash(rule: unknown, criteria: AssignmentCriteria): string {
  return createHash("sha256").update(JSON.stringify({ rule, criteria })).digest("hex");
}

export function matchAssignmentCriteria(criteria: AssignmentCriteria, facts: Partial<Record<AssignmentField, string | null | undefined>>): boolean {
  return assignmentFields.every(field => {
    const values = criteria.filters[field] || [];
    if (!values.length) return true;
    const fact = facts[field];
    if (!fact) return false;
    // The existing target-country multi-select persists comma-separated labels.
    // Also retain the complete label for catalog names containing punctuation.
    const actual = [fact, ...(field === "targetCountry" ? fact.split(/,|;|\|/) : [])]
      .map(value => value.trim().normalize("NFKC").toLowerCase());
    return values.some(value => actual.includes(value.trim().normalize("NFKC").toLowerCase()));
  });
}
