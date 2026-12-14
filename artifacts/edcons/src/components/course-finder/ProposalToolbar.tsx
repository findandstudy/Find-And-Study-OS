import { CheckCheck, FileDown, ListChecks, Loader2, SlidersHorizontal, X } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/hooks/use-i18n";
import type { ProposalAdjustments } from "@/lib/proposalFeeAdjustment";
import { cn } from "@/lib/utils";

type Props = {
  count: number;
  total: number;
  limit: number;
  selecting: boolean;
  progress: number | null;
  onCancel: () => void;
  downloading: boolean;
  pending: boolean;
  canDownload: boolean;
  canAdjust: boolean;
  canHide: boolean;
  hidden: boolean;
  adjustments: ProposalAdjustments;
  onSelect: () => void;
  onClear: () => void;
  onAdjust: () => void;
  onHide: (hidden: boolean) => void;
  onDownload: () => void;
};

export function ProposalToolbar(props: Props) {
  const { t, lang } = useI18n();
  const switchId = useId();
  const { count, total, limit, selecting, downloading, pending, canDownload, canAdjust, canHide, hidden } = props;
  const busy = selecting || downloading || pending;
  const prices = Object.entries(props.adjustments).map(([code, amount]) =>
    `${amount > 0 ? "+" : ""}${amount.toLocaleString(lang)} ${code}`);
  const button = "min-h-10 max-w-full whitespace-normal rounded-xl px-3 py-2 text-sm sm:min-h-9 sm:text-xs";

  return (
    <div className={cn(
      "flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl border p-3 shadow-sm",
      count ? "border-primary/25 bg-card sm:sticky sm:top-2 sm:z-20" : "bg-card",
    )} role="group" aria-label={t("proposalTools.download")} aria-busy={selecting || downloading}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {count > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 py-2 text-xs font-semibold tabular-nums text-primary" role="status">
            <CheckCheck className="size-4" />{t("common.selectedCount", { n: count })}
          </span>
        )}
        {(count < Math.min(total, limit) || selecting) && (
          <Button type="button" size="sm" variant="ghost" className={cn(button, "text-primary")} disabled={busy} onClick={props.onSelect}>
            {selecting ? <Loader2 className="animate-spin" /> : <ListChecks />}
            {selecting ? <span className="tabular-nums" role="status" dir="ltr">{props.progress} / {Math.min(total, limit)}</span>
              : total > limit ? t("proposalTools.first", { n: limit }) : `${t("common.selectAll")} (${total})`}
          </Button>
        )}
        {selecting ? (
          <Button type="button" size="sm" variant="ghost" className={button} onClick={props.onCancel}>
            <X />{t("common.cancel")}
          </Button>
        ) : count > 0 && (
          <Button type="button" size="sm" variant="ghost" className={cn(button, "text-muted-foreground")}
            onClick={props.onClear} disabled={downloading}>
            <X />{t("teamPage.deselectAll")}
          </Button>
        )}
      </div>
      {canDownload && (
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
          {canAdjust && (
            <Button type="button" size="sm" variant="outline"
              className={cn(button, "grow flex-wrap gap-y-1 border-border sm:grow-0", prices.length > 0 && "border-primary/30 bg-primary/5 text-primary")}
              disabled={busy || !count || hidden} onClick={props.onAdjust} aria-haspopup="dialog">
              <SlidersHorizontal />{t("proposalTools.adjust")}
              {prices.length > 0 && (
                <bdi className="rounded-md bg-primary px-1.5 py-0.5 text-xs font-semibold tabular-nums text-primary-foreground" dir="ltr" title={prices.join(" · ")}>
                  {prices.slice(0, 2).join(" · ")}{prices.length > 2 && ` · +${prices.length - 2}`}
                </bdi>
              )}
            </Button>
          )}
          {canHide && (
            <label htmlFor={switchId} className={cn("flex min-h-10 grow items-center justify-center gap-2 rounded-xl px-2 text-xs font-medium sm:min-h-9 sm:grow-0",
              busy || !count ? "text-muted-foreground" : "cursor-pointer", hidden && "bg-primary/10 text-primary")}>
              <Switch id={switchId} dir="ltr" checked={hidden} disabled={busy || !count} onCheckedChange={props.onHide} />
              {t("proposalTools.hide")}
            </label>
          )}
          <Button type="button" size="sm" className={cn(button, "w-full bg-primary font-semibold text-primary-foreground sm:w-auto")}
            disabled={busy || !count} onClick={props.onDownload}>
            {downloading ? <Loader2 className="animate-spin" /> : <FileDown />}
            {t("proposalTools.download")}{count > 0 && ` (${count})`}
          </Button>
        </div>
      )}
    </div>
  );
}
