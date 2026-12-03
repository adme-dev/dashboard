/**
 * Model demand, session attribution, device split and six-month paid trend
 * for the monthly client PDF. Figures come from the dealer's own tracking
 * events and stored daily media costs. Meta landing-page views are read live
 * for the same dealer-attributed campaigns the portal Meta report uses, and
 * the whole column is dropped when that read does not resolve.
 */
import { buildClientCondition, dailySpendWindow } from '~~/server/utils/analyticsMetrics'
import { queryRows } from '~~/server/utils/db'
import {
  fetchMetaReportInsights,
  formatMetaActId,
  hasStoredMetaDelivery,
  isMetaTokenExpired,
  parseMetaInsightMetrics,
  resolveSyncedMetaLandingPageViews,
  type MetaScopeWindow
} from '~~/server/utils/metaClientReport'
import { NOISE_SQL } from '~~/server/utils/tracking/analytics-sql'
import { WINDOW_SQL } from '~~/server/utils/tracking/analytics-window'

type AttributionKey = 'paid_utm' | 'direct' | 'social' | 'organic' | 'gclid' | 'other'
type DeviceKey = 'mobile' | 'desktop' | 'tablet' | 'unknown'

function sixMonthStart(endDate: string): string {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(endDate)
  if (!match) throw new Error('Invalid end date')
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 - 5, 1))
  return date.toISOString().slice(0, 10)
}

export interface AudienceModelRow { label: string, views: number }
export interface AudienceUnitRow { stockRef: string, label: string, views: number }
export interface AudienceTrajectoryRow {
  month: string
  googleSpend: number
  metaSpend: number
  googleClicks: number
  metaClicks: number
  metaLandingPageViews: number | null
}

export interface ClientReportAudience {
  models: AudienceModelRow[]
  units: AudienceUnitRow[]
  attribution: Array<{ key: AttributionKey, sessions: number }>
  devices: Array<{ key: DeviceKey, sessions: number }>
  trajectory: AudienceTrajectoryRow[]
  landingPageViewsResolved: boolean
}

const ATTRIBUTION_KEYS: AttributionKey[] = ['paid_utm', 'direct', 'social', 'organic', 'gclid', 'other']
const DEVICE_KEYS: DeviceKey[] = ['mobile', 'desktop', 'tablet', 'unknown']

function asCount(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function unitLabel(row: { vehicle_name: string | null, make: string | null, model: string | null, stock_ref: string }): string {
  if (row.vehicle_name) return row.vehicle_name
  const composed = [row.make, row.model].filter(Boolean).join(' ')
  return composed || row.stock_ref
}

export function foldModelRows(rows: Array<{ label: string, views: number }>, limit = 8): AudienceModelRow[] {
  const sorted = rows
    .filter(row => row.label.trim() && row.views > 0)
    .sort((a, b) => b.views - a.views || a.label.localeCompare(b.label))
  const top = sorted.slice(0, limit)
  const rest = sorted.slice(limit).reduce((sum, row) => sum + row.views, 0)
  if (rest > 0) top.push({ label: 'Other models', views: rest })
  return top
}

export function sumBuckets<T extends string>(rows: Array<{ key: string, sessions: number }>, keys: readonly T[]): Array<{ key: T, sessions: number }> {
  const totals = new Map<T, number>(keys.map(key => [key, 0]))
  for (const row of rows) {
    if (!totals.has(row.key as T)) continue
    totals.set(row.key as T, (totals.get(row.key as T) ?? 0) + asCount(row.sessions))
  }
  return keys.map(key => ({ key, sessions: totals.get(key) ?? 0 }))
}

interface SpendRow {
  month: string
  google_spend: unknown
  meta_spend: unknown
  google_clicks: unknown
  meta_clicks: unknown
}

export function mapTrajectoryRows(rows: SpendRow[]): AudienceTrajectoryRow[] {
  return rows
    .filter(row => /^\d{4}-\d{2}$/.test(row.month))
    .map(row => ({
      month: row.month,
      googleSpend: asCount(row.google_spend),
      metaSpend: asCount(row.meta_spend),
      googleClicks: asCount(row.google_clicks),
      metaClicks: asCount(row.meta_clicks),
      metaLandingPageViews: null
    }))
    .sort((a, b) => a.month.localeCompare(b.month))
}

interface ScopeSource {
  id: string | null
  account_id: string | null
  metadata: Record<string, unknown> | null
  status: string | null
  access_token: string | null
  token_expires_at: string | Date | null
  windows: MetaScopeWindow[] | null
}

/**
 * Live landing-page views by month. Returns null when any dealer-attributed
 * Meta window could not be read, so the PDF omits the column instead of
 * printing a partial total.
 */
export async function loadMonthlyLandingPageViews(sources: ScopeSource[]): Promise<Map<string, number> | null> {
  const jobs: Array<{ source: ScopeSource, window: MetaScopeWindow }> = []
  for (const source of sources) {
    if (!source.id || !source.account_id || source.status !== 'active' || !source.access_token || isMetaTokenExpired(source.token_expires_at)) {
      if ((source.windows ?? []).some(window => hasStoredMetaDelivery(window))) return null
      continue
    }
    for (const window of source.windows ?? []) {
      if (window.missingIds || !window.ids?.length) {
        if (window.missingIds || hasStoredMetaDelivery(window)) return null
        continue
      }
      jobs.push({ source, window })
    }
  }
  const totals = new Map<string, number>()
  let cursor = 0
  const workers = Array.from({ length: Math.min(4, jobs.length) }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor]
      cursor += 1
      if (!job) return
      let actId: string
      try {
        actId = formatMetaActId(job.source.account_id!, job.source.metadata)
      } catch {
        throw new Error('meta-scope')
      }
      const result = await fetchMetaReportInsights({
        actId,
        accessToken: job.source.access_token!,
        detail: 'account',
        since: job.window.start,
        until: job.window.end,
        campaignIds: job.window.ids
      })
      let views: number
      if ((result.rows.length === 0 && hasStoredMetaDelivery(job.window)) || result.truncatedFallback) {
        const syncedViews = resolveSyncedMetaLandingPageViews(job.window)
        if (syncedViews == null) {
          throw new Error(result.truncatedFallback ? 'meta-truncated' : 'meta-gap')
        }
        views = syncedViews
      } else {
        views = result.rows.reduce((sum, row) => sum + parseMetaInsightMetrics(row, { allowReach: false }).landingPageViews, 0)
      }
      const month = job.window.start.slice(0, 7)
      totals.set(month, (totals.get(month) ?? 0) + views)
    }
  })
  try {
    await Promise.all(workers)
  } catch {
    return null
  }
  return totals
}

