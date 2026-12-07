import { z } from "zod/v4";

export const partnerIntakeFields = [
  "process", "requiredDocuments", "academicExams", "minimumGrade", "ageLimit", "languageScores",
  "deposit", "refunds", "enrollmentFee", "applicationFee", "calendar", "excludedNationalities",
] as const;
export type PartnerIntakeField = typeof partnerIntakeFields[number];
export const partnerIntakeField = z.enum(partnerIntakeFields);
export const partnerIntakeValue = z.string().trim().min(1).max(2200);
export const partnerIntakeAnswers = z.partialRecord(partnerIntakeField, partnerIntakeValue);
export const partnerIntakeSteps = ["documents", "application", "admission", "fees", "programs", "media", "review"] as const;
export const partnerDocumentKind = z.enum(["admissions", "programs", "logo", "gallery"]);
export type PartnerDocumentKind = z.infer<typeof partnerDocumentKind>;
export const partnerProgramKeys = [
  "name", "degree", "field", "language", "duration", "intakes", "currency", "feeType",
  "tuitionFee", "discountedFee", "applicationFee", "enrollmentFee", "depositFee", "minGpa", "minLanguageScore", "requirements",
] as const;
export const partnerProgramKey = z.enum(partnerProgramKeys);
export type PartnerProgramKey = z.infer<typeof partnerProgramKey>;
const programRowId = z.string().regex(/^[0-9a-f-]{36}:\d{1,2}:\d{1,4}$/);
export const partnerProgramRows = z.array(z.strictObject({
  id: programRowId,
  values: z.partialRecord(partnerProgramKey, z.string().max(600)),
  issues: z.array(z.enum(["identity", "currency", "amount", "duplicate", "tuition", "unmapped"])).max(6),
  unmappedColumns: z.array(z.string().min(1).max(120)).max(48).optional(),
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
export const partnerIntakeAccept = Object.keys(partnerIntakeTypes).map(ext => "." + ext).join(",");

export type PartnerIntakeDocument = {
  id: string; name: string; bytes: number; state: "uploaded" | "read" | "failed"; kind?: PartnerDocumentKind;
};
export type PartnerIntakeFinding = { value: string; documentId: string };
export type PartnerIntakeView = {
  answers: Partial<Record<PartnerIntakeField, string>>;
  findings: Partial<Record<PartnerIntakeField, PartnerIntakeFinding[]>>;
  documents: PartnerIntakeDocument[];
  submittedAt: string | null;
  progress?: PartnerIntakeProgress;
  programs?: PartnerProgramRow[];
  reviewedAt?: string;
};
