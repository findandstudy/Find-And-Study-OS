import { TableRowActions } from "@/components/TableRowActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  VisaBulkToolbar,
  VisaSelectAll,
  VisaSelectRow,
  useVisaSelection,
  downloadVisaCsv,
  visaBulkWrite,
} from "@/components/visa-preparation/VisaBulkControls";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Download, Plus } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import {
  publishedVisaVersion,
  visaSourceRoutes,
  visaEditableData,
  type VisaCatalogResponse,
  type VisaInstructions,
  type VisaPreviewResult,
  type VisaRecord,
  type VisaRecordKind,
  type VisaDestination,
  type VisaRoute,
  type VisaSourceContent,
  type VisaWorkbookPreview,
} from "@workspace/api-zod";
import {
  AdminPageDescription,
  AdminPageHeader,
  AdminPageTitle,
  AdminTabsList,
} from "@/components/layout/AdminPage";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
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
import { Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import {
  VisaField,
  VisaInstructionsEditor,
  VisaRouteEditor,
  VisaSelect,
  VisaSourceEditor,
} from "@/components/visa-preparation/VisaEditors";
import { useVisaCountryNames } from "@/components/visa-preparation/VisaCountrySelect";
import { VisaDestinationEditor } from "@/components/visa-preparation/VisaDestinationEditor";
import {
  VisaWorkspaceOverview,
  VisaDestinationTable,
  VisaRuleInventory,
  VisaPreparationPolicies,
} from "@/components/visa-preparation/VisaWorkspaceOverview";
import { useAuth } from "@/hooks/use-auth";
import { VisaWorkflowPanel } from "@/components/visa-preparation/VisaWorkflowPanel";
import { VisaAdminStudents } from "@/components/visa-preparation/VisaAdminStudents";
import { VisaSourceMaintenance } from "@/components/visa-preparation/VisaSourceMaintenance";

const API = "/api/visa-preparation";
const XLSX =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const errorKey = (error: unknown): string =>
  String(
    (error as { data?: { error?: string } }).data?.error ?? "not_available",
  );
const fetchJson = <T,>(path: string, method: string, data: unknown) =>
  customFetch<T>(API + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
type Editor =
  | {
      kind: "routes";
      record?: VisaRoute;
      section?: "all" | "requirements" | "steps";
    }
  | { kind: "sources"; record?: VisaSourceContent }
  | { kind: "instructions"; record?: VisaInstructions }
  | { kind: "destinations"; record?: VisaDestination };
const date = () => new Date().toISOString().slice(0, 10);
const initialRoute = (): VisaRoute => ({
  code: "TEST-",
  name: "",
  nationality: "",
  residence: "",
  applicationCountry: "",
  destination: "",
  visaType: "",
  consularRegion: "",
  reviewOn: date(),
  requirements: [],
  steps: [],
});
const initialSource = (): VisaSourceContent => ({
  code: "TEST-",
  routeCode: "",
  institution: "",
  url: "",
  text: "",
  checkedOn: date(),
  validThrough: date(),
  conflict: false,
});
const initialInstructions: VisaInstructions = {
  code: "TEST-INSTRUCTIONS",
  language: "en",
  tone: "",
  format: "checklist",
  directions: "",
};

function VisaStatus<T>({ record }: { record: VisaRecord<T> }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {record.activeVersion && (
        <Badge>
          {t("common.approved")} · v{record.activeVersion}
        </Badge>
      )}
      {record.draft && (
        <Badge variant="outline">{t("visaPreparation.draft")}</Badge>
      )}
      {!record.activeVersion && record.versions.length > 0 && (
        <Badge variant="secondary">{t("common.inactive")}</Badge>
      )}
    </div>
  );
}

function VisaHistory<T>({ record }: { record: VisaRecord<T> }) {
  const { t, lang } = useI18n();
  if (!record.versions.length)
    return <span className="text-muted-foreground">—</span>;
  return (
    <details className="min-w-32 text-xs">
      <summary className="cursor-pointer">
        {t("workPipelines.historyText")} ({record.versions.length})
      </summary>
      <ol className="mt-2 space-y-1">
        {[...record.versions].reverse().map((item) => (
          <li key={item.version}>
            v{item.version} ·{" "}
            {new Date(item.publishedAt).toLocaleString(lang, {
              dateStyle: "short",
              timeStyle: "short",
            })}
            <details className="mt-1">
              <summary className="cursor-pointer">{t("common.view")}</summary>
              <pre className="mt-1 max-h-44 max-w-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2">
                {JSON.stringify(item.data, null, 2)}
              </pre>
            </details>
          </li>
        ))}
      </ol>
    </details>
  );
}

function VisaReleaseActions<T>({
  kind,
  code,
  record,
  current,
  busy,
  release,
  inMenu = false,
}: {
  kind: VisaRecordKind;
  code: string;
  record: VisaRecord<T>;
  current: VisaCatalogResponse;
  busy: boolean;
  inMenu?: boolean;
  release: (
    kind: VisaRecordKind,
    code: string,
    action: "publish" | "archive",
  ) => void;
}) {
  const { t } = useI18n();
  if (!current.canPublish) return null;
  const madeDraft = record.draft?.editors.includes(current.actorId);
  if (inMenu) {
    return <>
      {record.draft && (
        <DropdownMenuItem disabled={busy || madeDraft} onSelect={() => release(kind, code, "publish")}>
          {madeDraft ? t("visaPreparation.independentReviewer") : t("visaPreparation.publish")}
        </DropdownMenuItem>
      )}
      {record.activeVersion && (
        <DropdownMenuItem disabled={busy} onSelect={() => release(kind, code, "archive")}>{t("tasks.archive")}</DropdownMenuItem>
      )}
    </>;
  }
  return (
    <>
      {record.draft &&
        (madeDraft ? (
          <span className="max-w-44 self-center text-xs text-muted-foreground">
            {t("visaPreparation.independentReviewer")}
          </span>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => release(kind, code, "publish")}
          >
            {t("visaPreparation.publish")}
          </Button>
        ))}
      {record.activeVersion && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => release(kind, code, "archive")}
        >
          {t("tasks.archive")}
        </Button>
      )}
    </>
  );
}

