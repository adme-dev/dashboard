import { queryRowsFresh } from '~~/server/utils/db'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'

interface Range { startDate: string, endDate: string }
const dayMs = 86_400_000
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10)
const unavailable = { status: 'unavailable' } as const

function completedWeeks(endDate: string, timezone: string, now: Date) {
  const local = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).map(part => [part.type, part.value]))
  const through = Math.min(Date.parse(endDate), Date.parse(`${local.year}-${local.month}-${local.day}`) - dayMs)
  const sunday = through - new Date(through).getUTCDay() * dayMs
  return {
    current: { startDate: isoDay(sunday - 6 * dayMs), endDate: isoDay(sunday) },
    previous: { startDate: isoDay(sunday - 13 * dayMs), endDate: isoDay(sunday - 7 * dayMs) }
  }
}

// Look up the first accepted outcome for enquiries with an event in the two weeks.
// The earlier-event check runs across history, regardless of the enquiry's current status.
const evidenceSql = `
WITH authorised AS (
  SELECT id FROM agency_clients WHERE id = $1 AND is_active
    AND NOT EXISTS (SELECT 1 FROM paid_campaign_report_grants g WHERE g.client_id = $1)
), periods AS (
  SELECT 'current' AS period, $2::date AS first_day, $2::date + 6 AS last_day
  UNION ALL SELECT 'previous', $2::date - 7, $2::date - 1
), coverage AS (
  SELECT max(greatest(m.updated_at, p.updated_at)) AS since
  FROM authorised a JOIN client_measurement_profiles p ON p.client_id = a.id
  JOIN measurement_lifecycle_mappings m ON m.client_id = p.client_id AND m.profile_id = p.id
  WHERE p.outcome_authority = 'zero_native' AND m.is_active AND m.canonical_event_name = 'lead_qualified'
), qualified AS (
  SELECT e.lead_id, min(e.occurred_at) AS first_at
  FROM authorised a JOIN lead_status_events e ON e.client_id = a.id
  WHERE e.authority_decision = 'accepted' AND e.canonical_event_name = 'lead_qualified'
    AND e.lead_id IS NOT NULL
    AND e.occurred_at >= (($2::date - 7)::timestamp AT TIME ZONE $3)
    AND e.occurred_at < (($2::date + 7)::timestamp AT TIME ZONE $3)
    AND NOT EXISTS (
      SELECT 1 FROM lead_status_events earlier
      WHERE earlier.client_id = e.client_id AND earlier.lead_id = e.lead_id
        AND earlier.authority_decision = 'accepted' AND earlier.canonical_event_name = 'lead_qualified'
        AND earlier.occurred_at < (($2::date - 7)::timestamp AT TIME ZONE $3)
    )
  GROUP BY e.lead_id
), scoped_crm AS (
  SELECT p.period, l.id, CASE WHEN l.source = 'google' THEN l.campaign_id END AS campaign_id
  FROM qualified q JOIN leads l ON l.client_id = $1 AND l.id = q.lead_id AND l.deleted_at IS NULL
  JOIN periods p ON (q.first_at AT TIME ZONE $3)::date BETWEEN p.first_day AND p.last_day
  WHERE ${PORTAL_VISIBLE_LEADS_EXISTS}
), campaign_rows AS (
  SELECT w.period AS week, ms.id, ms.period, ms.campaign_id, ms.synced_at, sc.id AS connection_id, sc.account_id,
    upper(trim(coalesce(sc.metadata->>'currencyCode', sc.metadata->>'currency', sc.metadata->>'currency_code'))) AS currency,
    coalesce(nullif(sc.metadata->>'timeZone', ''), nullif(sc.metadata->>'timezone', ''),
      nullif(sc.metadata->>'time_zone', ''), calls.timezone) AS timezone
  FROM authorised a JOIN media_spend ms ON ${buildClientCondition(1)}
  JOIN social_connections sc ON sc.id = ms.connection_id AND sc.platform = 'google'
    AND sc.status = 'active' AND sc.attribution_hold IS NOT TRUE AND sc.account_id ~ '^[0-9]+$'
  JOIN periods w ON ms.period BETWEEN to_char(w.first_day, 'YYYY-MM') AND to_char(w.last_day, 'YYYY-MM')
  LEFT JOIN LATERAL (
    SELECT min(c.customer_timezone) AS timezone FROM google_ads_calls c
    WHERE c.client_id = a.id AND c.connection_id = sc.id AND c.customer_id = sc.account_id
    HAVING count(DISTINCT c.customer_timezone) = 1
  ) calls ON true
  WHERE ms.platform = 'google_ads' AND ms.campaign_id ~ '^[0-9]+$'
), unique_campaigns AS (
  SELECT week, campaign_id, min(account_id) AS account_id,
    CASE WHEN count(DISTINCT currency) = 1 AND bool_and(coalesce(currency ~ '^[A-Z]{3}$', false))
      THEN min(currency) END AS currency,
    bool_and(coalesce(timezone = $3, false)) AS aligned
  FROM campaign_rows
  GROUP BY week, campaign_id
  HAVING count(DISTINCT connection_id) = 1
), matched AS (
  SELECT l.period, l.id, c.campaign_id
  FROM scoped_crm l JOIN unique_campaigns c ON c.week = l.period AND c.campaign_id = l.campaign_id
), campaign_scope AS (
  SELECT c.* FROM unique_campaigns c
  WHERE EXISTS (SELECT 1 FROM matched m WHERE m.period = c.week AND m.campaign_id = c.campaign_id)
    OR NOT EXISTS (SELECT 1 FROM matched m WHERE m.period = c.week)
), campaign_days AS (
  SELECT s.week, s.campaign_id, ds.spend_date, sum(ds.spend) AS spend,
    sum(ds.conversions) AS conversions, count(*) AS rows_on_day,
    bool_and(coalesce(r.synced_at >= ((ds.spend_date + 1)::timestamp AT TIME ZONE $3), false)) AS closed_day
  FROM campaign_scope s JOIN campaign_rows r ON r.week = s.week AND r.campaign_id = s.campaign_id
  JOIN periods p ON p.period = s.week
  JOIN daily_spend ds ON ds.media_spend_id = r.id AND to_char(ds.spend_date, 'YYYY-MM') = r.period
    AND ds.spend_date BETWEEN p.first_day AND p.last_day
  WHERE s.aligned
  GROUP BY s.week, s.campaign_id, ds.spend_date
), spend_by_campaign AS (
  SELECT s.week, s.account_id, s.campaign_id, s.currency,
    count(d.spend_date) AS observed_days,
    count(d.spend_date) = 7 AND bool_and(d.rows_on_day = 1 AND d.closed_day AND d.spend >= 0) AS complete,
    CASE WHEN bool_and(d.rows_on_day = 1 AND d.spend >= 0) THEN sum(d.spend) END AS spend,
    CASE WHEN bool_and(d.rows_on_day = 1 AND d.conversions >= 0 AND d.conversions IS NOT NULL)
      THEN sum(d.conversions) END AS conversions
  FROM campaign_scope s LEFT JOIN campaign_days d USING (week, campaign_id)
  GROUP BY s.week, s.account_id, s.campaign_id, s.currency
), google AS (
  SELECT week, string_agg(account_id || '/' || campaign_id, ',' ORDER BY account_id, campaign_id) AS scope,
    CASE WHEN count(currency) = count(*) AND count(DISTINCT currency) = 1 THEN min(currency) END AS currency,
    bool_and(complete) AS complete, sum(observed_days)::int AS observed_days,
    CASE WHEN bool_and(observed_days = 0 OR spend IS NOT NULL) THEN sum(spend)::float8 END AS spend,
    CASE WHEN bool_and(observed_days = 0 OR conversions IS NOT NULL) THEN sum(conversions)::float8 END AS conversions
  FROM spend_by_campaign GROUP BY week
)
SELECT p.period, (SELECT count(*)::int FROM scoped_crm l WHERE l.period = p.period) AS count,
  coalesce(c.since <= (p.first_day::timestamp AT TIME ZONE $3), false) AS crm_complete,
  (SELECT count(*)::int FROM matched m WHERE m.period = p.period) AS matched,
  g.scope, g.currency, g.complete, g.observed_days, g.spend, g.conversions
FROM authorised a CROSS JOIN periods p CROSS JOIN coverage c LEFT JOIN google g ON g.week = p.period
`

