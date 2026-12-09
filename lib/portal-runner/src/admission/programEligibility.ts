import { createHash } from "node:crypto";
import { normalizeCatalogCurrency as normalizeCourseFinderCurrency } from "@workspace/api-zod/currencies";
import { evaluateRegistrationCandidate, currentRequirementEvidence, hasCurrentAdmissionEvidence, type RegistrationAnswers, type MatchCandidate, type MatchReason } from "./studentRegistrationMatching";
import { validSatTotal } from "./onboardingAdmissionRules";
import { gradeScale, validGpa, type GradeOption } from "@workspace/api-zod/grades";
import { examRule, validExamScore, type ExamOption } from "@workspace/api-zod/exams";
import { applyPublishedProgrammeRules } from "./programmeAdmissionEvaluation";
import type { PublishedAdmissionSelection } from "./publishedProgrammeAdmission";
export type EligibilityCatalogs = {
    grades: GradeOption[];
    exams: ExamOption[];
    academicExams?: ExamOption[];
    currencies: readonly string[];
};
export type EligibilityAnswers = RegistrationAnswers & {
    languageTestDate?: string;
    languageSubscores?: Record<string, number>;
    documentTypes?: string[];
    dateOfBirth?: string;
    graduationYear?: number;
};
export type ProgramEligibility = {
    schemaVersion: 1;
    decision: "nationality_required" | "nationality_blocked" | "review_required" | "compatible";
    academicStatus: "not_met" | "review_required" | "met";
    reasons: MatchReason[];
};
type LanguageRule = {
    test: string;
    overall: number;
    sections?: unknown;
    validMonths?: unknown;
};
function currentLanguageRules(raw: unknown, exams: ExamOption[]): LanguageRule[] | null {
    if (raw == null)
        return [];
    if (!Array.isArray(raw) || raw.length > 20)
        return null;
    const seen = new Set<string>();
    const result: LanguageRule[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object" || Array.isArray(item))
            return null;
        const value = item as Record<string, unknown>;
        if (typeof value.test !== "string" || typeof value.overall !== "number")
            return null;
        const test = value.test.toUpperCase();
        // An ambiguous current catalogue or duplicated requirement must not select
        // whichever entry happens to appear first.
        const options = exams.filter(option => option.isActive && examRule(option.metadata)?.code === test);
        if (options.length !== 1 || seen.has(test) || !validExamScore(`${test} ${value.overall}`, options))
            return null;
        seen.add(test);
        result.push({ test, overall: value.overall, sections: value.sections, validMonths: value.validMonths });
    }
    return result;
}
function expiryMonth(date: Date, months: number): Date {
    const expiry = new Date(date);
    const day = expiry.getUTCDate();
    expiry.setUTCDate(1);
    expiry.setUTCMonth(expiry.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(expiry.getUTCFullYear(), expiry.getUTCMonth() + 1, 0)).getUTCDate();
    expiry.setUTCDate(Math.min(day, lastDay));
    return expiry;
}
/** Academic mismatch is a reviewable intent, never admission or authority to submit. */
export function evaluateProgramEligibility(answers: EligibilityAnswers, candidate: MatchCandidate & { publishedAdmission?: PublishedAdmissionSelection }, catalogs: EligibilityCatalogs, now = new Date()): ProgramEligibility {
    if (!Number.isFinite(now.getTime()))
        throw new Error("INVALID_ASSESSMENT_TIME");
    const input = { ...answers }, rule = { ...candidate };
    const published = applyPublishedProgrammeRules(rule, input, catalogs, candidate.publishedAdmission, now);
    const additional: MatchReason[] = published.reasons;
    // Reserved overflow markers are missing evidence, never a real education
    // level that a matching client declaration can turn into a passing rule.
    if (rule.requiredEducationLevel === "__review_required__") {
        rule.requiredEducationLevel = null;
        additional.push({ code: "education_requirement_requires_review", outcome: "review" });
    }
    if (input.completedEducationLevel === "__review_required__") {
        input.completedEducationLevel = undefined;
        additional.push({ code: "education_value_requires_review", outcome: "review" });
    }
    if (!/^[A-Z]{2}$/.test(input.nationalityCode ?? ""))
        input.nationalityCode = undefined;
    if (rule.nationalityPolicy.trim().toLowerCase() === "restricted") {
        const accepted = rule.acceptedNationalityCodes;
        if (!Array.isArray(accepted) || accepted.length > 250 || accepted.some(code => typeof code !== "string" || !/^[A-Z]{2}$/.test(code))) {
            rule.nationalityPolicy = "unknown";
        }
    }
    if (input.gradeValue != null) {
        const scale = gradeScale(input.gradeScale);
        const options = catalogs.grades.filter(option => option.isActive && (option.metadata as {
            scale?: unknown;
        })?.scale === scale);
        if (options.length !== 1 || !validGpa(input.gradeValue, options, input.gradeScale)) {
            input.gradeValue = undefined;
            additional.push({ code: "grade_value_requires_review", outcome: "review" });
        }
        else
            input.gradeScale = String(scale);
    }
    if (rule.minGradeValue != null) {
        const scale = gradeScale(rule.gradeScale);
        const options = catalogs.grades.filter(option => option.isActive && (option.metadata as {
            scale?: unknown;
        })?.scale === scale);
        if (options.length !== 1 || !validGpa(rule.minGradeValue, options, rule.gradeScale)) {
            rule.minGradeValue = null;
            additional.push({ code: "grade_requirement_requires_review", outcome: "review" });
        }
        else
            rule.gradeScale = String(scale);
    }
    if (input.languageOverall != null || input.languageTest) {
        const test = input.languageTest?.toUpperCase();
        const options = catalogs.exams.filter(option => option.isActive && examRule(option.metadata)?.code === test);
        if (options.length !== 1 || !validExamScore(`${test} ${input.languageOverall}`, options)) {
            input.languageOverall = undefined;
            input.languageTest = undefined;
            additional.push({ code: "language_value_requires_review", outcome: "review" });
        }
        else
            input.languageTest = test;
    }
    const languageRules = currentLanguageRules(rule.languageRequirements, catalogs.exams);
    if (!languageRules) {
        rule.languageRequirements = [];
        additional.push({ code: "language_requirement_requires_review", outcome: "review" });
    }
    else {
        rule.languageRequirements = languageRules;
        const matching = languageRules.find(value => value.test === input.languageTest);
        const currentEvidence = currentRequirementEvidence(rule, "language", now);
        if (matching && currentEvidence) {
            // Component scales can differ from the overall score scale. The current
            // catalogue has no component rules: never ignore or invent those limits.
            if (matching.sections != null && (typeof matching.sections !== "object" || Array.isArray(matching.sections) || Object.keys(matching.sections).length > 0)) {
                additional.push({ code: "language_subscores_require_review", outcome: "review" });
            }
            if (matching.validMonths != null) {
                const months = matching.validMonths;
                const date = typeof input.languageTestDate === "string" && /^\d{4}-\d{2}-\d{2}T/.test(input.languageTestDate) ? new Date(input.languageTestDate) : null;
                if (typeof months !== "number" || !Number.isInteger(months) || months < 1 || months > 120 || !date || !Number.isFinite(date.getTime()) || date > now) {
                    additional.push({ code: "language_date_requires_review", outcome: "review" });
                }
                else if (expiryMonth(date, months) < now)
                    additional.push({ code: "language_expired", outcome: "fail" });
            }
        }
    }
    const match = evaluateRegistrationCandidate(input, rule, now);
    if (rule.satRequirement != null) {
        const sat = rule.satRequirement as Record<string, unknown>;
        if (!validSatTotal(sat?.minimum) || !hasCurrentAdmissionEvidence(sat.sourceUrl, sat.verifiedAt, sat.validUntil, now))
            additional.push({ code: "sat_requirement_unverified", outcome: "review" });
        else if (!validSatTotal(input.satTotal))
            additional.push({ code: "sat_missing", outcome: "review" });
        else
            additional.push({ code: input.satTotal >= sat.minimum ? "sat_met" : "sat_not_met", outcome: input.satTotal >= sat.minimum ? "pass" : "fail", detail: String(sat.minimum) });
    }
    const reasons = [...match.reasons.filter(reason => !published.languageWaived || reason.code !== "language_requirement_unverified"), ...additional];
    const academic = reasons.filter(reason => !reason.code.startsWith("nationality_") && !reason.code.endsWith("preference_not_met") && !/^(budget_|currency_|fee_)/.test(reason.code));
    const academicStatus = academic.some(reason => reason.outcome === "fail") ? "not_met" : academic.some(reason => reason.outcome === "review") ? "review_required" : "met";
    const decision = reasons.some(reason => reason.code === "nationality_missing") ? "nationality_required"
        : reasons.some(reason => reason.code === "nationality_not_accepted") ? "nationality_blocked"
            : reasons.every(reason => reason.outcome === "pass") ? "compatible" : "review_required";
    return { schemaVersion: 1, decision, academicStatus, reasons };
}
export type AlternativeProgram = MatchCandidate & {
    name: string;
    language: string | null;
    city: string | null;
    country: string;
    feeType: string | null;
    universityName: string;
    universityId: number;
    publishedAdmission?: PublishedAdmissionSelection;
};
const key = (value: unknown) => typeof value === "string" ? value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim() : "";
const money = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100000000 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6 ? Math.round(value * 100) : null;
/** No fuzzy title, grade, exchange-rate or fee-period conversion. */
export function rankProgramAlternatives(answers: EligibilityAnswers, selected: AlternativeProgram, candidates: readonly AlternativeProgram[], catalogs: EligibilityCatalogs, now = new Date()) {
    if (candidates.length > 1000)
        throw new Error("ALTERNATIVE_CANDIDATE_LIMIT");
    const result: {
        program: AlternativeProgram;
        assessment: ProgramEligibility;
        location: "same_city" | "same_country";
        priceComparison: "comparable" | "separate";
        priceDistance: number | null;
    }[] = [];
    if (!key(selected.name) || !key(selected.language) || !key(selected.degree) || !key(selected.country))
        return result;
    const counts = new Map<number, number>();
    for (const row of candidates)
        counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
    for (const program of candidates) {
        if (!Number.isSafeInteger(program.id) || program.id <= 0 || program.id === selected.id || counts.get(program.id) !== 1)
            continue;
        if (key(program.name) !== key(selected.name) || key(program.language) !== key(selected.language) || key(program.degree) !== key(selected.degree) || key(program.country) !== key(selected.country))
            continue;
        const assessment = evaluateProgramEligibility(answers, program, catalogs, now);
        if (assessment.decision !== "compatible")
            continue;
        const candidateFee = money(program.fee), selectedFee = money(selected.fee);
        const selectedCurrency = normalizeCourseFinderCurrency(selected.currency), candidateCurrency = normalizeCourseFinderCurrency(program.currency);
        const comparable = Boolean(key(selected.feeType) && key(program.feeType) === key(selected.feeType) && selectedCurrency && catalogs.currencies.includes(selectedCurrency) && candidateCurrency === selectedCurrency && candidateFee !== null && selectedFee !== null);
        result.push({ program, assessment, location: key(selected.city) && key(program.city) === key(selected.city) ? "same_city" : "same_country", priceComparison: comparable ? "comparable" : "separate", priceDistance: comparable ? Math.abs(candidateFee! - selectedFee!) : null });
    }
    return result.sort((a, b) => (a.location === "same_city" ? 0 : 1) - (b.location === "same_city" ? 0 : 1) || (a.priceComparison === "comparable" ? 0 : 1) - (b.priceComparison === "comparable" ? 0 : 1) || (a.priceDistance ?? 0) - (b.priceDistance ?? 0) || a.program.id - b.program.id).slice(0, 30);
}
/** Content-addressed detached preview. Persistence/offer issuance is a separate command. */
export function freezeProgramAlternatives(input: {
    selected: AlternativeProgram;
    answers: EligibilityAnswers;
    candidates: AlternativeProgram[];
    catalogs: EligibilityCatalogs;
    now: Date;
}) {
    if (!Number.isFinite(input.now.getTime()))
        throw new Error("INVALID_ASSESSMENT_TIME");
    const { nationalityCode, completedEducationLevel, targetEducationLevel, gradeValue, gradeScale, languageTest, languageOverall, languageTestDate, languageSubscores } = input.answers;
    const declaredInput = { nationalityCode, completedEducationLevel, targetEducationLevel, gradeValue, gradeScale, languageTest, languageOverall, languageTestDate, languageSubscores };
    const body = { schemaVersion: 1 as const, createdAt: input.now.toISOString(), declaredInput, assessment: evaluateProgramEligibility(input.answers, input.selected, input.catalogs, input.now), selected: input.selected, alternatives: rankProgramAlternatives(input.answers, input.selected, input.candidates, input.catalogs, input.now), studentDataStatus: "declared" as const, authorizationEffect: "NONE" as const };
    const encoded = JSON.stringify(body);
    if (Buffer.byteLength(encoded, "utf8") > 128 * 1024)
        throw new Error("ALTERNATIVE_SNAPSHOT_LIMIT");
    return { body: JSON.parse(encoded) as typeof body, hash: createHash("sha256").update(encoded).digest("hex") };
}
