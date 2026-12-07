import { db, channelAccountsTable } from "@workspace/db";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { backgroundJobsEnabled } from "../backgroundJobs";
import { emailDeliveryAllowed } from "../emailDeliveryPolicy";
import { crmCampaignUatEnabled } from "./crmCampaignUat";
import { isLiveIntegrationsEnabled } from "./liveMode";

const campaignChannels = [
  { id: "whatsapp", label: "WhatsApp", form: "whatsapp-template", canDeliver: isLiveIntegrationsEnabled },
  { id: "email", label: "Email", form: "email-template", canDeliver: emailDeliveryAllowed },
] as const;

const connectionChannels = [
  { id: "telegram", label: "Telegram", providers: ["direct", "zernio"] },
  { id: "wechat", label: "WeChat", providers: ["direct"] },
] as const;

/** These accounts can appear in the menu before they have a campaign delivery adapter. */
export async function listCampaignChannels() {
  const workerEnabled = backgroundJobsEnabled();
  const allowPreview = crmCampaignUatEnabled();
  const accounts = await db.selectDistinct({ channel: channelAccountsTable.channel })
    .from(channelAccountsTable)
    .where(and(
      eq(channelAccountsTable.isActive, true),
      eq(channelAccountsTable.status, "active"),
      sql`nullif(btrim(${channelAccountsTable.externalAccountId}), '') is not null`,
      or(...connectionChannels.map(({ id, providers }) => and(
        eq(channelAccountsTable.channel, id),
        inArray(channelAccountsTable.provider, allowPreview ? [...providers, "staging-preview"] : providers),
      ))),
    ));
  const connected = new Set(accounts.map(({ channel }) => channel));
  return [
    ...campaignChannels.map(({ id, label, form, canDeliver }) => ({
      id, label, form, deliveryEnabled: workerEnabled && canDeliver(),
    })),
    ...connectionChannels.filter(({ id }) => connected.has(id)).map(({ id, label }) => ({
      id, label, form: "setup" as const, deliveryEnabled: false,
    })),
  ];
}
