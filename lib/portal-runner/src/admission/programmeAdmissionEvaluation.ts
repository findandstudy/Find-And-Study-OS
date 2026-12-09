import { academicExamRule, examRule, scoreValid } from "@workspace/api-zod/exams";
import { gradeRule, validGpa } from "@workspace/api-zod/grades";
import { partnerCatalogueQualification, type PublishedProgrammeRules } from "@workspace/api-zod/university-partner-intake";
import { findMissingMandatoryTypes } from "@workspace/doc-equivalence";
import type { EligibilityAnswers, EligibilityCatalogs } from "./programEligibility";
import type { PublishedAdmissionSelection } from "./publishedProgrammeAdmission";
import type { AdmissionRequirementEvidence, MatchCandidate, MatchReason } from "./studentRegistrationMatching";

type AcademicExams = NonNullable<PublishedProgrammeRules["values"]["academicExams"]>;
function academicExamOutcome(rules: AcademicExams, answers: EligibilityAnswers, catalogs: EligibilityCatalogs): MatchReason | undefined {
  if (rules.notRequired || rules.requirement === "optional") return undefined;
  if (!rules.requirement || !rules.exams.length) return { code: "academic_exam_requirement_requires_review", outcome: "review" };
  const checks = rules.exams.map(row => {
    const match = catalogs.academicExams?.filter(option => option.isActive && (row.optionId ? option.id === row.optionId :
      academicExamRule(option.metadata)?.code === row.exam)) ?? [];
    const rule = match.length === 1 && academicExamRule(match[0].metadata);
    if (!rule || rule.code !== "SAT" || !row.minimum || !scoreValid(rule, row.minimum) ||
      answers.satTotal == null || !scoreValid(rule, String(answers.satTotal))) return "review";
    return Number(answers.satTotal) >= Number(row.minimum) ? "pass" : "fail";
  });
  if (rules.requirement === "all") {
    if (checks.includes("fail")) return { code: "academic_exam_not_met", outcome: "fail" };
    if (checks.every(outcome => outcome === "pass")) return { code: "academic_exam_met", outcome: "pass" };
  } else {
    if (checks.includes("pass")) return { code: "academic_exam_met", outcome: "pass" };
    if (checks.every(outcome => outcome === "fail")) return { code: "academic_exam_not_met", outcome: "fail" };
  }
  return { code: "academic_exam_verification_required", outcome: "review" };
}

function yearsOld(value: string | undefined, now: Date) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const birthday = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(birthday.getTime()) || birthday.toISOString().slice(0, 10) !== value || birthday > now) return undefined;
  const years = now.getUTCFullYear() - birthday.getUTCFullYear() -
    (now.toISOString().slice(5, 10) < value.slice(5) ? 1 : 0);
  return years <= 120 ? years : undefined;
}

