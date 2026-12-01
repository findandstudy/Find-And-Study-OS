export const NOTIFICATION_PREFERENCE_KEYS = [
  "newLeads",
  "applicationUpdates",
  "documentAlerts",
  "financeAlerts",
  "inApp",
  "popup",
  "email",
  "whatsapp",
] as const;
export type NotificationPreferenceKey =
  (typeof NOTIFICATION_PREFERENCE_KEYS)[number];
export function notificationPreferenceKey(
  event: string,
): NotificationPreferenceKey | null {
  if (
    event === "visa.review_required" ||
    event === "visa.documents_reviewed" ||
    event === "student.document_uploaded" ||
    event.startsWith("document.") ||
    event.startsWith("mandatory_docs_missing")
  )
    return "documentAlerts";
  if (event.startsWith("lead.")) return "newLeads";
  if (/^(application|student|visa|work|pipeline)\./.test(event))
    return "applicationUpdates";
  if (event.startsWith("finance.")) return "financeAlerts";
  return null;
}
export function notificationPreferenceAllows(
  event: string,
  preferences: unknown,
  channel?: string,
): boolean {
  const p =
    preferences &&
    typeof preferences === "object" &&
    !Array.isArray(preferences)
      ? (preferences as Record<string, unknown>)
      : {};
  const key = notificationPreferenceKey(event);
  return (
    (!key || p[key] !== false) &&
    (!channel || p[channel === "in_app" ? "inApp" : channel] !== false)
  );
}
export type NotificationResource = {
  kind: "application" | "student" | "lead";
  id: number;
};
export function notificationResource(
  url?: string | null,
  data?: Record<string, unknown> | null,
): NotificationResource | null {
  for (const kind of ["application", "student", "lead"] as const) {
    const n =
      data?.[kind + "Id"] ??
      (data?.resourceType === kind ? data.resourceId : undefined);
    if (typeof n === "number" && Number.isSafeInteger(n) && n > 0)
      return { kind, id: n };
  }
  const match =
    /^\/(?:staff|admin|agent|student)\/(applications|students|leads)\/([1-9][0-9]*)(?:[/?#]|$)/.exec(
      url ?? "",
    );
  if (!match) return null;
  const id = Number(match[2]);
  return Number.isSafeInteger(id)
    ? {
        kind: (
          {
            applications: "application",
            students: "student",
            leads: "lead",
          } as const
        )[match[1] as "applications"],
        id,
      }
    : null;
}
/** Only same-application relative routes; historical staff links get a real portal destination. */
export function notificationActionUrl(
  url: string | null | undefined,
  role: string,
  type = "",
  data?: Record<string, unknown> | null,
): string | null {
  if (
    !url ||
    !url.startsWith("/") ||
    url.startsWith("//") ||
    /[\\\r\n\u0000]/.test(url)
  )
    return null;
  const resource = notificationResource(url, data);
  if (role === "student") {
    if (type.startsWith("visa.")) return "/student/visa-preparation";
    if (resource?.kind === "application")
      return `/student/applications?applicationId=${resource.id}`;
    if (resource?.kind === "student")
      return type.startsWith("document.") ||
        type === "student.document_uploaded"
        ? "/student/documents"
        : "/student/profile";
    if (resource?.kind === "lead") return null;
    return url.startsWith("/student/") ? url : null;
  }
  if (["agent", "sub_agent", "agent_staff"].includes(role)) {
    if (type.startsWith("visa.")) return "/agent/visa-preparation";
    if (url.startsWith("/admin/")) return null;
    return url.replace(/^\/staff\//, "/agent/");
  }
  return url;
}

export function validNotificationRuleFields(
  value: Record<string, unknown>,
  event: string,
): boolean {
  const roles = [
    "super_admin",
    "admin",
    "manager",
    "staff",
    "consultant",
    "editor",
    "accountant",
    "agent",
    "sub_agent",
    "agent_staff",
    "student",
  ];
  const list = (v: unknown, allowed: string[]) =>
    Array.isArray(v) &&
    v.length <= allowed.length &&
    new Set(v).size === v.length &&
    v.every((item) => typeof item === "string" && allowed.includes(item));
  const inAppOnly =
    ["document.requested", "document.received"].includes(event) ||
    event.startsWith("visa.");
  return (
    (value.channels === undefined ||
      list(
        value.channels,
        inAppOnly ? ["in_app"] : ["in_app", "email", "whatsapp"],
      )) &&
    (value.recipientRoles === undefined || list(value.recipientRoles, roles)) &&
    (value.recipientType === undefined ||
      ["role", "all", "assigned", "owner", "specific"].includes(
        String(value.recipientType),
      )) &&
    (value.isActive === undefined || typeof value.isActive === "boolean")
  );
}
