import { ChevronDown } from "lucide-react";
import { useId } from "react";
import { useI18n } from "@/hooks/use-i18n";
import type { useApplicantNationality } from "@/hooks/use-applicant-nationality";

export function ApplicantNationalityFilter({ value }: { value: ReturnType<typeof useApplicantNationality> }) {
  const id = useId();
  const { t } = useI18n();
  const known = ["student", "lead"].includes(value.context.data?.source ?? "");
  const descriptionId = `${id}-description`;
  return <div className="space-y-1 min-w-0" data-applicant-nationality>
    <label htmlFor={id} className="text-xs font-medium leading-none text-muted-foreground">{t("applicantSearch.nationality")} <span aria-hidden="true" className="text-destructive">*</span></label>
    <div className="relative">
    <select id={id} aria-describedby={descriptionId} required value={value.code} onChange={event => value.setDeclaration(event.target.value)}
      disabled={!value.context.isSuccess || known}
      className={`flex h-9 w-full min-w-0 appearance-none rounded-lg border ps-3 pe-8 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70 ${value.code ? "border-primary/30 bg-primary/10 text-primary font-medium" : "border-input bg-background text-muted-foreground hover:bg-accent/50"}`}>
      <option value="">{t("applicantSearch.allNationalities")}</option>
      {value.context.data?.countries.map(country => <option key={country.code} value={country.code}>{country.name}</option>)}
    </select>
    <ChevronDown aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 opacity-50" />
    </div>
    <p id={descriptionId} className={value.context.isError || known ? "text-[11px] text-muted-foreground" : "sr-only"} role="status">{t(value.context.isError ? "applicantSearch.error" : ["student", "lead"].includes(value.context.data?.source ?? "") ? (value.context.data?.source === "lead" ? "applicantSearch.record" : "applicantSearch.profile") : "applicantSearch.explanation")}</p>
    {value.context.isError && <button type="button" onClick={() => void value.context.refetch()} className="text-sm text-primary underline">{t("common.retry")}</button>}
  </div>;
}
