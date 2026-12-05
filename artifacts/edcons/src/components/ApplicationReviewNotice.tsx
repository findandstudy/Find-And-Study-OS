import { Clock } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
export function ApplicationReviewNotice() {
  const {t}=useI18n();
  return <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-start text-sm dark:border-amber-800 dark:bg-amber-950/30">
    <p className="flex items-center gap-2 font-medium text-amber-900 dark:text-amber-200"><Clock aria-hidden="true" className="h-4 w-4 shrink-0"/>{t("applicationEligibility.reviewTitle")}</p>
    <p className="mt-1 text-amber-800 dark:text-amber-300">{t("applicationEligibility.reviewDescription")}</p>
  </div>;
}
