import { z } from "zod/v4";

export const partnerIntakeFields = [
  "process", "requiredDocuments", "academicExams", "minimumGrade", "ageLimit", "languageScores",
  "deposit", "refunds", "enrollmentFee", "applicationFee", "calendar", "excludedNationalities",
] as const;
export type PartnerIntakeField = typeof partnerIntakeFields[number];
export const partnerIntakeField = z.enum(partnerIntakeFields);
export const partnerIntakeValue = z.string().trim().min(1).max(2200);
export const partnerIntakeAnswers = z.partialRecord(partnerIntakeField, partnerIntakeValue);
export const partnerAudienceLocale = z.enum(["en", "tr"]);
const partnerAudienceSections = z.partialRecord(partnerIntakeField, z.array(z.string().trim().min(1).max(1000)).min(1).max(8));
export const partnerAudienceDraft = z.strictObject({
  student: partnerAudienceSections,
  agent: partnerAudienceSections,
  needsConfirmation: z.array(partnerIntakeField).max(partnerIntakeFields.length),
});
export const partnerAudienceDrafts = z.partialRecord(partnerAudienceLocale, partnerAudienceDraft);
export type PartnerAudienceDrafts = z.infer<typeof partnerAudienceDrafts>;
export const partnerIntakeSteps = ["documents", "application", "admission", "fees", "programs", "media", "review"] as const;
export const partnerDocumentKind = z.enum(["admissions", "programs", "logo", "gallery", "brochure"]);
export type PartnerDocumentKind = z.infer<typeof partnerDocumentKind>;
export const partnerStudyLevels = ["associate", "bachelor", "master", "doctorate"] as const;
export const partnerStudyLevel = z.enum(partnerStudyLevels);
export const partnerDocumentLevels = [...partnerStudyLevels, "language_course"] as const;
export const partnerDocumentLevel = z.enum(partnerDocumentLevels);
export type PartnerDocumentLevel = z.infer<typeof partnerDocumentLevel>;
export const partnerDocumentCodes = ["passport", "diploma", "transcript", "language_certificate", "photo", "cv", "motivation_letter", "recommendation"] as const;
const catalogId = z.number().int().positive().max(2_147_483_647);
export const partnerRequiredDocument = z.strictObject({
  code: z.string().regex(/^[a-z0-9_-]{1,64}$/i).optional(),
  name: z.string().trim().min(1).max(100),
  optionId: catalogId.optional(),
  condition: z.string().trim().max(300).optional(),
  mandatory: z.boolean().optional(),
});
export const partnerDocumentNotesLimit = 800;
const partnerLevelChecklist = z.strictObject({
  documents: z.array(partnerRequiredDocument).max(12),
  notes: z.string().trim().max(partnerDocumentNotesLimit),
  notOffered: z.boolean(),
});
export const partnerDocumentChecklist = z.strictObject({
  associate: partnerLevelChecklist.optional(),
  bachelor: partnerLevelChecklist,
  master: partnerLevelChecklist,
  doctorate: partnerLevelChecklist.optional(),
  language_course: partnerLevelChecklist.optional(),
});
export const partnerDocumentScope = z.enum([...partnerDocumentLevels, "all", "unspecified"]);
export const partnerDocumentStages = ["application", "after_offer", "visa_and_arrival"] as const;
export const partnerDocumentStage = z.enum(partnerDocumentStages);
export const partnerProcessMissing = z.enum(["steps", "applicationLink"]);
const intakeDate = z.union([z.iso.date(), z.literal("")]);
export const partnerIntakeTimeZone = z.string().max(80).refine(value => {
  if (!value) return true;
  if (value !== "UTC" && !/^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+$/.test(value)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
});
export const partnerCalendarRow = z.strictObject({
  term: z.string().trim().max(70),
  opensOn: intakeDate,
  deadline: intakeDate,
  deadlineTime: z.union([z.iso.time({ precision: -1 }), z.literal("")]),
  timeZone: partnerIntakeTimeZone,
  periodId: catalogId.optional(),
  intakeOptionId: catalogId.optional(),
  campus: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(240).optional(),
});
export const partnerCalendarLimit = 20;
export const partnerGradeRule = z.strictObject({
  qualification: z.string().trim().max(120),
  minimum: z.string().trim().max(30),
  scale: z.string().trim().max(30),
  scaleOptionId: catalogId.optional(),
});
const partnerYears = z.string().regex(/^(?:\d{1,3})?$/).refine(value => Number(value) <= 120);
export const partnerAgeRule = z.strictObject({
  minimum: partnerYears,
  maximum: partnerYears,
  gap: partnerYears,
  unrestricted: z.boolean(),
});
export const programRowId = z.string().regex(/^[0-9a-f-]{36}:\d{1,2}:\d{1,4}$/);
export const partnerGradeException = partnerGradeRule.extend({
  programIds: z.array(programRowId).max(250),
  catalogProgramIds: z.array(catalogId).max(250).optional(),
  programName: z.string().trim().max(150),
});
export const partnerExamChoices = ["SAT", "GRE", "GMAT"] as const;
export const partnerAcademicExam = z.strictObject({
  exam: z.string().trim().max(100),
  name: z.string().trim().max(80),
  minimum: z.string().trim().max(30),
  optionId: catalogId.optional(),
  original: z.string().trim().max(100).optional(),
});
export const partnerAcademicExams = z.strictObject({
  exams: z.array(partnerAcademicExam).max(16), notRequired: z.boolean(),
  requirement: z.enum(["optional", "one_of", "all"]).optional(),
});
export const partnerLanguageExam = partnerAcademicExam.extend({
  exam: z.string().trim().max(100),
  sectionScores: z.string().trim().max(130),
});
export const partnerLanguageExams = z.strictObject({
  exams: z.array(partnerLanguageExam).max(16), notRequired: z.boolean(), conditional: z.string().trim().max(300),
});
export const partnerCountryCode = z.string().regex(/^[A-Z]{2}$/);
export const partnerNationalitySelection = z.strictObject({ codes: z.array(partnerCountryCode).max(300), notes: z.string().trim().max(500), none: z.boolean() });
export const partnerFeeFields = ["applicationFee", "enrollmentFee", "deposit"] as const;
export const partnerFeeField = z.enum(partnerFeeFields);
export const partnerFeeRow = z.strictObject({
  title: z.string().trim().max(80),
  amount: z.string().trim().regex(/^(?:\d{1,9}(?:[.,]\d{1,3})?)?$/),
  currency: z.string().regex(/^(?:[A-Z]{3})?$/),
  currencyOptionId: catalogId.optional(),
  due: z.string().trim().max(90),
});
export const partnerFees = z.strictObject({ rows: z.array(partnerFeeRow).max(10), none: z.boolean() });
export const partnerProgramEdit = z.strictObject({
  name: z.string().trim().max(220),
  degree: z.string().trim().max(80),
  language: z.string().trim().max(80),
  intakes: z.string().trim().max(190),
  field: z.string().trim().max(100).optional(),
  duration: z.string().trim().max(100).optional(),
  feeType: z.string().trim().max(100).optional(),
  currency: z.string().trim().max(12).optional(),
  tuitionFee: partnerFeeRow.shape.amount.optional(),
  discountedFee: partnerFeeRow.shape.amount.optional(),
});
export const partnerIntakeDetails = z.strictObject({
  checklist: partnerDocumentChecklist.optional(),
  calendar: z.array(partnerCalendarRow).max(partnerCalendarLimit).optional(),
  grades: z.partialRecord(partnerStudyLevel, partnerGradeRule).optional(),
  gradeExceptions: z.array(partnerGradeException).max(20).optional(),
  ages: z.partialRecord(partnerStudyLevel, partnerAgeRule).optional(),
  academicExams: partnerAcademicExams.optional(),
  languageExams: partnerLanguageExams.optional(),
  nationalities: partnerNationalitySelection.optional(),
  fees: z.partialRecord(partnerFeeField, partnerFees).optional(),
  programEdits: z.record(programRowId, partnerProgramEdit).refine(value => Object.keys(value).length <= 750).optional(),
  approvedProgramIds: z.array(programRowId).max(750).optional(),
});
export type PartnerIntakeDetails = z.infer<typeof partnerIntakeDetails>;
export const partnerReviewFields = {
  process: [], requiredDocuments: ["checklist"], calendar: ["calendar"], minimumGrade: ["grades", "gradeExceptions"],
  ageLimit: ["ages"], academicExams: ["academicExams"], languageScores: ["languageExams"], excludedNationalities: ["nationalities"],
  applicationFee: ["fees"], enrollmentFee: ["fees"], deposit: ["fees"], refunds: [],
} as const satisfies Record<PartnerIntakeField, readonly (keyof PartnerIntakeDetails)[]>;

export const partnerProgrammePolicyValues = z.strictObject({
  process: partnerIntakeValue,
  requiredDocuments: partnerLevelChecklist.omit({ notOffered: true }).extend({ none: z.boolean() }),
  academicExams: partnerAcademicExams,
  minimumGrade: partnerGradeRule,
  ageLimit: partnerAgeRule,
  languageScores: partnerLanguageExams,
  deposit: partnerFees,
  refunds: partnerIntakeValue,
  enrollmentFee: partnerFees,
  applicationFee: partnerFees,
  calendar: z.array(partnerCalendarRow).max(partnerCalendarLimit),
  excludedNationalities: partnerNationalitySelection,
}).partial();
const programmePolicyScope = z.strictObject({
  overrides: partnerProgrammePolicyValues,
  inherit: z.array(partnerIntakeField).max(partnerIntakeFields.length),
});
const periodPolicyKey = z.string().regex(/^[1-9]\d{0,9}$/);
export const partnerProgrammePolicies = z.record(programRowId, programmePolicyScope.extend({
  periods: z.record(periodPolicyKey, programmePolicyScope).refine(value => Object.keys(value).length <= partnerCalendarLimit).optional(),
})).refine(value => Object.keys(value).length <= 750);
export type PartnerProgrammePolicyValues = z.infer<typeof partnerProgrammePolicyValues>;
export type PartnerProgrammePolicies = z.infer<typeof partnerProgrammePolicies>;
export const programmeAdmissionFields = ["requiredDocuments", "minimumGrade", "academicExams", "languageScores", "excludedNationalities", "ageLimit"] as const;
export const programmeAdmissionField = z.enum(programmeAdmissionFields);
export const programmeAdmissionValues = partnerProgrammePolicyValues.pick({
  requiredDocuments: true, minimumGrade: true, academicExams: true, languageScores: true, excludedNationalities: true, ageLimit: true,
});
const publishedProgrammeRules = z.strictObject({
  values: programmeAdmissionValues,
  review: z.array(programmeAdmissionField).max(programmeAdmissionFields.length),
});
export const publishedProgrammeAdmissionSource = "partner-intake-programme-admission";
export const publishedProgrammeAdmissionKey = (programId: number) => `_publishedProgrammeAdmission:${programId}`;
export const partnerProgrammeRevisionKey = "_universityPartnerProgrammeRevision";
export const publishedProgrammeAdmission = z.strictObject({
  schemaVersion: z.literal(1), universityId: catalogId, programId: catalogId,
  academicYear: z.number().int().min(2000).max(2200), revision: z.number().int().positive(),
  publishedAt: z.iso.datetime(),
  general: publishedProgrammeRules,
  periods: z.array(publishedProgrammeRules.extend({
    id: catalogId, term: z.string().trim().min(1).max(70), campus: z.string().trim().max(120).nullable(),
  })).max(partnerCalendarLimit),
});
export type PublishedProgrammeAdmission = z.infer<typeof publishedProgrammeAdmission>;
export type PublishedProgrammeRules = z.infer<typeof publishedProgrammeRules>;
const programmePolicyChange = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("override"), values: partnerProgrammePolicyValues }),
  z.strictObject({ mode: z.literal("inherit") }),
  z.strictObject({ mode: z.literal("source") }),
]);
export type PartnerProgrammePolicyChange = z.infer<typeof programmePolicyChange>;

