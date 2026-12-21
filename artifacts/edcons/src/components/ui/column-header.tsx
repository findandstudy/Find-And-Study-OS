import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import * as React from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Filter as FilterIcon, X, Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { TableHead } from "@/components/ui/table";
import { useI18n } from "@/hooks/use-i18n";
import { cn } from "@/lib/utils";

export type ColumnSortDir = "asc" | "desc";

export type ColumnFilterOption = { value: string; label: string };

export type ColumnFilterConfig =
  | {
      type: "text";
      value: string;
      onChange: (v: string) => void;
      placeholder?: string;
      label?: string;
    }
  | {
      type: "multi-select";
      value: string[];
      onChange: (v: string[]) => void;
      options: ColumnFilterOption[];
      label?: string;
      placeholder?: string;
    }
  | {
      type: "select";
      value: string;
      onChange: (v: string) => void;
      options: ColumnFilterOption[];
      allLabel?: string;
      allValue?: string;
      /** Hide the auto-injected "All" option (e.g. gated by permissions). */
      hideAll?: boolean;
      label?: string;
    }
  | {
      type: "searchable-select";
      value: string;
      onChange: (v: string) => void;
      options: ColumnFilterOption[];
      allLabel?: string;
      allValue?: string;
      label?: string;
      placeholder?: string;
    };

export interface ColumnHeaderProps<TKey extends string = string> {
  label: string;
  className?: string;
  align?: "left" | "right" | "center";
  sort?: {
    sortKey: TKey;
    current: { key: TKey; dir: ColumnSortDir } | null;
    onSort: (k: TKey) => void;
  };
  filter?: ColumnFilterConfig;
  catalog?: boolean;
  filterAction?: { active: boolean; onClick: () => void };
  /** Render as raw <th> instead of shadcn <TableHead>. */
  asTh?: boolean;
  /** Extra classes for the inner clickable wrapper (rare). */
  innerClassName?: string;
}

function isFilterActive(f: ColumnFilterConfig | undefined): boolean {
  if (!f) return false;
  if (f.type === "text") return f.value.trim().length > 0;
  if (f.type === "select") return f.value !== (f.allValue ?? "all");
  if (f.type === "searchable-select") return f.value !== (f.allValue ?? "all");
  if (f.type === "multi-select") return f.value.length > 0;
  return false;
}

