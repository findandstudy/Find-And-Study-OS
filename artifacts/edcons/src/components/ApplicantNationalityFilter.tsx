import { useId } from "react";
import { useI18n } from "@/hooks/use-i18n";
import type { useApplicantNationality } from "@/hooks/use-applicant-nationality";

export function ApplicantNationalityFilter({ value }: { value: ReturnType<typeof useApplicantNationality> }) {
  const id = useId();
  const { t } = useI18n();
  const known = ["student", "lead"].includes(value.context.data?.source ?? "");
  const descriptionId = `${id}-description`;
  return <div className="space-y-1.5 min-w-0" data-applicant-nationality>
    <label htmlFor={id} className="block text-xs text-muted-foreground">{t("applicantSearch.nationality")} <span aria-hidden="true">*</span></label>
    <select id={id} aria-describedby={descriptionId} required value={value.code} onChange={event => value.setDeclaration(event.target.value)}
      disabled={!value.context.isSuccess || known}
      className="flex h-10 w-full min-w-0 rounded-xl border border-border/50 bg-secondary/50 px-3 text-sm text-foreground hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70">
      <option value="">{t("applicantSearch.choose")}</option>
      {value.context.data?.countries.map(country => <option key={country.code} value={country.code}>{country.name}</option>)}
    </select>
    <p id={descriptionId} className={value.context.isError || known ? "text-[11px] text-muted-foreground" : "sr-only"} role="status">{t(value.context.isError ? "applicantSearch.error" : ["student", "lead"].includes(value.context.data?.source ?? "") ? (value.context.data?.source === "lead" ? "applicantSearch.record" : "applicantSearch.profile") : "applicantSearch.explanation")}</p>
    {value.context.isError && <button type="button" onClick={() => void value.context.refetch()} className="text-sm text-primary underline">{t("common.retry")}</button>}
  </div>;
}
