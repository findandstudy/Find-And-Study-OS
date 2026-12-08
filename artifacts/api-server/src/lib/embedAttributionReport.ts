import { buildReportingMeta, type ReportingFilters } from "./reportingContract";
import type { ReportQueryClient } from "./reportingExport";
import { reportingScopeWarnings } from "./reportingWarnings";

type Scoped = ReportingFilters & { allowedBranchIds: number[] | null };
type Entry = {
  siteOrigin: string | null;
  landingPage: string | null;
  widgetSlug: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  leads: number;
  applications: number;
};

export async function readEmbedAttributionReport(client: ReportQueryClient, filters: Scoped, startedAt: number) {
  const { rows } = await client.query<Entry & { groupCount: number }>(`
    WITH cohorts AS (
      SELECT r.site_origin, r.landing_page, r.widget_slug, r.utm_source, r.utm_medium, r.utm_campaign, true AS is_lead
      FROM leads l LEFT JOIN embed_attribution_receipts r ON r.lead_id = l.id
      WHERE l.deleted_at IS NULL AND l.source LIKE 'embed:%'
        AND l.created_at >= $1 AND l.created_at < $2
        AND ($3::text IS NULL OR l.season = $3)
        AND ($4::int[] IS NULL OR l.branch_id = ANY($4))
      UNION ALL
      SELECT r.site_origin, r.landing_page, r.widget_slug, r.utm_source, r.utm_medium, r.utm_campaign, false
      FROM applications a
      LEFT JOIN embed_attribution_receipts r ON r.application_id = a.id
      LEFT JOIN leads l ON l.id = a.lead_id
      WHERE a.deleted_at IS NULL AND (r.id IS NOT NULL OR l.source LIKE 'embed:%')
        AND a.created_at >= $1 AND a.created_at < $2
        AND ($3::text IS NULL OR a.season = $3)
        AND ($4::int[] IS NULL OR a.branch_id = ANY($4))
    )
    SELECT site_origin AS "siteOrigin", landing_page AS "landingPage", widget_slug AS "widgetSlug",
      utm_source AS "utmSource", utm_medium AS "utmMedium", utm_campaign AS "utmCampaign",
      count(*) FILTER (WHERE is_lead)::int AS leads,
      count(*) FILTER (WHERE NOT is_lead)::int AS applications,
      count(*) OVER ()::int AS "groupCount"
    FROM cohorts
    GROUP BY site_origin, landing_page, widget_slug, utm_source, utm_medium, utm_campaign
    ORDER BY applications DESC, leads DESC, site_origin, landing_page, widget_slug, utm_source, utm_medium, utm_campaign
    LIMIT 200
  `, [filters.fromInclusive, filters.toExclusive, filters.season, filters.allowedBranchIds]);

  const groupCount = rows[0]?.groupCount ?? 0;
  return {
    meta: buildReportingMeta(filters, startedAt, reportingScopeWarnings(filters.allowedBranchIds)),
    data: { sources: rows.map(({ groupCount: _count, ...source }) => source), groupCount },
  };
}
