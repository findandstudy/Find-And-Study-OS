/**
 * MultiSelectFilter — searchable multi-select popover anchored to its trigger.
 *
 * Contained (max-height + scroll), collision-aware (Radix Popover), with a
 * search box that folds Turkish characters so "İ/I/ı/ç/ğ/ö/ş/ü" all match.
 * Selected values render as removable chips beneath the trigger.
 */

import { useMemo, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { useFilterControlId } from "@/components/ui/list-filter-field";
import { Badge } from "@/components/ui/badge";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface MultiSelectOption {
  value: string;
  label: string;
}

/** TR-aware fold for accent-insensitive substring search. */
function fold(s: string): string {
  return s
    .toLocaleLowerCase("tr-TR")
    .replace(/İ/g, "i").replace(/ı/g, "i").replace(/i̇/g, "i")
    .replace(/ç/g, "c").replace(/ğ/g, "g").replace(/ö/g, "o")
    .replace(/ş/g, "s").replace(/ü/g, "u");
}

interface Props {
  options: MultiSelectOption[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
  selectedText: (count: number) => string;
  className?: string;
  disabled?: boolean;
}

export function MultiSelectFilter({
  options, value, onChange, placeholder, searchPlaceholder,
  emptyText, selectedText, className, disabled,
}: Props) {
  const fieldId = useFilterControlId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = fold(query.trim());
    if (!q) return options;
    return options.filter((o) => fold(o.label).includes(q) || fold(o.value).includes(q));
  }, [options, query]);

  const selectedSet = useMemo(() => new Set(value), [value]);
  const labelFor = useMemo(() => {
    const m = new Map(options.map((o) => [o.value, o.label]));
    return (v: string) => m.get(v) ?? v;
  }, [options]);

  const toggle = (v: string) => {
    if (selectedSet.has(v)) onChange(value.filter((x) => x !== v));
    else onChange([...value, v]);
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setQuery(""); }}>
        <PopoverTrigger asChild>
          <button
            type="button" id={fieldId} disabled={disabled} data-searchable-filter=""
            className={cn(
              "select-frame flex w-full items-center justify-between gap-2 whitespace-nowrap px-3 py-2 text-start text-sm font-normal disabled:cursor-not-allowed disabled:opacity-50",
              fieldId ? "h-8" : "h-9",
            )}
          >
            <span className="truncate">{value.length === 0 ? placeholder : selectedText(value.length)}</span>
            <ChevronDown aria-hidden="true" className="select-chevron" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start" collisionPadding={12} data-searchable-filter-options=""
          className="flex max-h-[min(20rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] min-w-[min(14rem,var(--radix-popover-content-available-width))] flex-col overflow-hidden p-0"
        >
          <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
            <Search className="w-3.5 h-3.5 shrink-0 opacity-50" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain py-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">{emptyText}</p>
            ) : (
              filtered.map((o) => {
                const checked = selectedSet.has(o.value);
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() => toggle(o.value)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm hover:bg-accent focus-visible:-outline-offset-2"
                  >
                    <span
                      className={cn(
                        "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                        checked ? "bg-primary border-primary text-primary-foreground" : "border-input",
                      )}
                    >
                      {checked && <Check className="w-3 h-3" />}
                    </span>
                    <span className="min-w-0 break-words">{o.label}</span>
                  </button>
                );
              })
            )}
          </div>
        </PopoverContent>
      </Popover>

      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {value.map((v) => (
            <Badge key={v} variant="secondary" className="max-w-full gap-1 py-0 pe-1 text-xs font-normal">
              <span className="max-w-[160px] truncate">{labelFor(v)}</span>
              <button
                type="button"
                aria-label={labelFor(v)}
                onClick={() => toggle(v)}
                className="shrink-0 rounded-sm p-1 hover:bg-muted-foreground/20"
              >
                <X className="w-3 h-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
