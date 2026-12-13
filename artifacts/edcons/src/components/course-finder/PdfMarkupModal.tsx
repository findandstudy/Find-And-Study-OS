import { useId, useState } from "react";
import { ArrowRight, Check, Minus, Plus, RotateCcw, SlidersHorizontal } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { cn } from "@/lib/utils";
import { formatCourseFinderCurrency, normalizeCourseFinderCurrency } from "@/lib/courseFinderCurrency";
import {
  getProposalFeeAdjustmentContext, getProposalServiceFee, MAX_PROPOSAL_ADJUSTMENT,
  parseProposalAdjustment, type ProposalAdjustments, type ProposalFeeAdjustmentProgram,
} from "@/lib/proposalFeeAdjustment";

type PreviewProgram = ProposalFeeAdjustmentProgram & { id: number; name: string; universityName: string };
type Props = {
  programs: PreviewProgram[];
  adjustments: ProposalAdjustments;
  allowNegative: boolean;
  onClose: () => void;
  onApply: (amounts: ProposalAdjustments) => void;
};

// The parent mounts a fresh draft on open. Closing the dialog never commits edits.
export function PdfMarkupModal({ programs, adjustments, allowNegative, onClose, onApply }: Props) {
  const { t, lang, dir } = useI18n();
  const fieldId = useId();
  const { currencies, hasUnknownCurrency } = getProposalFeeAdjustmentContext(programs);
  const [currency, setCurrency] = useState(currencies[0]);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(adjustments).map(([code, value]) => [code, String(value)])));
  const input = draft[currency] ?? "";
  const decrease = allowNegative && /^[-−]/.test(input);
  const magnitude = decrease ? input.slice(1) : input;
  const delta = parseProposalAdjustment(decrease && !magnitude ? "" : input, allowNegative);
  const rows = programs.filter(program => normalizeCourseFinderCurrency(program.currency) === currency);
  const update = (value: string) => setDraft(previous => ({ ...previous, [currency]: value }));
  const limit = MAX_PROPOSAL_ADJUSTMENT.toLocaleString(lang);
  const numberHint = t("proposalTools.range", { max: limit });

  function apply() {
    const next: Record<string, number> = {};
    for (const [code, raw] of Object.entries(draft)) {
      const value = parseProposalAdjustment(allowNegative && raw === "-" ? "" : raw, allowNegative);
      if (value === null) {
        setCurrency(code);
        return;
      }
      if (value) next[code] = value;
    }
    onApply(next);
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent dir={dir} closeLabel={t("common.close")}
        className="max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-xl gap-0 overflow-y-auto rounded-2xl p-0 sm:rounded-2xl">
        <DialogHeader className="gap-2 border-b p-5 pe-10 text-start sm:text-start">
          <DialogTitle className="flex items-center gap-3 text-lg">
            <span className="rounded-xl bg-primary/10 p-2 text-primary"><SlidersHorizontal className="size-5" /></span>
            {t("proposalTools.adjust")}
          </DialogTitle>
          <DialogDescription className="text-sm leading-relaxed">{t("proposalTools.scope")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={e => { e.preventDefault(); apply(); }} className="min-w-0">
          <div className="min-w-0 space-y-4 p-5">
            {hasUnknownCurrency && <p role="status" className="rounded-xl bg-muted p-3 text-sm">{t("proposalTools.unknown")}</p>}
            {currencies.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {currencies.map(code => (
                  <Button type="button" size="sm" key={code} aria-pressed={currency === code}
                    className="rounded-lg tabular-nums" variant={currency === code ? "default" : "secondary"}
                    onClick={() => setCurrency(code)} disabled={delta === null && currency !== code}>
                    <bdi dir="ltr">{code}{Number(draft[code]) ? ` · ${Number(draft[code]) > 0 ? "+" : ""}${draft[code]}` : ""}</bdi>
                  </Button>
                ))}
              </div>
            )}
            {currency && (
              <>
                <div className="space-y-2">
                  <label className="block text-sm font-semibold" htmlFor={fieldId}>{t("catalogPage.serviceFee")} · {currency}</label>
                  <div className="flex flex-wrap items-center gap-2">
                    {allowNegative && (
                      <div className="flex min-h-11 max-w-full grow rounded-xl bg-muted p-1">
                        {[false, true].map(negative => (
                          <Button key={String(negative)} size="sm" type="button" variant="ghost"
                            className={cn("min-w-0 flex-1 gap-1.5 whitespace-normal rounded-lg px-2", negative === decrease && "bg-background font-semibold text-primary shadow-sm")}
                            aria-pressed={negative === decrease} onClick={() => update((negative ? "-" : "") + magnitude)}>
                            {negative ? <Minus /> : <Plus />}{t(negative ? "proposalTools.decrease" : "proposalTools.increase")}
                          </Button>
                        ))}
                      </div>
                    )}
                    <div className="relative min-w-0 flex-[1_1_9rem]" dir="ltr">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-lg text-muted-foreground">{decrease ? "−" : "+"}</span>
                      <Input id={fieldId} autoFocus inputMode="numeric" autoComplete="off" value={magnitude}
                        placeholder="0" className="h-11 rounded-xl ps-8 pe-14 text-base font-semibold tabular-nums"
                        aria-describedby={fieldId + "-hint"} aria-invalid={delta === null}
                        onChange={e => {
                          const raw = e.target.value.trim();
                          if (/^[−-]/.test(raw)) update("-" + raw.slice(1));
                          else if (raw.startsWith("+")) update(raw.slice(1));
                          else update((decrease ? "-" : "") + raw);
                        }} />
                      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground">{currency}</span>
                    </div>
                  </div>
                  <p id={fieldId + "-hint"} role={delta === null ? "alert" : undefined}
                    className={cn("text-xs", delta === null ? "font-medium text-destructive" : "text-muted-foreground")}>{numberHint}</p>
                </div>
                <section className="overflow-hidden rounded-xl border">
                  <div className="flex flex-wrap items-center justify-between gap-1 bg-muted/60 px-3 py-2 text-xs font-semibold">
                    <span>{t("common.preview")} · {rows.length}</span>
                    <span className="flex items-center gap-2 text-muted-foreground">
                      {t("catalogPage.serviceFee")} <ArrowRight className="size-3 rtl:rotate-180" /> PDF
                    </span>
                  </div>
                  <ul className="max-h-[min(31dvh,15rem)] divide-y overflow-y-auto overscroll-contain" tabIndex={0}>
                    {rows.map(program => {
                      const fee = delta === null ? null : getProposalServiceFee(program, delta);
                      return (
                        <li key={program.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
                          <div className="min-w-0 flex-[1_1_12rem] break-words">
                            <p className="font-medium">{program.name}</p>
                            <p className="text-xs text-muted-foreground">{program.universityName}</p>
                          </div>
                          <div className="ms-auto flex items-center gap-2 tabular-nums">
                            <bdi dir="ltr" className="text-xs text-muted-foreground">{formatCourseFinderCurrency(getProposalServiceFee(program), currency)}</bdi>
                            <ArrowRight className="size-3.5 text-muted-foreground rtl:rotate-180" />
                            <bdi dir="ltr" className="font-semibold text-primary">{formatCourseFinderCurrency(fee, currency)}</bdi>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
                {delta !== null && delta < 0 && rows.some(p => !getProposalServiceFee(p, delta)) && (
                  <p className="text-xs text-muted-foreground" role="status">{t("proposalTools.zero")}</p>
                )}
              </>
            )}
          </div>
          <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t bg-card p-4">
            {currency && (
              <Button type="button" size="sm" variant="ghost" className="me-auto min-h-10 rounded-xl" onClick={() => setDraft({})}>
                <RotateCcw />{t("columnSettings.reset")}
              </Button>
            )}
            <Button type="button" variant="secondary" className="rounded-xl" onClick={onClose}>{t("common.cancel")}</Button>
            {currency && (
              <Button type="submit" className="whitespace-normal rounded-xl bg-primary text-primary-foreground" disabled={delta === null}>
                <Check />{t("proposalTools.apply")}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