const catalogueDefinition = z.strictObject({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().max(100).optional(),
  aliases: z.array(z.string().trim().min(1).max(100)).max(12),
  sortOrder: z.number().int().min(0).max(10000).optional(),
  document: z.strictObject({
    accept: z.string().trim().max(160).regex(/^\.[a-z0-9]{1,8}(,\.[a-z0-9]{1,8})*$/i),
    icon: z.string().trim().min(1).max(4),
  }).optional(),
  scale: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("numeric"), min: z.number(), max: z.number(), step: z.number(),
      inputMode: z.enum(["select", "number"]), sourceUrl: z.string().trim().max(2000), checkedAt: z.iso.date() }),
    z.strictObject({ kind: z.literal("levels"), levels: z.array(z.string().trim().min(1).max(20)).min(1).max(50),
      sourceUrl: z.string().trim().max(2000), checkedAt: z.iso.date() }),
    z.strictObject({ kind: z.literal("grade"), min: z.number(), max: z.number(), step: z.number() }),
  ]).optional(),
});
export type PartnerCatalogueDefinition = z.infer<typeof catalogueDefinition>;
const catalogReviewBase = { revision: z.number().int().min(0).max(2_147_483_647) };
const catalogReviewKey = z.string().min(1).max(120);
export const partnerCatalogueReviewInput = z.discriminatedUnion("action", [
  z.strictObject({ ...catalogReviewBase, action: z.literal("link"), key: catalogReviewKey,
    optionIds: z.array(catalogId).min(1).max(20) }),
  z.strictObject({ ...catalogReviewBase, action: z.literal("create"), key: catalogReviewKey, definition: catalogueDefinition }),
  z.strictObject({ ...catalogReviewBase, action: z.literal("update"), key: catalogReviewKey,
    optionId: catalogId, updatedAt: z.iso.datetime(), definition: catalogueDefinition }),
  z.strictObject({ ...catalogReviewBase, action: z.literal("answer"), field: partnerIntakeField,
    value: partnerIntakeValue, details: partnerIntakeDetails }),
  z.strictObject({ ...catalogReviewBase, action: z.literal("programme"), id: programRowId, values: partnerProgramEdit }),
  z.strictObject({ ...catalogReviewBase, action: z.literal("programme-policy"), id: programRowId, field: partnerIntakeField,
    periodId: catalogId.optional(), change: programmePolicyChange }),
  z.strictObject({ ...catalogReviewBase, action: z.literal("programme-catalogue-option"), id: programRowId,
    category: z.enum(["academicExams", "exams", "grades", "documents", "currency", "degree", "language", "field", "duration", "fee_type", "intake"]),
    definition: catalogueDefinition, existing: z.strictObject({ optionId: catalogId, updatedAt: z.iso.datetime() }).optional() }),
]);
export type PartnerCatalogueReviewAction = z.infer<typeof partnerCatalogueReviewInput> extends infer T
  ? T extends { revision: number } ? Omit<T, "revision"> : never : never;
