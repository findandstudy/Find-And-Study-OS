import { ApplicantNationalityFilter } from "@/components/ApplicantNationalityFilter";
import type { useApplicantNationality } from "@/hooks/use-applicant-nationality";
import { useEffect, useId, useRef, useState } from "react";
import { Search, SlidersHorizontal, ChevronUp, ChevronDown, Globe2, MapPin, Building2, GraduationCap, BookOpen, Languages, Award, DollarSign, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { MultiSelectFilter } from "@/components/ui/multi-select-filter";
import { useI18n } from "@/hooks/use-i18n";

export type PublicProgramFacets = {
  countries: string[]; cities: string[]; universityTypes: string[];
  universities: { id: number; name: string }[];
  degrees: string[]; languages: string[]; fields: string[];
  feeRange: { min: number; max: number } | null;
};
export type PublicProgramSelection = {
  country: string[]; city: string[]; universityType: string[]; universityId: string[];
  level: string[]; language: string[]; field: string[]; feeMin: string; feeMax: string;
};
type MultiKey = Exclude<keyof PublicProgramSelection, "feeMin" | "feeMax">;

/** The existing public Programs controls, shared without owning query/business logic. */
export function PublicProgramFilters({ filters, selection, onSelect, onFeeChange, search, onSearchChange, onClear, total, universityLocked = false, lockedLocationKeys = [], feeHint, applicantNationality, fullProgramFee, onFullProgramFeeChange, wrapLabels = false }: {
  filters: PublicProgramFacets; selection: PublicProgramSelection;
  fullProgramFee?: boolean;
  onFullProgramFeeChange?: (value: boolean) => void;
  applicantNationality?: ReturnType<typeof useApplicantNationality>;
  wrapLabels?: boolean;
  onSelect: (key: MultiKey, values: string[]) => void;
  onFeeChange: (key: "feeMin" | "feeMax", value: string) => void;
  search: string; onSearchChange: (value: string) => void;
  onClear: () => void; total: number | null; universityLocked?: boolean; lockedLocationKeys?: MultiKey[]; feeHint?: string;
}) {
  const { t, lang } = useI18n();
  const [showFilters, setShowFilters] = useState(Boolean(applicantNationality && !applicantNationality.ready));
  const [openNationality, setOpenNationality] = useState(false);
  const nationalityTrigger = useRef<HTMLButtonElement>(null);
  const isCatalogueBrowse = applicantNationality?.context.isSuccess && !applicantNationality.ready;
  useEffect(() => {
    if (!openNationality || !showFilters) return;
    nationalityTrigger.current?.focus();
    nationalityTrigger.current?.click();
    setOpenNationality(false);
  }, [openNationality, showFilters]);
  const panelId = useId();
  const locked = new Set<MultiKey>(universityLocked ? ["country", "city", "universityType", "universityId"] : lockedLocationKeys);
  const allKeys: Array<keyof PublicProgramSelection> = ["country", "city", "universityType", "universityId", "level", "language", "field", "feeMin", "feeMax"];
  const activeKeys = allKeys.filter(key => !locked.has(key as MultiKey));
  const activeCount = activeKeys.filter(key => selection[key].length > 0).length + Number(Boolean(fullProgramFee));
  const hasFilters = activeCount > 0 || search.length > 0;
  // Only the full directory has eight controls before tuition. Scoped catalogues
  // can end on a different column and keep their separate summary.
  const besideTuition = applicantNationality && locked.size === 0;
  const locationControls = [
    { key: "country", label: "programs.filterCountry", placeholder: "programs.allCountries", Icon: Globe2, options: filters.countries.map(value => ({ value, label: value })) },
    { key: "city", label: "programs.filterCity", placeholder: "programs.allCities", Icon: MapPin, options: filters.cities.map(value => ({ value, label: value })) },
    { key: "universityType", label: "programs.filterUniversityType", placeholder: "programs.allTypes", Icon: Building2, options: filters.universityTypes.map(value => ({ value, label: value })) },
    { key: "universityId", label: "programs.filterUniversity", placeholder: "programs.allUniversities", Icon: GraduationCap, options: filters.universities.map(u => ({ value: String(u.id), label: u.name })) },
  ] as const;
  const programControls = [
    { key: "level", label: "programs.filterLevel", placeholder: "programs.allLevels", Icon: BookOpen, options: filters.degrees.map(value => ({ value, label: value })) },
    { key: "language", label: "programs.filterLanguage", placeholder: "programs.allLanguages", Icon: Languages, options: filters.languages.map(value => ({ value, label: value })) },
    { key: "field", label: "programs.filterField", placeholder: "programs.allFields", Icon: Award, options: filters.fields.map(value => ({ value, label: value })) },
  ] as const;
  const control = (item: typeof locationControls[number] | typeof programControls[number]) => <div key={item.key} className="space-y-1.5 min-w-0" role="group" aria-label={t(item.label)}>
    <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5"><item.Icon className="w-3 h-3" aria-hidden="true" />{t(item.label)}</span>
    <MultiSelectFilter values={selection[item.key]} onChange={values => onSelect(item.key, values)} options={item.options} placeholder={t(item.placeholder)} searchPlaceholder={t("common.search")} noResultsText={t("programs.noResults")} clearAllText={t("programs.clearFilters")} wrapLabels={wrapLabels} />
  </div>;
  return <div className="public-program-filters glass-card rounded-2xl p-6 relative z-20 shadow-lg shadow-primary/[0.03]">
    <div className="flex flex-col sm:flex-row gap-3">
      <div className="relative flex-1 min-w-0">
        <Search className="absolute start-4 top-1/2 -translate-y-1/2 w-5 h-5 text-primary/60" aria-hidden="true" />
        <Input value={search} onChange={e => onSearchChange(e.target.value)} placeholder={t("programs.searchPlaceholder")} aria-label={t("programs.searchPlaceholder")} className="ps-12 pe-4 h-12 text-base rounded-xl border-border/50 focus:border-primary bg-background/80 backdrop-blur-sm shadow-sm w-full" />
      </div>
      <button type="button" onClick={() => setShowFilters(value => !value)} aria-expanded={showFilters} aria-controls={panelId} aria-label={showFilters ? t("programs.lessFilters") : t("programs.moreFilters")}
        className={`inline-flex items-center justify-center gap-2 h-12 px-5 rounded-xl text-sm font-semibold transition-all duration-200 border shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${showFilters ? "bg-primary text-primary-foreground border-primary shadow-md shadow-primary/20 hover:bg-primary/90" : "bg-background/80 text-foreground border-border/50 hover:border-primary/40 hover:bg-primary/5 shadow-sm"}`}>
        <SlidersHorizontal className="w-4 h-4" aria-hidden="true" /><span>{showFilters ? t("programs.lessFilters") : t("programs.moreFilters")}</span>
        {activeCount > 0 && <span className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-xs font-bold ${showFilters ? "bg-white/25 text-primary-foreground" : "bg-primary text-primary-foreground"}`}>{activeCount}</span>}
        {showFilters ? <ChevronUp className="w-4 h-4" aria-hidden="true" /> : <ChevronDown className="w-4 h-4" aria-hidden="true" />}
      </button>
    </div>
    {showFilters && <div>
      <div id={panelId} className="pt-5 space-y-4">
        <div className="h-px bg-gradient-to-r from-transparent via-border/60 to-transparent" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-3">
          {applicantNationality && <ApplicantNationalityFilter value={applicantNationality} appearance="public" allowCatalogueBrowsing triggerRef={nationalityTrigger} wrapLabels={wrapLabels} />}
          {locationControls.filter(item => !locked.has(item.key)).map(control)}
          {programControls.filter(item => !locked.has(item.key)).map(control)}
          <div className="space-y-1.5 min-w-0">
            <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5"><DollarSign className="w-3 h-3" aria-hidden="true" />{t("programs.filterTuitionFee")}</span>
            <div className="flex items-center gap-2">
              <Input type="number" value={selection.feeMin} onChange={e => onFeeChange("feeMin", e.target.value)} placeholder={filters.feeRange?.min != null ? t("programs.feeMinValue", { value: String(filters.feeRange.min) }) : t("programs.feeMin")} aria-label={t("programs.feeMin")} className="h-9 text-sm flex-1 min-w-0 hover:border-primary/40" min="0" max={filters.feeRange?.max} />
              <span className="text-muted-foreground text-sm font-medium" aria-hidden="true">–</span>
              <Input type="number" value={selection.feeMax} onChange={e => onFeeChange("feeMax", e.target.value)} placeholder={filters.feeRange?.max != null ? t("programs.feeMaxValue", { value: String(filters.feeRange.max) }) : t("programs.feeMax")} aria-label={t("programs.feeMax")} className="h-9 text-sm flex-1 min-w-0 hover:border-primary/40" min="0" max={filters.feeRange?.max} />
            </div>
            {onFullProgramFeeChange && <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={fullProgramFee ?? false} onChange={e => onFullProgramFeeChange(e.target.checked)} />
              {lang === "tr" ? "Tüm program ücreti" : "Full program fee"}
            </label>}
            {feeHint && <p className="text-[11px] text-muted-foreground leading-relaxed">{feeHint}</p>}
          </div>
          {hasFilters && (
            <div className={`col-span-full flex min-w-0 flex-wrap items-center gap-y-2 ${besideTuition
              ? "self-end min-h-9 gap-x-2 text-xs md:col-span-1 lg:col-span-3 lg:gap-x-3 lg:text-sm"
              : "border-t border-border/30 pt-3 mt-1 gap-x-3 text-sm"}`}>
              {total !== null && (
                <div className="flex min-w-0 items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 shrink-0 text-primary" aria-hidden="true" />
                  <p className="text-muted-foreground">{t("programs.showingResults", { count: String(total) })}</p>
                </div>
              )}
              <button type="button" onClick={onClear} className="ms-auto inline-flex min-h-8 items-center gap-1.5 text-destructive/80 hover:text-destructive font-semibold transition-colors bg-destructive/5 hover:bg-destructive/10 px-3 py-1.5 rounded-lg">
                <X className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />{t("programs.clearFilters")}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>}
    {isCatalogueBrowse && <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/30 px-3 py-2">
      <p role="status" className="text-sm text-muted-foreground">{t("applicantSearch.catalogueHint")}</p>
      <Button type="button" variant="outline" size="sm" onClick={() => {
        setShowFilters(true);
        setOpenNationality(true);
      }}>{t("applicantSearch.choose")}</Button>
    </div>}
  </div>;
}
