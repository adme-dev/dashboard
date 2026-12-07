/**
 * First-party shopper activity, campaign attribution and Customer 360 summary
 * for one dealer and one reporting period.
 *
 * Every figure is read from the dealer's own XeroFlow sources, scoped to the
 * authenticated client id and bounded by local-day edges in the dealer's
 * reporting timezone:
 *  - website tag events (`tracking_events`, bot/crawler and dead-click noise
 *    removed exactly as the portal Website tab does),
 *  - accepted enquiries (`leads`, the same portal-visible non-test filter as
 *    the report's first page),
 *  - Customer 360 identity tables (`crm_identity_profiles`,
 *    `crm_customer_signals`, `crm_consent_history`) only when the dealer holds
 *    the `persona.identity` entitlement.
 *
 * A period the tag could not have observed (before the first event, outside
 * the retention window, or in the future) is reported as unavailable with its
 * reason. Its counts are null and are never borrowed from another period or
 * shown as zero.
 */
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { queryOne } from '~~/server/utils/db'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'
import { isPersonaIdentityEnabled } from '~~/server/utils/persona/feature'
import { NOISE_SQL } from '~~/server/utils/tracking/analytics-sql'

export type FirstPartyCoverageStatus
  = | 'available'
    | 'partial'
    | 'before_tracking'
    | 'outside_retention'
    | 'not_installed'
    | 'future'

export interface FirstPartyCoverage {
  status: FirstPartyCoverageStatus
  /** Selected period, YYYY-MM-DD in the reporting timezone. */
  periodStart: string
  periodEnd: string
  /** Days the tag could have observed inside the period (null when unavailable). */
  coveredStart: string | null
  coveredEnd: string | null
  coveredDays: number
  periodDays: number
  /** First tag event ever received for this dealer, local date. */
  trackingStartedOn: string | null
  /** Earliest local date still held under the longest site retention. */
  retainedFrom: string | null
  activeSites: number
  /** The period reaches today, so its latest day is still being collected. */
  inProgress: boolean
  note: string | null
}

export interface FirstPartySourceRow {
  label: string
  kind: 'utm' | 'click_id' | 'referral' | 'direct'
  sessions: number
}

export interface ChannelBehaviour {
  channel: string
  visits: number
  vehicleViews: number
  engagedVisits: number
  phoneTaps: number
  formSubmits: number
}

export interface FirstPartyCampaignRow {
  resolvedName?: string | null
  campaign: string
  source: string | null
  medium: string | null
  sessions: number
  pageViews: number
}

export interface FirstPartyActivityReport {
  generatedAt: string
  timezone: string
  coverage: FirstPartyCoverage
  shopper: null | {
    visitors: number
    sessions: number
    pageViews: number
    vehicleViews: number
    returnToVehicle: number
    vehicleComparisons: number
    phoneClicks: number
    engagedSessions: number
    avgEngagedSeconds: number | null
    sessionsScrolled75: number
    botPageViewsExcluded: number
  }
  campaignTagging: null | {
    pageViews: number
    withUtm: number
    withClickId: number
    withBoth: number
    withEither: number
    sessions: number
    campaignTaggedSessions: number
    behaviour?: ChannelBehaviour[]
    topSources: FirstPartySourceRow[]
    otherSourceSessions: number
    topCampaigns: FirstPartyCampaignRow[]
  }
  enquiries: {
    /** Browser-side, from the tag. Null when the tag could not observe the period. */
    formSubmits: number | null
    contactFormSubmits: number | null
    browserReportedSuccesses: number | null
    /** Server-side, accepted enquiries. Null when no lead source has delivered yet. */
    leadIntake: 'connected' | 'not_connected' | 'before_intake'
    leadIntakeStartedOn: string | null
    receivedLeads: number | null
    campaignAttributedLeads: number | null
    browserLinkedLeads: number | null
    note: string | null
  }
  customer360: {
    status: 'enabled' | 'not_enabled'
    lifetimeProfiles: number | null
    periodActiveProfiles: number | null
    periodConsentEligibleProfiles: number | null
    periodLeadLinkedProfiles: number | null
    note: string | null
  }
}

const DAY_MS = 86_400_000

function dayNumber(iso: string): number {
  return Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY_MS)
}

function isoFromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10)
}

function inclusiveDays(start: string, end: string): number {
  return Math.max(0, dayNumber(end) - dayNumber(start) + 1)
}

const dateLabel = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
export function formatReportDate(iso: string): string {
  return dateLabel.format(new Date(`${iso}T00:00:00Z`))
}

/**
 * Decide what part of the selected period the website tag could have observed.
 * Pure so every unavailable branch is pinned by tests.
 */
export function resolveFirstPartyCoverage(input: {
  periodStart: string
  periodEnd: string
  today: string
  trackingStartedOn: string | null
  retentionDays: number | null
  activeSites: number
}): FirstPartyCoverage {
  const { periodStart, periodEnd, today, trackingStartedOn } = input
  const periodDays = inclusiveDays(periodStart, periodEnd)
  const retainedFrom = input.retentionDays && input.retentionDays > 0
    ? isoFromDay(dayNumber(today) - input.retentionDays + 1)
    : null
  const base = {
    periodStart,
    periodEnd,
    periodDays,
    trackingStartedOn,
    retainedFrom,
    activeSites: input.activeSites
  }
  const unavailable = (status: FirstPartyCoverageStatus, note: string): FirstPartyCoverage => ({
    ...base,
    status,
    coveredStart: null,
    coveredEnd: null,
    coveredDays: 0,
    inProgress: false,
    note
  })

  if (!trackingStartedOn) {
    return unavailable('not_installed', 'The XeroFlow website tag has not reported any visits for this dealership, so website activity is unavailable for this period.')
  }
  if (periodStart > today) {
    return unavailable('future', 'This period has not started yet.')
  }
  if (periodEnd < trackingStartedOn) {
    return unavailable('before_tracking', `Website tracking started on ${formatReportDate(trackingStartedOn)}, after this period ended, so website activity is unavailable here. Figures from later months are not carried back.`)
  }
  if (retainedFrom && periodEnd < retainedFrom) {
    return unavailable('outside_retention', `Website events are kept from ${formatReportDate(retainedFrom)} onward, so this period is no longer held.`)
  }

  let coveredStart = periodStart
  const notes: string[] = []
  if (coveredStart < trackingStartedOn) {
    coveredStart = trackingStartedOn
    notes.push(`Website tracking started on ${formatReportDate(trackingStartedOn)}; earlier days in this period are not counted.`)
  }
  if (retainedFrom && coveredStart < retainedFrom) {
    coveredStart = retainedFrom
    notes.push(`Website events are kept from ${formatReportDate(retainedFrom)} onward.`)
  }
  let coveredEnd = periodEnd
  // Today is not over yet, so a period that reaches today is still in progress.
  const inProgress = coveredEnd >= today
  if (inProgress) {
    coveredEnd = today
    notes.push(`Figures run to ${formatReportDate(today)} (today, still in progress), so the latest day is incomplete.`)
  }
  const coveredDays = inclusiveDays(coveredStart, coveredEnd)
  return {
    ...base,
    status: inProgress || coveredDays < periodDays ? 'partial' : 'available',
    coveredStart,
    coveredEnd,
    coveredDays,
    inProgress,
    note: notes.length ? notes.join(' ') : null
  }
}

const SEARCH_ENGINES: Array<[RegExp, string]> = [
  [/(^|\.)google\./, 'Google'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)yahoo\./, 'Yahoo'],
  [/(^|\.)ecosia\.org$/, 'Ecosia']
]

/** Readable first-touch source label. Inputs come from our own SQL; never PII. */
export function labelFirstTouch(row: {
  utm_source: string | null
  utm_medium: string | null
  click_kind: string | null
  referrer_host: string | null
}): Pick<FirstPartySourceRow, 'label' | 'kind'> {
  const source = row.utm_source?.trim()
  if (source) {
    const medium = row.utm_medium?.trim()
    return { label: medium ? `${source} / ${medium}` : source, kind: 'utm' }
  }
  if (row.click_kind) {
    const names: Record<string, string> = {
      google: 'Google Ads click (no UTM tags)',
      meta: 'Meta ad click (no UTM tags)',
      tiktok: 'TikTok ad click (no UTM tags)',
      microsoft: 'Microsoft Ads click (no UTM tags)',
      linkedin: 'LinkedIn ad click (no UTM tags)'
    }
    return { label: names[row.click_kind] ?? 'Ad click (no UTM tags)', kind: 'click_id' }
  }
  const host = row.referrer_host?.replace(/^www\./, '').toLowerCase()
  if (host) {
    const engine = SEARCH_ENGINES.find(([pattern]) => pattern.test(host))
    if (engine) return { label: `${engine[1]} organic search`, kind: 'referral' }
    return { label: `Referral: ${host}`, kind: 'referral' }
  }
  return { label: 'Direct or unknown', kind: 'direct' }
}

