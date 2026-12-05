import { Check, CircleDot } from "lucide-react";
import {
  studentProgressPosition,
  studentProgressSteps,
} from "@/lib/studentApplicationProgress";
import {
  usePipelineStages,
  type PipelineStage,
} from "@/hooks/use-pipeline-stages";
import { useI18n } from "@/hooks/use-i18n";

export function studentApplicationStageLabel(
  key: string,
  stages: PipelineStage[],
  t: (key: string) => string,
) {
  const builtIn = `apply.appDocLabel_${key}`;
  const translated = t(builtIn);
  if (translated !== builtIn) return translated;
  return (
    stages.find((stage) => stage.key === key)?.label ||
    key.replace(/_/g, " ").replace(/^./, (letter) => letter.toUpperCase())
  );
}

/** Seven public journey milestones. The current recorded stage determines the
 * position; no CRM status, evidence or finance verification is mutated. */
export function StudentApplicationStage({
  stage,
  applicationId,
  showLabel = true,
}: {
  stage: string;
  applicationId: number;
  showLabel?: boolean;
}) {
  const { t } = useI18n();
  const { stages } = usePipelineStages("application");
  const { index, negative } = studentProgressPosition(stage);
  return (
    <div className="min-w-0">
      {(showLabel || index === null) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            {t("studentApps.appNumber", { id: applicationId })}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 font-semibold ${negative ? "text-destructive" : stage === "eligibility_review" ? "text-amber-800 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-400"}`}
          >
            <CircleDot className="h-3.5 w-3.5" />
            {studentApplicationStageLabel(stage, stages, t)}
          </span>
        </div>
      )}
      <div className="overflow-x-auto pb-1">
        <ol
          className="grid min-w-[620px] grid-cols-7 py-1"
          aria-label={t("studentDash.applicationProgress")}
        >
          {studentProgressSteps.map((step, i) => {
            const past = index !== null && i < index,
              current = i === index;
            return (
              <li
                key={step.key}
                className="relative flex min-w-0 flex-col items-center gap-2 px-1 text-center"
                aria-current={current ? "step" : undefined}
              >
                {i < studentProgressSteps.length - 1 && (
                  <span
                    aria-hidden="true"
                    className={`absolute start-1/2 top-[13px] h-0.5 w-full ${past ? "bg-primary" : "bg-border"}`}
                  />
                )}
                <span
                  className={`relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-semibold ${past ? "border-primary bg-primary text-primary-foreground" : current ? (negative ? "border-destructive bg-background text-destructive" : "border-emerald-600 bg-background text-emerald-700 dark:text-emerald-400") : "border-secondary bg-secondary text-muted-foreground"}`}
                >
                  {past || (current && i === 6) ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    i + 1
                  )}
                </span>
                <span
                  className={`max-w-[105px] text-[11px] leading-4 ${current ? (negative ? "font-semibold text-destructive" : "font-semibold text-emerald-700 dark:text-emerald-400") : past ? "font-medium text-foreground" : "text-muted-foreground"}`}
                >
                  {t(step.label)}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
