/** Display-only projection. Never confers admission or submission authority. */
export function applicationReviewPending(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const value=raw as Record<string,unknown>;
  const record=(v:unknown):Record<string,unknown>=>v && typeof v==="object" && !Array.isArray(v) ? v as Record<string,unknown> : {};
  return value.status === "eligibility_review" || value.stage === "eligibility_review" || record(value.application).stage === "eligibility_review"
    || record(value.eligibilityReceipt).decision === "review_required" || record(value.eligibility).decision === "review_required";
}
