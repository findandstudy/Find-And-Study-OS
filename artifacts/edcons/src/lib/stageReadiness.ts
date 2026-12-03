export type StageReadiness = "missing" | "pending_review" | "documents_required" | "review_required";

export interface StageReadinessInput {
  missingRequestCount?: number | null;
  respondedRequestCount?: number | null;
  studentDocumentCount?: number | null;
  studentPendingDocumentCount?: number | null;
}

/**
 * The pipeline stage is still authoritative. This helper only describes what
 * the list badge should tell a human about a `missing_docs` row. In particular,
 * an uploaded/pending document must never be presented as a missing file.
 */
export function classifyStageReadiness(input: StageReadinessInput): StageReadiness {
  const missing = Math.max(0, input.missingRequestCount ?? 0);
  const responded = Math.max(0, input.respondedRequestCount ?? 0);
  const documents = Math.max(0, input.studentDocumentCount ?? 0);
  const pending = Math.max(0, input.studentPendingDocumentCount ?? 0);

  // An unresolved missing-document request remains blocking even after the
  // applicant has responded. `missingRequestCount` is already filtered to
  // unfulfilled requests by the API, so any positive value must win over
  // uploaded/pending student documents.
  if (missing > 0) return "missing";
  if (responded > 0 || pending > 0) return "pending_review";
  if (documents === 0) return "documents_required";
  return "review_required";
}
