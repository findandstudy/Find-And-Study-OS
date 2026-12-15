import { DOCUMENT_AI_MAX_FILES, DOCUMENT_AI_MAX_FILE_BYTES, DOCUMENT_AI_MAX_TOTAL_BYTES } from "@workspace/api-zod/student-registration";
import { applicationDocumentFields } from "../../lib/applicationDocumentReview";

// Measure exactly what the API decodes, including scanned or combined PDFs.
// Never truncate the selection or increase the server's per-request budget.
export function analysisBatches<T extends {base64:string}>(files: readonly T[]) {
  const batches: T[][] = [];
  let bytes = 0;
  for (const file of files) {
    const data = file.base64;
    const size = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if (data.length % 4 || size <= 0 || size > DOCUMENT_AI_MAX_FILE_BYTES) return null;
    if (!batches.length || batches[batches.length - 1].length >= DOCUMENT_AI_MAX_FILES ||
        bytes + size > DOCUMENT_AI_MAX_TOTAL_BYTES) {
      batches.push([]);
      bytes = 0;
    }
    batches[batches.length - 1].push(file);
    bytes += size;
  }
  return batches;
}

// Do not guess which document is right if two batches disagree. Never let
// a later response restore a conflicted value or inject an unlisted field.
export function mergeAnalysis(parts: readonly unknown[]) {
  const values: Record<string,string> = {};
  const conflicts = new Set<string>();
  for (const part of parts) {
    const fields = applicationDocumentFields(part,true);
    for (const [key,value] of Object.entries(fields)) {
      if (!value || conflicts.has(key)) continue;
      const previous = values[key];
      if (previous && previous.toUpperCase() !== value.toUpperCase()) {
        delete values[key];
        conflicts.add(key);
      } else values[key] = value;
    }
  }
  return {values, conflicts};
}
