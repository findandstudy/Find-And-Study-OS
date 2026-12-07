import { z } from "zod/v4";

export const partnerIntakeFields = [
  "process", "requiredDocuments", "academicExams", "minimumGrade", "ageLimit", "languageScores",
  "deposit", "refunds", "enrollmentFee", "applicationFee", "calendar", "excludedNationalities",
] as const;
export type PartnerIntakeField = typeof partnerIntakeFields[number];
export const partnerIntakeField = z.enum(partnerIntakeFields);
export const partnerIntakeValue = z.string().trim().min(1).max(2200);
export const partnerIntakeAnswers = z.partialRecord(partnerIntakeField, partnerIntakeValue);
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
  id: string; name: string; bytes: number; state: "uploaded" | "read" | "failed";
};
export type PartnerIntakeFinding = { value: string; documentId: string; location: string };
export type PartnerIntakeView = {
  answers: Partial<Record<PartnerIntakeField, string>>;
  findings: Partial<Record<PartnerIntakeField, PartnerIntakeFinding[]>>;
  documents: PartnerIntakeDocument[];
  submittedAt: string | null;
};
