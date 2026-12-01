import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { customFetch } from "@workspace/api-client-react";
import { NOTIFICATION_PREFERENCE_KEYS } from "@workspace/api-zod";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
export function PersonalNotificationPreferences() {
  const { user } = useAuth(true),
    { t } = useI18n(),
    { toast } = useToast(),
    client = useQueryClient();
  const [busy, setBusy] = useState(false),
    key = ["notification-preferences", user?.id];
  const query = useQuery({
    queryKey: key,
    queryFn: () =>
      customFetch<{ preferences: Record<string, boolean> }>(
        "/api/notification-preferences",
        { cache: "no-store" },
      ),
    enabled: Boolean(user?.id),
  });
  const labels: Record<string, string> = {
    newLeads: t("notificationRules.prefNewLeads"),
    applicationUpdates: t("notificationRules.prefApplicationUpdates"),
    documentAlerts: t("notificationRules.prefDocumentAlerts"),
    financeAlerts: t("notificationRules.prefFinanceAlerts"),
    inApp: t("notificationRules.ch_in_app"),
    popup: t("notificationDelivery.popup"),
    email: t("notificationRules.ch_email"),
    whatsapp: t("notificationRules.ch_whatsapp"),
  };
  async function toggle(key: string) {
    setBusy(true);
    try {
      const result = await customFetch("/api/notification-preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preferences: { [key]: !query.data!.preferences[key] },
        }),
      });
      client.setQueryData(["notification-preferences", user?.id], result);
    } catch {
      toast({ title: t("common.error"), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }
  if (query.isLoading) return <p role="status">{t("common.loading")}</p>;
  if (query.isError)
    return (
      <button type="button" onClick={() => void query.refetch()}>
        {t("common.retry")}
      </button>
    );
  return (
    <fieldset disabled={busy} className="space-y-3">
      <legend className="mb-3 text-sm font-semibold">
        {t("notificationRules.personalPreferences")}
      </legend>
      {NOTIFICATION_PREFERENCE_KEYS.map((key) => (
        <label
          key={key}
          className="flex cursor-pointer items-center justify-between gap-3 text-sm"
        >
          <span>{labels[key]}</span>
          <input
            type="checkbox"
            checked={query.data?.preferences[key] !== false}
            onChange={() => void toggle(key)}
          />
        </label>
      ))}
    </fieldset>
  );
}
