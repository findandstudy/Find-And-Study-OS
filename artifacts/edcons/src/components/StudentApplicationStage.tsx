import { CheckCircle2, MapPin } from "lucide-react";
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

/** An observed stage is factual. Pipeline order alone does not prove that all
 * earlier steps were completed; never invent a percent or a visa outcome. */
export function StudentApplicationStage({
  stage,
  applicationId,
}: {
  stage: string;
  applicationId: number;
}) {
  const { t } = useI18n();
  const { stages } = usePipelineStages("application");
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/15 bg-primary/5 p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <CheckCircle2 className="h-5 w-5" />
        </span>
        <div>
          <p className="text-xs text-muted-foreground">{t("common.stage")}</p>
          <p className="font-semibold text-foreground">
            {studentApplicationStageLabel(stage, stages, t)}
          </p>
        </div>
      </div>
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <MapPin className="h-3.5 w-3.5" />
        {t("studentApps.appNumber", { id: applicationId })}
      </span>
    </div>
  );
}
