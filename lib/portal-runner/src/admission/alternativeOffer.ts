import { ApplicationEligibilityError } from "./applicationEligibilityErrors";
import { freezeApplicationEligibility } from "./applicationEligibilitySnapshot";
import { evaluateProgramEligibility, rankProgramAlternatives, type AlternativeProgram, type EligibilityCatalogs } from "./programEligibility";
type Assessment = Awaited<ReturnType<typeof import("./applicationEligibilityRepository").assessStudentApplicationEligibility>>;

/** Server-derived detached preview. A hash is a drift check, never authority.
 * Recompute at publish time with current facts and the original preview time.
 */
export function prepareAlternativeOffer(input: {
  applicationId: number; studentId: number; assessment: Assessment;
  candidates: AlternativeProgram[]; catalogs: EligibilityCatalogs;
  limited: boolean; now: Date; previewAt?: string;
}) {
  if (!Number.isSafeInteger(input.applicationId) || input.applicationId <= 0
    || !Number.isSafeInteger(input.studentId) || input.studentId <= 0 || !Number.isFinite(input.now.getTime()))
    throw new ApplicationEligibilityError("ALTERNATIVE_DECISION_INVALID");
  const selected = input.assessment.program;
  if (!selected) throw new ApplicationEligibilityError("ELIGIBILITY_PROGRAM_UNAVAILABLE");
  const at = input.previewAt ?? input.now.toISOString(), created = new Date(at);
  if (!Number.isFinite(created.getTime()) || created.toISOString() !== at
    || created > input.now || input.now.getTime() - created.getTime() > 300000)
    throw new ApplicationEligibilityError("ALTERNATIVE_PREVIEW_EXPIRED");
  const alternatives = rankProgramAlternatives(input.assessment.answers, selected, input.candidates, input.catalogs, input.now);
  let expiresAt = created.getTime() + 86400000;
  for (const { program } of alternatives) {
    const dates = [program.nationalityValidUntil, program.requirementValidUntil,
      program.educationRequirementEvidence?.validUntil, program.gradeRequirementEvidence?.validUntil,
      program.languageRequirementEvidence?.validUntil];
    for (const raw of dates) {
      if (raw == null) continue;
      const date = new Date(raw);
      if (Number.isFinite(date.getTime())) expiresAt = Math.min(expiresAt, date.getTime());
    }
  }
  const snapshot = {
    ...input.assessment,
    assessment: evaluateProgramEligibility(input.assessment.answers, selected, input.catalogs, input.now),
    assessedAt: at,
    alternativeOffer: {
      schemaVersion: 1 as const, applicationId: input.applicationId, studentId: input.studentId,
      createdAt: at, expiresAt: new Date(expiresAt).toISOString(),
      referenceFeeBasis: "current_catalogue" as const, searchLimited: input.limited,
      alternatives, admissionDecision: false as const, communicationAuthorized: false as const,
    },
  };
  try {
    const frozen = freezeApplicationEligibility(snapshot);
    const detached = frozen.snapshot as unknown as typeof snapshot;
    return { ...frozen, previewAt: at, expiresAt: snapshot.alternativeOffer.expiresAt,
      publishable: !input.limited && alternatives.length > 0 && expiresAt > input.now.getTime(),
      alternativeOffer: detached.alternativeOffer, assessment: detached.assessment };
  } catch (error) {
    if (error instanceof Error && /^ELIGIBILITY_SNAPSHOT_/.test(error.message))
      throw new ApplicationEligibilityError("ALTERNATIVE_OFFER_LIMIT");
    throw error;
  }
}

export function assertAlternativeOfferPublishable(preview: ReturnType<typeof prepareAlternativeOffer>) {
  if (preview.alternativeOffer.searchLimited) throw new ApplicationEligibilityError("ALTERNATIVE_OFFER_LIMIT");
  if (!preview.publishable) throw new ApplicationEligibilityError("ALTERNATIVE_OFFER_EMPTY");
}