function SearchableSelectFilter({
  filter, onClose, catalog,
}: {
  filter: Extract<ColumnFilterConfig, { type: "searchable-select" }>;
  onClose: () => void;
  catalog?: boolean;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const [q, setQ] = React.useState("");
  const allValue = filter.allValue ?? "all";
  const active = filter.value !== allValue;

  const filtered = React.useMemo(() => {
    const lower = q.toLowerCase().trim();
    if (!lower) return filter.options;
    return filter.options.filter(o => o.label.toLowerCase().includes(lower));
  }, [q, filter.options]);

  return (
    <div className="space-y-2" onClick={e => e.stopPropagation()}>
      <Input
        autoFocus
        value={q}
        onChange={e => setQ(e.target.value)}
        aria-label={filter.placeholder ?? "Search…"}
        placeholder={filter.placeholder ?? "Search…"}
        className="h-7 text-xs"
      />
      <div className={catalog ? "max-h-56 overflow-y-auto overscroll-contain rounded-lg border bg-muted/25 p-1 text-sm" : "max-h-52 overflow-y-auto rounded border border-border text-sm"}>
        <button
          type="button"
          className={cn(
            catalog ? "w-full rounded-md px-2.5 py-2 text-start hover:bg-muted transition-colors" : "w-full text-start px-2.5 py-1.5 hover:bg-muted transition-colors",
            !active && "bg-primary/10 font-medium text-primary",
          )}
          onClick={() => { filter.onChange(allValue); setQ(""); onClose(); }}
        >
          {filter.allLabel ?? translateUi(uiLanguage, "All")}
        </button>
        {filtered.map(opt => (
          <button
            key={opt.value}
            type="button"
            className={cn(
              catalog ? "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-start hover:bg-muted transition-colors" : "w-full text-start px-2.5 py-1.5 hover:bg-muted transition-colors",
              filter.value === opt.value && "bg-primary/10 font-medium text-primary",
            )}
            aria-pressed={filter.value === opt.value}
            onClick={() => { filter.onChange(opt.value); setQ(""); onClose(); }}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{opt.label}</span>
            {catalog && filter.value === opt.value && <Check className="size-4 shrink-0" aria-hidden="true" />}
          </button>
        ))}
        {filtered.length === 0 && (
          <p className="px-2.5 py-3 text-xs text-muted-foreground text-center">{translateUi(uiLanguage, "No results")}</p>
        )}
      </div>
    </div>
  );
}

function MultiColumnFilter({ filter }: { filter: Extract<ColumnFilterConfig, { type: "multi-select" }> }) {
  const { t } = useI18n();
  const [search, setSearch] = React.useState("");
  const fold = (text: string) => text.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/ı/g, "i");
  const query = fold(search.trim());
  const selected = new Set(filter.value);
  const options = filter.options.filter(option => fold(option.label).includes(query));
  const searchLabel = filter.placeholder || t("common.search");

  return (
    <div className="space-y-2">
      <Input autoFocus aria-label={searchLabel} placeholder={searchLabel} value={search} onChange={event => setSearch(event.target.value)} className="h-8" />
      <div className="max-h-52 overflow-y-auto overscroll-contain">
        {options.map(({ label, value }) => (
          <label key={value} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1.5 text-sm hover:bg-muted">
            <Checkbox aria-label={label} checked={selected.has(value)} onCheckedChange={checked => filter.onChange(checked ? [...filter.value, value] : filter.value.filter(item => item !== value))} />
            <span>{label}</span>
          </label>
        ))}
        {options.length === 0 && <p className="p-2 text-sm text-muted-foreground">{t("common.noResults")}</p>}
      </div>
    </div>
  );
}

