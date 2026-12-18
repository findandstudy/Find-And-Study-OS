import { Check, ChevronDown, Flag } from "lucide-react";
import { useId, useState, type Ref } from "react";
import { Command as CommandPrimitive } from "cmdk";
import { useI18n } from "@/hooks/use-i18n";
import type { useApplicantNationality } from "@/hooks/use-applicant-nationality";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";

export function ApplicantNationalityFilter({ value, appearance = "panel", allowCatalogueBrowsing = false, wrapLabels = false, triggerRef }: {
  value: ReturnType<typeof useApplicantNationality>;
  appearance?: "panel" | "public";
  allowCatalogueBrowsing?: boolean;
  wrapLabels?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const id = useId();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const known = ["student", "lead"].includes(value.context.data?.source ?? "");
  const disabled = !value.context.isSuccess || known;
  const descriptionId = `${id}-description`;
  const selected = value.context.data?.countries.find(country => country.code === value.code);
  const emptyLabel = t(allowCatalogueBrowsing ? "applicantSearch.nationalityNotSet" : "applicantSearch.allNationalities");
  const choose = (code: string) => {
    // A stale open menu must never override a subsequently resolved profile.
    if (!disabled) value.setDeclaration(code);
    setOpen(false);
  };
  return <div className="space-y-1.5 min-w-0" data-applicant-nationality>
    <label id={`${id}-label`} htmlFor={id} className={appearance === "public"
      ? "text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5"
      : "text-xs font-medium leading-none text-muted-foreground flex items-center gap-1.5"}>
      <Flag aria-hidden="true" className="w-3 h-3 shrink-0" />
      {t("applicantSearch.nationality")}
      {!allowCatalogueBrowsing && <span aria-hidden="true" className="text-destructive">*</span>}
    </label>
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button ref={triggerRef} id={id} type="button" role="combobox" aria-required={!allowCatalogueBrowsing} aria-expanded={open && !disabled}
          aria-labelledby={`${id}-label`} aria-describedby={descriptionId} disabled={disabled} data-has-value={Boolean(value.code)}
          className={`select-frame flex w-full items-center justify-between gap-2 px-3 text-sm transition-colors disabled:opacity-70 ${wrapLabels ? "min-h-9 py-1" : "h-9"} ${value.code ? "border-primary/30 bg-primary/10 text-primary font-medium hover:bg-primary/15" : "text-muted-foreground hover:bg-accent/50"}`}>
          <span className={wrapLabels ? "min-w-0 whitespace-normal text-start" : "truncate text-start"}
            style={wrapLabels ? { overflowWrap: "anywhere" } : undefined}>{selected?.name ?? (value.code || emptyLabel)}</span>
          <ChevronDown aria-hidden="true" className={`select-chevron motion-safe:transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-24px)] overflow-hidden rounded-lg border-border bg-popover p-0 shadow-lg" data-nationality-menu>
        <Command>
          <div className="p-2 border-b border-border">
            <CommandPrimitive.Input aria-label={t("applicantSearch.nationality")} placeholder={t("common.search")}
              className="w-full h-7 px-2 text-xs rounded border border-input bg-background focus:!outline-none focus:ring-1 focus:ring-ring" />
          </div>
          <CommandList className="max-h-[min(14rem,calc(var(--radix-popover-content-available-height)-3rem))]">
            <CommandEmpty className="px-3 py-2 text-xs text-muted-foreground text-center">{t("programs.noResults")}</CommandEmpty>
            <CommandGroup>
              <CommandItem value="__clear_nationality__" keywords={[emptyLabel]} onSelect={() => choose("")}
                className="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-xs text-foreground data-[selected=true]:bg-primary/10 data-[selected=true]:text-foreground">
                <span aria-hidden="true" className="w-3.5 h-3.5 rounded border border-muted-foreground/40 shrink-0" />
                {emptyLabel}
              </CommandItem>
              {value.context.data?.countries.map(country => <CommandItem key={country.code} value={country.code} keywords={[country.name]} onSelect={() => choose(country.code)}
                className={`cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-xs data-[selected=true]:bg-primary/10 ${country.code === value.code ? "bg-primary/10 text-primary font-medium data-[selected=true]:text-primary" : "text-foreground data-[selected=true]:text-foreground"}`}>
                <span aria-hidden="true" className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${country.code === value.code ? "bg-primary border-primary" : "border-muted-foreground/40"}`}>
                  {country.code === value.code && <Check className="!w-2.5 !h-2.5 text-primary-foreground" />}
                </span>
                <span className="min-w-0 break-words" style={wrapLabels ? { overflowWrap: "anywhere" } : undefined}>{country.name}</span>
              </CommandItem>)}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
    <p id={descriptionId} className={value.context.isError || known ? "text-[11px] text-muted-foreground" : "sr-only"} role={value.context.isError ? "status" : undefined}>{t(value.context.isError ? "applicantSearch.error" : known ? (value.context.data?.source === "lead" ? "applicantSearch.record" : "applicantSearch.profile") : allowCatalogueBrowsing ? "applicantSearch.catalogueHint" : "applicantSearch.explanation")}</p>
    {value.context.isError && <button type="button" onClick={() => void value.context.refetch()} className="text-sm text-primary underline">{t("common.retry")}</button>}
  </div>;
}