export function applyPublishedProgrammeRules(rule: MatchCandidate, answers: EligibilityAnswers, catalogs: EligibilityCatalogs,
  publication: PublishedAdmissionSelection | undefined, now: Date) {
  const reasons: MatchReason[] = [];
  const addReview = (code: string) => reasons.push({ code, outcome: "review" });
  if (publication?.issue) addReview(publication.issue);
  const rules = publication?.rules;
  if (!rules || !publication.publishedAt || !publication.validUntil) return { reasons, languageWaived: false };
  const evidence: AdmissionRequirementEvidence = { sourceUrl: null, verifiedAt: publication.publishedAt,
    validUntil: publication.validUntil, programmePublished: true };
  for (const field of rules.review) addReview(`programme_${field}_requires_review`);
  const { minimumGrade, languageScores, academicExams, requiredDocuments, excludedNationalities, ageLimit } = rules.values;
  if (minimumGrade || rules.review.includes("minimumGrade")) {
    rule.requiredEducationLevel = minimumGrade ? partnerCatalogueQualification(minimumGrade.qualification) ?? null : null;
    rule.minGradeValue = rule.legacyMinGpa = null;
    rule.gradeScale = null;
    rule.educationRequirementEvidence = rule.gradeRequirementEvidence = evidence;
    if (minimumGrade?.minimum) {
      const scale = Number(minimumGrade.scale);
      const choices = catalogs.grades.filter(option => option.isActive && gradeRule(option.metadata)?.scale === scale &&
        (minimumGrade.scaleOptionId === undefined || option.id === minimumGrade.scaleOptionId));
      const score = Number(minimumGrade.minimum.replace(",", "."));
      if (choices.length === 1 && validGpa(score, choices, scale)) {
        rule.minGradeValue = score;
        rule.gradeScale = String(scale);
      } else addReview("grade_requirement_requires_review");
    }
  }
  if (languageScores || rules.review.includes("languageScores")) {
    rule.languageRequirementEvidence = evidence;
    rule.legacyMinLanguageScore = null;
    rule.conditionalAdmission = Boolean(languageScores?.conditional);
    rule.languageRequirements = (languageScores?.exams ?? []).flatMap(row => {
      const choices = catalogs.exams.filter(option => option.isActive && (row.optionId ? option.id === row.optionId :
        examRule(option.metadata)?.code === row.exam));
      const exam = choices.length === 1 && examRule(choices[0].metadata);
      if (!exam || exam.code !== row.exam || !row.minimum || !scoreValid(exam, row.minimum)) {
        addReview("language_requirement_requires_review");
        return [];
      }
      const sections: Record<string, number> = {};
      for (const component of row.sectionScores.split(/[,;\n]+/).map(value => value.trim()).filter(Boolean)) {
        const score = /^(reading|writing|listening|speaking)\s*[:=]?\s*(\d+(?:\.\d+)?)$/i.exec(component);
        if (!score || !scoreValid(exam, score[2])) addReview("language_subscores_require_review");
        else sections[score[1].toLowerCase()] = Number(score[2]);
      }
      return [{ test: exam.code, overall: Number(row.minimum), ...(Object.keys(sections).length ? { sections } : {}) }];
    });
  }
  if (academicExams || rules.review.includes("academicExams")) rule.satRequirement = undefined;
  const exam = academicExams && academicExamOutcome(academicExams, answers, catalogs);
  if (exam) reasons.push(exam);
  if (requiredDocuments && !requiredDocuments.none) {
    const docs = requiredDocuments.documents.filter(row => row.mandatory !== false);
    const codes = docs.flatMap(row => row.code && !row.condition ? [row.code] : []);
    if (docs.some(row => !row.code || row.condition) || requiredDocuments.notes) addReview("programme_documents_require_review");
    const missing = findMissingMandatoryTypes(codes, new Set(answers.documentTypes ?? []));
    for (const code of missing) reasons.push({ code: "programme_document_missing", outcome: "review", detail: code });
  }
  if (answers.nationalityCode && excludedNationalities?.codes.includes(answers.nationalityCode)) {
    if (excludedNationalities.notes) addReview("nationality_policy_unverified");
    else reasons.push({ code: "nationality_not_accepted", outcome: "fail" });
  }
  if (ageLimit && !ageLimit.unrestricted) {
    const age = yearsOld(answers.dateOfBirth, now);
    if (ageLimit.minimum || ageLimit.maximum) {
      if (age === undefined) addReview("programme_age_missing");
      else {
        const tooYoung = ageLimit.minimum && age < Number(ageLimit.minimum);
        const tooOld = ageLimit.maximum && age > Number(ageLimit.maximum);
        reasons.push({ code: tooYoung || tooOld ? "programme_age_not_met" : "programme_age_met", outcome: tooYoung || tooOld ? "fail" : "pass" });
      }
    }
    if (ageLimit.gap) {
      const elapsed = answers.graduationYear ? now.getUTCFullYear() - answers.graduationYear : -1;
      if (elapsed < 0 || elapsed === Number(ageLimit.gap)) addReview("programme_study_gap_requires_review");
      else reasons.push({ code: elapsed > Number(ageLimit.gap) ? "programme_study_gap_not_met" : "programme_study_gap_met",
        outcome: elapsed > Number(ageLimit.gap) ? "fail" : "pass" });
    }
  }
  return { reasons, languageWaived: Boolean(languageScores?.notRequired) };
}
