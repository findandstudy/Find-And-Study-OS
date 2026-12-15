import type { UploadedDoc } from "@/pages/public/PublicProgramApplicationDialog";
import type { SchoolField } from "@workspace/api-zod/student-registration";

export const detailKeys = (school: SchoolField) => ["dateOfBirth", "gender", "passportNumber", "passportIssueDate", "passportExpiry",
  school, "graduationYear", "motherName", "fatherName", "address"] as const;
export type Details = Partial<Record<ReturnType<typeof detailKeys>[number], string>>;
export type RegistrationDraft = {
  programId: number;
  docs: Record<string, UploadedDoc>;
  details: Details;
  hasConflicts?: boolean;
};
export type SuggestedIdentity = Partial<Record<"firstName"|"lastName",string>>;
export type Candidate = {
  id:number;
  email:string;
  firstName:string;
  lastName:string;
  accessMode:"registration";
  registration:{programId:number|null; programName:string|null; universityName:string|null};
};
