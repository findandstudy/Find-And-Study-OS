import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
export function StudentApplicationCard({
  header,
  children,
  defaultOpen,
  applicationId,
  requestCount,
}: {
  header: ReactNode;
  children: ReactNode;
  defaultOpen: boolean;
  applicationId: number;
  requestCount: number;
}) {
  const [open, setOpen] = useState(defaultOpen),
    id = useId(),
    { t } = useI18n();
  return (
    <Card className="overflow-hidden rounded-2xl border border-border/70 shadow-sm">
      <div className="flex items-start justify-between gap-3 px-4 pb-3 pt-4 sm:px-5">
        <div className="min-w-0 flex-1">
          {header}
          {requestCount > 0 && (
            <p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-400">
              {t("account.pendingRequests")} · {requestCount}
            </p>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0 gap-1.5"
          aria-expanded={open}
          aria-controls={id}
          aria-label={
            (open ? t("common.close") : t("common.open")) +
            " · " +
            t("studentApps.appNumber", { id: applicationId })
          }
          onClick={() => setOpen((v) => !v)}
        >
          {open ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
          <span className="hidden sm:inline">
            {open ? t("common.close") : t("common.open")}
          </span>
        </Button>
      </div>
      <div id={id} hidden={!open}>
        {open && children}
      </div>
    </Card>
  );
}
