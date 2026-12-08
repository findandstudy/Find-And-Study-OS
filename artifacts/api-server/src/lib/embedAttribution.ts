import { db, embedAttributionReceiptsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

type AttributionConnection = Pick<typeof db, "insert" | "select">;

export type EmbedAttribution = Pick<typeof embedAttributionReceiptsTable.$inferInsert,
  "widgetSlug" | "siteOrigin" | "landingPage" | "referrerOrigin" | "utmSource" | "utmMedium" | "utmCampaign" | "formLanguage"
>;

function campaignLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > 100 || !/^[\p{L}\p{M}\p{N} ._+-]+$/u.test(text) || /\d{7,}/.test(text)) return null;
  return text;
}

function referrerOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1024) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Only call with the origin already verified by the embed measurement gate. */
export function createEmbedAttribution(
  widgetSlug: string,
  siteOrigin: string,
  sourcePageUrl: string,
  fields: { referrer?: unknown; utmSource?: unknown; utmMedium?: unknown; utmCampaign?: unknown; formLanguage?: unknown },
): EmbedAttribution {
  const path = new URL(sourcePageUrl).pathname;
  // Keep canonical landing paths and avoid saving identifiers embedded in paths.
  const landingPage = /^[a-zA-Z0-9/_-]*$/.test(path) && !/\d{6,}|[a-f\d]{16,}/i.test(path)
    ? siteOrigin + path
    : siteOrigin;
  const from = referrerOrigin(fields.referrer);
  return {
    widgetSlug,
    siteOrigin,
    landingPage,
    referrerOrigin: from !== siteOrigin ? from : null,
    utmSource: campaignLabel(fields.utmSource),
    utmMedium: campaignLabel(fields.utmMedium),
    utmCampaign: campaignLabel(fields.utmCampaign),
    formLanguage: typeof fields.formLanguage === "string" && /^[a-z]{2}$/.test(fields.formLanguage) ? fields.formLanguage : null,
  };
}

export async function recordEmbedAttribution(
  conn: AttributionConnection,
  record: { leadId: number } | { applicationId: number },
  attribution: EmbedAttribution,
): Promise<void> {
  await conn.insert(embedAttributionReceiptsTable).values({ ...attribution, ...record }).onConflictDoNothing();
}

export async function inheritLeadEmbedAttribution(conn: AttributionConnection, leadId: number, applicationId: number): Promise<void> {
  const [first] = await conn.select().from(embedAttributionReceiptsTable)
    .where(eq(embedAttributionReceiptsTable.leadId, leadId));
  if (!first) return;
  const { widgetSlug, siteOrigin, landingPage, referrerOrigin, utmSource, utmMedium, utmCampaign, formLanguage } = first;
  await recordEmbedAttribution(conn, { applicationId }, {
    widgetSlug, siteOrigin, landingPage, referrerOrigin, utmSource, utmMedium, utmCampaign, formLanguage,
  });
}
