import type { VisaCase, VisaWorkflowState } from "@workspace/api-zod";
export function visaWorkflowNoticeEvents(
  previous: VisaWorkflowState,
  current: VisaWorkflowState,
) {
  return Object.entries(current.cases).flatMap(([caseCode, item]) => {
    const event = visaNoticeEvent(previous.cases[caseCode], item);
    return event ? [{ caseCode, event }] : [];
  });
}
/** One actionable notice per committed case change. Saving an unchanged case,
 * report presentation metadata or a read projection never creates an event. */
export function visaNoticeEvent(
  old: VisaCase | undefined,
  item: VisaCase,
): string | null {
  if (!item.application.recordBinding) return null;
  if (!old || (!old.active && item.active)) return "visa.case_started";
  if (
    item.reports.some(
      (report) => !old.reports.some((prior) => prior.id === report.id),
    )
  )
    return "visa.report_ready";
  if (
    item.evaluations?.some(
      (e) =>
        e.status === "completed" &&
        !old.evaluations?.some(
          (prior) => prior.id === e.id && prior.status === "completed",
        ),
    )
  )
    return "visa.documents_reviewed";
  if (
    item.submission &&
    JSON.stringify(item.submission) !== JSON.stringify(old.submission)
  )
    return "visa.submitted";
  if (JSON.stringify(item.consent) !== JSON.stringify(old.consent))
    return "visa.consent_changed";
  if (JSON.stringify(item.documents) !== JSON.stringify(old.documents))
    return "visa.review_required";
  return null;
}
