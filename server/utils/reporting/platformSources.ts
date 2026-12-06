import { queryOneFresh } from '~~/server/utils/db'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'

export const platformSignalsSql = `
WITH link AS (
  SELECT b.client_id,b.tracking_site_id,b.created_at,b.outbound_owner
  FROM driveagent_bridge_links b JOIN tracking_sites s ON s.client_id=b.client_id AND s.id=b.tracking_site_id
  JOIN agency_clients a ON a.id=b.client_id AND a.is_active
  JOIN client_measurement_profiles m ON m.client_id=b.client_id AND m.tracking_site_id=s.id
  WHERE b.client_id=$1 AND s.is_active AND ('https://'||b.domain)=ANY(s.allowed_origins)
    AND m.desired_enabled AND m.desired_state_source<>'explicit_opt_out' AND m.environment<>'paused'
    AND (b.outbound_owner='xeroflow' OR m.collection_tier='backend_only')
), receipt AS (
  SELECT count(*) FILTER(WHERE r.kind='event' AND r.permitted)::int AS "permittedEvents",
    count(*) FILTER(WHERE r.kind='event' AND NOT r.permitted)::int AS "suppressedEvents",
    count(*) FILTER(WHERE r.kind='enquiry')::int AS "acceptedEnquiryReceipts",
    coalesce(sum(r.duplicates),0)::int AS "duplicateAttemptsOnOriginals",max(r.received_at)::text AS "latestReceiptAt"
  FROM driveagent_bridge_receipts r JOIN link USING(client_id)
  WHERE r.received_at>=($2::date::timestamp AT TIME ZONE $4) AND r.received_at<(($3::date+1)::timestamp AT TIME ZONE $4)
)
SELECT (link.created_at AT TIME ZONE $4)::date::text AS "linkedOn", link.outbound_owner AS "outboundOwner",receipt.*,
 (SELECT count(DISTINCT l.id)::int FROM leads l WHERE l.client_id=$1 AND l.source='driveagent'
   AND l.deleted_at IS NULL AND ${PORTAL_VISIBLE_LEADS_EXISTS}
   AND l.submitted_at>=($2::date::timestamp AT TIME ZONE $4) AND l.submitted_at<(($3::date+1)::timestamp AT TIME ZONE $4)) AS "visibleCrmEnquiries"
FROM link CROSS JOIN receipt
`

export const microsoftReportingSql = `
WITH observed AS (
 SELECT ds.spend_date,ds.spend,ds.clicks,ds.impressions,ms.synced_at,
   CASE WHEN sc.metadata->>'currencyVerified'='true' AND sc.metadata->>'currency' ~ '^[A-Z]{3}$'
   THEN sc.metadata->>'currency' END AS currency
 FROM media_spend ms JOIN daily_spend ds ON ds.media_spend_id=ms.id
 JOIN social_connections sc ON sc.id=ms.connection_id AND sc.platform='microsoft_ads' AND sc.status='active'
 WHERE ms.platform='microsoft_ads' AND ds.spend_date BETWEEN $2::date AND $3::date AND ${buildClientCondition(1)}
)
SELECT count(DISTINCT spend_date)::int AS "observedDays",max(synced_at)::text AS "latestSyncedAt",
  min(spend_date)::text AS "firstObservedOn", max(spend_date)::text AS "lastObservedOn",
  CASE WHEN count(currency)=count(*) AND count(DISTINCT currency)=1 THEN min(currency) END AS currency,
  CASE WHEN count(currency)=count(*) AND count(DISTINCT currency)=1 AND count(spend)=count(*) THEN sum(spend)::float END AS spend,
  CASE WHEN count(*)=count(clicks) THEN sum(clicks)::float END AS clicks,
  CASE WHEN count(*)=count(impressions) THEN sum(impressions)::float END AS impressions
FROM observed
`

export async function readPlatformSource(section: 'platformSignals' | 'microsoft', clientId: string, startDate: string, endDate: string, timezone: string) {
  const scope = { clientId, startDate, endDate, timezone, asOf: new Date().toISOString() }
  if (section === 'microsoft') {
    const paid = await queryOneFresh<{ observedDays: number }>(microsoftReportingSql, [clientId, startDate, endDate])
    return { ...scope, paid: { status: paid?.observedDays ? 'observed' : 'unavailable', ...paid },
      clarity: { status: 'unavailable', reason: 'no_verified_project_snapshot' },
      uet: { status: 'unavailable', reason: 'no_verified_tag_read' },
      bingWebmaster: { status: 'unavailable', reason: 'no_verified_site_snapshot' } }
  }
  const row = await queryOneFresh<{ linkedOn: string }>(platformSignalsSql, [clientId, startDate, endDate, timezone])
  const today = new Intl.DateTimeFormat('en-CA', {timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
  if (!row || row.linkedOn > endDate || startDate > today) return { ...scope, coverage: 'unavailable', data: null }
  return { ...scope, coverage: row.linkedOn > startDate || endDate >= today ? 'partial' : 'available', data: row,
    receiptTimeBasis: 'received_at', enquiryTimeBasis: 'submitted_at', duplicateTimeBasis: 'lifetime_retries_on_originals_received_in_period' }
}
