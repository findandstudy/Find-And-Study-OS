import type { UploadedDoc } from "@/pages/public/PublicProgramApplicationDialog";

export const detailKeys = ["dateOfBirth", "gender", "passportNumber", "passportIssueDate", "passportExpiry",
  "highSchool", "graduationYear", "motherName", "fatherName", "address"] as const;
export type Details = Partial<Record<typeof detailKeys[number], string>>;
export type RegistrationDraft = {
  programId: number;
  docs: Record<string, UploadedDoc>;
  details: Details;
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
