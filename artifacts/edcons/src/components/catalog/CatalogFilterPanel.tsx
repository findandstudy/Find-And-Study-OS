import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/hooks/use-i18n";

type Option = { value: string; label: string };
type Field = { key: string; label: string; options?: Option[]; number?: boolean; requires?: string; emptyLabel?: string };
export type CatalogFilterValues = Record<string, string>;

export function CatalogFilterPanel({ fields, values, onApply }: {
  fields: Field[];
  values: CatalogFilterValues;
  onApply: (values: CatalogFilterValues) => void;
}) {
  const { t, lang } = useI18n();
  const [draft, setDraft] = useState(values);
  const [expanded, setExpanded] = useState(false);
  const n = Object.values(values).filter(Boolean).length;
  const label = lang === "tr" ? "Gelişmiş filtreler" : "Advanced filters";
  return (
    <details className="rounded-lg border bg-card" open={expanded} onToggle={e => {
      setExpanded(e.currentTarget.open);
      if (e.currentTarget.open) setDraft(values);
    }}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <SlidersHorizontal className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        {label}
        {n > 0 && <span className="rounded-full bg-primary/10 px-2 text-xs text-primary">{n}</span>}
      </summary>
      <form className="flex flex-wrap items-end gap-3 border-t px-3 py-3" onSubmit={e => {
        e.preventDefault();
        onApply(Object.fromEntries(fields.map(field => [
          field.key, field.requires && !draft[field.requires] ? "" : (draft[field.key] ?? "").trim(),
        ])));
      }}>
        {fields.map(field => (
          <label key={field.key} className="min-w-36 flex-1 basis-40 space-y-1 text-xs font-medium">
            <span>{field.label}</span>
            {field.options ? (
              <select className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={draft[field.key] ?? ""}
                onChange={e => setDraft(current => ({ ...current, [field.key]: e.target.value }))}>
                <option value="">{field.emptyLabel ?? t("common.all")}</option>
                {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : (
              <Input className="h-9" type={field.number ? "number" : "text"} min={field.number ? 0 : undefined}
                max={field.number ? 999999999 : undefined} step={field.number ? "0.01" : undefined}
                disabled={Boolean(field.requires && !draft[field.requires])} value={draft[field.key] ?? ""}
                onChange={e => setDraft(current => ({ ...current, [field.key]: e.target.value }))} />
            )}
          </label>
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
