import { VISA_REPORT_TOPICS, VISA_TOPIC_COLORS, type VisaReportTopic } from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";

/** The checklist and assessment share the catalog's topic mapping. Counts are
 * file actions, never an assertion that an uploaded document was verified. */
export function VisaTopicFilters({ value, onChange, rows }: {
  value: VisaReportTopic;
  onChange: (topic: VisaReportTopic) => void;
  rows: Array<{ topic: VisaReportTopic; needsFile: boolean; check: { requirement: string } }>;
}) {
  const { t } = useI18n();
  return <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4" role="group" aria-label={t("visaWorkflow.checklist")}>
    {VISA_REPORT_TOPICS.map(topic => {
      const entries = rows.filter(row => row.topic === topic);
      const missing = entries.filter(row => row.needsFile && row.check.requirement !== "optional").length;
      return <button key={topic} type="button" aria-pressed={value === topic} onClick={() => onChange(topic)}
        className={`min-w-0 rounded-lg border border-t-[3px] p-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${value === topic ? "border-primary bg-primary/5" : "bg-background hover:bg-muted/50"}`}
        style={{ borderTopColor: VISA_TOPIC_COLORS[topic] }}>
        <span className="block text-sm font-semibold">{t("visaWorkflow." + topic)}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{t("visaPortal.missing")} · {missing} <span aria-hidden="true">/</span> {entries.length}</span>
      </button>;
    })}
  </div>;
}