export type PartnerDocumentChecklist = z.infer<typeof partnerDocumentChecklist>;
export type PartnerCalendarRow = z.infer<typeof partnerCalendarRow>;
export type PartnerRequiredDocument = z.infer<typeof partnerRequiredDocument>;
export type PartnerGradeRule = z.infer<typeof partnerGradeRule>;
export type PartnerAgeRule = z.infer<typeof partnerAgeRule>;
export type PartnerAcademicExam = z.infer<typeof partnerAcademicExam>;
export type PartnerLanguageExam = z.infer<typeof partnerLanguageExam>;
export type PartnerFeeField = z.infer<typeof partnerFeeField>;
export type PartnerFeeRow = z.infer<typeof partnerFeeRow>;
export type PartnerProgramEdit = z.infer<typeof partnerProgramEdit>;

export function partnerChecklistComplete(checklist: PartnerDocumentChecklist) {
  return partnerDocumentLevels.every(level => {
    const rule = checklist[level];
    return !rule || rule.notOffered || rule.documents.length > 0;
  });
}

export function partnerCalendarComplete(rows: PartnerCalendarRow[]) {
  return rows.length > 0 && rows.every(row => row.term.trim() && row.deadline && row.timeZone &&
    (!row.opensOn || row.opensOn <= row.deadline));
}