export default function VisaPreparation() {
  const { user } = useAuth();
  if (!user) return null;
  if (user.role !== "super_admin") return <div className="space-y-5"><VisaAdminStudents /></div>;
  return <VisaCatalog />;
}

function VisaCatalog() {
  const countryName = useVisaCountryNames();
  const [mainTab, setMainTab] = useState("overview");
  const [tab, setTab] = useState("routes");
  const { t, dir } = useI18n();
  const { toast } = useToast();
  const query = useQuery({
    queryKey: ["visa-preparation-catalog"],
    queryFn: () => customFetch<VisaCatalogResponse>(API),
    retry: false,
  });
  const current = query.data;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sourceSearch, setSourceSearch] = useState("");
  const [routeStatus, setRouteStatus] = useState("all");
  const [destination, setDestination] = useState("all");
  const [upload, setUpload] = useState<File | null>(null);
  const [excel, setExcel] = useState<VisaWorkbookPreview | null>(null);
  const [excelPage, setExcelPage] = useState(0);
  useEffect(() => setExcelPage(0), [excel?.hash]);
  const [testRoute, setTestRoute] = useState("");
  const [testScenario, setTestScenario] = useState("complete");
  const [preview, setPreview] = useState<VisaPreviewResult | null>(null);
  const errorLabel = (key: string) =>
    ({
      destination_unavailable: t("visaAdmin.catalogAvailability"),
      destination_paused: t("common.inactive"),
      unapproved: t("visaPreparation.unapproved"),
      instructions_unapproved: t("visaPreparation.unapproved"),
      independent_reviewer: t("visaPreparation.independentReviewer"),
      review_due: t("visaPreparation.reviewOn"),
      invalid_source: t("visaPreparation.sourceIssue"),
      source_changed: t("visaPreparation.sourceIssue"),
      missing_rules: t("visaPreparation.sourceIssue"),
      stale_revision: t("visaPreparation.stale"),
      route_conflict: t("visaPreparation.sourceConflict"),
      source_route_conflict: t("visaPreparation.sourceConflict"),
      duplicate_code: t("visaPreparation.sourceConflict"),
      formula: t("visaPreparation.workbookFormat"),
      missing_sheet: t("visaPreparation.workbookFormat"),
      invalid_headers: t("visaPreparation.workbookFormat"),
      invalid_workbook: t("visaPreparation.workbookFormat"),
      invalid_pdf: t("common.uploadFailed"),
      forbidden: t("workPipelines.forbidden"),
      invalid_input: t("visaPreparation.invalidFields"),
      unknown_route: t("common.notFound"),
      not_available: t("common.error"),
    })[key] ?? t("visaPreparation.invalidFields");
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (reason) {
      const code = errorKey(reason);
      setError(errorLabel(code));
      if (code === "stale_revision") await query.refetch();
    } finally {
      setBusy(false);
    }
  };
  const open = (item: Editor) => {
    setError(null);
    setEditor(item);
  };
  const routes = Object.values(current?.catalog.routes ?? {}).map(
    visaEditableData,
  );
  const sources = Object.values(current?.catalog.sources ?? {}).map(
    visaEditableData,
  );
  const instructions = current?.catalog.instructions["TEST-INSTRUCTIONS"];
  const matching = Object.values(current?.catalog.routes ?? {}).filter(
    (record) => {
      const route = visaEditableData(record);
      const text = [
        route.name,
        route.code,
        route.visaType,
        route.nationality,
        route.residence,
        route.applicationCountry,
        route.destination,
        route.consularRegion,
      ].join(" ");
      const includesStatus = {
        all: true,
        draft: Boolean(record.draft),
        approved: Boolean(record.activeVersion),
        inactive: !record.activeVersion && record.versions.length > 0,
      }[routeStatus];
      return (
        includesStatus &&
        (destination === "all" || route.destination === destination) &&
        text.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
      );
    },
  );
  const matchingSources = Object.values(current?.catalog.sources ?? {}).filter(
    (record) => {
      const source = visaEditableData(record);
      return (
        (destination === "all" ||
          routes.some(
            (route) =>
              visaSourceRoutes(source).includes(route.code) &&
              route.destination === destination,
          )) &&
        [
          source.code,
          source.institution,
          source.url,
          ...visaSourceRoutes(source),
        ]
          .join(" ")
          .toLocaleLowerCase()
          .includes(sourceSearch.trim().toLocaleLowerCase())
      );
    },
  );
  const routeSelection = useVisaSelection(
    matching.map((record) => visaEditableData(record).code),
    JSON.stringify([
      mainTab,
      tab,
      destination,
      search,
      routeStatus,
      current?.revision,
    ]),
  );
  const sourceSelection = useVisaSelection(
    matchingSources.map((record) => visaEditableData(record).code),
    JSON.stringify([
      mainTab,
      tab,
      destination,
      sourceSearch,
      current?.revision,
    ]),
  );
  if (query.isPending) return <p role="status">{t("common.loading")}</p>;
  const failure = query.error as { status?: number; data?: { error?: string } } | null;
  if (!current)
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

  const saved = async () => {
    await query.refetch();
    toast({ title: t("common.saved") });
  };
  const save = (
    kind: VisaRecordKind,
    data: VisaRoute | VisaSourceContent | VisaInstructions,
    pdf?: File | null,
  ) =>
    void run(async () => {
      const { revision } = await fetchJson<{ revision: number }>(
        "/draft/" + kind,
        "PUT",
        { revision: current.revision, data },
      );
      if (kind === "sources" && pdf) {
        try {
          await customFetch(
            API +
              "/sources/" +
              encodeURIComponent(data.code) +
              "/pdf?revision=" +
              revision,
            {
              method: "PUT",
              headers: { "Content-Type": "application/pdf" },
              body: pdf,
            },
          );
        } catch (reason) {
          await query.refetch();
          throw reason;
        }
      }
      setEditor(null);
      setPreview(null);
      await saved();
    });
  const navigate = (next: string, country = "all") => {
    setDestination(country);
    setSearch("");
    setRouteStatus("all");
    setMainTab(
      next === "overview" || next === "students" ? next : "destinations",
    );
    setTab(
      ["overview", "destinations", "students"].includes(next) ? "routes" : next,
    );
    setTestRoute("");
    setPreview(null);
  };
  const editDestination = (country?: string) => {
    if (!country) {
      navigate("destinations");
      return;
    }
    open({
      kind: "destinations",
      record: country
        ? (current.catalog.destinations?.[country]?.data ?? {
            country,
            name: countryName(country),
            notes: "",
            paused: false,
          })
        : undefined,
    });
  };
  const saveDestination = (data: VisaDestination) =>
    void run(async () => {
      await fetchJson("/destinations", "PUT", {
        revision: current.revision,
        data,
      });
      setEditor(null);
      await saved();
    });
  const release = (
    kind: VisaRecordKind,
    code: string,
    action: "publish" | "archive",
  ) =>
    void run(async () => {
      await fetchJson("/release", "POST", {
        kind,
        code,
        action,
        revision: current.revision,
      });
      setPreview(null);
      await saved();
    });
  const bulkControls = (
    kind: "routes" | "sources",
    selection: ReturnType<typeof useVisaSelection>,
  ) => {
    const records = current.catalog[kind];
    const actions = current.canPublish
      ? (["publish", "archive"] as const).map((action) => ({
          key: action,
          label: t(
            action === "publish" ? "visaPreparation.publish" : "tasks.archive",
          ),
          blocked: (id: string) => {
            const record = records[id];
            if (!record) return t("common.notFound");
            if (action === "archive")
              return record.activeVersion
                ? undefined
                : t("visaBulk.noPublished");
            if (!record.draft) return t("visaBulk.noDraft");
            if (record.draft.editors.includes(current.actorId))
              return t("visaPreparation.independentReviewer");
            if (
              kind === "routes" &&
              (current.sourceChecks[id] ?? []).some(
                (issue) => issue !== "unapproved",
              )
            )
              return t("visaPreparation.sourceIssue");
            if (kind === "sources") {
              const source = visaEditableData(current.catalog.sources[id]!);
              if (
                (source.authorityType === "authorized_provider" &&
                  !source.authorizationUrl) ||
                visaSourceRoutes(source).some(
                  (code) => !current.catalog.routes[code],
                ) ||
                source.conflict ||
                source.validThrough < date() ||
                source.checkedOn > date() ||
                (!source.text && !source.pdf)
              )
                return t("visaPreparation.sourceIssue");
            }
            return undefined;
          },
          execute: (id: string, revision: number) =>
            visaBulkWrite("/release", "POST", {
              kind,
              code: id,
              action,
              revision,
            }),
        }))
      : [];
    return (
      <VisaBulkToolbar
        selection={selection}
        revision={current.revision}
        actions={actions}
        label={(id) => id}
        onBusyChange={setBusy}
        onRefresh={() => query.refetch()}
        onExport={() =>
          downloadVisaCsv(kind, [
            [
              t(
                kind === "routes"
                  ? "visaPreparation.routeCode"
                  : "common.source",
              ),
              t("common.name"),
              t("common.status"),
              t(
                kind === "routes"
                  ? "visaPreparation.reviewOn"
                  : "visaPreparation.validThrough",
              ),
              t("visaPreparation.officialUrl"),
            ],
            ...selection.ids.map((id) => {
              const record = records[id]!,
                data = visaEditableData(
                  record as VisaRecord<VisaRoute | VisaSourceContent>,
                );
              return [
                id,
                "name" in data ? data.name : data.institution,
                t(
                  record.draft
                    ? "visaPreparation.draft"
                    : record.activeVersion
                      ? "common.approved"
                      : "common.inactive",
                ),
                "reviewOn" in data ? data.reviewOn : data.validThrough,
                "url" in data ? data.url : "",
              ];
            }),
          ])
        }
      />
    );
  };
  const download = (path: string) => API + path;
  const workbookPreview = () =>
    void run(async () => {
      if (!upload) return;
      setExcel(null);
      setExcel(
        await customFetch<VisaWorkbookPreview>(API + "/workbook/preview", {
          method: "POST",
          headers: { "Content-Type": XLSX },
          body: upload,
        }),
      );
    });
  const workbookCommit = () =>
    void run(async () => {
      if (!upload || !excel?.canImport) return;
      await customFetch(API + "/workbook/commit?hash=" + excel.hash, {
        method: "POST",
        headers: { "Content-Type": XLSX },
        body: upload,
      });
      setExcel(null);
      setPreview(null);
      await saved();
    });
  const previewRun = () =>
    void run(async () => {
      setPreview(null);
      setPreview(
        await fetchJson<VisaPreviewResult>("/preview", "POST", {
          code: testRoute,
          scenario: testScenario,
        }),
      );
    });
  const editorError = error && (
    <p
      role="alert"
      className="rounded-md border border-destructive/30 p-2 text-sm text-destructive"
    >
      {error}
    </p>
  );

  return (
    <div className="w-full min-w-0 space-y-5">
      <AdminPageHeader>
        <div>
          <AdminPageTitle>{t("visaPreparation.title")}</AdminPageTitle>
          <AdminPageDescription>{t("visaAdmin.support")}</AdminPageDescription>
        </div>
      </AdminPageHeader>
      {error && !editor && editorError}
      <p className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
        {t("visaPreparation.synthetic")}
      </p>
      <Tabs
        dir={dir}
        value={mainTab}
        onValueChange={(next) => {
          setMainTab(next);
          setError(null);
        }}
      >
        <AdminTabsList aria-label={t("visaPreparation.title")}>
          <TabsTrigger value="overview">{t("visaAdmin.overview")}</TabsTrigger>
          <TabsTrigger value="destinations">
            {t("visaAdmin.destinations")}
          </TabsTrigger>
          <TabsTrigger value="students">{t("common.students")}</TabsTrigger>
        </AdminTabsList>
        <TabsContent value="overview">
          <div className="mb-4">
            <VisaSourceMaintenance
              current={current}
              onSource={(code) =>
                open({
                  kind: "sources",
                  record: visaEditableData(current.catalog.sources[code]!),
                })
              }
            />
          </div>
          <VisaWorkspaceOverview
            current={current}
            onNavigate={navigate}
            onDestination={editDestination}
          />
          <details className="mt-4 rounded-xl border bg-card p-4">
            <summary className="cursor-pointer text-sm font-medium">
              {t("visaPreparation.simulation")}
            </summary>
            <div className="mt-4">
              <VisaWorkflowPanel />
            </div>
          </details>
        </TabsContent>
        <TabsContent value="students">
          <VisaAdminStudents />
        </TabsContent>
        <TabsContent value="destinations" className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t("visaAdmin.catalogAvailability")}
          </p>
          {destination === "all" ||
          !current.availableDestinations?.some(
            (row) => row.country === destination,
          ) ? (
            <Card>
              <CardHeader>
                <CardTitle>{t("visaAdmin.destinations")}</CardTitle>
              </CardHeader>
              <CardContent>
                <VisaDestinationTable
                  current={current}
                  onNavigate={navigate}
                  onDestination={editDestination}
                />
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => navigate("destinations")}
                  >
                    <ArrowLeft className="size-4 rtl:rotate-180" />
                    {t("visaAdmin.destinations")}
                  </Button>
                  <h2 className="text-xl font-semibold">
                    {countryName(destination)}
                  </h2>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => editDestination(destination)}
                >
                  {t("common.edit")}
                </Button>
              </div>
              <Tabs
                dir={dir}
                value={tab}
                onValueChange={(next) => {
                  setTab(next);
                  setError(null);
                }}
                orientation="vertical"
                className="grid min-w-0 gap-4 lg:grid-cols-[210px_minmax(0,1fr)]"
              >
                <aside className="min-w-0">
                  <AdminTabsList
                    aria-label={countryName(destination)}
                    className="h-auto w-full flex-nowrap justify-start overflow-x-auto lg:sticky lg:top-4 lg:flex-col lg:items-stretch lg:overflow-visible"
                  >
                    {[
                      ["routes", "visaPreparation.routes"],
                      ["requirements", "visaAdmin.requirements"],
                      ["steps", "visaPreparation.steps"],
                      ["sources", "visaPreparation.sources"],
                      ["ai", "visaPreparation.aiTest"],
                      ["excel", "visaPreparation.excel"],
                      ["workflow", "visaWorkflow.title"],
                    ].map(([value, key]) => (
                      <TabsTrigger
                        className="shrink-0 justify-start whitespace-normal text-start lg:w-full"
                        key={value}
                        value={value}
                      >
                        {t(key)}
                      </TabsTrigger>
                    ))}
                  </AdminTabsList>
                </aside>
                <div className="min-w-0 [&>div]:mt-0">
                  <TabsContent value="requirements">
                    <VisaRuleInventory
                      current={current}
                      routes={routes.filter(
                        (row) =>
                          destination === "all" ||
                          row.destination === destination,
                      )}
                      kind="requirements"
                      onEdit={(record) =>
                        open({
                          kind: "routes",
                          record,
                          section: "requirements",
                        })
                      }
                    />
                  </TabsContent>
                  <TabsContent value="steps">
                    <VisaRuleInventory
                      current={current}
                      routes={routes.filter(
                        (row) =>
                          destination === "all" ||
                          row.destination === destination,
                      )}
                      kind="steps"
                      onEdit={(record) =>
                        open({ kind: "routes", record, section: "steps" })
                      }
                    />
                  </TabsContent>
                  <TabsContent value="routes" className="space-y-3">
                    <Card>
                      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                        <CardTitle>{t("visaPreparation.routes")}</CardTitle>
                        <Button
                          onClick={() =>
                            open({
                              kind: "routes",
                              record:
                                destination === "all"
                                  ? undefined
                                  : { ...initialRoute(), destination },
                            })
                          }
                        >
                          <Plus className="size-4" />
                          {t("common.add")}
                        </Button>
                      </CardHeader>
                      <CardContent className="space-y-3">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <VisaField label={t("common.search")}>
                            {(id) => (
                              <Input
                                id={id}
                                value={search}
                                onChange={(event) =>
                                  setSearch(event.target.value)
                                }
                              />
                            )}
                          </VisaField>
                          <VisaSelect
                            label={t("common.status")}
                            value={routeStatus}
                            onChange={setRouteStatus}
                            options={[
                              { value: "all", label: t("common.all") },
                              {
                                value: "draft",
                                label: t("visaPreparation.draft"),
                              },
                              {
                                value: "approved",
                                label: t("common.approved"),
                              },
                              {
                                value: "inactive",
                                label: t("common.inactive"),
                              },
                            ]}
                          />
                        </div>
                        {bulkControls("routes", routeSelection)}
                        <Table className="min-w-[900px]">
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-10">
                                <VisaSelectAll
                                  selection={routeSelection}
                                  disabled={busy}
                                />
                              </TableHead>
                              <TableHead>
                                {t("visaPreparation.routeCode")}
                              </TableHead>
                              <TableHead>
                                {t("visaPreparation.visaType")}
                              </TableHead>
                              <TableHead>{t("common.status")}</TableHead>
                              <TableHead>
                                {t("visaPreparation.reviewOn")}
                              </TableHead>
                              <TableHead>{t("common.source")}</TableHead>
                              <TableHead>
                                {t("workPipelines.historyText")}
                              </TableHead>
                              <TableHead>{t("common.actions")}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {matching.map((record) => {
                              const route = visaEditableData(record);
                              const checks =
                                current.sourceChecks[route.code] ?? [];
                              return (
                                <TableRow
                                  key={route.code}
                                  data-state={
                                    routeSelection.ids.includes(route.code)
                                      ? "selected"
                                      : undefined
                                  }
                                >
                                  <TableCell>
                                    <VisaSelectRow
                                      selection={routeSelection}
                                      id={route.code}
                                      label={route.code}
                                      disabled={busy}
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <div className="font-medium">
                                      {route.name}
                                    </div>
                                    <div
                                      className="text-xs text-muted-foreground"
                                      dir="ltr"
                                    >
                                      {route.code}
                                    </div>
                                  </TableCell>
                                  <TableCell>
                                    {route.visaType}
                                    <div
                                      dir="ltr"
                                      className="text-xs text-muted-foreground"
                                    >
                                      {route.nationality} · {route.residence} ·{" "}
                                      {route.applicationCountry} →{" "}
                                      {route.destination}
                                      {route.consularRegion
                                        ? " · " + route.consularRegion
                                        : ""}
                                    </div>
                                  </TableCell>
                                  <TableCell>
                                    <VisaStatus record={record} />
                                  </TableCell>
                                  <TableCell>{route.reviewOn}</TableCell>
                                  <TableCell>
                                    {checks.length
                                      ? checks.map((issue) => (
                                          <div
                                            key={issue}
                                            className="text-xs text-muted-foreground"
                                          >
                                            {errorLabel(issue)}
                                          </div>
                                        ))
                                      : t("sign.verified")}
                                  </TableCell>
                                  <TableCell>
                                    <VisaHistory record={record} />
                                  </TableCell>
                                  <TableCell>
                                    <TableRowActions recordLabel={route.name} disabled={busy}>
                                      <DropdownMenuItem onSelect={() => open({ kind: "routes", record: route })}>{t("common.edit")}</DropdownMenuItem>
                                      <VisaReleaseActions
                                        inMenu
                                        kind="routes"
                                        code={route.code}
                                        record={record}
                                        current={current}
                                        busy={busy}
                                        release={release}
                                      />
                                    </TableRowActions>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                        {!matching.length && (
                          <p className="py-4 text-sm text-muted-foreground">
                            {t("common.noResults")}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  </TabsContent>
                  <TabsContent value="sources">
                    <Card>
                      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                        <CardTitle>{t("visaPreparation.sources")}</CardTitle>
                        <Button
                          disabled={
                            !routes.some(
                              (row) => row.destination === destination,
                            )
                          }
                          onClick={() => open({ kind: "sources" })}
                        >
                          <Plus className="size-4" />
                          {t("common.add")}
                        </Button>
                      </CardHeader>
                      <CardContent>
                        <Input
                          className="mb-3 sm:max-w-sm"
                          aria-label={t("visaBulk.searchSources")}
                          placeholder={t("visaBulk.searchSources")}
                          value={sourceSearch}
                          onChange={(event) =>
                            setSourceSearch(event.target.value)
                          }
                        />
                        {bulkControls("sources", sourceSelection)}
                        <Table className="min-w-[900px]">
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-10">
                                <VisaSelectAll
                                  selection={sourceSelection}
                                  disabled={busy}
                                />
                              </TableHead>
                              <TableHead>{t("common.source")}</TableHead>
                              <TableHead>
                                {t("visaPreparation.routeCode")}
                              </TableHead>
                              <TableHead>
                                {t("visaPreparation.checkedOn")}
                              </TableHead>
                              <TableHead>
                                {t("visaPreparation.validThrough")}
                              </TableHead>
                              <TableHead>{t("common.status")}</TableHead>
                              <TableHead>
                                {t("workPipelines.historyText")}
                              </TableHead>
                              <TableHead>{t("common.actions")}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {matchingSources.map((record) => {
                              const source = visaEditableData(record);
                              return (
                                <TableRow
                                  key={source.code}
                                  data-state={
                                    sourceSelection.ids.includes(source.code)
                                      ? "selected"
                                      : undefined
                                  }
                                >
                                  <TableCell>
                                    <VisaSelectRow
                                      selection={sourceSelection}
                                      id={source.code}
                                      label={source.code}
                                      disabled={busy}
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <div className="font-medium">
                                      {source.institution}
                                    </div>
                                    <div className="text-xs text-muted-foreground">
                                      {source.code}
                                    </div>
                                    <a
                                      className="text-xs text-primary underline"
                                      href={source.url}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      {t("visaPreparation.officialUrl")}
                                    </a>
                                    {source.pdf && (
                                      <a
                                        className="ms-2 text-xs text-primary underline"
                                        href={download("/pdf/" + source.pdf.id)}
                                      >
                                        PDF
                                      </a>
                                    )}
                                  </TableCell>
                                  <TableCell className="max-w-72 break-words">
                                    {visaSourceRoutes(source).join(", ")}
                                  </TableCell>
                                  <TableCell>{source.checkedOn}</TableCell>
                                  <TableCell>{source.validThrough}</TableCell>
                                  <TableCell>
                                    <VisaStatus record={record} />
                                    {(source.conflict ||
                                      source.validThrough < date() ||
                                      (!source.text && !source.pdf)) && (
                                      <span className="text-xs text-destructive">
                                        {t("visaPreparation.sourceIssue")}
                                      </span>
                                    )}
                                  </TableCell>
                                  <TableCell>
                                    <VisaHistory record={record} />
                                  </TableCell>
                                  <TableCell>
                                    <TableRowActions recordLabel={source.institution} disabled={busy}>
                                      <DropdownMenuItem onSelect={() => open({ kind: "sources", record: source })}>{t("common.edit")}</DropdownMenuItem>
                                      <VisaReleaseActions
                                        inMenu
                                        kind="sources"
                                        code={source.code}
                                        record={record}
                                        current={current}
                                        busy={busy}
                                        release={release}
                                      />
                                    </TableRowActions>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                        {!matchingSources.length && (
                          <p className="py-4 text-sm text-muted-foreground">
                            {t("common.noResults")}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  </TabsContent>
                  <TabsContent value="ai" className="space-y-4">
                    <p className="text-sm text-muted-foreground">
                      {t("visaAdmin.sharedTools")}
                    </p>
                    <VisaPreparationPolicies />
                    <div className="grid gap-4 lg:grid-cols-2">
                      <Card>
                        <CardHeader>
                          <CardTitle>{t("visaPreparation.aiTest")}</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3">
                          {instructions && (
                            <>
                              <VisaStatus record={instructions} />
                              <VisaHistory record={instructions} />
                              <div className="flex flex-wrap gap-2">
                                <VisaReleaseActions
                                  kind="instructions"
                                  code="TEST-INSTRUCTIONS"
                                  record={instructions}
                                  current={current}
                                  busy={busy}
                                  release={release}
                                />
                              </div>
                            </>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() =>
                              open({
                                kind: "instructions",
                                record: instructions
                                  ? visaEditableData(instructions)
                                  : undefined,
                              })
                            }
                          >
                            {t(instructions ? "common.edit" : "common.add")}
                          </Button>
                        </CardContent>
                      </Card>
                      <Card>
                        <CardHeader>
                          <CardTitle>{t("common.preview")}</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3">
                          <p className="text-sm text-muted-foreground">
                            {t("visaPreparation.simulation")}
                          </p>
                          <VisaSelect
                            label={t("visaPreparation.routeCode")}
                            value={testRoute}
                            onChange={(value) => {
                              setTestRoute(value);
                              setPreview(null);
                            }}
                            options={[
                              { value: "", label: t("common.select") },
                              ...routes
                                .filter(
                                  (row) => row.destination === destination,
                                )
                                .map((route) => ({
                                  value: route.code,
                                  label: route.code,
                                })),
                            ]}
                          />
                          <VisaSelect
                            label="TEST"
                            value={testScenario}
                            onChange={(value) => {
                              setTestScenario(value);
                              setPreview(null);
                            }}
                            options={[
                              { value: "complete", label: t("sign.verified") },
                              {
                                value: "missing",
                                label: t("visaPreparation.missing"),
                              },
                              {
                                value: "unresolved",
                                label: t("common.unknown"),
                              },
                            ]}
                          />
                          <Button
                            type="button"
                            disabled={busy || !testRoute}
                            onClick={previewRun}
                          >
                            {t("common.preview")}
                          </Button>
                          {preview && (
                            <div className="space-y-2 rounded-lg border p-3">
                              <Badge
                                variant={
                                  preview.complete ? "default" : "secondary"
                                }
                              >
                                {preview.complete
                                  ? t("common.done")
                                  : t("common.pending")}
                              </Badge>
                              <p className="text-xs text-muted-foreground">
                                {t("visaPreparation.routes")} v
                                {preview.routeVersion} ·{" "}
                                {t("visaPreparation.aiTest")} v
                                {preview.instructionVersion} ·{" "}
                                {preview.language} · {preview.tone} ·{" "}
                                {t(
                                  preview.format === "checklist"
                                    ? "visaPreparation.checklist"
                                    : "visaPreparation.report",
                                )}
                              </p>
                              <ul className="space-y-1 text-sm">
                                {preview.requirements.map((item) => (
                                  <li key={item.code}>
                                    {item.name} · {item.sourceCode} ·{" "}
                                    {t(
                                      {
                                        verified: "sign.verified",
                                        missing: "visaPreparation.missing",
                                        unresolved: "common.unknown",
                                        optional: "common.optional",
                                      }[item.state],
                                    )}
                                  </li>
                                ))}
                              </ul>
                              <ol className="list-inside list-decimal space-y-1 text-sm">
                                {preview.steps.map((step) => (
                                  <li key={step.position}>
                                    {step.name} · {step.description} ·{" "}
                                    {step.sourceCode}
                                  </li>
                                ))}
                              </ol>
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    </div>
                  </TabsContent>
                  <TabsContent value="excel">
                    <p className="mb-3 text-sm text-muted-foreground">
                      {t("visaAdmin.sharedTools")}
                    </p>
                    <Card>
                      <CardHeader>
                        <CardTitle>{t("visaPreparation.excel")}</CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <div className="flex flex-wrap gap-2">
                          <Button variant="outline" asChild>
                            <a href={download("/workbook/template")}>
                              <Download className="size-4" />
                              {t("exportImport.downloadTemplate")}
                            </a>
                          </Button>
                          <Button variant="outline" asChild>
                            <a href={download("/workbook/export")}>
                              <Download className="size-4" />
                              {t("workPipelines.exportExcel")}
                            </a>
                          </Button>
                        </div>
                        <VisaField label={t("workPipelines.importExcel")}>
                          {(id) => (
                            <Input
                              id={id}
                              type="file"
                              accept=".xlsx"
                              onChange={(event) => {
                                setUpload(event.target.files?.[0] ?? null);
                                setExcel(null);
                              }}
                            />
                          )}
                        </VisaField>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            disabled={!upload || busy}
                            onClick={workbookPreview}
                          >
                            {t("common.preview")}
                          </Button>
                          {excel && (
                            <Button
                              type="button"
                              variant="outline"
                              disabled={!excel.canImport || busy}
                              onClick={workbookCommit}
                            >
                              {t("visaPreparation.saveDraft")}
                            </Button>
                          )}
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {t("visaAdmin.workbookCapacity")}
                        </p>
                        {excel && (
                          <>
                            <div
                              className="flex flex-wrap items-center gap-2"
                              aria-label={t("visaPreparation.excel")}
                            >
                              <Button
                                variant="outline"
                                disabled={excelPage === 0}
                                onClick={() => setExcelPage((page) => page - 1)}
                              >
                                {t("common.previous")}
                              </Button>
                              <span className="text-sm" role="status">
                                {Math.min(
                                  excel.rows.length,
                                  excelPage * 100 + 1,
                                )}
                                –
                                {Math.min(
                                  excel.rows.length,
                                  (excelPage + 1) * 100,
                                )}{" "}
                                / {excel.rows.length}
                              </span>
                              <Button
                                variant="outline"
                                disabled={
                                  (excelPage + 1) * 100 >= excel.rows.length
                                }
                                onClick={() => setExcelPage((page) => page + 1)}
                              >
                                {t("common.next")}
                              </Button>
                            </div>
                            <Table className="min-w-[900px]">
                              <TableHeader>
                                <TableRow>
                                  <TableHead>
                                    {t("workPipelines.row")}
                                  </TableHead>
                                  <TableHead>
                                    {t("visaPreparation.routeCode")}
                                  </TableHead>
                                  <TableHead>{t("common.status")}</TableHead>
                                  <TableHead>
                                    {t("common.description")}
                                  </TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {excel.rows
                                  .slice(excelPage * 100, (excelPage + 1) * 100)
                                  .map((row) => (
                                    <TableRow key={row.sheet + ":" + row.row}>
                                      <TableCell>
                                        {row.sheet} · {row.row}
                                      </TableCell>
                                      <TableCell>{row.code}</TableCell>
                                      <TableCell>
                                        {t(
                                          {
                                            new: "common.create",
                                            updated: "common.update",
                                            unchanged:
                                              "workPipelines.unchanged",
                                            error: "common.error",
                                            conflict:
                                              "visaPreparation.sourceConflict",
                                          }[row.action],
                                        )}
                                      </TableCell>
                                      <TableCell>
                                        {row.issue ? (
                                          <span className="text-destructive">
                                            {row.action === "conflict"
                                              ? t(
                                                  "visaPreparation.sourceConflict",
                                                )
                                              : errorLabel(row.issue)}
                                          </span>
                                        ) : (
                                          "—"
                                        )}
                                      </TableCell>
                                    </TableRow>
                                  ))}
                              </TableBody>
                            </Table>
                          </>
                        )}
                      </CardContent>
                    </Card>
                  </TabsContent>
                  <TabsContent value="workflow">
                    <VisaPreparationPolicies />
                  </TabsContent>
                </div>
              </Tabs>
            </>
          )}
        </TabsContent>
      </Tabs>
      <Dialog
        open={Boolean(editor)}
        onOpenChange={(next) => {
          if (!next && !busy) setEditor(null);
        }}
      >
        {editor && (
          <DialogContent className="sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>
                {t(
                  {
                    routes: "visaPreparation.routes",
                    sources: "visaPreparation.sources",
                    instructions: "visaPreparation.aiTest",
                    destinations: "visaAdmin.destinations",
                  }[editor.kind],
                )}
              </DialogTitle>
            </DialogHeader>
            {editorError}
            {editor.kind === "destinations" && (
              <VisaDestinationEditor
                initial={editor.record}
                busy={busy}
                onSave={saveDestination}
              />
            )}
            {editor.kind === "routes" && (
              <VisaRouteEditor
                initial={editor.record ?? initialRoute()}
                existing={Boolean(
                  editor.record && current.catalog.routes[editor.record.code],
                )}
                destinationLocked
                section={editor.section}
                sources={sources}
                busy={busy}
                onSave={(data) => save("routes", data)}
              />
            )}
            {editor.kind === "sources" && (
              <VisaSourceEditor
                initial={editor.record ?? initialSource()}
                existing={Boolean(editor.record)}
                routes={
                  editor.record || !destination
                    ? routes
                    : routes.filter((row) => row.destination === destination)
                }
                busy={busy}
                onSave={(data, pdf) => save("sources", data, pdf)}
              />
            )}
            {editor.kind === "instructions" && (
              <VisaInstructionsEditor
                initial={editor.record ?? initialInstructions}
                busy={busy}
                onSave={(data) => save("instructions", data)}
              />
            )}
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
