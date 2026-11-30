export interface DocumentContentReference {
  fileKey?: unknown;
  fileUrl?: unknown;
}

export function hasStoredDocumentContent(input: DocumentContentReference): boolean {
  return [input.fileKey, input.fileUrl].some(
    (value) => typeof value === "string" && value.trim().length > 0,
  );
}

// Student uploads add evidence. Selecting a type is not consent to archive
// another document (including earlier files in the same intake batch).
export function shouldRetirePriorDocument(role: string, customRequest: boolean): boolean {
  return role !== "student" && !customRequest;
}
