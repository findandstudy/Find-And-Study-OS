import type { VisaWorkflowResponse, VisaCaseReport } from "@workspace/api-zod";
import type { VisaBridgeResponse } from "./VisaApplicationBridge";

export type PortalVisaCase = VisaWorkflowResponse["state"]["cases"][string];
export function visaPortalView(
  item: PortalVisaCase,
  bridge?: VisaBridgeResponse,
) {
  const reports = (
    [...item.reports] as Array<VisaCaseReport & { current?: boolean }>
  ).sort(
    (a, b) =>
      b.version - a.version ||
      b.createdAt.localeCompare(a.createdAt) ||
      b.id.localeCompare(a.id),
  );
  const latest = reports[0];
  const historical = !item.checklist?.length && Boolean(latest);
  const checklist = item.checklist?.length
    ? item.checklist
    : (latest?.assessment.checks ?? []);
  const sameApplication =
    !item.application.recordBinding ||
    bridge?.applicationId === item.application.recordBinding.applicationId;
  const available = new Set(
    sameApplication ? (bridge?.existingDocuments.map((d) => d.id) ?? []) : [],
  );
  const rows = checklist.map((check) => {
    const document = item.documents
      .filter((d) => d.requirementCode === check.code)
      .sort((a, b) => b.version - a.version)[0];
    const provided = Boolean(
      document &&
      !document.deleted &&
      (!item.application.recordBinding ||
        Boolean(
          document.sourceDocumentId && available.has(document.sourceDocumentId),
        )),
    );
    const verified =
      provided &&
      !historical &&
      !item.sourceBlocked &&
      !item.assessmentBlocked &&
      Boolean(item.evaluationComplete) &&
      check.state === "verified";
    const notApplicable =
      check.requirement === "conditional" &&
      check.state === "not_applicable" &&
      !item.assessmentBlocked;
    const needsFile =
      !notApplicable &&
      (!provided ||
        ["expired", "conflicting", "unreadable"].includes(check.state));
    return { check, document, provided, verified, notApplicable, needsFile };
  });
  return {
    reports,
    latest,
    historical,
    rows,
    provided: rows.filter((r) => r.provided && !r.notApplicable).length,
    missing: rows.filter(
      (r) => r.needsFile && r.check.requirement !== "optional",
    ).length,
  };
}
