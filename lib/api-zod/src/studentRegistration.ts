/** Public document analysis limits. Uploading the application is a separate operation. */
export const DOCUMENT_AI_MAX_FILES = 5;
export const DOCUMENT_AI_MAX_TOTAL_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_AI_MAX_FILE_BYTES = 5 * 1024 * 1024;

export const schoolFields = ["highSchool", "universityBachelor", "universityMaster"] as const;
export type SchoolField = typeof schoolFields[number];

/** Ask for the institution that awarded the preceding qualification. */
export function registrationSchoolField(profile: {
  completedEducationLevel?: string;
  targetEducationLevel?: string;
}): SchoolField {
  const completed = profile.completedEducationLevel;
  if (profile.targetEducationLevel === "master") return "universityBachelor";
  if (profile.targetEducationLevel === "doctorate") {
    return completed === "bachelor" ? "universityBachelor" : "universityMaster";
  }
  if (completed === "master") return "universityMaster";
  if (completed === "bachelor") return "universityBachelor";
  return "highSchool";
}