interface EvidenceRow {
  period: 'current' | 'previous'
  count: number
  crm_complete: boolean
  matched: number
  scope: string | null
  currency: string | null
  complete: boolean | null
  observed_days: number | null
  spend: number | null
  conversions: number | null
}

async function projectPeriod(range: Range, row?: EvidenceRow) {
  const crm = row?.crm_complete
    ? { status: 'complete' as const, count: row.count }
    : row?.count ? { status: 'partial' as const, count: row.count } : unavailable
  if (!row?.scope) return { ...range, crm, googleAds: null, attribution: unavailable }

  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(row.scope))
  const campaignScopeId = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  const googleAds = row.observed_days && row.currency
    ? {
        status: row.complete ? 'complete' as const : 'partial' as const,
        spend: row.spend,
        conversions: row.conversions,
        currency: row.currency,
        campaignScopeId
      }
    : null
  const attribution = row.crm_complete && row.currency
    ? {
        status: 'available' as const,
        matched: row.matched,
        denominator: row.count,
        campaignScopeId,
        currency: row.currency
      }
    : unavailable
  return { ...range, crm, googleAds, attribution }
}

export async function getWeeklyQualifiedEnquiries(
  clientId: string,
  range: Range,
  timezone: string,
  crmAllowed: boolean,
  now = new Date()
) {
  const ranges = completedWeeks(range.endDate, timezone, now)
  const scope = { clientId, ...range, timezone, crmBasis: 'accepted_lead_qualified_first_per_enquiry' as const }
  if (!crmAllowed) {
    const inaccessible = { status: 'inaccessible' } as const
    const restricted = { crm: inaccessible, googleAds: null, attribution: inaccessible }
    return { ...scope, current: { ...ranges.current, ...restricted }, previous: { ...ranges.previous, ...restricted } }
  }
  const rows = await queryRowsFresh<EvidenceRow>(evidenceSql, [clientId, ranges.current.startDate, timezone])
  if (!rows.length) return null
  const [current, previous] = await Promise.all([
    projectPeriod(ranges.current, rows.find(row => row.period === 'current')),
    projectPeriod(ranges.previous, rows.find(row => row.period === 'previous'))
  ])
  return { ...scope, current, previous }
}
