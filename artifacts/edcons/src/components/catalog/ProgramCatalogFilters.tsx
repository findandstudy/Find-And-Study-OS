import type { ReactNode } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useI18n } from "@/hooks/use-i18n";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";

export type ProgramFilterControl = {
  key: string;
  label: string;
  value: string;
  allLabel?: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};

type Props = {
  search: string;
  onSearch: (value: string) => void;
  controls: ProgramFilterControl[];
  chips: { key: string; label: string; value: string; onClear: () => void }[];
  total: number | undefined;
  onClear: () => void;
  advanced: ReactNode;
};

export function ProgramCatalogFilters({ search, onSearch, controls, chips, total, onClear, advanced }: Props) {
  const { lang, t } = useI18n();
  const { lang: uiLanguage } = useUiLanguage();
  const searchLabel = t("catalogPage.searchPrograms");
  const clearLabel = translateUi(uiLanguage, "Clear filters");

  return (
    <section aria-label={t("leadsPage.filters")} className="min-w-0 rounded-xl border bg-card shadow-sm" data-testid="program-catalog-filters">
      <div className="space-y-4 p-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="relative min-w-0 flex-1 basis-full sm:basis-64">
            <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label={searchLabel} placeholder={searchLabel} value={search} onChange={event => onSearch(event.target.value)}
              className="h-10 rounded-lg bg-muted/30 ps-9" />
          </div>
          {total !== undefined && (
            <div role="status" className="text-sm text-muted-foreground" data-testid="program-filter-result-count">
              <span className="font-semibold tabular-nums text-foreground">{new Intl.NumberFormat(lang).format(total)}</span>{" "}
              {t("common.programs")}
            </div>
          )}
          {chips.length > 0 && (
            <Button type="button" variant="ghost" size="sm" className="rounded-lg text-muted-foreground hover:text-foreground"
              onClick={onClear} data-testid="program-clear-filters">
              <X className="size-4" aria-hidden="true" />
              {clearLabel}
            </Button>
          )}
        </div>
        <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-[1.45fr_repeat(4,minmax(0,1fr))]">
          {controls.map(field => (
            <div key={field.key} className="min-w-0 space-y-1.5 first:col-span-2 sm:first:col-span-1">
              <div className="text-xs font-medium text-muted-foreground">{field.label}</div>
              <SearchableSelect ariaLabel={field.label} value={field.value || "all"} options={[
                { value: "all", label: field.allLabel ?? t("common.all") },
                ...field.options,
              ]} placeholder={field.label} searchPlaceholder={t("common.searchPlaceholder")}
                emptyMessage={t("common.noResults")} wrapItems wrapLabel onValueChange={field.onChange} />
            </div>
          ))}
        </div>
      </div>
      {advanced}
      {chips.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-2 border-t bg-muted/20 px-4 py-2.5" aria-label={t("leadsPage.filters")}>
          {chips.map(chip => (
            <li key={chip.key} className="min-w-0 max-w-full">
              <button type="button" onClick={chip.onClear}
                aria-label={clearLabel + " · " + chip.label + " · " + chip.value}
                className="flex min-h-8 max-w-full items-center gap-1.5 rounded-full border border-primary/20 bg-primary/5 py-1 ps-3 pe-2 text-start text-xs text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-semibold">{chip.label}</span> · {chip.value}</span>
                <X className="size-3.5 shrink-0" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
