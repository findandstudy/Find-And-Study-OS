import { crmCampaignUatEnabled } from "./crmCampaignUat";
import { isLiveIntegrationsEnabled } from "./liveMode";

export function staffInboxFeatures(env: NodeJS.ProcessEnv = process.env) {
  return {
    draft: env.INBOX_STAFF_DRAFT_ENABLED === "true",
    coverage: env.INBOX_STAFF_COVERAGE_ENABLED === "true",
    proofreading: env.INBOX_STAFF_PROOFREADING_ENABLED === "true",
    documents: env.INBOX_STAFF_DOCUMENT_DRAFT_ENABLED === "true",
    waiting: env.INBOX_STAFF_WAITING_ENABLED === "true",
    snooze: env.INBOX_STAFF_SNOOZE_ENABLED === "true",
    source: env.INBOX_STAFF_SOURCE_ENABLED === "true",
    identityReview: env.INBOX_STAFF_IDENTITY_REVIEW_ENABLED === "true",
    urgency: env.INBOX_STAFF_URGENCY_ENABLED === "true",
    digest: env.INBOX_STAFF_DIGEST_ENABLED === "true",
    sourceIcons: env.INBOX_STAFF_SOURCE_ICONS_ENABLED === "true",
  };
}

export const STAFF_INBOX_TEST_CONTACT = "staff-inbox-uat@example.invalid";
export const STAFF_INBOX_TEST_DIGEST_EMAIL = "staff-inbox-digest-uat@example.invalid";

export function staffInboxWorkflowUatEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.INBOX_STAFF_WORKFLOW_UAT_ENABLED === "true" && crmCampaignUatEnabled(env);
}

export function staffInboxAiMode(email: string | null) {
  if (process.env.INBOX_STAFF_ASSIST_SYNTHETIC_ENABLED === "true" && crmCampaignUatEnabled()
    && email === "staff-inbox-uat@example.invalid") return "synthetic";
  if (process.env.INBOX_STAFF_AI_PROVIDER_ENABLED === "true" && isLiveIntegrationsEnabled()) return "provider";
  return "off";
}
