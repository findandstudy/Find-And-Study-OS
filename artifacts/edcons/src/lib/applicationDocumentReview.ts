import { splitGpa } from "@workspace/api-zod/grades";

const reviewFields = [
  "firstName", "lastName", "email", "phone", "nationality", "dateOfBirth", "gender",
  "passportNumber", "passportIssueDate", "passportExpiry", "motherName", "fatherName",
  "address", "highSchool", "universityBachelor", "universityMaster", "graduationYear", "languageScore",
] as const;

type ReviewField = typeof reviewFields[number];
export type ApplicationDocumentResponse = {
  extracted: Record<string, unknown>;
  warnings?: string[];
};

export function applicationAnalysisDocuments<T extends {key: string}>(documents: Record<string, T>): T[] {
  return Object.values(documents).filter(doc => !/^(photo|photograph|passport_photo)$/.test(doc.key.toLowerCase().replace(/[\s-]+/g, "_")));
}

export function applicationDocumentFields(input: unknown, includeUniversity = false): Partial<Record<ReviewField | "gpa", string>> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const data = input as Record<string, unknown>;
  const fields: Partial<Record<ReviewField | "gpa", string>> = {};
  for (const key of reviewFields) {
    if (!includeUniversity && (key==="universityBachelor" || key==="universityMaster")) continue;
    const value = data[key];
    if (typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value))) continue;
    const text = String(value).trim();
    if (!text || /^(null|n\/a|unknown)$/i.test(text)) continue;
    if (key === "gender" && text !== "female" && text !== "male") continue;
    fields[key] = text;
  }
  if (data.gpa != null) {
    const grade = splitGpa(data.gpa) ?? splitGpa(data.gpaRaw ?? data.gpa, data.gpaRaw == null ? data.gpaScale : undefined);
    if (grade) fields.gpa = grade.score + " / " + grade.scale;
  }
  return fields;
}
