import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  visaEditableData,
  visaStageBindingKey,
  type VisaPipelineType,
  type VisaCatalogResponse,
  type VisaWorkflowResponse,
  type VisaStageRule,
} from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { EmailLibrarySelection } from "@/components/notifications/EmailAutomationFields";
import { VisaSelect } from "./VisaEditors";

export const VISA_WORKFLOW_API = "/api/visa-preparation/workflow";
export function VisaStageRuleFields({
  stageKey,
  entityType = "application",
  boardId,
  available = true,
}: {
  stageKey: string;
  entityType?: VisaPipelineType;
  boardId?: string;
  available?: boolean;
}) {
  const { toast } = useToast();
  const binding = {
    stageKey,
    ...(entityType !== "application" ? { entityType } : {}),
    ...(boardId ? { boardId } : {}),
  };
  const bindingKey = visaStageBindingKey(binding);
  const { t } = useI18n();
  const workflow = useQuery({
    queryKey: ["visa-workflow"],
    queryFn: () => customFetch<VisaWorkflowResponse>(VISA_WORKFLOW_API),
    retry: false,
  });
  const catalog = useQuery({
    queryKey: ["visa-preparation-catalog"],
    queryFn: () => customFetch<VisaCatalogResponse>("/api/visa-preparation"),
    retry: false,
  });
  const templates = useQuery({
    queryKey: ["visa-workflow", "wa-templates"],
    queryFn: () =>
      customFetch<
        | {
            data?: Array<{
              id: number;
              name: string;
              approvalStatus?: string;
              externalTemplateName?: string;
            }>;
          }
        | Array<{
            id: number;
            name: string;
            approvalStatus?: string;
            externalTemplateName?: string;
          }>
      >("/api/message-templates?channel=whatsapp&activeOnly=true"),
    retry: false,
  });
  const senders = useQuery({
    queryKey: ["visa-workflow", "wa-senders"],
    queryFn: () =>
      customFetch<{ accounts: Array<{ id: number; displayName: string }> }>(
        "/api/inbox/whatsapp-accounts",
      ),
    retry: false,
  });
  const [rule, setRule] = useState<VisaStageRule>({
    ...binding,
    routeCode: "TEST-EDUCATION",
    enabled: false,
    audience: "both",
    channels: [],
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  useEffect(() => {
    const existing = workflow.data?.state.rules.find(
      (row) => visaStageBindingKey(row) === bindingKey,
    );
    setRule(
      existing ?? {
        ...binding,
        routeCode: "TEST-EDUCATION",
        enabled: false,
        audience: "both",
        channels: [],
      },
    );
  }, [bindingKey, workflow.data]);
  // This module is absent outside the exact staging/local capability boundary.
  if (workflow.isError || catalog.isError) return null;
  if (!workflow.data || !catalog.data)
    return <p role="status">{t("common.loading")}</p>;
  const routes = Object.values(catalog.data.catalog.routes).map(
    visaEditableData,
  );
  const email = rule.channels.find((row) => row.channel === "email"),
    wa = rule.channels.find((row) => row.channel === "whatsapp");
  const emailOn = !!email,
    waOn = !!wa;
  const changeChannel = (
    channel: "email" | "whatsapp",
    senderId: number,
    templateId: number,
  ) =>
    setRule((old) => ({
      ...old,
      channels: [
        ...old.channels.filter((row) => row.channel !== channel),
        { channel, senderId, templateId },
      ],
    }));
  const off = (channel: string) =>
    setRule((old) => ({
      ...old,
      channels: old.channels.filter((row) => row.channel !== channel),
    }));
  const rawTemplates = templates.data;
  const waTemplates = Array.isArray(rawTemplates)
    ? rawTemplates
    : (rawTemplates?.data ?? []);
  const save = async () => {
    setBusy(true);
    setError(false);
    try {
      const rules = [
        ...workflow.data!.state.rules.filter(
          (row) => visaStageBindingKey(row) !== bindingKey,
        ),
        rule.enabled
          ? rule
          : {
              ...rule,
              channels: rule.channels.filter(
                (row) => row.senderId > 0 && row.templateId > 0,
              ),
            },
      ];
      await customFetch(VISA_WORKFLOW_API + "/rules", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: workflow.data!.revision, rules }),
      });
      await workflow.refetch();
      toast({ title: t("common.saved") });
    } catch {
      setError(true);
      await workflow.refetch();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="w-full rounded-xl border bg-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium">{t("visaWorkflow.stageRule")}</h3>
        <Switch
          aria-label={t("visaWorkflow.stageRule")}
          checked={rule.enabled}
          disabled={busy || !available}
          onCheckedChange={(enabled) => setRule({ ...rule, enabled })}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          available
            ? "visaWorkflow.stageRuleHint"
            : "visaWorkflow.saveStageFirst",
        )}
      </p>
      <div className="mt-4 space-y-4">
        <p className="text-sm text-muted-foreground">
          {t("visaWorkflow.notice")}
        </p>
        {rule.enabled && (
          <>
            <VisaSelect
              label={t("visaPreparation.routeCode")}
              value={rule.routeCode}
              onChange={(routeCode) => setRule({ ...rule, routeCode })}
              options={[
                { value: "", label: t("common.select") },
                ...routes.map((row) => ({ value: row.code, label: row.name })),
              ]}
            />
            <VisaSelect
              label={t("pipelineNotice.recipient")}
              value={rule.audience}
              onChange={(audience) =>
                setRule({
                  ...rule,
                  audience: audience as VisaStageRule["audience"],
                })
              }
              options={[
                { value: "individual", label: t("common.student") },
                { value: "agent", label: t("pipelineNotice.agent") },
                { value: "both", label: t("common.all") },
              ]}
            />
            <section className="space-y-3 rounded-lg border p-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={emailOn}
                  onChange={(e) =>
                    e.target.checked
                      ? changeChannel("email", 0, 0)
                      : off("email")
                  }
                />
                {t("common.email")}
              </label>
              {emailOn && (
                <EmailLibrarySelection
                  stageOnly
                  templateVersionId={email?.templateId || null}
                  senderAccountId={email?.senderId || null}
                  onChange={(selection) =>
                    changeChannel(
                      "email",
                      selection.senderAccountId ?? 0,
                      selection.templateVersionId ?? 0,
                    )
                  }
                />
              )}
            </section>
            <section className="space-y-3 rounded-lg border p-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={waOn}
                  onChange={(e) =>
                    e.target.checked
                      ? changeChannel("whatsapp", 0, 0)
                      : off("whatsapp")
                  }
                />
                WhatsApp
              </label>
              {waOn && (
                <>
                  <VisaSelect
                    label={t("editStages.automaticMessageTemplate")}
                    value={String(wa?.templateId || "")}
                    onChange={(v) =>
                      changeChannel("whatsapp", wa?.senderId ?? 0, Number(v))
                    }
                    options={[
                      {
                        value: "",
                        label: t("editStages.automaticMessageSelectTemplate"),
                      },
                      ...waTemplates
                        .filter(
                          (row) =>
                            row.approvalStatus?.toLowerCase() === "approved" &&
                            row.externalTemplateName,
                        )
                        .map((row) => ({
                          value: String(row.id),
                          label: row.name,
                        })),
                    ]}
                  />
                  <VisaSelect
                    label={t("editStages.automaticMessageSender")}
                    value={String(wa?.senderId || "")}
                    onChange={(v) =>
                      changeChannel("whatsapp", Number(v), wa?.templateId ?? 0)
                    }
                    options={[
                      {
                        value: "",
                        label: t("editStages.automaticMessageSelectSender"),
                      },
                      ...(senders.data?.accounts ?? []).map((row) => ({
                        value: String(row.id),
                        label: row.displayName,
                      })),
                    ]}
                  />
                  {(templates.isError || senders.isError) && (
                    <p role="alert">
                      {t("editStages.automaticMessageLoadFailed")}
                    </p>
                  )}
                </>
              )}
            </section>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {t("visaPreparation.invalidFields")} {t("visaPreparation.stale")}
          </p>
        )}
        <Button
          type="button"
          disabled={
            busy ||
            !available ||
            !stageKey ||
            !rule.routeCode ||
            (rule.enabled &&
              rule.channels.some(
                (row) => row.senderId < 1 || row.templateId < 1,
              ))
          }
          onClick={() => void save()}
        >
          {busy ? t("common.loading") : t("common.save")}
        </Button>
      </div>
    </section>
  );
}
