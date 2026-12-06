import { nationalityCodeFromCatalog, type NationalityCatalogCountry } from "@workspace/api-zod/nationalities";
import { splitGpa, validGpa } from "@workspace/api-zod/grades";
import { splitExamScore, validExamScore } from "@workspace/api-zod/exams";
import type { EligibilityAnswers, EligibilityCatalogs } from "./programEligibility";
import type { AdmissionRequirementEvidence, MatchCandidate } from "./studentRegistrationMatching";
type RuleEvidence = {
    admissionSourceUrl: string | null;
    admissionVerifiedAt: Date | string | null;
    admissionValidUntil: Date | string | null;
};
type ProgramRules = RuleEvidence & {
    requiredEducationLevel: string | null;
    minGradeValue: number | null;
    gradeScale: string | null;
    languageRequirements: unknown;
    satRequirement?: unknown;
    conditionalAdmission: boolean | null;
    minGpa: number | null;
    minLanguageScore: number | null;
};
type InstitutionRules = RuleEvidence & {
    nationalityPolicy: string;
    acceptedNationalityCodes: unknown;
    nationalityExclusions?: unknown;
    defaultRequiredEducationLevel: string | null;
    defaultMinGradeValue: number | null;
    defaultGradeScale: string | null;
    defaultLanguageRequirements: unknown;
    defaultConditionalAdmission: boolean;
};
const proof = (row: RuleEvidence): AdmissionRequirementEvidence => ({
    sourceUrl: row.admissionSourceUrl,
    verifiedAt: row.admissionVerifiedAt,
    validUntil: row.admissionValidUntil,
});
/** An override cannot borrow the institution's verified URL/date, or vice versa.
 * Grade value/scale travel together; an incomplete override remains reviewable.
 */
export function effectiveAdmissionRequirements(program: ProgramRules, institution: InstitutionRules) {
    const ownEducation = program.requiredEducationLevel != null;
    const ownGrade = program.minGradeValue != null || program.gradeScale != null;
    const ownLanguage = program.languageRequirements != null || program.conditionalAdmission != null;
    return {
        nationalityPolicy: institution.nationalityPolicy,
        acceptedNationalityCodes: institution.acceptedNationalityCodes,
        nationalityExclusions: institution.nationalityExclusions,
        nationalitySourceUrl: institution.admissionSourceUrl,
        nationalityVerifiedAt: institution.admissionVerifiedAt,
        nationalityValidUntil: institution.admissionValidUntil,
        requiredEducationLevel: ownEducation ? program.requiredEducationLevel : institution.defaultRequiredEducationLevel,
        minGradeValue: ownGrade ? program.minGradeValue : institution.defaultMinGradeValue,
        gradeScale: ownGrade ? program.gradeScale : institution.defaultGradeScale,
        languageRequirements: ownLanguage ? program.languageRequirements : institution.defaultLanguageRequirements,
        satRequirement: program.satRequirement,
        conditionalAdmission: ownLanguage ? program.conditionalAdmission : institution.defaultConditionalAdmission,
        educationRequirementEvidence: proof(ownEducation ? program : institution),
        gradeRequirementEvidence: proof(ownGrade ? program : institution),
        languageRequirementEvidence: proof(ownLanguage ? program : institution),
        legacyMinGpa: program.minGpa,
        legacyMinLanguageScore: program.minLanguageScore,
    } satisfies Partial<MatchCandidate>;
}
export type EligibilityPerson = {
    nationality: unknown;
    gpa: unknown;
    languageScore: unknown;
};
export type EligibilityDeclaration = {
    completedEducationLevel?: unknown;
    languageTest?: unknown;
    languageOverall?: unknown;
    languageTestDate?: unknown;
    languageSubscores?: unknown;
};
/** Caller must resolve the subject and authorize the declaration before use.
 * A declaration never replaces a cleared/changed current profile score.
 * Target degree expresses interest, not completed education or admission.
 */
export function applicationEligibilityAnswers(person: EligibilityPerson, declaration: EligibilityDeclaration | null, countries: readonly NationalityCatalogCountry[], catalogs: EligibilityCatalogs, targetDegree: unknown): EligibilityAnswers {
    const nationalityCode = nationalityCodeFromCatalog(person.nationality, countries) ?? undefined;
    const result: EligibilityAnswers = { nationalityCode };
    if (typeof targetDegree === "string" && targetDegree.trim() && targetDegree.length <= 80) {
        result.targetEducationLevel = targetDegree.trim();
    }
    if (typeof declaration?.completedEducationLevel === "string" && declaration.completedEducationLevel.trim() && declaration.completedEducationLevel.length <= 80) {
        result.completedEducationLevel = declaration.completedEducationLevel.trim();
    }
    // Legacy bare numbers and ambiguous catalogues require review. No scale,
    // score, degree, nationality or institution is inferred from unrelated data.
    if (typeof person.gpa === "string" && person.gpa.length <= 100) {
        const parsed = splitGpa(person.gpa);
        const options = parsed ? catalogs.grades.filter(option => option.isActive && (option.metadata as {
            scale?: unknown;
        } | null)?.scale === parsed.scale) : [];
        if (parsed && options.length === 1 && validGpa(person.gpa, options)) {
            result.gradeValue = Number(parsed.score);
            result.gradeScale = String(parsed.scale);
        }
    }
    if (typeof person.languageScore === "string" && person.languageScore.length <= 100) {
        const parsed = splitExamScore(person.languageScore, catalogs.exams);
        const matching = parsed ? catalogs.exams.filter(option => splitExamScore(person.languageScore, [option]) !== null) : [];
        if (parsed && matching.length === 1 && parsed.rule.kind === "numeric" && validExamScore(person.languageScore, matching)) {
            result.languageTest = parsed.rule.code;
            result.languageOverall = Number(parsed.score);
            // Dates/components of an older or different test cannot qualify the
            // current score. Invalid/ambiguous dates remain missing for review.
            if (declaration?.languageTest === parsed.rule.code && declaration.languageOverall === Number(parsed.score)) {
                const date = declaration.languageTestDate;
                if (date instanceof Date && Number.isFinite(date.getTime()))
                    result.languageTestDate = date.toISOString();
                else if (typeof date === "string" && date.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(date) && Number.isFinite(Date.parse(date)))
                    result.languageTestDate = new Date(date).toISOString();
                const components = declaration.languageSubscores;
                if (components && typeof components === "object" && !Array.isArray(components)) {
                    const entries = Object.entries(components);
                    if (entries.length <= 10 && entries.every(([key, score]) => /^[a-zA-Z_]{1,40}$/.test(key) && typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 1000)) {
                        result.languageSubscores = Object.fromEntries(entries) as Record<string, number>;
                    }
                }
            }
        }
    }
    return result;
}