export function applyLandingPageViews(rows: AudienceTrajectoryRow[], views: Map<string, number> | null): { rows: AudienceTrajectoryRow[], resolved: boolean } {
  if (!views) return { rows, resolved: false }
  const next = rows.map(row => {
    const needsMeta = row.metaSpend > 0 || row.metaClicks > 0
    if (!needsMeta) return { ...row, metaLandingPageViews: 0 }
    if (!views.has(row.month)) return { ...row, metaLandingPageViews: null }
    return { ...row, metaLandingPageViews: views.get(row.month) ?? 0 }
  })
  return { rows: next, resolved: next.every(row => row.metaLandingPageViews != null) }
}

export async function getClientReportAudience(input: {
  clientId: string
  startDate: string
  endDate: string
  timezone: string
}): Promise<ClientReportAudience> {
  const trendStart = sixMonthStart(input.endDate)

  const modelSql = `
    SELECT label, COUNT(*)::int AS views
      FROM (
        SELECT COALESCE(
          NULLIF(TRIM(event_data->>'vehicle_model'), ''),
          NULLIF(TRIM(event_data->>'model'), ''),
          NULLIF(TRIM(event_data->>'vehicle_name'), '')
        ) AS label
          FROM tracking_events
         WHERE client_id = $1 AND ${WINDOW_SQL} AND ${NOISE_SQL} AND event_name = 'vehicle_view'
      ) named
     WHERE label IS NOT NULL
     GROUP BY label`
  const unitSql = `
    SELECT stock_ref,
           COUNT(*)::int AS views,
           MODE() WITHIN GROUP (ORDER BY vehicle_name) FILTER (WHERE vehicle_name IS NOT NULL) AS vehicle_name,
           MODE() WITHIN GROUP (ORDER BY make) FILTER (WHERE make IS NOT NULL) AS make,
           MODE() WITHIN GROUP (ORDER BY model) FILTER (WHERE model IS NOT NULL) AS model
      FROM (
        SELECT COALESCE(NULLIF(TRIM(event_data->>'vehicle_stock_number'), ''), NULLIF(TRIM(event_data->>'stock_number'), '')) AS stock_ref,
               NULLIF(TRIM(event_data->>'vehicle_name'), '') AS vehicle_name,
               NULLIF(TRIM(event_data->>'vehicle_make'), '') AS make,
               COALESCE(NULLIF(TRIM(event_data->>'vehicle_model'), ''), NULLIF(TRIM(event_data->>'model'), '')) AS model
          FROM tracking_events
         WHERE client_id = $1 AND ${WINDOW_SQL} AND ${NOISE_SQL} AND event_name = 'vehicle_view'
      ) units
     WHERE stock_ref IS NOT NULL
     GROUP BY stock_ref
     ORDER BY views DESC, stock_ref
     LIMIT 8`
  const sessionSql = `
    WITH first AS (
      SELECT DISTINCT ON (session_id)
             session_id,
             NULLIF(LOWER(TRIM(utm_source)), '') AS utm_source,
             NULLIF(LOWER(TRIM(utm_medium)), '') AS utm_medium,
             NULLIF(LOWER(TRIM(utm_campaign)), '') AS utm_campaign,
             gclid, gbraid, wbraid, fbclid, ttclid,
             CASE WHEN referrer ~* '^https?://' THEN LOWER(SUBSTRING(referrer FROM '^https?://([^/:?#]+)')) END AS referrer_host,
             CASE WHEN page_url ~* '^https?://' THEN LOWER(SUBSTRING(page_url FROM '^https?://([^/:?#]+)')) END AS page_host,
             CASE
               WHEN ua ~* '(iPad|Tablet)' OR (ua ~* 'Android' AND ua !~* 'Mobile') THEN 'tablet'
               WHEN ua ~* '(Mobi|iPhone|iPod|Android.*Mobile|Windows Phone)' THEN 'mobile'
               WHEN ua IS NULL THEN 'unknown'
               ELSE 'desktop'
             END AS device
        FROM tracking_events
       WHERE client_id = $1 AND ${WINDOW_SQL} AND ${NOISE_SQL} AND session_id IS NOT NULL
       ORDER BY session_id, received_at, id
    )
    SELECT CASE
             WHEN utm_source = 'pulsar' OR utm_campaign = 'crm_leads' THEN 'other'
             WHEN utm_medium IN ('paid','cpc','ppc','paid_social','paidsocial','paid-social','display','cpm')
               AND (utm_source IS NOT NULL OR utm_campaign IS NOT NULL) THEN 'paid_utm'
             WHEN gclid IS NOT NULL OR gbraid IS NOT NULL OR wbraid IS NOT NULL THEN 'gclid'
             WHEN utm_medium = 'organic'
               OR (utm_source IS NULL AND utm_campaign IS NULL AND referrer_host ~* '(^|[.])(google[.]|bing[.]com$|duckduckgo[.]com$|yahoo[.])') THEN 'organic'
             WHEN fbclid IS NOT NULL OR ttclid IS NOT NULL
               OR utm_source IN ('fb','ig','facebook','instagram','meta','tiktok','social')
               OR (referrer_host IS NOT NULL AND referrer_host ~* 'facebook|instagram|tiktok|linkedin|youtube|(^|[.])t[.]co$') THEN 'social'
             WHEN utm_source IS NULL AND utm_campaign IS NULL AND fbclid IS NULL AND ttclid IS NULL AND gclid IS NULL
               AND (referrer_host IS NULL OR page_host IS NULL OR REPLACE(referrer_host, 'www.', '') = REPLACE(page_host, 'www.', '')) THEN 'direct'
             ELSE 'other'
           END AS bucket,
           device,
           COUNT(*)::int AS sessions
      FROM first
     GROUP BY 1, 2`
  const spendSql = `
    SELECT to_char(date_trunc('month', ds.spend_date), 'YYYY-MM') AS month,
           COALESCE(SUM(ds.spend) FILTER (WHERE ms.platform = 'google_ads'), 0) AS google_spend,
           COALESCE(SUM(ds.spend) FILTER (WHERE ms.platform = 'meta'), 0) AS meta_spend,
           COALESCE(SUM(ds.clicks) FILTER (WHERE ms.platform = 'google_ads'), 0) AS google_clicks,
           COALESCE(SUM(ds.clicks) FILTER (WHERE ms.platform = 'meta'), 0) AS meta_clicks
      FROM daily_spend ds
      JOIN media_spend ms ON ms.id = ds.media_spend_id
     WHERE ${dailySpendWindow(2, 3)}
       AND ${buildClientCondition(1)}
       AND ms.platform IN ('google_ads', 'meta')
     GROUP BY 1
     ORDER BY 1`

  const demandParams = [input.clientId, input.startDate, input.endDate, input.timezone]
  const [modelRows, unitRows, sessionRows, spendRows, metaSources] = await Promise.all([
    queryRows<{ label: string, views: number }>(modelSql, demandParams),
    queryRows<{ stock_ref: string, views: number, vehicle_name: string | null, make: string | null, model: string | null }>(unitSql, demandParams),
    queryRows<{ bucket: string, device: string, sessions: number }>(sessionSql, demandParams),
    queryRows<SpendRow>(spendSql, [input.clientId, trendStart, input.endDate]),
    queryRows<ScopeSource>(`
      WITH months AS (
        SELECT ms.connection_id, ms.period,
          bool_or(ms.campaign_id IS NULL) AS missing_ids,
          ($2::date <= (ms.period || '-01')::date AND $3::date >= ((ms.period || '-01')::date + interval '1 month - 1 day')::date) AS is_full_month,
          array_agg(DISTINCT ms.campaign_id ORDER BY ms.campaign_id) FILTER (WHERE ms.campaign_id IS NOT NULL) AS ids,
          array_to_string(array_agg(DISTINCT ms.campaign_id ORDER BY ms.campaign_id) FILTER (WHERE ms.campaign_id IS NOT NULL), ',') AS campaign_ids_key,
          COALESCE(SUM(d.spend), 0) AS stored_spend,
          COALESCE(SUM(d.impressions), 0) AS stored_impressions,
          CASE WHEN $2::date <= (ms.period || '-01')::date AND $3::date >= ((ms.period || '-01')::date + interval '1 month - 1 day')::date
               THEN COALESCE(SUM(ms.actual_spend), 0) END AS stored_monthly_spend,
          CASE WHEN $2::date <= (ms.period || '-01')::date AND $3::date >= ((ms.period || '-01')::date + interval '1 month - 1 day')::date
                AND COUNT(*) > 0
                AND COUNT(*) = COUNT(DISTINCT ms.campaign_id)
                AND COUNT(*) = COUNT(ms.meta_detail_synced_at)
                AND COUNT(*) = COUNT(ms.landing_page_views)
               THEN SUM(ms.landing_page_views) END AS synced_lpv
        FROM media_spend ms
        LEFT JOIN LATERAL (
          SELECT SUM(ds.spend) AS spend, SUM(ds.impressions) AS impressions
          FROM daily_spend ds
          WHERE ds.media_spend_id = ms.id
            AND ds.spend_date BETWEEN $2::date AND $3::date
        ) d ON true
        WHERE ms.platform = 'meta'
          AND ms.period BETWEEN left($2::text, 7) AND left($3::text, 7)
          AND ${buildClientCondition(1)}
        GROUP BY ms.connection_id, ms.period
      )
      SELECT sc.id, sc.account_id, sc.metadata, sc.status, sc.access_token, sc.token_expires_at,
        jsonb_agg(jsonb_build_object(
          'ids', m.ids,
          'missingIds', m.missing_ids,
          'storedSpend', m.stored_spend,
          'storedImpressions', m.stored_impressions,
          'storedMonthlySpend', m.stored_monthly_spend,
          'syncedLandingPageViews', m.synced_lpv,
          'syncedAccount', CASE WHEN m.is_full_month AND NOT m.missing_ids AND snap.id IS NOT NULL THEN jsonb_build_object(
            'campaign_ids_key', snap.campaign_ids_key,
            'spend', snap.spend,
            'landing_page_views', snap.landing_page_views,
            'actions', snap.actions
          ) END,
          'start', greatest($2::date, (m.period || '-01')::date)::text,
          'end', least($3::date, ((m.period || '-01')::date + interval '1 month - 1 day')::date)::text
        )) AS windows
      FROM months m
      LEFT JOIN meta_monthly_account_snapshots snap
        ON snap.connection_id = m.connection_id
       AND snap.period = m.period
       AND snap.campaign_ids_key = m.campaign_ids_key
      LEFT JOIN social_connections sc ON sc.id = m.connection_id AND sc.platform = 'meta'
      GROUP BY sc.id, sc.account_id, sc.metadata, sc.status, sc.access_token, sc.token_expires_at
    `, [input.clientId, trendStart, input.endDate])
  ])

  const views = await loadMonthlyLandingPageViews(metaSources)
  const trajectory = applyLandingPageViews(mapTrajectoryRows(spendRows), views)

  return {
    models: foldModelRows(modelRows.map(row => ({ label: String(row.label), views: asCount(row.views) }))),
    units: unitRows.map(row => ({
      stockRef: String(row.stock_ref),
      label: unitLabel(row),
      views: asCount(row.views)
    })),
    attribution: sumBuckets(sessionRows.map(row => ({ key: String(row.bucket), sessions: asCount(row.sessions) })), ATTRIBUTION_KEYS),
    devices: sumBuckets(sessionRows.map(row => ({ key: String(row.device), sessions: asCount(row.sessions) })), DEVICE_KEYS),
    trajectory: trajectory.rows,
    landingPageViewsResolved: trajectory.resolved
  }
}