const CLICK_ID_SQL = `(e.gclid IS NOT NULL OR e.gbraid IS NOT NULL OR e.wbraid IS NOT NULL
  OR e.fbclid IS NOT NULL OR e.ttclid IS NOT NULL OR e.msclkid IS NOT NULL OR e.li_fat_id IS NOT NULL)`
const UTM_SQL = `(NULLIF(e.utm_source, '') IS NOT NULL OR NULLIF(e.utm_campaign, '') IS NOT NULL)`
/** Click-ID or UTM evidence on an accepted enquiry's stored attribution. */
const LEAD_CAMPAIGN_EVIDENCE_SQL = `(
  NULLIF(l.campaign_id, '') IS NOT NULL
  OR NULLIF(l.campaign_name, '') IS NOT NULL
  OR EXISTS (
    SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(l.attribution) = 'object' THEN l.attribution ELSE '{}'::jsonb END) kv
     WHERE kv.key IN ('gclid','gbraid','wbraid','fbclid','ttclid','msclkid','li_fat_id','utm_source','utm_campaign','utm_id','campaign_id','campaignId')
       AND NULLIF(kv.value, '') IS NOT NULL
  )
  OR EXISTS (
    SELECT 1 FROM lead_submission_intents i
     WHERE i.client_id = l.client_id AND i.matched_lead_id = l.id
       AND EXISTS (
         SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(i.attribution) = 'object' THEN i.attribution ELSE '{}'::jsonb END) ikv
          WHERE ikv.key IN ('gclid','gbraid','wbraid','fbclid','ttclid','msclkid','utm_source','utm_campaign')
            AND NULLIF(ikv.value, '') IS NOT NULL
       )
  )
)`
const LEAD_BROWSER_LINK_SQL = `(
  NULLIF(l.attribution->>'browserEventId', '') IS NOT NULL
  OR EXISTS (SELECT 1 FROM lead_submission_intents i WHERE i.client_id = l.client_id AND i.matched_lead_id = l.id)
)`

const LOCAL_WINDOW = (column: string, startParam: string, endParam: string, tzParam: string) =>
  `${column} >= (${startParam}::timestamp AT TIME ZONE ${tzParam}) AND ${column} < ((${endParam}::date + 1)::timestamp AT TIME ZONE ${tzParam})`

interface CoverageRow {
  today: string
  tracking_started_on: string | null
  retention_days: number | null
  active_sites: number
}

interface ShopperRow {
  visitors: number
  sessions: number
  page_views: number
  bot_page_views: number
  vehicle_views: number
  return_to_vehicle: number
  vehicle_comparisons: number
  phone_clicks: number
  engaged_sessions: number
  avg_engaged_seconds: number | null
  sessions_scrolled_75: number
  form_submits: number
  contact_form_submits: number
  browser_successes: number
  pv_utm: number
  pv_click: number
  pv_both: number
  pv_either: number
  tagged_sessions: number
}

interface SourceSqlRow {
  utm_source: string | null
  utm_medium: string | null
  click_kind: string | null
  referrer_host: string | null
  sessions: number
}

interface CampaignSqlRow {
  resolved_name: string | null
  campaign: string
  source: string | null
  medium: string | null
  sessions: number
  page_views: number
}

interface LeadRow {
  received: number
  campaign_attributed: number
  browser_linked: number
  first_receipt_on: string | null
  last_receipt_at: string | null
}

interface PersonaRow {
  lifetime_profiles: number
  period_active: number
  period_consent_eligible: number
  period_lead_linked: number
}

