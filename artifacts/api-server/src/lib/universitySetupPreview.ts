import { z } from "zod/v4";
import { validStagingMailMode } from "./stagingRuntime";

export const setupPreviewEntryKey = "_catalogueSetupPreview";
export const setupPreviewVersion = "staging-catalogue-setup-v1";
export const setupPreviewSchool = "TEST — University Information Form 20261206 · Onboarding AI Coverage";
export const setupPreviewSchoolId = 991189;
export const setupDocumentPrefix = "_catalogueSetupDocument:";
export const setupDocumentLimit = 8;
export const setupDocumentId = z.uuid();

export function isSetupPreviewMetadataKey(key: string) {
  return key === setupPreviewEntryKey ||
    (key.startsWith(setupDocumentPrefix) && setupDocumentId.safeParse(key.slice(setupDocumentPrefix.length)).success);
}

export function setupPreviewEnabled(env: NodeJS.ProcessEnv = process.env) {
  if (env.WORK_PIPELINES_ENV !== "staging" || env.BASE_URL !== "https://staging.findandstudy.com" ||
      env.ALLOW_LIVE_INTEGRATIONS !== "false" || !validStagingMailMode(env) ||
      env.BACKGROUND_JOBS_ENABLED !== "false" || !env.DATABASE_URL) return false;
  try {
    return new URL(env.DATABASE_URL).pathname === "/fasos_staging";
  } catch {
    return false;
  }
}

const cell = z.union([z.string().max(3_500), z.number().finite()]).optional();
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const cells = (keys: string) => Object.fromEntries(keys.trim().split(/\s+/).map(key => [key, cell]));
const university = z.strictObject({
  ...cells(`name country city address universityType website logoUrl description contactPersonName contactPersonEmail contactPersonPhone
    documentsLink currentFeeListLink onlinePaymentUrl initialDepositOptions admissionProcess cricosLink ranking qsRanking timesRanking
    shanghaiRanking cwtsLeidenRanking taxType taxPercent status isActive nationalityPolicy acceptedNationalityCodes excludedNationalityCodes
    defaultRequiredEducationLevel defaultMinGradeValue defaultGradeScale defaultConditionalAdmission admissionSourceUrl admissionVerifiedAt
    admissionValidUntil academicExamPolicy academicExamCombination`),
  key: identifier,
});
const program = z.strictObject({
  ...cells(`name description degree field language duration isActive tuitionFee discountedFee scholarship currency feeType priceValidFrom
    priceValidUntil applicationFee enrollmentFee depositFee adaptationFee advancedFee serviceFeeAmount languageFee refundProcess requirements
    quota requiredEducationLevel minGradeValue gradeScale conditionalAdmission admissionSourceUrl admissionVerifiedAt admissionValidUntil
    academicExamPolicy academicExamCombination intakeOverrideKey applicationsOpenOverrideAt applicationDeadlineOverrideAt
    classesStartOverrideOn classesEndOverrideOn`),
  key: identifier,
  universityKey: identifier,
});
const intake = z.strictObject({
  ...cells(`termName academicYear campusName applicationsOpenAt applicationDeadlineAt classesStartOn classesEndOn
    sourceTimezone sourceUrl verifiedAt`),
  key: identifier,
  universityKey: identifier,
});
const exam = z.strictObject({
  ...cells("exam minimumScore scoreScale sourceUrl"),
  scope: identifier,
  kind: z.enum(["language", "academic"]),
  reportRequirement: z.enum(["", "none", "optional", "mandatory"]).optional(),
});
const document = z.strictObject({
  programKey: identifier,
  documentType: z.string().max(100),
  requirement: z.enum(["optional", "mandatory"]),
});

export const setupPreviewDraft = z.strictObject({
  university,
  programs: z.array(program).max(500),
  intakes: z.array(intake).max(50),
  exams: z.array(exam).max(1_000),
  documents: z.array(document).max(1_000),
}).superRefine((draft, ctx) => {
  const { key } = draft.university;
  const programKeys = new Set(draft.programs.map(row => row.key));
  const intakeKeys = new Set(draft.intakes.map(row => row.key));
  const uniqueScope = programKeys.size === draft.programs.length && intakeKeys.size === draft.intakes.length &&
    !programKeys.has(key) && draft.programs.every(row => row.universityKey === key) &&
    draft.intakes.every(row => row.universityKey === key) &&
    draft.exams.every(row => row.scope === key || programKeys.has(row.scope)) &&
    draft.documents.every(row => programKeys.has(row.programKey));
  if (!uniqueScope) ctx.addIssue({ code: "custom", message: "Invalid catalogue record relationships" });
  if (Buffer.byteLength(JSON.stringify(draft), "utf8") > 320 * 1024) {
    ctx.addIssue({ code: "custom", message: "Catalogue setup preview draft is too large" });
  }
});
