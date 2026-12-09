import {
  partnerCatalogueLevel, programmeAdmissionFields, programmeAdmissionValues, programmePolicyDetails,
  programmePolicyFromDetails, programmeSourceLines, publishedProgrammeAdmission, publishedProgrammeAdmissionKey,
  publishedProgrammeAdmissionSource, type PartnerCatalogue, type PartnerIntakeView, type PartnerProgrammePolicyValues,
  type PublishedProgrammeRules,
} from "@workspace/api-zod/university-partner-intake";
import type { UniversityOnboardingEntry } from "@workspace/db";
import { matchPartnerProgrammes } from "./universityPartnerCatalogPreview";
import { normalizePartnerCatalogueDetails } from "./universityPartnerCatalogue";

function admissionRules(
  values: PartnerProgrammePolicyValues, level: NonNullable<ReturnType<typeof partnerCatalogueLevel>>, catalogue: PartnerCatalogue,
  review: PublishedProgrammeRules["review"] = [],
): PublishedProgrammeRules {
  const canonical = {};
  for (const field of programmeAdmissionFields) {
    if (values[field] === undefined) continue;
    const details = normalizePartnerCatalogueDetails(programmePolicyDetails(values, field, level), catalogue);
    Object.assign(canonical, programmePolicyFromDetails(details, field, level));
  }
  return { values: programmeAdmissionValues.parse(canonical), review };
}

export function prepareProgrammeAdmissionPublication(input: {
  view: PartnerIntakeView; catalogue: PartnerCatalogue; universityId: number; academicYear: number; revision: number;
  publishedAt: Date; actorId: number;
}) {
  const { view, catalogue, universityId, academicYear, revision, publishedAt, actorId } = input;
  const entries: Record<string, UniversityOnboardingEntry> = {};
  const { matches } = matchPartnerProgrammes(view, catalogue.programs);
  const unmatched = (view.programs ?? []).filter(row => {
    const policy = view.programmePolicies?.[row.id];
    return policy && (Object.keys(policy.periods ?? {}).length ||
      programmeAdmissionFields.some(field => policy.overrides[field] !== undefined || policy.inherit.includes(field))) && !matches.has(row.id);
  });
  if (unmatched.length) return { error: "ONBOARDING_PROGRAMME_MATCH_REQUIRED" as const };
  const activePeriods = new Map(catalogue.periods.map(period => [period.id, period]));
  const details = view.details ?? {};

  for (const row of view.programs ?? []) {
    const programme = matches.get(row.id);
    if (!programme) continue;
    const level = partnerCatalogueLevel(programme.degree) ?? partnerCatalogueLevel(row.values.degree) ?? "bachelor";
    const policy = view.programmePolicies?.[row.id];
    const values: PartnerProgrammePolicyValues = {};
    const review: PublishedProgrammeRules["review"] = [];
    for (const field of programmeAdmissionFields) {
      const override = policy?.overrides[field];
      if (override !== undefined) {
        Object.assign(values, { [field]: override });
        continue;
      }
      if (!policy?.inherit.includes(field)) {
        const gradeExceptions = field === "minimumGrade" ? details.gradeExceptions?.filter(rule =>
          rule.programIds.includes(row.id) || rule.catalogProgramIds?.includes(programme.id)) ?? [] : [];
        if (gradeExceptions.length === 1) {
          const { qualification, minimum, scale, scaleOptionId } = gradeExceptions[0];
          values.minimumGrade = { qualification, minimum, scale, scaleOptionId };
          continue;
        }
        if (programmeSourceLines(view, row, field, programme.id).length) {
          review.push(field);
          continue;
        }
      }
      if (field === "requiredDocuments" && details.checklist?.[level]?.notOffered) continue;
      if (level === "language_course" && (field === "minimumGrade" || field === "ageLimit")) continue;
      Object.assign(values, programmePolicyFromDetails(details, field, level));
    }

    const periods = [];
    for (const [id, scope] of Object.entries(policy?.periods ?? {})) {
      const period = activePeriods.get(Number(id));
      if (!period) return { error: "ONBOARDING_PROGRAMME_PERIOD_UNAVAILABLE" as const };
      periods.push({ id: period.id, term: period.term, campus: period.campus ?? null, ...admissionRules(scope.overrides, level, catalogue) });
    }
    const general = admissionRules(values, level, catalogue, review);
    if (!Object.values(general.values).some(value => value !== undefined) && !general.review.length && !periods.length) continue;
    const snapshot = publishedProgrammeAdmission.parse({ schemaVersion: 1, programId: programme.id, universityId,
      academicYear, revision, publishedAt: publishedAt.toISOString(), general, periods });
    entries[publishedProgrammeAdmissionKey(programme.id)] = {
      value: JSON.stringify(snapshot), source: publishedProgrammeAdmissionSource, baseline: String(revision),
      actor: "staff", actorId, reviewerId: actorId, decision: "approve", draft: false,
    };
  }
  return { entries };
}
