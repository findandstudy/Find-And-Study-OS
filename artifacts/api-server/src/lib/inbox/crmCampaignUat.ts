export const CRM_UAT_WHATSAPP_ACCOUNT = "fas-staging-crm-uat-whatsapp";
export const CRM_UAT_EMAIL_ACCOUNT = "fas-staging-crm-uat-email";
export const CRM_UAT_WHATSAPP_TEMPLATE = "fas_staging_crm_uat_whatsapp";
export const CRM_UAT_EMAIL_TEMPLATE = "fas_staging_crm_uat_email";
export const CRM_UAT_EMAIL_FROM = "crm-uat-sender@example.invalid";

export function crmCampaignUatEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CRM_CAMPAIGN_UAT_ENABLED === "true"
    && env.APP_BASE_URL === "https://staging.findandstudy.com"
    && /^staging-\d{8}T\d{6}Z-[a-f0-9]{12}$/.test(env.RELEASE_ID ?? "")
    && env.ALLOW_LIVE_INTEGRATIONS === "false"
    && env.EMAIL_DELIVERY_DISABLED === "true"
    && env.BACKGROUND_JOBS_ENABLED === "false";
}

export function isCrmCampaignUatRecipient(recipient: { email: string | null; phone: string | null }): boolean {
  return /^crm-uat-(lead|student|agent)@example\.invalid$/.test(recipient.email ?? "")
    && /^\+120255501\d{2}$/.test(recipient.phone ?? "");
}

export function isWorkCampaignUatRecipient(recipient: { email: string; phone: string }): boolean {
  return recipient.email === "crm-uat-work@example.invalid" && recipient.phone === "+12025550194";
}
