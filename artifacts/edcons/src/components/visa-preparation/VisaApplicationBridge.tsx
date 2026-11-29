import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import type { VisaWorkflowResponse } from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { VisaSelect } from "./VisaEditors";
import { VisaWorkflowPanel } from "./VisaWorkflowPanel";
import { VisaStageRuleFields, VISA_WORKFLOW_API } from "./VisaStageRuleFields";
export type VisaBridgeResponse = {
  applicationId: number;
  caseCode: string;
  stage: string;
  documents: Array<{ id: number; name: string }>;
  existingDocuments: Array<{ id: number; name: string; type: string }>;
  routes: Array<{ code: string; name: string }>;
  binding: unknown;
};
export function VisaApplicationBridge({
  applicationId,
}: {
  applicationId: number;
}) {
  const { t } = useI18n(),
    qc = useQueryClient();
  const [documentId, setDocumentId] = useState(""),
    [routeCode, setRouteCode] = useState(""),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const query = useQuery({
    queryKey: ["visa-application", applicationId],
    queryFn: () =>
      customFetch<VisaBridgeResponse>(
        VISA_WORKFLOW_API + "/applications/" + applicationId,
      ),
    retry: false,
  });
  const workflow = useQuery({
    queryKey: ["visa-workflow"],
    queryFn: () => customFetch<VisaWorkflowResponse>(VISA_WORKFLOW_API),
    enabled: !!query.data,
    retry: false,
  });
  if (!query.data) return null; // Environment, role and synthetic record gate are server enforced.
  const data = query.data,
    item = workflow.data?.state.cases[data.caseCode];
  const activate = async () => {
    setBusy(true);
    setError(false);
    try {
      await customFetch(
        VISA_WORKFLOW_API + "/applications/" + applicationId + "/activate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            revision: workflow.data?.revision,
            routeCode,
            finalDocumentId: Number(documentId),
            confirmed,
            waitForStage: true,
          }),
        },
      );
      await qc.invalidateQueries({ queryKey: ["visa-workflow"] });
      await query.refetch();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("visaPreparation.title")} · TEST</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {t("visaWorkflow.notice")}
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {t("common.error") + " · " + t("visaWorkflow.stageRuleHint")}
          </p>
        )}
        {!item && (
          <>
            <VisaStageRuleFields stageKey={data.stage} />
            <div className="grid gap-3 sm:grid-cols-2">
              <VisaSelect
                label={t("apply.appDocLabel_final_acceptance")}
                value={documentId}
                onChange={setDocumentId}
                options={[
                  { value: "", label: t("common.select") },
                  ...data.documents.map((d) => ({
                    value: String(d.id),
                    label: d.name,
                  })),
                ]}
              />
              <VisaSelect
                label={
                  t("common.nationality") +
                  " / " +
                  t("visaPreparation.residence")
                }
                value={routeCode}
                onChange={setRouteCode}
                options={[
                  { value: "", label: t("common.select") },
                  ...data.routes.map((r) => ({ value: r.code, label: r.name })),
                ]}
              />
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {t("sign.verified") +
                " · TEST · " +
                t("apply.appDocLabel_final_acceptance")}
            </label>
            <Button
              disabled={
                busy ||
                !confirmed ||
                !routeCode ||
                !documentId ||
                !workflow.data
              }
              onClick={() => void activate()}
            >
              {t("common.save")}
            </Button>
          </>
        )}
        {item && (
          <>
            <p className="text-sm">
              {t("apply.appDocLabel_final_acceptance")}: #
              {item.application.recordBinding?.finalDocumentId} ·{" "}
              {item.application.recordBinding?.confirmedAt.slice(0, 10)}
            </p>
            <VisaWorkflowPanel
              applicationCaseCode={data.caseCode}
              bridge={data}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
