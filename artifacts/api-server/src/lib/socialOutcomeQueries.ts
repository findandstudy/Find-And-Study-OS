// One row per source before aggregation. Do not multiply cost by lead or application fanout.
// New keys are bound at provider confirmation. Unscoped legacy brief traffic is kept explicit.
export const socialDimensionSQL = `
 WITH daily AS (
   SELECT campaign_id, sum(amount_minor) AS amount, count(*) AS days
   FROM social_spend_statements
   WHERE tenant_id=$1 AND organization_id=$2 AND decision='APPROVE'
     AND day>=($3::timestamptz AT TIME ZONE 'UTC')::date AND day<($4::timestamptz AT TIME ZONE 'UTC')::date
   GROUP BY campaign_id
 ), sources AS (
   SELECT id AS brief_id,tracking_key,NULL::uuid account_id,NULL::text channel,NULL::uuid campaign_id,
    NULL::text campaign,NULL::text currency_code,NULL::numeric amount,0::bigint days,NULL::uuid publication_id
   FROM social_content_briefs WHERE tenant_id=$1 AND organization_id=$2
   UNION ALL
   SELECT brief_id,tracking_key,account_id,channel,NULL,NULL,NULL,NULL,0,id
   FROM social_publication_intents WHERE tenant_id=$1 AND organization_id=$2 AND tracking_key IS NOT NULL AND status='PUBLISHED'
   UNION ALL
   SELECT c.brief_id,c.tracking_key,c.account_id,c.provider,c.id,c.name,c.currency_code,d.amount,coalesce(d.days,0),NULL
   FROM social_ad_campaigns c LEFT JOIN daily d ON d.campaign_id=c.id
   WHERE c.tenant_id=$1 AND c.organization_id=$2 AND c.provider_campaign_ref_hash IS NOT NULL
 ), cohort AS (
   SELECT l.tracking_key,count(DISTINCT l.lead_id) leads,count(DISTINCT l.converted_student_id) students,
    count(DISTINCT a.application_id) applications
   FROM social_attributed_leads l LEFT JOIN social_attributed_applications a
   ON a.tenant_id=l.tenant_id AND a.organization_id=l.organization_id AND a.lead_id=l.lead_id AND a.application_deleted_at IS NULL
   WHERE l.tenant_id=$1 AND l.organization_id=$2 AND l.first_touch_at >= $3 AND l.first_touch_at < $4 AND l.lead_deleted_at IS NULL
   GROUP BY l.tracking_key
 ), labels AS (
   SELECT CASE $5 WHEN 'destination' THEN b.destination_id::text WHEN 'university' THEN b.university_id::text
     WHEN 'program' THEN b.program_id::text WHEN 'platform' THEN s.channel WHEN 'account' THEN s.account_id::text
     WHEN 'publication' THEN s.publication_id::text WHEN 'campaign' THEN coalesce(s.campaign_id::text,b.campaign_key) ELSE b.id::text END AS id,
    CASE $5 WHEN 'destination' THEN d.name WHEN 'university' THEN u.name WHEN 'program' THEN p.name
     WHEN 'platform' THEN s.channel WHEN 'account' THEN ac.display_name
     WHEN 'publication' THEN CASE WHEN s.publication_id IS NOT NULL THEN concat(b.title,' · ',ac.display_name) END
     WHEN 'campaign' THEN coalesce(s.campaign,b.campaign_key) ELSE b.title END AS label,
    s.currency_code,s.amount,s.days,coalesce(c.leads,0) leads,coalesce(c.students,0) students,coalesce(c.applications,0) applications
   FROM sources s JOIN social_content_briefs b ON b.id=s.brief_id AND b.tenant_id=$1 AND b.organization_id=$2
   LEFT JOIN cohort c ON c.tracking_key=s.tracking_key
   LEFT JOIN social_accounts ac ON ac.id=s.account_id AND ac.tenant_id=b.tenant_id AND ac.organization_id=b.organization_id
   LEFT JOIN countries d ON d.id=b.destination_id LEFT JOIN universities u ON u.id=b.university_id LEFT JOIN programs p ON p.id=b.program_id
   WHERE c.leads IS NOT NULL OR s.amount IS NOT NULL
 )
 SELECT id,label,currency_code,sum(leads)::int leads,sum(students)::int students,sum(applications)::int applications,
  sum(amount)::text spend_minor,sum(days)::int reported_campaign_days
 FROM labels GROUP BY id,label,currency_code ORDER BY sum(leads) DESC,id NULLS LAST,label,currency_code LIMIT $6 OFFSET $7`;

export const socialSnapshotTotals = `
 WITH latest AS (
   SELECT DISTINCT ON (s.publication_intent_id) s.publication_intent_id,s.metrics,s.observed_at
   FROM social_performance_snapshots s
   WHERE s.tenant_id=$1 AND s.organization_id=$2 AND s.observed_at<$4
   ORDER BY s.publication_intent_id,s.observed_at DESC,s.created_at DESC,s.id DESC
 ), numbers AS (
   SELECT (metrics->>'impressions')::numeric impressions,(metrics->>'reach')::numeric reach,
    (metrics->>'engagements')::numeric engagements,coalesce(metrics->>'linkClicks',metrics->>'clicks')::numeric clicks,
    (metrics->>'conversions')::numeric conversions,(metrics->>'leads')::numeric leads,metrics,l.observed_at
   FROM social_publication_intents i LEFT JOIN latest l ON l.publication_intent_id=i.id
   WHERE i.tenant_id=$1 AND i.organization_id=$2 AND i.status='PUBLISHED' AND i.published_at >= $3 AND i.published_at < $4
 )
 SELECT count(*)::int total,count(metrics)::int observed,
 min(observed_at) oldest_observation, max(observed_at) newest_observation,
 CASE WHEN count(impressions)=count(*) THEN sum(impressions)::text END impressions,
 CASE WHEN count(reach)=count(*) THEN sum(reach)::text END reach,
 CASE WHEN count(engagements)=count(*) THEN sum(engagements)::text END engagements,
 CASE WHEN count(clicks)=count(*) THEN sum(clicks)::text END clicks,
 CASE WHEN count(conversions)=count(*) THEN sum(conversions)::text END conversions,
 CASE WHEN count(leads)=count(*) THEN sum(leads)::text END leads
 FROM numbers`;
