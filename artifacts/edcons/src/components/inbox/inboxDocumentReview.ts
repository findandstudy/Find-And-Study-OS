import { splitGpa } from "@workspace/api-zod/grades";
import { areEquivalentDocTypes } from "@workspace/doc-equivalence";
import type { ChatAttachment, PersistedDocument } from "./InboxStudentTab";

export const documentReviewFields = {
  firstName: "First name",
  lastName: "Last name",
  dateOfBirth: "Date of birth",
  gender: "Gender",
  nationality: "Nationality",
  passportNumber: "Passport number",
  passportIssueDate: "Passport issue date",
  passportExpiry: "Passport expiry date",
  motherName: "Mother's name",
  fatherName: "Father's name",
  email: "Email",
  phone: "Phone",
  address: "Address",
  addressCity: "City",
  postalCode: "Postal code",
  institutionName: "Awarding institution",
  fieldOfStudy: "Field of study",
  educationCountry: "Country of education",
  graduationYear: "Graduation year",
  gpa: "Grade average",
  languageScore: "Language test score",
} as const;

export type ReviewField = keyof typeof documentReviewFields;
export type ReviewValues = Partial<Record<ReviewField, string>>;

export type ReviewEvidence = {
  attachment: ChatAttachment;
  extracted: Record<string, unknown>;
};

export type ReviewCandidate = {
  value: string;
  sources: { attachment: ChatAttachment; page?: number }[];
  lowConfidence: boolean;
};

export function reviewAttachmentKey(attachment: ChatAttachment): string {
  return [attachment.msgId, attachment.attachIdx].join(":");
}

export function reviewableAttachment(attachment: ChatAttachment): boolean {
  return attachment.direction === "inbound"
    && (attachment.previewKind === "pdf" || attachment.previewKind === "image");
}

export function savedReviewDocuments(attachments: ChatAttachment[], documents: PersistedDocument[]) {
  const attachmentKeys = new Set(attachments.map(reviewAttachmentKey));
  return new Map(documents.flatMap(document => {
    const key = document.sourceAttachmentId;
    return key && attachmentKeys.has(key) ? [[key, document.type] as const] : [];
  }));
}

export function buildReviewCandidates(evidence: ReviewEvidence[]) {
  const fields: Partial<Record<ReviewField, ReviewCandidate[]>> = {};
  for (const { attachment, extracted } of evidence) {
    const pageNumbers = extracted.pageNumbers;
    const pages = pageNumbers && typeof pageNumbers === "object" && !Array.isArray(pageNumbers)
      ? pageNumbers as Record<string, unknown>
      : {};
    for (const field of Object.keys(documentReviewFields) as ReviewField[]) {
      let raw = extracted[field];
      if (field === "institutionName") raw ??= extracted.schoolName ?? extracted.highSchool;
      if (field === "passportNumber" && extracted.passportNumberRejected) continue;
      if (field === "gpa") {
        const grade = splitGpa(extracted.gpaRaw ?? raw, extracted.gpaRaw == null ? extracted.gpaScale : undefined);
        raw = grade ? [grade.score, grade.scale].join(" / ") : null;
      }
      if (typeof raw !== "string" && typeof raw !== "number") continue;
      const value = String(raw).replace(/\s+/g, " ").trim();
      if (!value || value.length > 500) continue;
      const page = pages[field];
      const source = {
        attachment,
        page: typeof page === "number" && Number.isInteger(page) && page > 0 && page <= 1000 ? page : undefined,
      };
      const candidates = (fields[field] ??= []);
      const previous = candidates.find(candidate => candidate.value.toLowerCase() === value.toLowerCase());
      const lowConfidence = extracted.confidence === "low";
      if (previous) {
        previous.sources.push(source);
        previous.lowConfidence &&= lowConfidence;
      } else {
        candidates.push({ value, sources: [source], lowConfidence });
      }
    }
  }
  return fields;
}

export function suggestReviewDocumentType(extracted: Record<string, unknown>, options: string[]) {
  if (extracted.confidence === "low" || typeof extracted.documentType !== "string") return "";
  const suggested = extracted.documentType.trim().toLowerCase();
  if (suggested === "other") return "";
  if (options.includes(suggested)) return suggested;
  const equivalent = options.filter(type => areEquivalentDocTypes(type, suggested));
  if (equivalent.length === 1) return equivalent[0];
  // A generic "diploma" or "transcript" is ambiguous if the programme
  // requires the same kind of document at more than one education level.
  const category = suggested === "diploma" ? /(?:diploma|certificate)$/ : suggested === "transcript" ? /(?:transcript|marks_sheet)(?:_all_semesters)?$/ : null;
  if (!category) return "";
  const matching = options.filter(type => category.test(type)
    && !/language|other_|recognition|ssc_marks_sheet|^ielts|provisional/.test(type));
  return matching.length === 1 ? matching[0] : "";
}
