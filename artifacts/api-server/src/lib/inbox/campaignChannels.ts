import { backgroundJobsEnabled } from "../backgroundJobs";
import { emailDeliveryAllowed } from "../emailDeliveryPolicy";
import { isLiveIntegrationsEnabled } from "./liveMode";

const campaignChannels = [
  { id: "whatsapp", label: "WhatsApp", form: "whatsapp-template", canDeliver: isLiveIntegrationsEnabled },
  { id: "email", label: "Email", form: "email-template", canDeliver: emailDeliveryAllowed },
] as const;

/** Only channels with a registered manual campaign flow are offered. */
export function listCampaignChannels() {
  const workerEnabled = backgroundJobsEnabled();
  return campaignChannels.map(({ id, label, form, canDeliver }) => ({
    id, label, form, deliveryEnabled: workerEnabled && canDeliver(),
  }));
}
