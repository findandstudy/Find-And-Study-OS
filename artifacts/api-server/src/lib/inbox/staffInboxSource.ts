import { db, embedSubmissionsTable, embedWidgetsTable, leadsTable } from "@workspace/db";
import { asc, eq } from "drizzle-orm";
import { maskPii } from "./qualityScoring";

function safePage(value: string | null) {
  if (!value || value.length > 1500) return null;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || !url.hostname.includes(".")) {
      return null;
    }
    // Never project query parameters or invitation fragments to the Inbox.
    return { hostname: url.hostname, page: maskPii(url.origin + url.pathname).slice(0, 300) };
  } catch {
    return null;
  }
}

type LeadSourceFields = Pick<typeof leadsTable.$inferSelect,
  "id" | "source" | "sourcePageUrl" | "createdAt" | "utmSource" | "utmMedium" | "utmCampaign" | "utmTerm" | "utmContent">;

export async function readStaffInboxLeadSource(lead: LeadSourceFields) {
  const [submission] = await db.select({
    sourcePageUrl: embedSubmissionsTable.sourcePageUrl,
    sourceWebsite: embedSubmissionsTable.sourceWebsite,
    form: embedWidgetsTable.name,
    createdAt: embedSubmissionsTable.createdAt,
    utmSource: embedSubmissionsTable.utmSource,
    utmMedium: embedSubmissionsTable.utmMedium,
    utmCampaign: embedSubmissionsTable.utmCampaign,
    utmTerm: embedSubmissionsTable.utmTerm,
    utmContent: embedSubmissionsTable.utmContent,
  }).from(embedSubmissionsTable)
    .innerJoin(embedWidgetsTable, eq(embedWidgetsTable.id, embedSubmissionsTable.widgetId))
    .where(eq(embedSubmissionsTable.leadId, lead.id))
    .orderBy(asc(embedSubmissionsTable.createdAt), asc(embedSubmissionsTable.id)).limit(1);
  const page = safePage(submission?.sourcePageUrl ?? null) ?? safePage(lead.sourcePageUrl);
  const website = submission?.sourceWebsite?.trim();
  const domain = page?.hostname ?? (website && /^[\w.-]+\.[a-z]{2,}$/i.test(website) ? website.toLowerCase() : null);
  const fields = submission ?? lead;
  const redact = (value: string | null | undefined) => value ? maskPii(value.trim()).slice(0, 160) : null;
  const attribution = {
    domain,
    page: page?.page ?? null,
    form: redact(submission?.form),
    source: redact(lead.source),
    firstSeenAt: submission?.createdAt ?? lead.createdAt,
    utm: {
      source: redact(fields.utmSource), medium: redact(fields.utmMedium), campaign: redact(fields.utmCampaign),
      term: redact(fields.utmTerm), content: redact(fields.utmContent),
    },
  };
  return attribution.domain || attribution.form || attribution.source || Object.values(attribution.utm).some(Boolean)
    ? attribution : null;
}

export function staffInboxNameDifference(profileName: string, contactName: string | null) {
  const normalized = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/ı/g, "i").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/g).sort().join(" ");
  const name = contactName?.trim();
  const canonical = profileName.trim();
  if (!name || !canonical || !/\p{L}/u.test(name) || !/\p{L}/u.test(canonical)
    || normalized(name) === normalized(canonical)) return null;
  return { profileName: canonical.slice(0, 120), inboxName: name.slice(0, 120) };
}