export function partnerGradeComplete(rule: PartnerGradeRule) {
  if (!rule.qualification && !rule.minimum) return false;
  if (Boolean(rule.minimum) !== Boolean(rule.scale)) return false;
  if (!rule.minimum || !/^\d+(?:[.,]\d+)?$/.test(rule.scale)) return true;
  const maximum = Number(rule.scale.replace(",", "."));
  const minimum = Number(rule.minimum.replace(",", "."));
  return maximum > 0 && Number.isFinite(minimum) && minimum >= 0 && minimum <= maximum;
}

export function partnerAgeComplete(rule: PartnerAgeRule) {
  if (rule.unrestricted) return !rule.minimum && !rule.maximum && !rule.gap;
  return Boolean(rule.minimum || rule.maximum || rule.gap) &&
    (!rule.minimum || !rule.maximum || Number(rule.minimum) <= Number(rule.maximum));
}

export function partnerExamsComplete(value: z.infer<typeof partnerAcademicExams>) {
  if (value.notRequired) return !value.exams.length;
  return value.exams.length > 0 && value.exams.every(row => row.exam && (row.exam !== "other" || row.name) &&
    (row.optionId || row.exam === "other" || !row.minimum || /^\d+(?:[.,]\d+)?$/.test(row.minimum)));
}

