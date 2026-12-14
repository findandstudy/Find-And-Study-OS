import { useId, useState, type ReactNode } from "react";
import { Filter } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export { ListFilterField } from "./list-filter-field";

type Props = {
  active: boolean;
  onClear: () => void;
  children: ReactNode;
};

export function ListFilterPanel({ active, onClear, children }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const title = t("leadsPage.filters");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button" variant="outline" size="icon" aria-label={title} data-list-filter-trigger=""
          className={`relative rounded-full ${active ? "border-primary bg-primary/5 text-primary" : ""}`}
        >
          <Filter className="size-4" aria-hidden="true" />
          {active && <span className="absolute -end-1 -top-1 size-2 rounded-full bg-primary" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-list-filter-panel="" aria-labelledby={titleId} align="end" collisionPadding={12}
        className="flex max-h-[min(80dvh,var(--radix-popover-content-available-height,80dvh))] w-72 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden p-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3">
          <h2 id={titleId} className="text-sm font-semibold">{title}</h2>
          <Button type="button" variant="ghost" size="sm" disabled={!active}
            className={`-me-2 min-h-7 px-2 text-xs text-muted-foreground ${active ? "" : "invisible"}`}
            onClick={onClear}>
            {t("leadsPage.clear")}
          </Button>
        </div>
        <div data-filter-fields="" className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
          {children}
        </div>
        <div className="shrink-0 px-4 pb-4 pt-1">
          <Button type="button" size="sm" className="w-full" onClick={() => setOpen(false)}>
            {t("leadsPage.apply")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
