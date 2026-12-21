import { useEffect, useId, useState, type Ref } from "react";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useI18n } from "@/hooks/use-i18n";
import "./catalog-filter-select.css";

type Option = { value: string; label: string };
type Field = { key: string; label: string; options?: Option[]; number?: boolean; requires?: string; emptyLabel?: string };
export type CatalogFilterValues = Record<string, string>;

export function CatalogFilterSelect({ id, label, value, options, onChange }: {
  id?: string;
  label?: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
}) {
  // Radix reserves the empty value, while the catalog uses it for "All".
  return (
    <Select value={`option:${value}`} onValueChange={next => onChange(next.slice("option:".length))}>
      <SelectTrigger className="catalog-filter-trigger" id={id} aria-label={label} type="button">
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="catalog-filter-menu" align="start" collisionPadding={8}>
        {options.map(option => (
          <SelectItem key={option.value} value={`option:${option.value}`}>{option.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function CatalogFilterPanel({ fields, values, onApply, embedded, detailsRef }: {
  fields: Field[];
  values: CatalogFilterValues;
  onApply: (values: CatalogFilterValues) => void;
  embedded?: boolean;
  detailsRef?: Ref<HTMLDetailsElement>;
}) {
  const { t, lang } = useI18n();
  const fieldId = useId();
  const [draft, setDraft] = useState(values);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (embedded) setDraft(values);
  }, [embedded, values]);
  const n = Object.values(values).filter(Boolean).length;
  const label = lang === "tr" ? "Gelişmiş filtreler" : "Advanced filters";
  return (
    <details ref={detailsRef} className={embedded ? "border-t bg-muted/20" : "rounded-lg border bg-card"} open={expanded} onToggle={e => {
      setExpanded(e.currentTarget.open);
      if (e.currentTarget.open) setDraft(values);
    }}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <SlidersHorizontal className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        {label}
        {n > 0 && <span className="rounded-full bg-primary/10 px-2 text-xs text-primary">{n}</span>}
        {embedded && <ChevronDown className={"ms-auto size-4 text-muted-foreground transition-transform" + (expanded ? " rotate-180" : "")} aria-hidden="true" />}
      </summary>
      <form className="flex flex-wrap items-end gap-3 border-t px-3 py-3" onSubmit={e => {
        e.preventDefault();
        onApply(Object.fromEntries(fields.map(field => [
          field.key, field.requires && !draft[field.requires] ? "" : (draft[field.key] ?? "").trim(),
        ])));
      }}>
        {fields.map(field => (
          <div key={field.key} className="min-w-36 flex-1 basis-40 space-y-1 text-xs font-medium">
            <label htmlFor={`${fieldId}-${field.key}`}>{field.label}</label>
            {field.options ? (
              <CatalogFilterSelect id={`${fieldId}-${field.key}`} value={draft[field.key] ?? ""}
                options={[{ value: "", label: field.emptyLabel ?? t("common.all") }, ...field.options]}
                onChange={value => setDraft(current => ({ ...current, [field.key]: value }))} />
            ) : (
              <Input id={`${fieldId}-${field.key}`} className="h-9" type={field.number ? "number" : "text"} min={field.number ? 0 : undefined}
                max={field.number ? 999999999 : undefined} step={field.number ? "0.01" : undefined}
                disabled={Boolean(field.requires && !draft[field.requires])} value={draft[field.key] ?? ""}
                onChange={e => setDraft(current => ({ ...current, [field.key]: e.target.value }))} />
            )}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" type="submit">{lang === "tr" ? "Filtrele" : "Apply filters"}</Button>
          <Button size="sm" type="button" variant="outline" onClick={() => { setDraft({}); onApply({}); }}>
            {lang === "tr" ? "Filtreleri temizle" : "Clear filters"}
          </Button>
        </div>
      </form>
    </details>
  );
}