export function partnerLanguagesComplete(value: z.infer<typeof partnerLanguageExams>) {
  if (value.notRequired) return !value.exams.length;
  return Boolean(value.exams.length || value.conditional) && value.exams.every(row => row.exam && (row.exam !== "other" || row.name));
}

export function partnerDetailsComplete(details: PartnerIntakeDetails, field: PartnerIntakeField) {
  switch (field) {
    case "requiredDocuments": return !details.checklist || partnerChecklistComplete(details.checklist);
    case "calendar": return !details.calendar || partnerCalendarComplete(details.calendar);
    case "minimumGrade": return (!details.grades || Object.values(details.grades).length > 0 && Object.values(details.grades).every(partnerGradeComplete)) &&
      (!details.gradeExceptions || details.gradeExceptions.every(row => (row.programName || row.programIds.length || row.catalogProgramIds?.length) && partnerGradeComplete(row)));
    case "ageLimit": return !details.ages || Object.values(details.ages).length > 0 && Object.values(details.ages).every(partnerAgeComplete);
    case "academicExams": return !details.academicExams || partnerExamsComplete(details.academicExams);
    case "languageScores": return !details.languageExams || partnerLanguagesComplete(details.languageExams);
    case "excludedNationalities": return !details.nationalities || (details.nationalities.none ? !details.nationalities.codes.length : Boolean(details.nationalities.codes.length || details.nationalities.notes));
    case "applicationFee": case "enrollmentFee": case "deposit": {
      const fee = details.fees?.[field];
      return !fee || (fee.none ? !fee.rows.length : fee.rows.length > 0 && fee.rows.every(row => row.title && row.amount !== "" &&
        (row.currency || Number(row.amount.replace(",", ".")) === 0)));
    }
    default: return true;
  }
}

