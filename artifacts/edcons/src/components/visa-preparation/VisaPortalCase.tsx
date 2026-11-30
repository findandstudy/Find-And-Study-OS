import { VISA_SCORE_COLORS, VISA_TOPIC_COLORS, VISA_CONTROL_KEYS, visaAssessmentSections, type VisaReportTopic } from "@workspace/api-zod";
import { VisaTopicFilters } from "./VisaTopicFilters";
import { useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Download,
  Eye,
  FileText,
  History,
  Upload,
} from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import { VISA_TEST_NOTICE, type VisaCaseReport } from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useDocumentPreview } from "@/components/DocumentPreviewDialog";
import { formatDate, getLocale } from "@/lib/i18n";
import { useDateFormatPublic } from "@/hooks/use-date-format";
import { VisaSelect } from "./VisaEditors";
import { VISA_WORKFLOW_API } from "./VisaStageRuleFields";
import type { VisaBridgeResponse } from "./VisaApplicationBridge";
import { visaPortalView, type PortalVisaCase } from "./visaPortalView";

type Props = {
  item: PortalVisaCase;
  bridge?: VisaBridgeResponse;
  busy: boolean;
  documentsPending: boolean;
  documentsError: boolean;
  retryDocuments: () => void;
  accepted: boolean;
  setAccepted: (value: boolean) => void;
  ownConsent: boolean;
  canConsent: boolean;
  canEvaluate: boolean;
  documentReviewEnabled?: boolean;
  stateLabel: (state: string) => string;
  action: (action: string, extra?: object) => void;
  run: (path: string, body: object) => Promise<void>;
  upload: (code: string, file: File) => Promise<void>;
  help: (code: string) => void;
  download: (report: VisaCaseReport, locale: string) => Promise<void>;
};

