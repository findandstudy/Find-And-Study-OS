import { createHash } from "node:crypto";
import { notificationPreferenceAllows } from "@workspace/api-zod";
export const PIPELINE_RECIPIENTS = [
  "auto",
  "contact",
  "agent",
  "assignee",
] as const;
export type PipelineRecipient = (typeof PIPELINE_RECIPIENTS)[number];
export type PipelineNoticePolicy = {
  enabled: true;
  policyVersion: 2;
  recipientType: PipelineRecipient;
  configuredById: number;
  templateId?: number;
  channelAccountId?: number;
  directStamp?: string;
  templateVersionId?: number;
  senderAccountId?: number;
  originTypes: string[];
};
export function canonicalNotice(value: unknown): string {
  const normalize = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(normalize)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => [k, normalize(x)]),
          )
        : v;
  return JSON.stringify(normalize(value));
}
export function noticeHash(value: unknown): string {
  return createHash("sha256").update(canonicalNotice(value)).digest("hex");
}
export function pipelineNoticePolicy(
  raw: unknown,
  channel: "email" | "whatsapp",
): PipelineNoticePolicy | null {
  if (raw == null || (raw as any)?.enabled === false) return null;
  if (typeof raw !== "object" || Array.isArray(raw))
    throw Error("PIPELINE_NOTICE_CONFIG_INVALID");
  const v = raw as Record<string, unknown>;
  const positive = (n: unknown) =>
    typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n < 1e9;
  if (
    v.enabled !== true ||
    (v.directStamp !== undefined && (channel!=="whatsapp" || typeof v.directStamp!=="string" || !/^[a-f0-9]{64}$/.test(v.directStamp))) ||
    v.policyVersion !== 2 ||
    !PIPELINE_RECIPIENTS.includes(v.recipientType as PipelineRecipient) ||
    !positive(v.configuredById) ||
    !positive(channel === "email" ? v.templateVersionId : v.templateId) ||
    !positive(channel === "email" ? v.senderAccountId : v.channelAccountId) ||
    !Array.isArray(v.originTypes) ||
    v.originTypes.length < 1 ||
    v.originTypes.length > 3 ||
    v.originTypes.some(
      (x) => !["direct", "agent", "sub_agent"].includes(String(x)),
    )
  )
    throw Error("PIPELINE_NOTICE_CONFIG_INVALID");
  return {
    enabled: true,
    policyVersion: 2,
    recipientType: v.recipientType as PipelineRecipient,
    configuredById: Number(v.configuredById),
    ...(channel === "email"
      ? {
          templateVersionId: Number(v.templateVersionId),
          senderAccountId: Number(v.senderAccountId),
        }
      : {
          templateId: Number(v.templateId),
          channelAccountId: Number(v.channelAccountId),
          ...(typeof v.directStamp==="string"?{directStamp:v.directStamp}:{}),
        }),
    originTypes: [...new Set(v.originTypes as string[])],
  };
}
// Only the configuration path issues this fingerprint. No provider credentials in the policy.
export function noticeLineStamp(row:any, accountId:number, templateId:number) {
  if(row?.provider!=="direct" || row.status!=="active" ||
     !row.name?.startsWith("[Meta "+accountId+"] ") || !row.config_encrypted || !row.external_account_id)
    return null;
  return noticeHash(["wa-notice-1",accountId,templateId,row.external_account_id,row.config_encrypted,
    row.external_template_name,row.language,row.content,row.variables]);
}
export function preferenceAllows(event: string, preferences: unknown): boolean {
  return notificationPreferenceAllows(event, preferences);
}
export function stageEvent(
  event: string,
): "application" | "student" | "lead" | null {
  return [
    "application.stage_changed",
    "application.offer_received",
    "application.visa_update",
  ].includes(event)
    ? "application"
    : event === "lead.stage_changed"
      ? "lead"
      : event === "student.status_changed"
        ? "student"
        : null;
}
