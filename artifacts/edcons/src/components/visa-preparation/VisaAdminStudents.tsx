import {
  VisaBulkToolbar,
  VisaSelectAll,
  VisaSelectRow,
  useVisaSelection,
  downloadVisaCsv,
} from "./VisaBulkControls";
import { useState } from "react";
import { Eye } from "lucide-react";
import { TableRowActions } from "@/components/TableRowActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import type { VisaWorkflowResponse } from "@workspace/api-zod";
import { VISA_REPORT_TOPICS, VISA_TOPIC_COLORS, visaRequirementTopic } from "@workspace/api-zod";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { VISA_WORKFLOW_API } from "./VisaStageRuleFields";
import { useVisaCountryNames } from "./VisaCountrySelect";

/** Authorized admin projection only. This screen cannot impersonate consent,
 * upload documents or launch student assessments. The TEST simulator is separate. */
export function VisaAdminStudents() {
  const { user } = useAuth();
  const { t, lang } = useI18n(),
    countryName = useVisaCountryNames();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [reportsOpen, setReportsOpen] = useState(false);
  const query = useQuery({
    queryKey: ["visa-workflow", user?.id, user?.role],
    queryFn: () => customFetch<VisaWorkflowResponse>(VISA_WORKFLOW_API),
    retry: false,
  });
  const cases = Object.values(query.data?.state.cases ?? {}).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  const visibleCases = cases.filter((row) =>
    [
      row.application.name,
      row.application.code,
      row.application.institution,
      row.application.program,
      countryName(row.application.destination),
    ]
      .join(" ")
      .toLocaleLowerCase(lang)
      .includes(search.trim().toLocaleLowerCase(lang)),
  );
  const selection = useVisaSelection(
    visibleCases.map((row) => row.id),
    JSON.stringify([search, query.data?.revision]),
  );
  if (query.isPending) return <p role="status">{t("common.loading")}</p>;
  const failure = query.error as { status?: number; data?: { error?: string } } | null;
  if (!query.data)
    return (
      <div role="alert">
        {failure?.status === 404 && failure.data?.error === "not_available"
          ? t("visaWorkflow.unavailable")
          : t("common.error")}{" "}
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  const item = cases.find((row) => row.id === selected);
  const label = (state: string) =>
    t(
      state === "verified"
        ? "sign.verified"
        : state === "missing"
          ? "visaPreparation.missing"
          : state === "optional"
            ? "common.optional"
            : state === "not_applicable"
              ? "visaWorkflow.notApplicable"
              : state === "conflicting"
                ? "visaPreparation.sourceConflict"
                : state === "expired"
                  ? "stageDocs.validUntilExpired"
                  : state === "unreadable"
                    ? "visaWorkflow.unreadable"
                    : "common.pending",
    );
  const status = (row: (typeof cases)[number]) =>
    t(
      !row.active
        ? "common.inactive"
        : row.sourceBlocked
          ? "visaPreparation.sourceIssue"
          : !row.consent
            ? "visaWorkflow.consent"
            : !row.submission
              ? "common.pending"
              : "studentDash.stageSubmitted",
    );
  const latest = (row: (typeof cases)[number]) =>
    [...row.reports].sort((a, b) => b.version - a.version)[0];
  const missing = (row: (typeof cases)[number]) =>
    row.sourceBlocked
      ? "—"
      : (row.checklist?.filter(
          (check) =>
            !["verified", "optional", "not_applicable"].includes(check.state),
        ).length ?? "—");
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {t("visaAdmin.caseScope")}
      </p>
      <Card>
        <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>
            {t("common.students")}{" "}
            <Badge variant="secondary">{cases.length}</Badge>
          </CardTitle>
          <Input
            className="w-full sm:max-w-sm"
            aria-label={t("common.search")}
            placeholder={t("common.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </CardHeader>
        <CardContent>
          <VisaBulkToolbar
            selection={selection}
            revision={query.data.revision}
            label={(id) =>
              cases.find((row) => row.id === id)?.application.name ?? id
            }
            onExport={() =>
              downloadVisaCsv("students", [
                [
                  t("common.name"),
                  t("portalAutomation.operations.applicationLabel"),
                  t("visaPreparation.destination"),
                  t("common.status"),
                  t("visaPreparation.missing"),
                  t("visaPreparation.report"),
                ],
                ...visibleCases
                  .filter((row) => selection.ids.includes(row.id))
                  .map((row) => [
                    row.application.name,
                    row.application.code,
                    countryName(row.application.destination),
                    status(row),
                    missing(row),
                    latest(row)?.reference ?? "",
                  ]),
              ])
            }
          >
            <Button
              size="sm"
              variant="outline"
              onClick={() => setReportsOpen(true)}
            >
              {t("visaBulk.latestReports")}
            </Button>
          </VisaBulkToolbar>
          <Table className="min-w-[720px]">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <VisaSelectAll selection={selection} />
                </TableHead>
                <TableHead>{t("common.name")}</TableHead>
                <TableHead>{t("visaPreparation.destination")}</TableHead>
                <TableHead>{t("common.status")}</TableHead>
                <TableHead>{t("visaPreparation.missing")}</TableHead>
                <TableHead>{t("visaPreparation.report")}</TableHead>
                <TableHead className="text-end">{t("common.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleCases.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={
                    selection.ids.includes(row.id) ? "selected" : undefined
                  }
                >
                  <TableCell>
                    <VisaSelectRow
                      selection={selection}
                      id={row.id}
                      label={row.application.name}
                    />
                  </TableCell>
                  <TableCell>
                    <strong>{row.application.name}</strong>
                    <p className="text-xs text-muted-foreground">
                      {row.application.code}
                    </p>
                    <p className="text-xs">{row.application.institution}</p>
                  </TableCell>
                  <TableCell>
                    {countryName(row.application.destination)}
                  </TableCell>
                  <TableCell>{status(row)}</TableCell>
                  <TableCell>
                    {row.sourceBlocked
                      ? "—"
                      : (row.checklist?.filter(
                          (check) =>
                            ![
                              "verified",
                              "optional",
                              "not_applicable",
                            ].includes(check.state),
                        ).length ?? "—")}
                  </TableCell>
                  <TableCell>{row.reports.length}</TableCell>
                  <TableCell className="text-end">
                    <TableRowActions recordLabel={row.application.name}>
                      <DropdownMenuItem onSelect={() => setSelected(row.id)}>
                        <Eye /> {t("common.view")}
                      </DropdownMenuItem>
                    </TableRowActions>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!visibleCases.length && (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {t("common.noResults")}
            </p>
          )}
        </CardContent>
      </Card>
      <Dialog open={reportsOpen} onOpenChange={setReportsOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("visaBulk.latestReports")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("visaBulk.reportHint")}
          </p>
          <ul className="max-h-96 divide-y overflow-auto rounded-lg border">
            {visibleCases
              .filter((row) => selection.ids.includes(row.id))
              .map((row) => {
                const report = latest(row);
                return (
                  <li
                    key={row.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-3"
                  >
                    <div>
                      <strong className="text-sm">
                        {row.application.name}
                      </strong>
                      <p className="text-xs text-muted-foreground">
                        {row.application.code} ·{" "}
                        {report
                          ? `${report.reference} · v${report.version}`
                          : t("common.noResults")}
                      </p>
                    </div>
                    {report && (
                      <Button size="sm" variant="outline" asChild>
                        <a
                          href={`${VISA_WORKFLOW_API}/reports/${encodeURIComponent(row.application.code)}/${encodeURIComponent(report.id)}.pdf?locale=${encodeURIComponent(lang)}`}
                        >
                          {t("adminActivity.downloadPdf")}
                        </a>
                      </Button>
                    )}
                  </li>
                );
              })}
          </ul>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(item)}
        onOpenChange={(open) => !open && setSelected("")}
      >
        {item && (
          <DialogContent className="sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>
                {item.application.name} · {item.application.code}
              </DialogTitle>
            </DialogHeader>
            <p className="text-sm">
              {item.application.institution} · {item.application.program}
            </p>
            <Badge variant="outline" className="w-fit">
              {status(item)}
            </Badge>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl bg-muted/40 p-3 text-sm">
                {t("visaWorkflow.consent")}:{" "}
                {t(item.consent ? "common.done" : "common.pending")}
              </div>
              <div className="rounded-xl bg-muted/40 p-3 text-sm">
                {t("studentDash.stageSubmitted")}:{" "}
                {t(item.submission ? "common.done" : "common.pending")}
              </div>
            </div>
            <h3 className="font-semibold">{t("visaAdmin.requirements")}</h3>
            {item.sourceBlocked ? (
              <p
                role="status"
                className="text-sm text-amber-700 dark:text-amber-400"
              >
                {t("visaPreparation.sourceIssue")}
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {VISA_REPORT_TOPICS.map(topic => <details key={topic} open className="min-w-0 rounded-xl border border-t-[3px]" style={{ borderTopColor: VISA_TOPIC_COLORS[topic] }}>
                  <summary className="cursor-pointer p-3 text-sm font-semibold">{t("visaWorkflow." + topic)} <span className="font-normal text-muted-foreground">· {(item.checklist ?? []).filter(check => visaRequirementTopic(check) === topic).length}</span></summary>
                  <ul className="divide-y border-t">
                {item.checklist?.filter(check => visaRequirementTopic(check) === topic).map((check) => (
                  <li
                    key={check.code}
                    className="flex flex-wrap justify-between gap-2 p-3 text-sm"
                  >
                    <span>
                      {check.name}
                      {check.requirement && (
                        <Badge variant="outline" className="ms-2">
                          {t(
                            check.requirement === "conditional"
                              ? "visaPreparation.conditional"
                              : check.requirement === "optional"
                                ? "common.optional"
                                : "common.required",
                          )}
                        </Badge>
                      )}
                    </span>
                    <span>{label(check.state)}</span>
                  </li>
                ))}
                  </ul>
                </details>)}
              </div>
            )}
            <h3 className="font-semibold">{t("visaPreparation.report")}</h3>
            {!item.reports.length && (
              <p className="text-sm text-muted-foreground">
                {t("common.noResults")}
              </p>
            )}
            {[...item.reports].reverse().map((report) => (
              <div key={report.id} className="space-y-2 rounded-xl border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-sm">
                    {t(
                      report.kind === "completed"
                        ? "visaWorkflow.completed"
                        : "visaWorkflow.preliminary",
                    )}{" "}
                    · v{report.version}
                  </strong>
                  <Badge variant="secondary">
                    {report.assessment.total}/100
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {report.reference} ·{" "}
                  {new Date(report.createdAt).toLocaleString(lang)} ·{" "}
                  {t(
                    (report as typeof report & { current?: boolean }).current
                      ? "visaWorkflow.current"
                      : "visaWorkflow.outdated",
                  )}
                </p>
                <Button size="sm" variant="outline" asChild>
                  <a
                    href={`${VISA_WORKFLOW_API}/reports/${encodeURIComponent(item.application.code)}/${encodeURIComponent(report.id)}.pdf?locale=${encodeURIComponent(lang)}`}
                  >
                    PDF
                  </a>
                </Button>
              </div>
            ))}
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
