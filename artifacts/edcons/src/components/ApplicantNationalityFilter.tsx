import { useId } from "react";
import { useI18n } from "@/hooks/use-i18n";
import type { useApplicantNationality } from "@/hooks/use-applicant-nationality";

export function ApplicantNationalityFilter({ value }: { value: ReturnType<typeof useApplicantNationality> }) {
  const id = useId();
  const { t } = useI18n();
  return <div className="space-y-2 min-w-0" data-applicant-nationality>
    <label htmlFor={id} className="text-sm font-semibold">{t("applicantSearch.nationality")} <span aria-hidden="true">*</span></label>
    <select id={id} required value={value.code} onChange={event => value.setDeclaration(event.target.value)}
      disabled={!value.context.isSuccess || ["student", "lead"].includes(value.context.data?.source ?? "")}
      className="flex h-11 w-full max-w-md rounded-xl border border-input bg-background px-3 text-sm disabled:opacity-70">
      <option value="">{t("applicantSearch.choose")}</option>
      {value.context.data?.countries.map(country => <option key={country.code} value={country.code}>{country.name}</option>)}
    </select>
    <p className="text-xs text-muted-foreground" role="status">{t(value.context.isError ? "applicantSearch.error" : ["student", "lead"].includes(value.context.data?.source ?? "") ? (value.context.data?.source === "lead" ? "applicantSearch.record" : "applicantSearch.profile") : "applicantSearch.explanation")}</p>
    {value.context.isError && <button type="button" onClick={() => void value.context.refetch()} className="text-sm text-primary underline">{t("common.retry")}</button>}
  </div>;
}
