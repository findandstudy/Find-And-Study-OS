import { db, embedAttributionReceiptsTable, embedSubmissionsTable, embedWidgetsTable, leadsTable } from "@workspace/db";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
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
  const [verified] = await db.select({
    page: embedAttributionReceiptsTable.landingPage,
    form: embedWidgetsTable.name,
    widget: embedAttributionReceiptsTable.widgetSlug,
    source: embedAttributionReceiptsTable.utmSource,
    medium: embedAttributionReceiptsTable.utmMedium,
    campaign: embedAttributionReceiptsTable.utmCampaign,
  }).from(embedAttributionReceiptsTable)
    .leftJoin(embedWidgetsTable, eq(embedAttributionReceiptsTable.widgetSlug, embedWidgetsTable.slug))
    .where(eq(embedAttributionReceiptsTable.leadId, lead.id));
  const verifiedPage = safePage(verified?.page ?? null);
  if (verified && verifiedPage) {
    return {
      domain: verifiedPage.hostname,
      page: verifiedPage.page,
      form: maskPii(verified.form ?? verified.widget).slice(0, 160),
      source: maskPii(lead.source ?? "").slice(0, 160) || null,
      firstSeenAt: lead.createdAt,
      utm: { source: verified.source, medium: verified.medium, campaign: verified.campaign, term: null, content: null },
    };
  }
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

export async function readStaffInboxSourceBadges(leadIds: number[]) {
  if (!leadIds.length) return new Map();
  const [leads, forms] = await Promise.all([
    db.select({
      id: leadsTable.id, page: leadsTable.sourcePageUrl, agentId: leadsTable.agentId, branchId: leadsTable.branchId,
      verifiedOrigin: embedAttributionReceiptsTable.siteOrigin,
      verifiedForm: embedWidgetsTable.name,
      verifiedWidget: embedAttributionReceiptsTable.widgetSlug,
    }).from(leadsTable)
      .leftJoin(embedAttributionReceiptsTable, eq(embedAttributionReceiptsTable.leadId, leadsTable.id))
      .leftJoin(embedWidgetsTable, eq(embedWidgetsTable.slug, embedAttributionReceiptsTable.widgetSlug))
      .where(and(inArray(leadsTable.id, leadIds), isNull(leadsTable.deletedAt))),
    db.selectDistinctOn([embedSubmissionsTable.leadId], {
      id: embedSubmissionsTable.leadId, page: embedSubmissionsTable.sourcePageUrl,
      site: embedSubmissionsTable.sourceWebsite, form: embedWidgetsTable.name,
    }).from(embedSubmissionsTable).innerJoin(embedWidgetsTable, eq(embedWidgetsTable.id, embedSubmissionsTable.widgetId))
      .where(inArray(embedSubmissionsTable.leadId, leadIds))
      .orderBy(embedSubmissionsTable.leadId, asc(embedSubmissionsTable.createdAt), asc(embedSubmissionsTable.id)),
  ]);
  const firstForms = new Map(forms.map(row => [row.id, row]));
  return new Map(leads.flatMap(lead => {
    const form = firstForms.get(lead.id);
    const declared = form?.site?.trim().toLowerCase();
    const domain = safePage(lead.verifiedOrigin)?.hostname ?? safePage(form?.page ?? null)?.hostname ?? safePage(lead.page)?.hostname
      ?? (declared && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(declared) ? declared : null);
    if (!domain) return [];
    const formName = lead.verifiedForm ?? lead.verifiedWidget ?? form?.form;
    return [[lead.id, {
      agentId: lead.agentId, branchId: lead.branchId,
      badge: { domain, form: formName ? maskPii(formName.trim()).slice(0, 100) : null,
        branded: domain === "findandstudy.com" || domain.endsWith(".findandstudy.com") },
    }] as const];
  }));
}
