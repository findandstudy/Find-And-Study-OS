import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  VISA_TEST_NOTICE,
  visaAssessmentSections,
  visaRequirementTopic,
  type VisaReportTopic,
  type VisaWorkflowResponse,
  type VisaCaseReport,
} from "@workspace/api-zod";
import { getLocale } from "@/lib/i18n";
import { useI18n } from "@/hooks/use-i18n";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { VisaSelect } from "./VisaEditors";
import { VisaPortalCase } from "./VisaPortalCase";
import { VisaTopicFilters } from "./VisaTopicFilters";
import { VISA_WORKFLOW_API, VisaStageRuleFields } from "./VisaStageRuleFields";
import { useAuth } from "@/hooks/use-auth";
import type { VisaBridgeResponse } from "./VisaApplicationBridge";
import {
  uploadDocumentFile,
  createDocumentRecord,
} from "@/lib/uploadDocumentFile";

export function VisaWorkflowPanel({
  portal = false,
  applicationCaseCode,
  bridge,
}: {
  portal?: boolean;
  applicationCaseCode?: string;
  bridge?: VisaBridgeResponse;
}) {
  const { t, lang } = useI18n(),
    { user } = useAuth();
  const formatScore = (n: number) => new Intl.NumberFormat(getLocale(lang), { maximumFractionDigits: 2 }).format(n);
  const query = useQuery({
    queryKey: ["visa-workflow", user?.id, user?.role],
    queryFn: () => customFetch<VisaWorkflowResponse>(VISA_WORKFLOW_API),
    retry: false,
  });
  const stages = useQuery({
    queryKey: ["visa-workflow", "application-stages"],
    queryFn: () =>
      customFetch<Array<{ key: string; label: string }>>(
        "/api/pipeline-stages/application",
      ),
    enabled: !portal && user?.role === "super_admin",
    retry: false,
  });
  const [stage, setStage] = useState("final_acceptance"),
    [index, setIndex] = useState("1"),
    [agency, setAgency] = useState(false),
    [caseCode, setCaseCode] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [accepted, setAccepted] = useState(false),
    [docState, setDocState] = useState("unreadable");
  const [existingDocument, setExistingDocument] = useState("");
  const [selectedTopic, setSelectedTopic] = useState<VisaReportTopic>("identityApplication");
  const helpKeys = useRef<Record<string, string>>({});
  useEffect(() => {
    if (stages.data?.length && !stages.data.some((row) => row.key === stage))
      setStage(
        stages.data.find((row) =>
          /final.*accept|accept.*final|final_kabul/i.test(row.key),
        )?.key ?? stages.data[0]!.key,
      );
  }, [stages.data, stage]);
  const data = query.data,
    item = applicationCaseCode
      ? data?.state.cases[applicationCaseCode]
      : (data?.state.cases[caseCode] ??
        Object.values(data?.state.cases ?? {})[0]);
  const portalDocuments = useQuery({
    queryKey: [
      "visa-application",
      item?.application.recordBinding?.applicationId,
      user?.id,
      user?.role,
    ],
    queryFn: () =>
      customFetch<VisaBridgeResponse>(
        VISA_WORKFLOW_API +
          "/applications/" +
          item!.application.recordBinding!.applicationId,
      ),
    enabled: portal && !!item?.application.recordBinding,
    retry: false,
  });
  const availableDocuments = bridge ?? portalDocuments.data;
  useEffect(() => {
    setAccepted(false);
    setExistingDocument("");
    setError(null);
  }, [item?.id, user?.id]);
  const upload = async (requirementCode: string, file: File) => {
    if (!item?.application.recordBinding || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!/^TEST\b/i.test(file.name) || file.size > 2 * 1024 * 1024)
        throw Error("synthetic_document_required");
      const stored = await uploadDocumentFile(file);
      const document = await createDocumentRecord({
        ...stored,
        name: file.name,
        originalFileName: file.name,
        type: "visa_" + requirementCode.toLowerCase(),
        studentId: item.application.recordBinding.studentId,
        applicationId: item.application.recordBinding.applicationId,
      });
      await run(
        "/applications/" +
          item.application.recordBinding.applicationId +
          "/reuse-document",
        {
          requirementCode,
          documentId: document.id,
          verified: false,
        },
      );
      await portalDocuments.refetch();
    } catch {
      setError(t("common.error") + " · " + t("visaWorkflow.notice"));
    } finally {
      setBusy(false);
    }
  };
  const run = async (path: string, body: object) => {
    setBusy(true);
    setError(null);
    try {
      await customFetch(VISA_WORKFLOW_API + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: data?.revision, ...body }),
      });
      await query.refetch();
    } catch (reason) {
      const code = (reason as { data?: { error?: string } }).data?.error ?? "";
      setError(
        [
          "source_observation_due",
          "invalid_source",
          "source_changed",
          "unapproved",
          "route_mismatch",
        ].includes(code)
          ? t("visaPreparation.sourceIssue")
          : ["consent_required", "student_submission_required"].includes(code)
            ? t("visaWorkflow.consent")
            : code === "critical_incomplete"
              ? t("visaWorkflow.criticalIncomplete")
              : code === "application_binding_changed"
                ? t("visaWorkflow.evidenceChanged")
                : t("visaPreparation.invalidFields"),
      );
      await query.refetch();
    } finally {
      setBusy(false);
    }
  };
  const action = (action: string, extra: object = {}) =>
    item &&
    void run(portal ? "/command" : "/simulate-student", {
      caseCode: item.application.code,
      action,
      ...extra,
    });
  const help = (requirementCode: string) => {
    if (!item) return;
    const key = [
      item.application.code,
      requirementCode,
      item.submission?.inputHash,
      lang,
    ].join(":");
    const previous = item.helpAttempts?.find(
      (row) => row.id === helpKeys.current[key],
    );
    if (
      !helpKeys.current[key] ||
      previous?.status === "failed" ||
      previous?.status === "cancelled"
    )
      helpKeys.current[key] = crypto.randomUUID();
    void run("/help-test", {
      caseCode: item.application.code,
      requirementCode,
      locale: lang,
      idempotencyKey: helpKeys.current[key],
    });
  };
  const downloadReport = async (report: VisaCaseReport, locale: string) => {
    setBusy(true);
    setError(null);
    try {
      const blob = await customFetch<Blob>(
        VISA_WORKFLOW_API +
          "/reports/" +
          encodeURIComponent(item!.application.code) +
          "/" +
          report.id +
          ".pdf?locale=" +
          locale,
        { responseType: "blob", headers: { Accept: "application/pdf" } },
      );
      if (!blob.type.includes("application/pdf") || blob.size > 2097152)
        throw Error("invalid_pdf");
      const url = URL.createObjectURL(blob),
        anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `TEST-VISA-${report.id}-${locale}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError(t("common.error") + " " + t("common.retry"));
    } finally {
      setBusy(false);
    }
  };
  const student = portal && user?.role === "student";
  const ownConsent =
    !!item?.consent &&
    item.consent.actorId ===
      (portal ? user?.id : item.application.studentActorId);
  const testStudentControls =
    (!portal || student) && (portal || !item?.consent || ownConsent);
  const stateLabel = (state: string) =>
    state === "verified"
      ? t("sign.verified")
      : state === "missing"
        ? t("visaPreparation.missing")
        : state === "expired"
          ? t("stageDocs.validUntilExpired")
          : state === "conflicting"
            ? t("visaPreparation.sourceConflict")
            : state === "optional"
              ? t("common.optional")
              : state === "not_applicable"
                ? t("visaWorkflow.notApplicable")
                : state === "unreadable"
                  ? t("visaWorkflow.unreadable")
                  : t("common.unknown");
  if (query.isPending) return <p role="status">{t("common.loading")}</p>;
  const failure = query.error as { status?: number; data?: { error?: string } } | null;
  if (portal && !data && failure?.status === 404 && failure.data?.error === "not_available") {
    return (
      <div role="status" data-testid="visa-preparation-unavailable" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/40 p-4 text-sm">
        <span>{t("visaWorkflow.unavailable")}</span>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }
  if (!data)
    return (
      <p role="alert">
        {t("common.error")}{" "}
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </p>
    );
  return (
    <div className="w-full min-w-0 space-y-4">
      <p className="rounded-xl border bg-muted/40 p-4 text-sm">
        {t("visaWorkflow.notice")}
      </p>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {!portal && !applicationCaseCode && user?.role === "super_admin" && (
        <Card>
          <CardHeader>
            <CardTitle>{t("visaWorkflow.stageRule")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <VisaSelect
              label={t("common.stage")}
              value={stage}
              onChange={setStage}
              options={(stages.data ?? []).map((row) => ({
                value: row.key,
                label: row.label,
              }))}
            />
            {stages.data?.some((row) => row.key === stage) && (
              <VisaStageRuleFields stageKey={stage} />
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              <VisaSelect
                label={t("common.student")}
                value={index}
                onChange={setIndex}
                options={Array.from({ length: 10 }, (_, i) => ({
                  value: String(i + 1),
                  label: `TEST-${i + 1}`,
                }))}
              />
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={agency}
                  onChange={(e) => setAgency(e.target.checked)}
                />
                {t("pipelineNotice.agent")}
              </label>
              <Button
                disabled={busy}
                onClick={() =>
                  void run("/activate-test", {
                    index: Number(index),
                    stageKey: stage,
                    agency,
                  })
                }
              >
                {t("visaWorkflow.activate")}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {!applicationCaseCode && (!portal || Object.keys(data.state.cases).length > 1) && (
        <VisaSelect
          label={t("visaWorkflow.title")}
          value={item?.application.code ?? ""}
          onChange={(value) => {
            setCaseCode(value);
            setAccepted(false);
          }}
          options={Object.values(data.state.cases).map((row) => ({
            value: row.application.code,
            label: row.application.code + " · " + row.application.name,
          }))}
        />
      )}
      {!item ? (
        <p className="py-6 text-sm text-muted-foreground">
          {t("common.noResults")}
        </p>
      ) : portal ? (
        <VisaPortalCase item={item} bridge={availableDocuments} busy={busy}
          documentsPending={Boolean(item.application.recordBinding && !bridge && portalDocuments.isPending)}
          documentsError={Boolean(item.application.recordBinding && !bridge && portalDocuments.isError)}
          retryDocuments={() => void portalDocuments.refetch()}
          accepted={accepted} setAccepted={setAccepted} ownConsent={ownConsent}
          canConsent={testStudentControls} canEvaluate={Boolean(item.application.recordBinding && student)}
          documentReviewEnabled={data?.documentReviewEnabled}
          stateLabel={stateLabel} action={action} run={run} upload={upload} help={help} download={downloadReport}
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{item.application.name}</CardTitle>
            <p className="text-sm text-muted-foreground">
              {item.application.institution} · {item.application.program}
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("visaWorkflow.policy")}
            </p>
            {!portal && (
              <p className="text-sm">
                {t("visaPreparation.routeCode")}:{" "}
                <code dir="ltr">
                  {item.routeCode || t("visaPreparation.sourceIssue")}
                </code>
              </p>
            )}
            {testStudentControls && (
              <div className="space-y-3 rounded-xl border p-4">
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.target.checked)}
                  />
                  {t("visaWorkflow.consent")}
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={
                      busy ||
                      item.sourceBlocked ||
                      item.assessmentBlocked ||
                      !accepted ||
                      ownConsent
                    }
                    onClick={() =>
                      action("consent", { notice: VISA_TEST_NOTICE })
                    }
                  >
                    {t("visaWorkflow.consent")}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={
                      busy ||
                      item.sourceBlocked ||
                      item.assessmentBlocked ||
                      !ownConsent
                    }
                    onClick={() => action("submit")}
                  >
                    {t("visaWorkflow.submit")}
                  </Button>
                  {ownConsent && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => action("withdraw")}
                    >
                      {t("visaWorkflow.withdrawConsent")}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {item.sourceBlocked && (
              <p role="alert" className="text-sm text-destructive">
                {t("visaPreparation.sourceIssue")}
              </p>
            )}
            {item.assessmentBlocked && !item.sourceBlocked && (
              <p role="alert" className="text-sm text-destructive">
                {t("visaWorkflow.evidenceChanged")}
              </p>
            )}
            {portal && item.application.recordBinding && (
              <p className="text-xs text-muted-foreground">
                {t("visaWorkflow.uploadTestHint")}
              </p>
            )}
            {item.application.recordBinding ? (
              <VisaSelect
                label={t("visaWorkflow.reuse")}
                value={existingDocument}
                onChange={setExistingDocument}
                options={[
                  { value: "", label: t("common.select") },
                  ...(availableDocuments?.existingDocuments ?? []).map((d) => ({
                    value: String(d.id),
                    label: d.name,
                  })),
                ]}
              />
            ) : (
              <VisaSelect
                label={t("common.status")}
                value={docState}
                onChange={setDocState}
                options={[
                  "verified",
                  "unreadable",
                  "expired",
                  "conflicting",
                  "unverified",
                ].map((value) => ({ value, label: stateLabel(value) }))}
              />
            )}
            <VisaTopicFilters value={selectedTopic} onChange={setSelectedTopic} rows={(item.checklist ?? []).map(check => ({ topic: visaRequirementTopic(check), check, needsFile: !["verified", "optional", "not_applicable"].includes(check.state) }))} />
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th className="p-3 text-start">
                      {t("visaPreparation.documentCode")}
                    </th>
                    <th className="p-3 text-start">{t("common.status")}</th>
                    <th className="p-3 text-start">{t("common.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(item.checklist ?? []).filter(check => visaRequirementTopic(check) === selectedTopic).map((check) => {
                    const doc = item.documents
                      .filter((row) => row.requirementCode === check.code)
                      .at(-1);
                    const explanation = item.helpAttempts
                      ?.filter(
                        (row) =>
                          row.requirementCode === check.code &&
                          row.locale === lang &&
                          row.inputHash === item.submission?.inputHash &&
                          row.status === "completed",
                      )
                      .at(-1);
                    return (
                      <tr key={check.code} className="border-t">
                        <td className="p-3">
                          {check.name}
                          {check.requirement === "conditional" && (
                            <p className="mt-1 text-xs text-muted-foreground">
                              {t("visaPreparation.conditional")}
                              {check.condition ? " · " + check.condition : ""}
                            </p>
                          )}
                          {explanation && (
                            <details className="mt-2 rounded-lg border p-2">
                              <summary className="cursor-pointer">
                                {t("visaPreparation.aiTest")}
                              </summary>
                              {explanation.mode === "simulation" && (
                                <p className="mt-2 text-xs text-muted-foreground">
                                  {t("visaPreparation.simulation")}
                                </p>
                              )}
                              <p className="my-2 whitespace-pre-line">
                                {explanation.text}
                              </p>
                              <blockquote className="border-s-2 ps-2 text-xs">
                                {explanation.quote}
                              </blockquote>
                              <a
                                className="mt-2 block break-all text-xs underline"
                                href={explanation.sourceUrl}
                              >
                                {explanation.sourceCode}
                              </a>
                            </details>
                          )}
                        </td>
                        <td className="p-3">
                          {doc?.status === "unverified" &&
                          !item.evaluationComplete
                            ? t("visaWorkflow.awaitingAssessment")
                            : stateLabel(check.state)}
                        </td>
                        <td className="p-3">
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                busy ||
                                item.sourceBlocked ||
                                (!!item.application.recordBinding &&
                                  !existingDocument)
                              }
                              onClick={() =>
                                item.application.recordBinding
                                  ? void run(
                                      "/applications/" +
                                        item.application.recordBinding
                                          .applicationId +
                                        "/reuse-document",
                                      {
                                        requirementCode: check.code,
                                        documentId: Number(existingDocument),
                                        verified: !portal,
                                      },
                                    )
                                  : action("document", {
                                      requirementCode: check.code,
                                      status: "verified",
                                      origin: "existing",
                                    })
                              }
                            >
                              {t("visaWorkflow.reuse")}
                            </Button>
                            {portal && item.application.recordBinding ? (
                              <label
                                className={buttonVariants({
                                  variant: "outline",
                                  size: "sm",
                                  className:
                                    "cursor-pointer has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 focus-within:ring-2 focus-within:ring-ring",
                                })}
                              >
                                {t("visaWorkflow.document")}
                                <input
                                  className="sr-only"
                                  type="file"
                                  accept="application/pdf,image/jpeg,image/png"
                                  aria-label={
                                    t("visaWorkflow.document") +
                                    " · " +
                                    check.name
                                  }
                                  disabled={busy || item.sourceBlocked}
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = "";
                                    if (file) void upload(check.code, file);
                                  }}
                                />
                              </label>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={
                                  busy ||
                                  item.sourceBlocked ||
                                  !!item.application.recordBinding
                                }
                                onClick={() =>
                                  action("document", {
                                    requirementCode: check.code,
                                    status: docState,
                                    origin: "new",
                                  })
                                }
                              >
                                {t("visaWorkflow.document")}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                busy ||
                                item.sourceBlocked ||
                                item.assessmentBlocked ||
                                !item.submission
                              }
                              onClick={() => help(check.code)}
                            >
                              {t("visaWorkflow.explainRequirement")}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-2">
              {item.application.recordBinding && (!portal || student) && (
                <Button
                  variant="outline"
                  disabled={
                    busy ||
                    item.sourceBlocked ||
                    item.assessmentBlocked ||
                    !item.submission
                  }
                  onClick={() =>
                    void run("/evaluate-test", {
                      caseCode: item.application.code,
                    })
                  }
                >
                  {t("visaPreparation.simulation") +
                    " · " +
                    t("visaWorkflow.score")}
                </Button>
              )}
              <Button
                variant="outline"
                disabled={
                  busy ||
                  item.sourceBlocked ||
                  item.assessmentBlocked ||
                  !item.submission
                }
                onClick={() => action("preliminary")}
              >
                {t("visaWorkflow.preliminary")}
              </Button>
              <Button
                disabled={
                  busy ||
                  item.sourceBlocked ||
                  item.assessmentBlocked ||
                  !item.submission
                }
                onClick={() => action("completed")}
              >
                {t("visaWorkflow.completed")}
              </Button>
            </div>
            <ul className="space-y-3">
              {item.reports.map((report) => (
                <li key={report.id} className="rounded-xl border p-4">
                  <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {visaAssessmentSections(report.assessment).map(
                      ([key, score]) => (
                        <div
                          key={key}
                          className="rounded-lg bg-muted/40 p-2 text-xs"
                        >
                          {t("visaWorkflow." + key)}: {formatScore(score)}/100
                        </div>
                      ),
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <strong>
                        {t(
                          report.kind === "completed"
                            ? "visaWorkflow.completed"
                            : "visaWorkflow.preliminary",
                        )}{" "}
                        · v{report.version}
                      </strong>
                      <p className="text-xs text-muted-foreground">
                        {report.reference} · {report.createdAt.slice(0, 10)}
                      </p>
                      {["TEST-SCORE-3-AREAS95-MEAN", "TEST-SCORE-4-TOPICS95-MEAN"].includes(report.assessment.policy) && <p className="text-xs text-muted-foreground">{t("visaWorkflow." + (report.assessment.topics ? "topicMethod" : "scoreMethod"))}</p>}
                      <p>
                        {t("visaWorkflow.score")}: {formatScore(report.assessment.total)}/100
                        ·{" "}
                        {t(
                          (report as VisaCaseReport & { current?: boolean })
                            .current
                            ? "visaWorkflow.current"
                            : "visaWorkflow.outdated",
                        )}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {[...new Set(["en", lang])].map((locale) => (
                        <Button
                          key={locale}
                          disabled={busy}
                          variant="outline"
                          onClick={() => void downloadReport(report, locale)}
                        >
                          {t("common.download")} PDF · {locale.toUpperCase()}
                        </Button>
                      ))}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      {!portal && (
        <Card>
          <CardHeader>
            <CardTitle>{t("visaWorkflow.notifications")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button
              disabled={busy}
              variant="outline"
              onClick={() => void run("/mock-delivery", {})}
            >
              {t("visaWorkflow.notifications")}
            </Button>
            <ul className="space-y-2 text-sm">
              {Object.values(data.state.invitations).sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt)||a.key.localeCompare(b.key)).map((row) => (
                <li key={row.key} className="rounded-lg border p-3">
                  <code>{row.applicationCode}</code> ·{" "}
                  {t(row.kind === "documents_missing" ? "visaPortal.missing" : row.kind === "report_ready" ? "visaPortal.reports" : "visaWorkflow.title")} ·{" "}
                  {row.channel === "email" ? t("common.email") : "WhatsApp"} ·{" "}
                  {row.recipient === "agent"
                    ? t("pipelineNotice.agent")
                    : t("common.student")}{" "}
                  ·{" "}
                  {row.status === "cancelled"
                    ? t("staffCards.salary.cancelled")
                    : row.status === "delivered_mock"
                      ? t("followUps.completed")
                      : t("visaPreparation.simulation")}
                  {row.portalPath && (
                    <a className="ms-2 underline" href={row.portalPath}>
                      {t("common.view")}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
