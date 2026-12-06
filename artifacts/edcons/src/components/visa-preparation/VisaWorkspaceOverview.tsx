import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { TableRowActions } from "@/components/TableRowActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  VisaBulkToolbar,
  VisaSelectAll,
  VisaSelectRow,
  useVisaSelection,
  downloadVisaCsv,
  visaBulkWrite,
} from "./VisaBulkControls";
import {
  Globe2,
  GitBranch,
  FileCheck2,
  ShieldAlert,
  ArrowRight,
  Plus,
  BookOpen,
  LockKeyhole,
  Palette,
  Eye,
  Pencil,
} from "lucide-react";
import {
  publishedVisaVersion,
  type VisaCatalogResponse,
  type VisaRoute,
} from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useVisaCountryNames } from "./VisaCountrySelect";
import { visaDestinationSummary } from "./visaAdminSummary";

type Props = {
  current: VisaCatalogResponse;
  onNavigate: (tab: string, country?: string) => void;
  onDestination: (country?: string) => void;
};
export function VisaWorkspaceOverview({
  current,
  onNavigate,
  onDestination,
}: Props) {
  const { t } = useI18n(),
    rows = visaDestinationSummary(
      current,
      new Date().toISOString().slice(0, 10),
    ).filter((row) => Boolean(row.availability));
  const metrics = [
    {
      key: "visaAdmin.destinations",
      value: rows.length,
      icon: Globe2,
      tab: "destinations",
    },
    {
      key: "visaAdmin.approvedRoutes",
      value: rows.reduce((n, r) => n + r.approved, 0),
      icon: GitBranch,
      tab: "routes",
    },
    {
      key: "visaPreparation.checklist",
      value: rows.reduce((n, r) => n + r.requirements, 0),
      icon: FileCheck2,
      tab: "requirements",
    },
    {
      key: "visaPreparation.sourceIssue",
      value: rows.reduce((n, r) => n + r.attention, 0),
      icon: ShieldAlert,
      tab: "sources",
    },
  ];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map(({ key, value, icon: Icon, tab }) => (
          <button
            key={key}
            className="rounded-xl border bg-card p-4 text-start shadow-sm transition-colors hover:border-primary/40 focus-visible:outline-ring"
            onClick={() => onNavigate(tab)}
          >
            <Icon className="mb-3 size-5 text-primary" />
            <div className="text-2xl font-semibold tabular-nums">{value}</div>
            <p className="mt-1 text-sm text-muted-foreground">{t(key)}</p>
          </button>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>{t("visaAdmin.coverage")}</CardTitle>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate("destinations")}
            >
              {t("common.view")}
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("visaAdmin.coverageHint")}
            </p>
            <VisaDestinationTable
              current={current}
              onNavigate={onNavigate}
              onDestination={onDestination}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("visaAdmin.support")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-4">
              {["activation", "evidence", "assessment", "reporting"].map(
                (key, i) => (
                  <li key={key} className="flex gap-3">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                      {i + 1}
                    </span>
                    <p className="text-sm leading-relaxed">
                      {t("visaAdmin." + key)}
                    </p>
                  </li>
                ),
              )}
            </ol>
            <Button
              className="mt-5 w-full"
              variant="outline"
              onClick={() => onNavigate("ai")}
            >
              {t("visaPreparation.aiTest")}
              <ArrowRight className="size-4 rtl:rotate-180" />
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
export function VisaDestinationTable({
  current,
  onNavigate,
  onDestination,
}: Props) {
  const { t } = useI18n(),
    name = useVisaCountryNames(),
    rows = visaDestinationSummary(
      current,
      new Date().toISOString().slice(0, 10),
    ).filter((row) => Boolean(row.availability));
  const selection = useVisaSelection(
    rows.map((row) => row.country),
    String(current.revision),
  );
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const actions = [true, false].map((paused) => ({
    key: paused ? "pause" : "resume",
    label: t(paused ? "visaBulk.pause" : "visaBulk.resume"),
    blocked: (id: string) =>
      Boolean(current.catalog.destinations?.[id]?.data.paused) === paused
        ? t("visaBulk.alreadySet")
        : undefined,
    execute: (id: string, revision: number) =>
      visaBulkWrite("/destinations", "PUT", {
        revision,
        data: {
          ...(current.catalog.destinations?.[id]?.data ?? {
            country: id,
            name: name(id),
            notes: "",
          }),
          paused,
        },
      }),
  }));
  if (!rows.length)
    return (
      <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
        {t("common.noResults")}
      </div>
    );
  return (
    <>
      <VisaBulkToolbar
        selection={selection}
        revision={current.revision}
        actions={actions}
        label={name}
        onBusyChange={setBusy}
        onRefresh={() =>
          client.invalidateQueries({ queryKey: ["visa-preparation-catalog"] })
        }
        onExport={() =>
          downloadVisaCsv("destinations", [
            [
              t("visaPreparation.destination"),
              t("common.status"),
              t("common.universities"),
              t("nav.programs"),
              t("visaPreparation.routes"),
              t("visaAdmin.approvedRoutes"),
            ],
            ...rows
              .filter((row) => selection.ids.includes(row.country))
              .map((row) => [
                name(row.country),
                t(row.entry?.data.paused ? "common.inactive" : "common.active"),
                row.availability?.institutions,
                row.availability?.programs,
                row.routes,
                row.approved,
              ]),
          ])
        }
      />
      <Table className="min-w-[720px]">
        <TableHeader>
          <TableRow>
            <TableHead className="w-10">
              <VisaSelectAll selection={selection} disabled={busy} />
            </TableHead>
            <TableHead>{t("visaPreparation.destination")}</TableHead>
            <TableHead>
              {t("common.universities")} / {t("nav.programs")}
            </TableHead>
            <TableHead>{t("visaPreparation.routes")}</TableHead>
            <TableHead>{t("visaAdmin.approvedRoutes")}</TableHead>
            <TableHead>{t("visaPreparation.sources")}</TableHead>
            <TableHead className="text-end">{t("common.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={row.country}
              data-state={
                selection.ids.includes(row.country) ? "selected" : undefined
              }
            >
              <TableCell>
                <VisaSelectRow
                  selection={selection}
                  id={row.country}
                  label={name(row.country)}
                  disabled={busy}
                />
              </TableCell>
              <TableCell>
                <div className="font-medium">{name(row.country)}</div>
                <span className="text-xs text-muted-foreground">
                  {row.country}
                </span>
                {row.entry?.data.paused && (
                  <Badge className="ms-2" variant="secondary">
                    {t("common.inactive")}
                  </Badge>
                )}
              </TableCell>
              <TableCell>
                {row.availability?.institutions ?? 0} /{" "}
                {row.availability?.programs ?? 0}
              </TableCell>
              <TableCell>{row.routes}</TableCell>
              <TableCell>
                <Badge variant={row.approved ? "default" : "outline"}>
                  {row.approved}
                </Badge>
              </TableCell>
              <TableCell>
                {row.sources}
                {row.attention > 0 && (
                  <span className="ms-2 text-xs text-amber-700 dark:text-amber-400">
                    {row.attention} · {t("visaPreparation.sourceIssue")}
                  </span>
                )}
              </TableCell>
              <TableCell className="text-end">
                <TableRowActions recordLabel={name(row.country)}>
                  <DropdownMenuItem onSelect={() => onNavigate("routes", row.country)}>
                    <Eye /> {t("common.view")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onDestination(row.country)}>
                    <Pencil /> {t("common.edit")}
                  </DropdownMenuItem>
                </TableRowActions>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
export function VisaRuleInventory({
  current,
  routes,
  kind,
  onEdit,
}: {
  current: VisaCatalogResponse;
  routes: VisaRoute[];
  kind: "requirements" | "steps";
  onEdit: (route: VisaRoute) => void;
}) {
  const { t } = useI18n();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {t(
            kind === "steps"
              ? "visaPreparation.steps"
              : "visaAdmin.requirements",
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {t("visaAdmin.coverageHint")}
        </p>
        {!routes.length && <p>{t("common.noResults")}</p>}
        {routes.map((route) => {
          const record = current.catalog.routes[route.code]!;
          return (
            <section className="min-w-0 rounded-xl border" key={route.code}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 p-3">
                <div>
                  <h3 className="font-medium">{route.name}</h3>
                  <p className="text-xs text-muted-foreground" dir="ltr">
                    {route.nationality} · {route.residence} ·{" "}
                    {route.applicationCountry} → {route.destination} ·{" "}
                    {route.visaType}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={record.activeVersion ? "default" : "outline"}>
                    {t(
                      record.activeVersion
                        ? "common.approved"
                        : "visaPreparation.draft",
                    )}
                  </Badge>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onEdit(route)}
                  >
                    {t("common.edit")}
                  </Button>
                </div>
              </div>
              <ol className="space-y-0 divide-y">
                {route[kind].map((item, i) => (
                  <li
                    key={"code" in item ? item.code : item.position}
                    className="grid gap-2 p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
                  >
                    <div>
                      <p className="text-sm font-medium">
                        {kind === "steps" ? i + 1 + ". " : ""}
                        {item.name}
                      </p>
                      {"description" in item && (
                        <p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">
                          {item.description}
                        </p>
                      )}
                      {"condition" in item && item.condition && (
                        <p className="mt-1 text-sm text-muted-foreground">
                          {item.condition}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-start gap-2 text-xs">
                      {"requirement" in item && (
                        <Badge variant="outline">
                          {t(
                            item.requirement === "conditional"
                              ? "visaPreparation.conditional"
                              : item.requirement === "required"
                                ? "common.required"
                                : "common.optional",
                          )}
                        </Badge>
                      )}
                      <span className="break-all">{item.sourceCode}</span>
                      {!publishedVisaVersion(
                        current.catalog.sources[item.sourceCode],
                      ) && (
                        <span className="text-amber-700 dark:text-amber-400">
                          {t("visaPreparation.unapproved")}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
              {!route[kind].length && (
                <p className="p-3 text-sm text-muted-foreground">
                  {t("common.noResults")}
                </p>
              )}
            </section>
          );
        })}
      </CardContent>
    </Card>
  );
}
export function VisaPreparationPolicies() {
  const { t } = useI18n();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {[
        { key: "assessment", icon: BookOpen },
        { key: "scoreRule", icon: ShieldAlert },
        { key: "branding", icon: Palette },
        { key: "activation", icon: LockKeyhole },
      ].map(({ key, icon: Icon }) => (
        <div className="rounded-xl border bg-muted/20 p-4" key={key}>
          <Icon className="mb-2 size-5 text-primary" />
          <p className="text-sm leading-relaxed">{t("visaAdmin." + key)}</p>
          {key === "branding" && (
            <Badge className="mt-2" variant="outline">
              {t("common.pending")}
            </Badge>
          )}
        </div>
      ))}
    </div>
  );
}