export const partnerProgramKeys = [
  "name", "degree", "field", "language", "duration", "intakes", "currency", "feeType",
  "tuitionFee", "discountedFee", "applicationFee", "enrollmentFee", "depositFee", "minGpa", "minLanguageScore", "requirements",
] as const;
export const partnerProgramKey = z.enum(partnerProgramKeys);
export type PartnerProgramKey = z.infer<typeof partnerProgramKey>;
export const partnerProgramRows = z.array(z.strictObject({
  id: programRowId,
  values: z.partialRecord(partnerProgramKey, z.string().max(600)),
  issues: z.array(z.enum(["identity", "currency", "amount", "duplicate", "tuition", "unmapped", "catalog"])).max(7),
  unmappedColumns: z.array(z.string().min(1).max(120)).max(48).optional(),
  catalogueMatches: z.partialRecord(partnerProgramKey, z.array(catalogId).max(30)).optional(),
  catalogueInput: z.partialRecord(partnerProgramKey, z.string().max(600)).optional(),
  unmatchedChoices: z.array(partnerProgramKey).max(8).optional(),
})).max(750);
export const partnerMediaUrl = z.string().trim().max(1000).pipe(z.url({ protocol: /^https$/ }))
  .refine(input => /^https:\/\/[^\s@/\\?#]+(?:[/?#]|$)/i.test(input) && !/[\u0000-\u0020]/.test(input));
export const partnerIntakeProgress = z.strictObject({
  step: z.enum(partnerIntakeSteps),
  documentsReady: z.boolean(),
  programsReviewed: z.boolean(),
  exceptions: z.array(z.strictObject({
    programIds: z.array(programRowId).min(1).max(250),
    field: partnerIntakeField,
    value: partnerIntakeValue,
  })).max(40),
  mediaLinks: z.array(z.strictObject({
    title: z.string().trim().min(1).max(120),
    url: partnerMediaUrl,
    kind: z.enum(["logo", "gallery", "video", "brochure"]),
  })).max(20),
});
export type PartnerIntakeProgress = z.infer<typeof partnerIntakeProgress>;
export type PartnerProgramRow = z.infer<typeof partnerProgramRows>[number];
export const existingProgrammeRevisionScope = "existing-programmes";
export type PartnerProgrammePublication = {
  rows: Record<string, {
    status: "create" | "update" | "blocked" | "saved";
    programId?: number;
    inactive?: boolean;
    reason?: "document" | "identity" | "catalog" | "duplicate" | "price";
    changes?: { field: PartnerProgramKey; current: string | number | null; proposed: string | number }[];
  }>;
  suggestedIds: string[];
  existingProgrammeIds?: string[];
  approval?: { proposalIds: string[]; current: boolean };
};
export function applyPartnerProgramEdits(programs: PartnerProgramRow[], edits: PartnerIntakeDetails["programEdits"]) {
  const byIdentity = new Map<string, PartnerProgramRow>();
  return programs.map(row => {
    const values = { ...row.values, ...edits?.[row.id] };
    const issues = row.issues.filter(issue => issue !== "identity" && issue !== "duplicate") as PartnerProgramRow["issues"];
    const program = { ...row, values, issues };
    if (!values.name || !values.degree || !values.language) issues.push("identity");
    else {
      const identity = [values.name, values.degree, values.language].map(value => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()).join("\u001f");
      const previous = byIdentity.get(identity);
      if (previous) {
        if (!previous.issues.includes("duplicate")) previous.issues.push("duplicate");
        issues.push("duplicate");
      } else byIdentity.set(identity, program);
    }
    return program;
  });
}
export const initialPartnerIntakeProgress: PartnerIntakeProgress = {
  step: "documents", documentsReady: false, programsReviewed: false, exceptions: [], mediaLinks: [],
};
export const partnerIntakeFileLimit = 5 * 1024 * 1024;
export const partnerIntakeMaxFiles = 20;
export const partnerIntakeTypes = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
} as const;
export const partnerIntakeUploadTypes = { ...partnerIntakeTypes, csv: "text/csv" } as const;
export const partnerIntakeAccept = Object.keys(partnerIntakeUploadTypes).map(ext => "." + ext).join(",");

export type PartnerIntakeDocument = {
  id: string; name: string; bytes: number; state: "uploaded" | "read" | "failed"; kind?: PartnerDocumentKind; needsRefresh?: boolean;
};
export type PartnerIntakeFinding = { value: string; documentId: string; missing?: z.infer<typeof partnerProcessMissing>[] };
export type PartnerIntakeView = {
  answers: Partial<Record<PartnerIntakeField, string>>;
  findings: Partial<Record<PartnerIntakeField, PartnerIntakeFinding[]>>;
  documents: PartnerIntakeDocument[];
  submittedAt: string | null;
  progress?: PartnerIntakeProgress;
  programs?: PartnerProgramRow[];
  details?: PartnerIntakeDetails;
  suggestedDocuments?: (PartnerRequiredDocument & { scope: z.infer<typeof partnerDocumentScope>; stage?: z.infer<typeof partnerDocumentStage>; documentId: string })[];
  suggestedDocumentNotes?: { scope: z.infer<typeof partnerDocumentScope>; stage?: z.infer<typeof partnerDocumentStage>; value: string; documentId: string }[];
  suggestedCalendar?: (PartnerCalendarRow & { documentId: string })[];
  suggestedGrades?: (PartnerGradeRule & { level: z.infer<typeof partnerStudyLevel>; documentId: string })[];
  suggestedAges?: (PartnerAgeRule & { level: z.infer<typeof partnerStudyLevel>; documentId: string })[];
  suggestedExams?: (PartnerAcademicExam & { documentId: string })[];
  suggestedLanguageExams?: (PartnerLanguageExam & { documentId: string })[];
  suggestedLanguageConditions?: { value: string; documentId: string }[];
  suggestedNationalities?: string[];
  suggestedFees?: (PartnerFeeRow & { field: PartnerFeeField; documentId: string })[];
  reviewedAt?: string;
  programmeRevision?: { approved: boolean };
  staffReviewedFields?: PartnerIntakeField[];
  programmePolicies?: PartnerProgrammePolicies;
  programmePeriods?: { id: number; term: string; campus?: string | null }[];
};

export type PartnerCatalogField = PartnerIntakeField;
export type PartnerCatalogReviewReason = "missingEvidence" | "noProgram" | "officialSource" | "policyScope" |
  "invalidGrade" | "examScale" | "languageAlternative" | "calendarDetails" | "calendarMatch" |
  "feeCurrency" | "feeVariants" | "programException" | "documentConditions" | "sourceConflict" | "packageOnly";
export type PartnerCatalogTarget = "programDocuments" | "programAdmission" | "programNotes" | "universityLanguage" |
  "universityNationality" | "universityCalendar" | "programFees" | "universityProcess" | "universityDeposit" | "onboardingAge" |
  "programLanguage" | "programCalendar" | "programPolicy";
export type PartnerCatalogChange = {
  field: PartnerCatalogField;
  target: PartnerCatalogTarget;
  level?: PartnerDocumentLevel;
  label?: string;
  programmeId?: string;
  programmePeriodId?: number;
  programmeMode?: "override" | "source" | "inherit";
  publishesToCatalogue?: boolean;
  current: { values: string[]; programIds?: number[] }[];
  proposed: string[];
  sources: string[];
  status: "proposed" | "review" | "missing" | "unchanged";
  reasons: PartnerCatalogReviewReason[];
};
export type PartnerCatalogPreview = {
  university: string;
  academicYear: number;
  revision: number;
  published: boolean;
  reviewed: boolean;
  documentEvidenceOnly: boolean;
  programs: { id: number; name: string; degree: string | null; language: string | null }[];
  packagePrograms: { matched: number; unresolved: number };
  programmeMatches?: Record<string, number>;
  changes: PartnerCatalogChange[];
};

export type PartnerCatalogPreviewResponse = PartnerCatalogPreview & {
  selections: import("./universityPartnerCatalogChoices").PartnerCatalogueSelection[];
  review?: {
    catalogue: import("./universityPartnerCatalogChoices").PartnerCatalogue;
    countries: { code: string; name: string }[];
    originalAnswers: PartnerIntakeView["answers"];
  };
};

export * from "./universityPartnerCatalogChoices";
export * from "./universityPartnerProgrammePolicy";