const TOP_SOURCES = 8
const TOP_CAMPAIGNS = 8

function n(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export async function getFirstPartyActivityReport(input: {
  clientId: string
  startDate: string
  endDate: string
  timezone: string
  /** Portal Customer 360 views require full CRM mode as well as the entitlement. */
  customer360Access?: boolean
}): Promise<FirstPartyActivityReport> {
  const { clientId, startDate, endDate, timezone } = input

  const coverageRow = await queryOne<CoverageRow>(
    `SELECT (NOW() AT TIME ZONE $2)::date::text AS today,
            (SELECT (MIN(e.received_at) AT TIME ZONE $2)::date::text
               FROM tracking_events e WHERE e.client_id = $1) AS tracking_started_on,
            (SELECT MAX(ts.retention_days)::int FROM tracking_sites ts WHERE ts.client_id = $1) AS retention_days,
            (SELECT COUNT(*)::int FROM tracking_sites ts WHERE ts.client_id = $1 AND ts.is_active) AS active_sites`,
    [clientId, timezone]
  )
  const coverage = resolveFirstPartyCoverage({
    periodStart: startDate,
    periodEnd: endDate,
    today: coverageRow?.today ?? endDate,
    trackingStartedOn: coverageRow?.tracking_started_on ?? null,
    retentionDays: coverageRow?.retention_days ?? null,
    activeSites: n(coverageRow?.active_sites)
  })
  const observable = coverage.status === 'available' || coverage.status === 'partial'

  const eventParams = [clientId, coverage.coveredStart, coverage.coveredEnd, timezone]
  const eventWindow = LOCAL_WINDOW('e.received_at', '$2', '$3', '$4')
  const clean = NOISE_SQL.replace(/\b(event_name|ua)\b/g, 'e.$1')

  const leadsPromise = queryOne<LeadRow>(
    `SELECT COUNT(*) FILTER (WHERE ${LOCAL_WINDOW('l.submitted_at', '$2', '$3', '$4')})::int AS received,
            COUNT(*) FILTER (WHERE ${LOCAL_WINDOW('l.submitted_at', '$2', '$3', '$4')} AND ${LEAD_CAMPAIGN_EVIDENCE_SQL})::int AS campaign_attributed,
            COUNT(*) FILTER (WHERE ${LOCAL_WINDOW('l.submitted_at', '$2', '$3', '$4')} AND ${LEAD_BROWSER_LINK_SQL})::int AS browser_linked,
            (SELECT (MIN(r.created_at) AT TIME ZONE $4)::date::text FROM leads r
              WHERE r.client_id = $1 AND r.deleted_at IS NULL) AS first_receipt_on,
            (SELECT MAX(c.last_receipt_at)::text FROM lead_connectors c
              WHERE c.client_id = $1 AND c.authority = 'canonical') AS last_receipt_at
       FROM leads l
      WHERE l.client_id = $1 AND l.deleted_at IS NULL
        AND ${PORTAL_VISIBLE_LEADS_EXISTS}
        AND ${LOCAL_WINDOW('l.submitted_at', '$2', '$3', '$4')}`,
    [clientId, startDate, endDate, timezone]
  )

  const personaPromise = (async () => {
    if (input.customer360Access === false || !await isPersonaIdentityEnabled(clientId)) return null
    return queryOne<PersonaRow>(
      `WITH active AS (
         SELECT DISTINCT s.profile_id FROM crm_customer_signals s
          WHERE s.client_id = $1 AND s.profile_id IS NOT NULL
            AND ${LOCAL_WINDOW('s.occurred_at', '$2', '$3', '$4')}
       ), latest_consent AS (
         SELECT DISTINCT ON (h.profile_id) h.profile_id, h.marketing
           FROM crm_consent_history h JOIN active a ON a.profile_id = h.profile_id
          WHERE h.client_id = $1
          ORDER BY h.profile_id, h.occurred_at DESC, h.created_at DESC
       )
       SELECT (SELECT COUNT(*)::int FROM crm_identity_profiles p WHERE p.client_id = $1) AS lifetime_profiles,
              (SELECT COUNT(*)::int FROM active) AS period_active,
              (SELECT COUNT(*)::int FROM active a
                 JOIN latest_consent c ON c.profile_id = a.profile_id AND c.marketing = 'granted'
                WHERE NOT EXISTS (
                  SELECT 1 FROM crm_persona_current_suppressions sup
                   WHERE sup.client_id = $1 AND sup.profile_id = a.profile_id
                     AND sup.purpose IN ('marketing', 'all') AND sup.channel IN ('ads', 'all')
                     AND sup.destination = 'all'
                )) AS period_consent_eligible,
              (SELECT COUNT(DISTINCT link.profile_id)::int
                 FROM crm_lead_identity_links link
                 JOIN leads l ON l.client_id = link.client_id AND l.id = link.lead_id AND l.deleted_at IS NULL
                WHERE link.client_id = $1 AND l.is_test = FALSE
                  AND ${LOCAL_WINDOW('l.submitted_at', '$2', '$3', '$4')}) AS period_lead_linked`,
      [clientId, startDate, endDate, timezone]
    )
  })()

  // One scan of the dealer's events for the covered window feeds every
  // activity, tagging, first-touch and campaign figure.
  const eventsPromise = observable
    ? queryOne<ShopperRow & { behaviour: ChannelBehaviour[], sources: SourceSqlRow[] | null, campaigns: CampaignSqlRow[] | null }>(
        `WITH campaign_map AS (
           SELECT ms.period, ms.campaign_id, MIN(ms.campaign_name) AS name
             FROM media_spend ms
            WHERE ms.platform = 'google_ads' AND ms.period BETWEEN LEFT($2::text, 7) AND LEFT($3::text, 7)
              AND ${buildClientCondition(1)}
            GROUP BY ms.period, ms.campaign_id HAVING COUNT(DISTINCT ms.campaign_name) = 1
         ), base AS MATERIALIZED (
           SELECT e.id, e.anon_id, e.session_id, e.event_name,
                  CASE WHEN e.event_name = 'engagement' THEN e.event_data->>'duration' END AS duration_text,
                  CASE WHEN e.event_name = 'scroll' THEN e.event_data->>'depth' END AS depth_text,
                  CASE WHEN e.event_name = 'form_submit' THEN e.event_data->>'capture_source' END AS capture_source,
                  CASE WHEN e.event_name = 'form_submit' THEN e.event_data->>'lead_eligible' END AS lead_eligible,
                  COALESCE(e.occurred_at, e.received_at) AS at,
                  NULLIF(LEFT(TRIM(e.utm_source), 80), '') AS utm_source,
                  NULLIF(LEFT(TRIM(e.utm_medium), 80), '') AS utm_medium,
                  NULLIF(LEFT(TRIM(e.utm_campaign), 120), '') AS utm_campaign,
                  cm.name AS resolved_name,
                  ${UTM_SQL} AS has_utm,
                  ${CLICK_ID_SQL} AS has_click,
                  CASE WHEN e.gclid IS NOT NULL OR e.gbraid IS NOT NULL OR e.wbraid IS NOT NULL THEN 'google'
                       WHEN e.fbclid IS NOT NULL THEN 'meta'
                       WHEN e.ttclid IS NOT NULL THEN 'tiktok'
                       WHEN e.msclkid IS NOT NULL THEN 'microsoft'
                       WHEN e.li_fat_id IS NOT NULL THEN 'linkedin' END AS click_kind,
                  CASE WHEN e.referrer ~* '^https?://' THEN LOWER(SUBSTRING(e.referrer FROM '^https?://([^/:?#]+)')) END AS referrer_host,
                  CASE WHEN e.page_url ~* '^https?://' THEN LOWER(SUBSTRING(e.page_url FROM '^https?://([^/:?#]+)')) END AS page_host,
                  NOT (${clean}) AS is_noise
             FROM tracking_events e
             LEFT JOIN campaign_map cm ON cm.period = to_char(e.received_at AT TIME ZONE $4, 'YYYY-MM')
               AND cm.campaign_id = CASE WHEN e.utm_campaign ~ '^[{][^{}]+[}]$'
                 AND (lower(e.utm_source) = 'google' OR e.gclid IS NOT NULL OR e.gbraid IS NOT NULL OR e.wbraid IS NOT NULL)
                 THEN substring(split_part(e.page_url, '#', 1) from '[?&]gad_campaignid=([0-9]+)(?:&|$)') END
            WHERE e.client_id = $1 AND ${eventWindow}
         ), c AS (
           SELECT * FROM base WHERE NOT is_noise
         ), session_engagement AS (
           SELECT session_id, MAX(CASE WHEN duration_text ~ '^[0-9]+(\\.[0-9]+)?$'
                                       THEN (duration_text)::numeric END) AS max_duration
             FROM c WHERE event_name = 'engagement' AND session_id IS NOT NULL
            GROUP BY session_id
         ), first_touch AS (
           SELECT DISTINCT ON (session_id) session_id, utm_source, utm_medium, utm_campaign, resolved_name, click_kind,
                  CASE WHEN referrer_host IS NULL OR page_host IS NULL
                         OR REPLACE(referrer_host, 'www.', '') = REPLACE(page_host, 'www.', '') THEN NULL
                       ELSE referrer_host END AS referrer_host
             FROM c WHERE session_id IS NOT NULL
            ORDER BY session_id, at, id
         ), assigned AS (
           SELECT session_id, CASE
             WHEN lower(utm_source) IN ('fb','ig','facebook','instagram','meta') AND lower(utm_medium) IN ('paid','cpc','paid_social','paidsocial','paid-social') THEN 'Meta paid social'
             WHEN lower(utm_source) = 'google' AND lower(utm_medium) IN ('paid','cpc','ppc','paid_search') THEN 'Google Ads'
             WHEN click_kind = 'google' THEN 'Google Ads'
             WHEN click_kind = 'meta' THEN 'Meta click ID (paid status unknown)'
             WHEN lower(utm_medium) = 'organic' OR (utm_source IS NULL AND click_kind IS NULL
               AND referrer_host ~* '(^|[.])(google[.][a-z.]+|bing[.]com|duckduckgo[.]com|search[.]yahoo[.][a-z.]+)$') THEN 'Organic search'
             WHEN utm_source IS NULL AND click_kind IS NULL AND referrer_host IS NULL THEN 'Direct or unknown'
             ELSE 'Other sources' END AS channel
             FROM first_touch
         ), behaviour AS (
           SELECT a.channel, COUNT(DISTINCT a.session_id)::int AS visits,
                  COUNT(*) FILTER (WHERE c.event_name = 'vehicle_view')::int AS "vehicleViews",
                  COUNT(DISTINCT se.session_id) FILTER (WHERE se.max_duration > 0)::int AS "engagedVisits",
                  COUNT(*) FILTER (WHERE c.event_name = 'phone_click')::int AS "phoneTaps",
                  COUNT(*) FILTER (WHERE c.event_name = 'form_submit' AND COALESCE(c.capture_source, '') <> 'explicit_provider_bridge')::int AS "formSubmits"
             FROM assigned a JOIN c USING (session_id) LEFT JOIN session_engagement se USING (session_id)
            GROUP BY a.channel
         ), source_groups AS (
           SELECT CASE WHEN utm_source IS NOT NULL THEN LOWER(utm_source) END AS utm_source,
                  CASE WHEN utm_source IS NOT NULL THEN LOWER(utm_medium) END AS utm_medium,
                  CASE WHEN utm_source IS NULL THEN click_kind END AS click_kind,
                  CASE WHEN utm_source IS NULL AND click_kind IS NULL THEN referrer_host END AS referrer_host,
                  COUNT(*)::int AS sessions
             FROM first_touch GROUP BY 1, 2, 3, 4
         ), campaign_sessions AS (
           SELECT utm_campaign AS campaign, resolved_name,
                  MODE() WITHIN GROUP (ORDER BY LOWER(utm_source)) AS source,
                  MODE() WITHIN GROUP (ORDER BY LOWER(utm_medium)) AS medium,
                  COUNT(*)::int AS sessions
             FROM first_touch WHERE utm_campaign IS NOT NULL GROUP BY utm_campaign, resolved_name
         ), campaign_views AS (
           SELECT utm_campaign AS campaign, resolved_name, COUNT(*)::int AS page_views
             FROM c WHERE event_name = 'page_view' AND utm_campaign IS NOT NULL GROUP BY utm_campaign, resolved_name
         ), top_campaigns AS (
           SELECT s.campaign, s.resolved_name, s.source, s.medium, s.sessions, COALESCE(v.page_views, 0)::int AS page_views
             FROM campaign_sessions s LEFT JOIN campaign_views v ON v.campaign = s.campaign AND v.resolved_name IS NOT DISTINCT FROM s.resolved_name
            ORDER BY s.sessions DESC, s.campaign
            LIMIT ${TOP_CAMPAIGNS}
         )
         SELECT COUNT(DISTINCT anon_id)::int AS visitors,
                COUNT(DISTINCT session_id)::int AS sessions,
                COUNT(*) FILTER (WHERE event_name = 'page_view')::int AS page_views,
                (SELECT COUNT(*)::int FROM base WHERE is_noise AND event_name = 'page_view') AS bot_page_views,
                COUNT(*) FILTER (WHERE event_name = 'vehicle_view')::int AS vehicle_views,
                COUNT(*) FILTER (WHERE event_name = 'return_to_vehicle')::int AS return_to_vehicle,
                COUNT(*) FILTER (WHERE event_name = 'vehicle_comparison')::int AS vehicle_comparisons,
                COUNT(*) FILTER (WHERE event_name = 'phone_click')::int AS phone_clicks,
                (SELECT COUNT(*)::int FROM session_engagement WHERE max_duration > 0) AS engaged_sessions,
                (SELECT ROUND(AVG(max_duration))::int FROM session_engagement WHERE max_duration > 0) AS avg_engaged_seconds,
                COUNT(DISTINCT session_id) FILTER (WHERE event_name = 'scroll'
                  AND depth_text ~ '^[0-9]+(\\.[0-9]+)?$' AND (depth_text)::numeric >= 75)::int AS sessions_scrolled_75,
                COUNT(*) FILTER (WHERE event_name = 'form_submit'
                  AND COALESCE(capture_source, '') <> 'explicit_provider_bridge')::int AS form_submits,
                COUNT(*) FILTER (WHERE event_name = 'form_submit' AND lead_eligible = 'true'
                  AND COALESCE(capture_source, '') <> 'explicit_provider_bridge')::int AS contact_form_submits,
                COUNT(*) FILTER (WHERE event_name = 'generate_lead'
                  OR (event_name = 'form_submit' AND capture_source = 'explicit_provider_bridge'))::int AS browser_successes,
                COUNT(*) FILTER (WHERE event_name = 'page_view' AND has_utm)::int AS pv_utm,
                COUNT(*) FILTER (WHERE event_name = 'page_view' AND has_click)::int AS pv_click,
                COUNT(*) FILTER (WHERE event_name = 'page_view' AND has_utm AND has_click)::int AS pv_both,
                COUNT(*) FILTER (WHERE event_name = 'page_view' AND (has_utm OR has_click))::int AS pv_either,
                (SELECT COUNT(*)::int FROM first_touch WHERE utm_source IS NOT NULL OR utm_campaign IS NOT NULL OR click_kind IS NOT NULL) AS tagged_sessions,
                (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.visits DESC, b.channel) FROM behaviour b) AS behaviour,
                (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.sessions DESC) FROM source_groups g) AS sources,
                (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.sessions DESC, t.campaign) FROM top_campaigns t) AS campaigns
           FROM c`,
        eventParams
      )
    : Promise.resolve(null)

  const [shopperRow, leadRow, personaRow] = await Promise.all([eventsPromise, leadsPromise, personaPromise])
  const sourceRows = shopperRow?.sources ?? []
  const campaignRows = shopperRow?.campaigns ?? []

  // Merge SQL groups whose readable labels coincide (e.g. two Google hosts).
  const merged = new Map<string, FirstPartySourceRow>()
  for (const row of sourceRows) {
    const label = labelFirstTouch(row)
    const existing = merged.get(label.label)
    if (existing) existing.sessions += n(row.sessions)
    else merged.set(label.label, { ...label, sessions: n(row.sessions) })
  }
  const allSources = [...merged.values()].sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label))
  const topSources = allSources.slice(0, TOP_SOURCES)
  const otherSourceSessions = allSources.slice(TOP_SOURCES).reduce((sum, row) => sum + row.sessions, 0)

  const shopper = shopperRow
    ? {
        visitors: n(shopperRow.visitors),
        sessions: n(shopperRow.sessions),
        pageViews: n(shopperRow.page_views),
        vehicleViews: n(shopperRow.vehicle_views),
        returnToVehicle: n(shopperRow.return_to_vehicle),
        vehicleComparisons: n(shopperRow.vehicle_comparisons),
        phoneClicks: n(shopperRow.phone_clicks),
        engagedSessions: n(shopperRow.engaged_sessions),
        avgEngagedSeconds: shopperRow.avg_engaged_seconds == null ? null : n(shopperRow.avg_engaged_seconds),
        sessionsScrolled75: n(shopperRow.sessions_scrolled_75),
        botPageViewsExcluded: n(shopperRow.bot_page_views)
      }
    : null

  const campaignTagging = shopperRow
    ? {
        pageViews: n(shopperRow.page_views),
        withUtm: n(shopperRow.pv_utm),
        withClickId: n(shopperRow.pv_click),
        withBoth: n(shopperRow.pv_both),
        withEither: n(shopperRow.pv_either),
        sessions: n(shopperRow.sessions),
        campaignTaggedSessions: n(shopperRow.tagged_sessions),
        behaviour: shopperRow.behaviour ?? [],
        topSources,
        otherSourceSessions,
        topCampaigns: campaignRows.map(row => ({
          resolvedName: row.resolved_name,
          campaign: row.campaign,
          source: row.source,
          medium: row.medium,
          sessions: n(row.sessions),
          pageViews: n(row.page_views)
        }))
      }
    : null

  const received = n(leadRow?.received)
  const firstReceiptOn = leadRow?.first_receipt_on ?? null
  const everReceived = Boolean(firstReceiptOn || leadRow?.last_receipt_at)
  let leadIntake: FirstPartyActivityReport['enquiries']['leadIntake'] = 'connected'
  let leadNote: string | null = null
  if (!everReceived) {
    leadIntake = 'not_connected'
    leadNote = 'No lead source has delivered enquiries to XeroFlow for this dealership yet, so accepted enquiry counts are unavailable rather than zero.'
  } else if (received === 0 && firstReceiptOn && firstReceiptOn > endDate) {
    leadIntake = 'before_intake'
    leadNote = `Enquiries first reached XeroFlow on ${formatReportDate(firstReceiptOn)}, after this period, so accepted enquiry counts are unavailable here.`
  } else if (firstReceiptOn && firstReceiptOn > startDate && firstReceiptOn <= endDate) {
    leadNote = `Enquiries first reached XeroFlow on ${formatReportDate(firstReceiptOn)}; earlier days in this period are not counted.`
  }
  const leadsKnown = leadIntake === 'connected'

  return {
    generatedAt: new Date().toISOString(),
    timezone,
    coverage,
    shopper,
    campaignTagging,
    enquiries: {
      formSubmits: shopperRow ? n(shopperRow.form_submits) : null,
      contactFormSubmits: shopperRow ? n(shopperRow.contact_form_submits) : null,
      browserReportedSuccesses: shopperRow ? n(shopperRow.browser_successes) : null,
      leadIntake,
      leadIntakeStartedOn: firstReceiptOn,
      receivedLeads: leadsKnown ? received : null,
      campaignAttributedLeads: leadsKnown ? n(leadRow?.campaign_attributed) : null,
      browserLinkedLeads: leadsKnown ? n(leadRow?.browser_linked) : null,
      note: leadNote
    },
    customer360: personaRow
      ? {
          status: 'enabled',
          lifetimeProfiles: n(personaRow.lifetime_profiles),
          periodActiveProfiles: n(personaRow.period_active),
          periodConsentEligibleProfiles: n(personaRow.period_consent_eligible),
          periodLeadLinkedProfiles: n(personaRow.period_lead_linked),
          note: null
        }
      : {
          status: 'not_enabled',
          lifetimeProfiles: null,
          periodActiveProfiles: null,
          periodConsentEligibleProfiles: null,
          periodLeadLinkedProfiles: null,
          note: 'Customer 360 profiles are not switched on for this dealership, so no profile counts are shown. This is not the same as zero activity.'
        }
  }
}
