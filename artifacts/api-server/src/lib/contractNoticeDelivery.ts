import { db, usersTable, notificationRulesTable } from "@workspace/db";
import { notificationPreferenceAllows } from "@workspace/api-zod";
import { and, eq, isNull } from "drizzle-orm";
import { preferenceAllows } from "./notifications/pipelineNoticePolicy";
import { scopedNotificationRecipients } from "./notifications/notificationScope";

type Context = { event: string; data?: Record<string, unknown> };
const noticeEvent = /^(?:agent\.contract_expiring|(?:company|university)_contract\.expir(?:ed|ing))$/;

// Bind retries to the same recipient and expiry. The same threshold for a new
// expiry date is a separate event. No email address or document enters the key.
export function expiryNoticeKey(ctx: Context, userId: number): string | undefined {
  if (!noticeEvent.test(ctx.event)) return;
  const d = ctx.data ?? {};
  const agent = ctx.event === "agent.contract_expiring";
  const date = agent ? d.contractEndDate : d.expiryDate;
  if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) throw new Error("Missing expiry date");
  return ["expiry", ctx.event, agent ? d.agentId : d.contractId, userId, d.universityId ?? 0,
    Date.parse(date), d.threshold ?? 0].join(":");
}

export async function expiryRecipientCurrent(
  ctx: Context, id: number, channel: "email" | "whatsapp", address: string,
) {
  if (!noticeEvent.test(ctx.event)) return false;
  const [rule] = await db.select({ channels: notificationRulesTable.channels }).from(notificationRulesTable)
    .where(and(eq(notificationRulesTable.event, ctx.event), eq(notificationRulesTable.isActive, true)));
  if (!Array.isArray(rule?.channels) || !rule.channels.includes(channel)) return false;
  const [user] = await scopedNotificationRecipients(ctx, [id]);
  if (!user || !preferenceAllows(ctx.event, user.notificationPreferences) ||
      !notificationPreferenceAllows(ctx.event, user.notificationPreferences, channel)) return false;
  const [current] = await db.select({id: usersTable.id}).from(usersTable).where(and(
    eq(usersTable.id, id), eq(usersTable.role, user.role), isNull(usersTable.deletedAt), eq(usersTable.isActive, true),
    channel === "email" ? and(eq(usersTable.email, address), eq(usersTable.emailVerified, true))
      : eq(usersTable.phoneE164, address),
  ));
  return !!current;
}

export async function expiryMailCurrent(key: string, address: string) {
  const parts = key.split(":");
  if (parts[0] !== "expiry" || parts.length !== 7 || parts.slice(2).some(part => !/^(0|[1-9]\d{0,14})$/.test(part))) return false;
  const event = parts[1];
  const [id, userId, link, at, threshold] = parts.slice(2).map(Number);
  if (!id || !userId || Math.max(id, userId, link) > 2147483647) return false;
  if (event === "application") {
    const { pendingAgencyMail } = await import("./contractChecker");
    return pendingAgencyMail(id, userId, link, at, threshold, address);
  }
  const days = Math.ceil((at - Date.now()) / 86_400_000);
  if (event.endsWith(".expired") ? (days > 0 || threshold !== 0) :
      (days <= 0 || (event === "agent.contract_expiring" ? days > threshold : days !== threshold))) return false;
  const iso = new Date(at).toISOString();
  const data = event === "agent.contract_expiring" ? {agentId: id, contractEndDate: iso, threshold}
    : {contractId: id, universityId: link, expiryDate: iso, expiryNoticeVersion: 1, threshold};
  return expiryRecipientCurrent({event, data}, userId, "email", address);
}