export function VisaPortalCase({
  item,
  bridge,
  busy,
  documentsPending,
  documentsError,
  retryDocuments,
  accepted,
  setAccepted,
  ownConsent,
  canConsent,
  canEvaluate,
  documentReviewEnabled = false,
  stateLabel,
  action,
  run,
  upload,
  help,
  download,
}: Props) {
  const { t, lang } = useI18n(),
    dateFormat = useDateFormatPublic();
  const view = visaPortalView(item, bridge);
  const formatScore = (n: number) =>
    new Intl.NumberFormat(getLocale(lang), { maximumFractionDigits: 2 }).format(
      n,
    );
  const blocked = Boolean(item.sourceBlocked || item.assessmentBlocked);
  const submissionReady = Boolean(
    item.submission && item.consent && (!canConsent || ownConsent),
  );
  const [selections, setSelections] = useState<Record<string, string>>({}),
    [submitAccepted, setSubmitAccepted] = useState(false),
    [previewBusy, setPreviewBusy] = useState(false),
    [previewFailed, setPreviewFailed] = useState(false),
    [attentionPage, setAttentionPage] = useState(0),
    [selectedTopic, setSelectedTopic] = useState<VisaReportTopic>("identityApplication");
  const { openPreview, dialog, previewState } = useDocumentPreview();
  useEffect(() => {
    setSelections({});
    setAttentionPage(0);
    setSubmitAccepted(false);
    setPreviewFailed(false);
  }, [item.id]);
  useEffect(() => {
    const href = previewState?.href;
    return () => {
      if (href?.startsWith("blob:")) URL.revokeObjectURL(href);
    };
  }, [previewState?.href]);
  const date = (value: string) => formatDate(lang, value, {}, dateFormat);
  const title = (report: VisaCaseReport) =>
    t(
      report.kind === "completed"
        ? "visaWorkflow.completed"
        : "visaWorkflow.preliminary",
    );
  const preview = async (report: VisaCaseReport) => {
    setPreviewBusy(true);
    setPreviewFailed(false);
    try {
      const blob = await customFetch<Blob>(
        `${VISA_WORKFLOW_API}/reports/${encodeURIComponent(item.application.code)}/${report.id}.pdf?locale=${lang}`,
        { responseType: "blob", headers: { Accept: "application/pdf" } },
      );
      if (
        !blob.size ||
        blob.size > 2097152 ||
        !blob.type.includes("application/pdf")
      )
        throw Error("Invalid PDF");
      const pdfData = await blob.arrayBuffer();
      openPreview({
        href: URL.createObjectURL(blob),
        name: `${title(report)} · v${report.version}`,
        kind: "pdf",
        canvasPdf: true,
        pdfData,
        revokeOnClose: true,
      });
    } catch {
      setPreviewFailed(true);
    } finally {
      setPreviewBusy(false);
    }
  };
  const fileInput = (code: string, name: string) => (
    <label
      className={buttonVariants({
        variant: "outline",
        size: "sm",
        className:
          "cursor-pointer gap-1.5 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 focus-within:ring-2 focus-within:ring-ring",
      })}
    >
      <Upload className="h-3.5 w-3.5" />
      {t("common.upload")}
      <input
        className="sr-only"
        type="file"
        accept="application/pdf,image/jpeg,image/png"
        aria-label={t("common.upload") + " · " + name}
        disabled={busy || blocked}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload(code, file);
        }}
      />
    </label>
  );
  const reuse = (code: string, name: string) => (
    <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-0 flex-1 basis-[180px]">
        <VisaSelect
          label={t("visaWorkflow.reuse") + " · " + name}
          value={selections[code] ?? ""}
          onChange={(value) =>
            setSelections((old) => ({ ...old, [code]: value }))
          }
          options={[
            { value: "", label: t("common.select") },
            ...(bridge?.existingDocuments ?? []).map((d) => ({
              value: String(d.id),
              label: d.name,
            })),
          ]}
        />
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || blocked || !selections[code]}
        onClick={() =>
          void run(
            `/applications/${item.application.recordBinding!.applicationId}/reuse-document`,
            {
              requirementCode: code,
              documentId: Number(selections[code]),
              verified: false,
            },
          )
        }
      >
        {t("common.confirm")}
      </Button>
    </div>
  );
  const latest = view.latest;
  const topicRows = view.rows.filter(row => row.topic === selectedTopic);
  const attention = topicRows.filter(
    (row) => row.needsFile && row.check.requirement !== "optional",
  );
  const otherDocuments = topicRows.filter((row) => !attention.includes(row));
  const attentionPages = Math.max(1, Math.ceil(attention.length / 6));
  const currentAttentionPage = Math.min(attentionPage, attentionPages - 1);
  const visibleAttention = attention.slice(currentAttentionPage * 6, (currentAttentionPage + 1) * 6);
  const renderDocumentRow = (row: (typeof view.rows)[number]) => {
    const { check, document, provided, verified, notApplicable, needsFile, conditionUnresolved } =
      row;

    const issue = ["expired", "conflicting", "unreadable"].includes(
      check.state,
    );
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
      <div key={check.code} className="rounded-xl border border-border/70 p-3">
        <div className="flex items-start gap-3">
          <span
            className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${provided ? "bg-primary/10 text-primary" : notApplicable ? "bg-muted text-muted-foreground" : "border-2 border-dashed border-muted-foreground/40"}`}
            aria-label={t(
              provided
                ? "visaPortal.provided"
                : notApplicable
                  ? "visaWorkflow.notApplicable"
                  : "visaPortal.missing",
            )}
          >
            {provided ? (
              <Check className="h-4 w-4" />
            ) : notApplicable ? (
              "–"
            ) : null}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium leading-5">{check.name}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>
                {t(
                  check.requirement === "required"
                    ? "common.required"
                    : check.requirement === "conditional"
                      ? "visaPreparation.conditional"
                      : "common.optional",
                )}
              </span>
              <span>·</span>
              <span>
                {verified
                  ? stateLabel("verified")
                  : notApplicable
                    ? stateLabel("not_applicable")
                    : issue
                      ? stateLabel(check.state)
                      : conditionUnresolved
                        ? stateLabel("unresolved")
                        : provided
                        ? t(
                            view.historical
                              ? "visaPortal.provided"
                              : "visaWorkflow.awaitingAssessment",
                          )
                        : stateLabel("missing")}
              </span>
            </div>
            {check.condition && (
              <p className="mt-1 text-xs text-muted-foreground">
                {check.condition}
              </p>
            )}
            {provided && document && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {date(document.receivedAt)}
              </p>
            )}
          </div>
          {needsFile &&
            item.application.recordBinding &&
            fileInput(check.code, check.name)}
        </div>
        {!notApplicable && item.application.recordBinding && (
          <div className="ms-9 mt-2">
            {needsFile ? (
              <details>
                <summary className="cursor-pointer text-xs font-medium text-primary">
                  {t("visaWorkflow.reuse")}
                </summary>
                <div className="mt-2">{reuse(check.code, check.name)}</div>
              </details>
            ) : (
              <details>
                <summary className="cursor-pointer text-xs font-medium text-primary">
                  {t("common.upload")}
                </summary>
                <div className="mt-2 space-y-2">
                  {fileInput(check.code, check.name)}
                  {reuse(check.code, check.name)}
                </div>
              </details>
            )}
          </div>
        )}
        {item.submission && !blocked && (
          <div className="ms-9 mt-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-0 text-xs"
              disabled={busy}
              onClick={() => help(check.code)}
            >
              {t("visaWorkflow.explainRequirement")}
            </Button>
          </div>
        )}
        {explanation && (
          <details className="ms-9 mt-2 rounded-lg border p-2 text-xs">
            <summary className="cursor-pointer font-medium">
              {t("visaWorkflow.explainRequirement")}
            </summary>
            {explanation.mode === "simulation" && (
              <p className="mt-2 text-muted-foreground">
                {t("visaPreparation.simulation")}
              </p>
            )}
            <p className="my-2 whitespace-pre-line">{explanation.text}</p>
            <blockquote className="border-s-2 ps-2 text-muted-foreground">
              {explanation.quote}
            </blockquote>
            <a
              href={explanation.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 block break-all text-primary underline"
            >
              {explanation.sourceCode}
            </a>
          </details>
        )}
      </div>
    );
  };
  return (
    <div className="space-y-4">
      <Card className="overflow-hidden border-border/70 shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">
            {item.application.institution}
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {item.application.program}
          </p>
          <p className="text-xs text-muted-foreground">
            {item.application.name}
          </p>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-center gap-3 rounded-xl border bg-primary/5 p-3">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-primary" />
            <div>
              <p className="text-2xl font-semibold tabular-nums">
                {documentsPending || documentsError || !view.rows.length
                  ? "—"
                  : view.provided}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("visaPortal.provided")}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 rounded-xl border p-3">
            <Upload className="h-5 w-5 shrink-0 text-muted-foreground" />
            <div>
              <p className="text-2xl font-semibold tabular-nums">
                {documentsPending || documentsError || !view.rows.length
                  ? "—"
                  : view.missing}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("visaPortal.missing")}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
      {item.sourceBlocked && (
        <div
          role="alert"
          className="flex gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
        >
          <CircleAlert className="h-4 w-4 shrink-0 mt-0.5" />
          <p>
            {t("visaPreparation.sourceIssue")}
            {view.historical ? " · " + t("visaPortal.historicalChecklist") : ""}
          </p>
        </div>
      )}
      {item.assessmentBlocked && !item.sourceBlocked && (
        <p
          role="alert"
          className="rounded-xl border border-destructive/30 p-3 text-sm text-destructive"
        >
          {t("visaWorkflow.evidenceChanged")}
        </p>
      )}
      {latest && (
        <Card className="border-primary/20 shadow-sm">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">
                {t("visaPortal.latest")}
              </CardTitle>
              <Badge variant="outline">
                {t(
                  latest.current
                    ? "visaWorkflow.current"
                    : "visaWorkflow.outdated",
                )}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {title(latest)} · v{latest.version} · {date(latest.createdAt)}
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center gap-4">
              <div
                style={
                  [8, 9, 10].includes(latest.presentationVersion ?? 0)
                    ? {
                        borderColor: VISA_SCORE_COLORS.overall + "33",
                        color: VISA_SCORE_COLORS.overall,
                        backgroundColor: VISA_SCORE_COLORS.overall + "0d",
                      }
                    : undefined
                }
                className="flex h-24 w-24 shrink-0 flex-col items-center justify-center rounded-full border-[6px] border-primary/20 bg-primary/5 text-primary"
              >
                <span className="text-3xl font-bold tabular-nums">
                  {formatScore(latest.assessment.total)}
                </span>
                <span className="text-xs">/100</span>
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">
                  {t("visaWorkflow.score")}
                </p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {t("visaWorkflow.policy")}
                </p>
                {["TEST-SCORE-3-AREAS95-MEAN", "TEST-SCORE-4-TOPICS95-MEAN"].includes(latest.assessment.policy) && (
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {t("visaWorkflow." + (latest.assessment.topics ? "topicMethod" : "scoreMethod"))}
                  </p>
                )}
                <p className="mt-1 text-xs text-muted-foreground">
                  {latest.reference}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              {visaAssessmentSections(latest.assessment).map(([key, score]) => (
                <div
                  key={key}
                  style={
                    [8, 9, 10].includes(latest.presentationVersion ?? 0)
                      ? {
                          borderTop:
                            "3px solid " +
                            (latest.assessment.topics ? VISA_TOPIC_COLORS[key as keyof typeof VISA_TOPIC_COLORS] : VISA_SCORE_COLORS[
                              key as keyof typeof VISA_SCORE_COLORS
                            ]),
                        }
                      : undefined
                  }
                  className="rounded-lg bg-muted/40 p-3"
                >
                  <p className="text-[11px] text-muted-foreground">
                    {t("visaWorkflow." + key)}
                  </p>
                  {latest.assessment.topics?.find(topic => topic.key === key)?.applicableCount === 0 && <p className="mt-1 text-[11px] text-muted-foreground">{t("visaWorkflow.noApplicableRequirements")}</p>}
                  <p className="mt-1 text-lg font-semibold tabular-nums">
                    {formatScore(score)}
                    <span className="text-xs font-normal text-muted-foreground">
                      {" "}
                      /100
                    </span>
                  </p>
                  {latest.assessment.topics?.find(topic => topic.key === key && topic.applicableCount > 0) && <details className="mt-2 text-[11px]">
                    <summary className="cursor-pointer text-muted-foreground">{t("common.status")}</summary>
                    <dl className="mt-2 space-y-1">{VISA_CONTROL_KEYS.map(control => <div key={control} className="flex flex-wrap justify-between gap-1"><dt>{t("visaWorkflow." + control)}</dt><dd className="tabular-nums">{formatScore(latest.assessment.topics!.find(topic => topic.key === key)!.controls[control])}/100</dd></div>)}</dl>
                  </details>}
                </div>
              ))}
            </div>
            {latest.assessment.checks.some(
              (c) => c.critical && c.state !== "verified",
            ) ? (
              <details className="rounded-lg border p-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  {t("visaWorkflow.criticalIncomplete")}
                </summary>
                <ul className="mt-2 list-disc space-y-1 ps-4 text-xs text-muted-foreground">
                  {latest.assessment.checks
                    .filter((c) => c.critical && c.state !== "verified")
                    .map((c) => (
                      <li key={c.code}>
                        {c.topic && <strong>{t("visaWorkflow." + c.topic)}: </strong>}
                        {c.name} · {stateLabel(c.state)}
                      </li>
                    ))}
                </ul>
              </details>
            ) : (
              <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                {title(latest)}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                disabled={busy || previewBusy}
                onClick={() => void preview(latest)}
              >
                <Eye className="h-4 w-4" />
                {t("common.preview")}
              </Button>
              {[...new Set([lang, "en"])].map((locale) => (
                <Button
                  key={locale}
                  size="sm"
                  className="gap-1.5"
                  disabled={busy}
                  onClick={() => void download(latest, locale)}
                >
                  <Download className="h-4 w-4" />
                  {t("common.download")} PDF · {locale.toUpperCase()}
                </Button>
              ))}
            </div>
            {previewFailed && (
              <p role="alert" className="text-sm text-destructive">
                {t("common.error")}
              </p>
            )}
          </CardContent>
        </Card>
      )}
      <Card className="shadow-sm" data-visa-documents="attention">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Upload className="h-4 w-4 text-primary" />
            {t("visaPortal.missing")} ·{" "}
            {documentsError || documentsPending || !view.rows.length
              ? "—"
              : attention.length}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {t("visaWorkflow.uploadTestHint")}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {documentsError ? (
            <div
              role="alert"
              className="flex items-center gap-2 text-sm text-destructive"
            >
              {t("common.error")}
              <Button size="sm" variant="outline" onClick={retryDocuments}>
                {t("common.retry")}
              </Button>
            </div>
          ) : documentsPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("common.loading")}
            </p>
          ) : !view.rows.length ? (
            <p className="text-sm text-muted-foreground">
              {t(
                item.sourceBlocked
                  ? "visaPreparation.sourceIssue"
                  : "common.noResults",
              )}
            </p>
          ) : (
            <>
              <VisaTopicFilters value={selectedTopic} rows={view.rows} onChange={topic => { setSelectedTopic(topic); setAttentionPage(0); }} />
              {attention.length ? (
                <div className="grid gap-2 lg:grid-cols-2">
                  {visibleAttention.map(renderDocumentRow)}
                </div>
              ) : blocked || view.historical ? (
                <p className="text-sm text-muted-foreground">{t("visaPreparation.sourceIssue")}</p>
              ) : (
                <p className="flex items-start gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  {t("visaPortal.noMissing")}
                </p>
              )}

              {attentionPages > 1 && (
                <nav aria-label={t("visaPortal.missing")} className="flex items-center justify-between gap-3 border-t pt-3">
                  <Button size="sm" variant="outline" disabled={currentAttentionPage === 0} onClick={() => setAttentionPage(currentAttentionPage - 1)}>{t("common.previous")}</Button>
                  <span role="status" aria-live="polite" className="text-xs tabular-nums text-muted-foreground">{currentAttentionPage + 1} / {attentionPages} · {currentAttentionPage * 6 + 1}–{Math.min((currentAttentionPage + 1) * 6, attention.length)} / {attention.length}</span>
                  <Button size="sm" variant="outline" disabled={currentAttentionPage === attentionPages - 1} onClick={() => setAttentionPage(currentAttentionPage + 1)}>{t("common.next")}</Button>
                </nav>
              )}
              {otherDocuments.length > 0 && (
                <details
                  className="rounded-lg border"
                  data-visa-documents="existing"
                >
                  <summary className="cursor-pointer px-3 py-3 text-sm font-medium">
                    {t("visaWorkflow.checklist")} · {otherDocuments.length}
                  </summary>
                  <div className="divide-y border-t">
                    {otherDocuments.map((row) => (
                      <details key={row.check.code} className="group/document px-3">
                        <summary className="flex cursor-pointer list-none items-start gap-2 py-2.5 text-sm [&::-webkit-details-marker]:hidden">
                          <ChevronDown aria-hidden="true" className="mt-1 h-3 w-3 shrink-0 transition-transform group-open/document:rotate-180" />
                          <span className="flex min-w-0 items-start gap-2">
                            {row.provided ? (
                              <Check className="h-4 w-4 shrink-0 text-primary" />
                            ) : (
                              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                            )}
                            <span className="min-w-0 break-words">
                              {row.check.name}
                              <span className="ms-2 text-[11px] font-normal text-muted-foreground">
                                {row.notApplicable
                                  ? stateLabel("not_applicable")
                                  : row.verified
                                    ? stateLabel("verified")
                                    : row.provided
                                      ? t("visaWorkflow.awaitingAssessment")
                                      : t("common.optional")}
                              </span>
                            </span>
                          </span>
                        </summary>
                        <div className="pb-2">{renderDocumentRow(row)}</div>
                      </details>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
        </CardContent>
      </Card>
      <Card className="shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">
            {t("visaWorkflow.consent")}
          </CardTitle>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("visaWorkflow.policy")}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {item.consent && (
            <p className="flex items-center gap-2 text-xs text-primary">
              <CheckCircle2 className="h-4 w-4" />
              {t("visaPortal.consentRecorded")} ·{" "}
              {date(item.consent.recordedAt)}
            </p>
          )}
          {canConsent && (
            <>
              <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 accent-primary"
                  checked={ownConsent || accepted}
                  disabled={busy || ownConsent || blocked}
                  onChange={(e) => setAccepted(e.target.checked)}
                />
                <span>
                  {t("visaWorkflow.consent")}
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {t("visaWorkflow.notice")}
                  </span>
                </span>
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={busy || blocked || !accepted || ownConsent}
                  onClick={() =>
                    action("consent", { notice: VISA_TEST_NOTICE })
                  }
                >
                  {t("common.confirm")}
                </Button>
                {ownConsent && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setAccepted(false);
                      setSubmitAccepted(false);
                      action("withdraw");
                    }}
                  >
                    {t("visaWorkflow.withdrawConsent")}
                  </Button>
                )}
              </div>
              <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 accent-primary"
                  checked={submitAccepted}
                  disabled={busy || blocked || !ownConsent}
                  onChange={(e) => setSubmitAccepted(e.target.checked)}
                />
                <span>
                  {t("common.confirm")} · {t("visaWorkflow.submit")}
                </span>
              </label>
              <Button
                disabled={busy || blocked || !ownConsent || !submitAccepted}
                onClick={() => {
                  setSubmitAccepted(false);
                  action("submit");
                }}
              >
                {t("visaWorkflow.submit")}
              </Button>
            </>
          )}
          {item.submission && (
            <p className="text-xs text-muted-foreground">
              {t("studentDash.stageSubmitted")} ·{" "}
              {date(item.submission.recordedAt)}
            </p>
          )}
          <div className="flex flex-wrap gap-2 border-t pt-3">
            {canEvaluate && (
              <Button
                variant="outline"
                disabled={busy || blocked || !submissionReady}
                onClick={() =>
                  void run("/evaluate-test", {
                    caseCode: item.application.code,
                    engine: documentReviewEnabled ? "document_provider" : "known_answer",
                  })
                }
              >
                {documentReviewEnabled ? t("visaPortal.reviewDocuments") : t("visaPreparation.simulation") + " · " + t("visaWorkflow.score")}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy || blocked || !submissionReady}
              onClick={() => action("preliminary")}
            >
              {t("visaWorkflow.preliminary")}
            </Button>
            <Button
              disabled={busy || blocked || !submissionReady || documentsPending || documentsError || !view.canComplete}
              aria-describedby={!view.canComplete ? `visa-completion-${item.id}` : undefined}
              onClick={() => action("completed")}
            >
              {t("visaWorkflow.completed")}
            </Button>
          </div>
          {!view.canComplete && (
            <p id={`visa-completion-${item.id}`} className="text-xs text-muted-foreground">{t("visaWorkflow.criticalIncomplete")}</p>
          )}
        </CardContent>
      </Card>
      {view.reports.length > 0 && (
        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <History className="h-4 w-4" />
              {t("visaPortal.reports")}
              <Badge variant="secondary">{view.reports.length}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y">
            {view.reports.map((report, i) => (
              <div
                key={report.id}
                className="flex flex-wrap items-center gap-3 py-3 first:pt-0"
              >
                <FileText className="h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0 flex-1 basis-[180px]">
                  <p className="text-sm font-semibold">
                    {title(report)} · v{report.version}
                    {i === 0 && (
                      <Badge className="ms-2" variant="secondary">
                        {t("visaPortal.latest")}
                      </Badge>
                    )}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {date(report.createdAt)} ·{" "}
                    {formatScore(report.assessment.total)}/100 ·{" "}
                    {t(
                      report.current
                        ? "visaWorkflow.current"
                        : "visaWorkflow.outdated",
                    )}
                  </p>
                  <p className="mt-0.5 break-all text-[10px] text-muted-foreground">
                    {report.reference}
                  </p>
                </div>
                <div className="ms-auto flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || previewBusy}
                    onClick={() => void preview(report)}
                    aria-label={t("common.preview") + " · v" + report.version}
                  >
                    <Eye className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    className="gap-1.5"
                    disabled={busy}
                    onClick={() => void download(report, lang)}
                  >
                    <Download className="h-4 w-4" />
                    {t("common.download")} PDF
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      {dialog}
    </div>
  );
}
