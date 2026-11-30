import { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  runVisaBulk,
  visaCsv,
  visibleSelection,
  type VisaBulkResult,
} from "./visaBulk";

export function useVisaSelection(ids: string[], context: string) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const fingerprint = JSON.stringify([context, ids]);
  useEffect(() => setSelected(new Set()), [fingerprint]);
  const active = visibleSelection(ids, selected);
  return {
    ids: active,
    clear: () => setSelected(new Set()),
    toggle: (id: string, checked: boolean) =>
      setSelected((old) => {
        const next = new Set(old);
        checked ? next.add(id) : next.delete(id);
        return next;
      }),
    toggleAll: (checked: boolean) => setSelected(new Set(checked ? ids : [])),
    checked:
      active.length > 0 && active.length === ids.length
        ? (true as const)
        : active.length
          ? ("indeterminate" as const)
          : (false as const),
  };
}
export function VisaSelectAll({
  selection,
  disabled = false,
}: {
  selection: ReturnType<typeof useVisaSelection>;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Checkbox
      aria-label={t("visaBulk.selectVisible")}
      checked={selection.checked}
      disabled={disabled}
      onCheckedChange={(value) => selection.toggleAll(value === true)}
    />
  );
}
export function VisaSelectRow({
  selection,
  id,
  label,
  disabled = false,
}: {
  selection: ReturnType<typeof useVisaSelection>;
  id: string;
  label: string;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Checkbox
      aria-label={`${t("visaBulk.selectRecord")}: ${label}`}
      checked={selection.ids.includes(id)}
      disabled={disabled}
      onCheckedChange={(value) => selection.toggle(id, value === true)}
    />
  );
}
export function downloadVisaCsv(
  name: string,
  rows: readonly (readonly unknown[])[],
) {
  const url = URL.createObjectURL(
    new Blob([visaCsv(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `visa-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export type VisaBulkAction = {
  key: string;
  label: string;
  blocked: (id: string) => string | undefined;
  execute: (id: string, revision: number) => Promise<number>;
};
export function visaBulkWrite(path: string, method: string, data: unknown) {
  return customFetch<{ revision: number }>(`/api/visa-preparation${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }).then((result) => result.revision);
}
export function VisaBulkToolbar({
  selection,
  revision,
  actions = [],
  label,
  onExport,
  onRefresh,
  onBusyChange,
  children,
}: {
  selection: ReturnType<typeof useVisaSelection>;
  revision: number;
  actions?: VisaBulkAction[];
  label: (id: string) => string;
  onExport: () => void;
  onRefresh?: () => Promise<unknown>;
  onBusyChange?: (busy: boolean) => void;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const [plan, setPlan] = useState<{
    action: VisaBulkAction;
    revision: number;
    rows: { id: string; label: string; reason?: string }[];
  } | null>(null);
  const [busy, setBusy] = useState(false),
    lock = useRef(false);
  const [result, setResult] = useState<
    (VisaBulkResult & { skipped: string[] }) | null
  >(null);
  const [failure, setFailure] = useState("");
  const stale = plan && revision !== plan.revision;
  const start = async () => {
    if (!plan || stale || lock.current) return;
    lock.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setFailure("");
    try {
      const outcome = await runVisaBulk(
        plan.rows.filter((r) => !r.reason).map((r) => r.id),
        plan.revision,
        plan.action.execute,
      );
      setResult({
        ...outcome,
        skipped: plan.rows.filter((r) => r.reason).map((r) => r.id),
      });
      if (outcome.failed) {
        const code = (outcome.failed.error as { data?: { error?: string } })
          ?.data?.error;
        setFailure(
          t(
            code === "independent_reviewer"
              ? "visaPreparation.independentReviewer"
              : code === "stale_revision"
                ? "visaPreparation.stale"
                : code === "forbidden"
                  ? "workPipelines.forbidden"
                  : "common.error",
          ),
        );
      }
      selection.clear();
      await onRefresh?.();
    } catch {
      setFailure(t("common.error"));
    } finally {
      lock.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  };
  return (
    <>
      {selection.ids.length > 0 && (
        <div
          className="mb-3 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 p-2"
          aria-label={t("visaBulk.actions")}
        >
          <span className="me-1 text-sm font-medium" role="status">
            {t("common.selectedCount", { n: String(selection.ids.length) })}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onExport}
          >
            <Download className="size-3.5" />
            {t("visaBulk.export")}
          </Button>
          {actions.map((action) => (
            <Button
              key={action.key}
              size="sm"
              variant="outline"
              disabled={busy || selection.ids.length > 500}
              onClick={() => {
                setResult(null);
                setFailure("");
                setPlan({
                  action,
                  revision,
                  rows: selection.ids.map((id) => ({
                    id,
                    label: label(id),
                    reason: action.blocked(id),
                  })),
                });
              }}
            >
              {action.label}
            </Button>
          ))}
          {children}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={selection.clear}
          >
            <X className="size-3.5" />
            {t("visaBulk.clear")}
          </Button>
        </div>
      )}
      <Dialog
        open={Boolean(plan)}
        onOpenChange={(open) => {
          if (!open && !busy) setPlan(null);
        }}
      >
        {plan && (
          <DialogContent
            className="sm:max-w-xl"
            onInteractOutside={(e) => busy && e.preventDefault()}
            onEscapeKeyDown={(e) => busy && e.preventDefault()}
          >
            <DialogHeader>
              <DialogTitle>{plan.action.label}</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              {t("visaBulk.confirmHint")}
            </p>
            <p className="text-sm" role="status">
              {t("visaBulk.eligible")}:{" "}
              {plan.rows.filter((r) => !r.reason).length} ·{" "}
              {t("visaBulk.skipped")}:{" "}
              {plan.rows.filter((r) => r.reason).length}
            </p>
            <ul className="max-h-64 divide-y overflow-auto rounded-lg border text-sm">
              {plan.rows.map((row) => (
                <li key={row.id} className="p-2">
                  <span className="font-medium">{row.label}</span>
                  {row.reason && (
                    <p className="text-xs text-muted-foreground">
                      {row.reason}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            {stale && !result && (
              <p role="alert" className="text-sm text-destructive">
                {t("visaPreparation.stale")}
              </p>
            )}
            {failure && (
              <p role="alert" className="text-sm text-destructive">
                {failure}
              </p>
            )}
            {result && (
              <div role="status" className="rounded-lg bg-muted p-3 text-sm">
                {t("common.done")}: {result.done.length} ·{" "}
                {t("visaBulk.skipped")}: {result.skipped.length} ·{" "}
                {t("visaBulk.failed")}: {result.failed ? 1 : 0} ·{" "}
                {t("visaBulk.notProcessed")}: {result.pending.length}
                {result.failed && (
                  <p className="mt-2 break-all">{label(result.failed.id)}</p>
                )}
                {!!result.pending.length && (
                  <details className="mt-2">
                    <summary>{t("visaBulk.notProcessed")}</summary>
                    {result.pending.map((id) => (
                      <p key={id}>{label(id)}</p>
                    ))}
                  </details>
                )}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setPlan(null)}
              >
                {t(result ? "common.close" : "common.cancel")}
              </Button>
              {!result && (
                <Button
                  disabled={
                    busy || Boolean(stale) || !plan.rows.some((r) => !r.reason)
                  }
                  onClick={() => void start()}
                >
                  {t(busy ? "common.loading" : "common.confirm")}
                </Button>
              )}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