function FilterControl({ filter, onClose, catalog }: { filter: ColumnFilterConfig; onClose: () => void; catalog?: boolean }) {
  const { lang: uiLanguage } = useUiLanguage();
  const active = isFilterActive(filter);
  const allValue = filter.type === "select" ? filter.allValue ?? "all"
    : filter.type === "searchable-select" ? filter.allValue ?? "all"
    : "";
  return (
    <div className="space-y-3" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs font-semibold">{filter.label || translateUi(uiLanguage, "Filter")}</Label>
        {active && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs text-muted-foreground"
            onClick={() => {
              if (filter.type === "multi-select") filter.onChange([]);
              else if (filter.type === "text") filter.onChange("");
              else filter.onChange(allValue);
            }}
          >
            <X className="w-3 h-3 mr-1" /> {translateUi(uiLanguage, "Clear")} </Button>
        )}
      </div>

      {filter.type === "text" ? (
        <Input
          autoFocus
          value={filter.value}
          aria-label={filter.label || translateUi(uiLanguage, "Filter")}
          placeholder={filter.placeholder || "Search…"}
          className="h-8 text-sm"
          onChange={(e) => filter.onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onClose();
          }}
        />
      ) : filter.type === "multi-select" ? (
        <MultiColumnFilter filter={filter} />
      ) : filter.type === "searchable-select" ? (
        <SearchableSelectFilter filter={filter} catalog={catalog} onClose={catalog ? onClose : () => {}} />
      ) : (
        <Select
          value={filter.value}
          onValueChange={(v) => {
            filter.onChange(v);
          }}
        >
          <SelectTrigger className="h-8 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-h-72">
            {!filter.hideAll && <SelectItem value={allValue}>{filter.allLabel || translateUi(uiLanguage, "All")}</SelectItem>}
            {filter.options.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

export function ColumnHeader<TKey extends string = string>(props: ColumnHeaderProps<TKey>) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t } = useI18n();
  const { label, className, align = "left", sort, filter, asTh, innerClassName, catalog, filterAction } = props;
  const [open, setOpen] = React.useState(false);
  const sortDirection = sort?.current?.key === sort?.sortKey ? sort?.current?.dir : undefined;
  const filterActive = isFilterActive(filter) || Boolean(filterAction?.active);
  const justify = align === "right" ? "justify-end" : align === "center" ? "justify-center" : "justify-start";

  const sortIcon = sort ? (
    <button
      type="button"
      title={translateUi(uiLanguage, "Sort")}
      aria-label={`${translateUi(uiLanguage, "Sort")} · ${label}`}
      className={cn(
        "inline-flex items-center justify-center text-muted-foreground/60 hover:text-foreground transition-colors",
        sortDirection && "text-foreground",
        catalog && "min-h-8 gap-1.5 rounded-md px-1.5 text-start hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
      onClick={(e) => {
        e.stopPropagation();
        sort.onSort(sort.sortKey);
      }}
    >
      {catalog && <span className="whitespace-nowrap">{label}</span>}
      {sortDirection ? (
        sortDirection === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />
      ) : (
        <ArrowUpDown className="w-3.5 h-3.5" />
      )}
    </button>
  ) : null;

  const filterIcon = filter ? (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t("common.filter")}
          aria-label={`${t("common.filter")} · ${label}`}
          className={cn(
            "relative inline-flex shrink-0 items-center justify-center transition-colors",
            catalog && "size-7 rounded-md hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            catalog && filterActive && "bg-primary/10",
            filterActive ? "text-primary" : "text-muted-foreground/60 hover:text-foreground",
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <FilterIcon className={cn("w-3.5 h-3.5", filterActive && "fill-primary/20")} />
          {filterActive && (
            <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-primary" />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={filter.label || label}
        align={align === "right" ? "end" : align === "center" ? "center" : "start"}
        className={cn("w-64 max-w-[calc(100vw-1rem)] p-3", catalog && "w-80 rounded-xl shadow-lg")}
        onClick={(e) => e.stopPropagation()}
        onInteractOutside={(e) => {
          const target = (e.detail as { originalEvent?: Event } | undefined)
            ?.originalEvent?.target;
          if (
            target instanceof Element &&
            target.closest(
              "[role='listbox'],[role='option'],[data-radix-select-viewport]",
            )
          ) {
            e.preventDefault();
          }
        }}
      >
        <FilterControl filter={{ ...filter, label: filter.label || label }} onClose={() => setOpen(false)} catalog={catalog} />
      </PopoverContent>
    </Popover>
  ) : filterAction ? (
    <button type="button" aria-label={t("common.filter") + " · " + label} title={t("common.filter") + " · " + label} onClick={filterAction.onClick}
      className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", filterActive && "bg-primary/10 text-primary")}>
      <FilterIcon className="size-3.5" aria-hidden="true" />
    </button>
  ) : null;

  const content = (
    <div className={cn("flex items-center gap-1.5 select-none", justify, innerClassName)}>
      {!(catalog && sort) && (
        <span className={cn(sort && "cursor-pointer", catalog && "whitespace-nowrap px-1.5")} onClick={() => sort?.onSort(sort.sortKey)}>
          {label}
        </span>
      )}
      {sortIcon}
      {filterIcon}
    </div>
  );

  if (asTh) {
    return (
      <th scope="col" aria-sort={sortDirection ? (sortDirection === "asc" ? "ascending" : "descending") : undefined} className={cn("py-3 px-3 font-semibold text-muted-foreground", className)}>
        {content}
      </th>
    );
  }

  return (
    <TableHead scope="col" aria-sort={sortDirection ? (sortDirection === "asc" ? "ascending" : "descending") : undefined} className={cn("hover:bg-muted/50 transition-colors", className)}>
      {content}
    </TableHead>
  );
}

export default ColumnHeader;
