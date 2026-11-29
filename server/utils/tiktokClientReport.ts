import { ofetch } from 'ofetch'

export const TIKTOK_OPEN_API_BASE = 'https://business-api.tiktok.com/open_api/v1.3'
export const TIKTOK_DETAIL_MAX_PAGES = 10
export const TIKTOK_DETAIL_MAX_ROWS = 5000
export const TIKTOK_FILTER_CHUNK_SIZE = 100
export const TIKTOK_REQUEST_TIMEOUT_MS = 15_000

export type TikTokReportDetail = 'account' | 'campaign' | 'adgroup' | 'ad' | 'actions'

export interface TikTokScopeWindow {
  start: string
  end: string
  ids: string[]
  missingIds?: boolean
}

export interface TikTokUnavailableField {
  field: string
  reason: string
}

export const STORED_TIKTOK_UNAVAILABLE_FIELDS: TikTokUnavailableField[] = [
  {
    field: 'Period-unique reach',
    reason: 'Unique reach cannot be summed from daily_spend rows. Open a live TikTok detail tab once an advertiser is connected for period-unique reach.'
  },
  {
    field: '2-second, 6-second & completed video views',
    reason: 'Stored daily_spend rows capture spend, impressions, clicks and conversions only. Open a live TikTok detail tab for video view metrics.'
  },
  {
    field: 'SubmitForm & Contact actions and CPA',
    reason: 'Stored daily_spend rows do not separate SubmitForm and Contact conversion actions. Open the live Actions or Campaign/Ad group/Ad tabs once connected.'
  },
  {
    field: 'Ad group & Ad grain',
    reason: 'Stored records are synced at campaign and day grain. Open the live Ad groups or Ads tabs for finer breakdown.'
  }
]

export interface TikTokRawReportItem {
  dimensions?: {
    advertiser_id?: string
    campaign_id?: string
    adgroup_id?: string
    ad_id?: string
    stat_time_day?: string
  }
  metrics?: Record<string, string | number | null | undefined>
}

export interface TikTokParsedMetrics {
  spend: number
  impressions: number
  reach: number | null
  clicks: number
  ctr: number | null
  cpc: number | null
  cpm: number | null
  videoViews2s: number | null
  videoViews6s: number | null
  videoViewsCompleted: number | null
  submitForm: number | null
  submitFormCpa: number | null
  contact: number | null
  contactCpa: number | null
  conversions: number | null
  cpa: number | null
}

export interface TikTokFetchResult {
  rows: TikTokRawReportItem[]
  reachOmittedForScope: boolean
  truncated: boolean
}

/**
 * Confirmed zero-delivery receipts for TikTok ad accounts owned by a dealer.
 * Reuses migration 523 `reporting_zero_delivery_receipts` without altering schema.
 */
export function confirmedTikTokDeliverySql(client: string, start: string, end: string): string {
  return `SELECT DISTINCT greatest(r.first_day, ${start})::text AS start,
             least(r.last_day, ${end})::text AS "end"
           FROM reporting_zero_delivery_receipts r
              JOIN social_connections sc ON sc.id = r.connection_id AND sc.client_id = r.client_id
                AND sc.account_id = r.account_id AND sc.platform = 'tiktok'
              WHERE r.client_id = ${client} AND r.first_day <= ${end} AND r.last_day >= ${start}
                AND NOT EXISTS (SELECT 1 FROM media_spend ms JOIN daily_spend ds ON ds.media_spend_id = ms.id
                  WHERE ms.connection_id = r.connection_id AND ms.platform = 'tiktok'
                    AND ds.spend_date BETWEEN r.first_day AND r.last_day
                    AND (ds.spend > 0 OR ds.clicks > 0 OR ds.impressions > 0))`
}

export function normalizeTikTokAdvertiserId(accountId: string): string {
  const trimmed = String(accountId || '').trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error('Invalid TikTok advertiser scope')
  }
  return trimmed
}

/**
 * Combine adjacent monthly scopes ONLY when their dealer-attributed campaign ID
 * membership is identical. Never merge across a reassignment boundary.
 */
export function mergeTikTokScopedWindows(windows: TikTokScopeWindow[]): {
  merged: TikTokScopeWindow[]
  incomplete: boolean
} {
  let incomplete = false
  const valid = windows
    .filter((w) => {
      if (w.missingIds) incomplete = true
      if (w.ids?.length) return true
      incomplete = true
      return false
    })
    .map((w) => {
      const uniqueIds = [...new Set(w.ids.map(id => String(id).trim()))].sort()
      if (!uniqueIds.every(id => /^\d+$/.test(id))) {
        throw new Error('Invalid TikTok campaign scope')
      }
      return { start: w.start, end: w.end, ids: uniqueIds }
    })
    .sort((a, b) => a.start.localeCompare(b.start))

  const merged: TikTokScopeWindow[] = []
  for (const w of valid) {
    const last = merged.at(-1)
    if (
      last
      && Date.parse(w.start) - Date.parse(last.end) === 86400000
      && last.ids.join(',') === w.ids.join(',')
    ) {
      last.end = w.end
    } else {
      merged.push({ ...w })
    }
  }
  return { merged, incomplete }
}

function parseFinite(value: string | number | null | undefined): number | null {
  if (value == null || value === '') return null
  const num = typeof value === 'number' ? value : Number.parseFloat(String(value))
  return Number.isFinite(num) ? num : null
}

function pickFirstMetric(
  metrics: Record<string, string | number | null | undefined> | undefined,
  keys: readonly string[]
): number | null {
  if (!metrics) return null
  for (const key of keys) {
    const parsed = parseFinite(metrics[key])
    if (parsed !== null) return Math.max(0, parsed)
  }
  return null
}

export function parseTikTokInsightMetrics(
  metrics: Record<string, string | number | null | undefined> | undefined,
  options: { allowReach?: boolean } = {}
): TikTokParsedMetrics {
  const allowReach = options.allowReach !== false
  const spend = Math.max(0, parseFinite(metrics?.spend) ?? 0)
  const impressions = Math.max(0, parseFinite(metrics?.impressions) ?? 0)
  const clicks = Math.max(0, parseFinite(metrics?.clicks) ?? 0)
  const rawReach = allowReach ? parseFinite(metrics?.reach) : null
  const reach = rawReach != null && rawReach >= 0 ? rawReach : null

  const videoViews2s = pickFirstMetric(metrics, ['video_watched_2s'])
  const videoViews6s = pickFirstMetric(metrics, ['video_watched_6s'])
  const videoViewsCompleted = pickFirstMetric(metrics, ['video_views_p100'])
  const submitForm = pickFirstMetric(metrics, ['submit_form', 'total_submit_form', 'form'])
  const contact = pickFirstMetric(metrics, ['contact', 'total_contact'])
  const conversions = pickFirstMetric(metrics, ['conversion'])

  return {
    spend,
    impressions,
    reach,
    clicks,
    ctr: impressions > 0 ? (100 * clicks) / impressions : null,
    cpc: clicks > 0 ? spend / clicks : null,
    cpm: impressions > 0 ? (1000 * spend) / impressions : null,
    videoViews2s,
    videoViews6s,
    videoViewsCompleted,
    submitForm,
    submitFormCpa: submitForm != null && submitForm > 0 ? spend / submitForm : null,
    contact,
    contactCpa: contact != null && contact > 0 ? spend / contact : null,
    conversions,
    cpa: conversions != null && conversions > 0 ? spend / conversions : null
  }
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

function tiktokSpecForDetail(
  detail: TikTokReportDetail,
  exclusiveAdvertiser: boolean,
  includeReach: boolean
): { dataLevel: string, dimensions: string[], metrics: string[] } {
  const baseMetrics = [
    'spend',
    'impressions',
    ...(includeReach ? ['reach'] : []),
    'clicks',
    'conversion',
    'video_watched_2s',
    'video_watched_6s',
    'video_views_p100',
    'submit_form',
    'contact'
  ]
  if (detail === 'account' && exclusiveAdvertiser) {
    return {
      dataLevel: 'AUCTION_ADVERTISER',
      dimensions: ['advertiser_id'],
      metrics: baseMetrics
    }
  }
  if (detail === 'adgroup') {
    return {
      dataLevel: 'AUCTION_ADGROUP',
      dimensions: ['adgroup_id'],
      metrics: ['campaign_id', 'campaign_name', 'adgroup_name', ...baseMetrics]
    }
  }
  if (detail === 'ad') {
    return {
      dataLevel: 'AUCTION_AD',
      dimensions: ['ad_id'],
      metrics: ['campaign_id', 'campaign_name', 'adgroup_id', 'adgroup_name', 'ad_name', ...baseMetrics]
    }
  }
  if (detail === 'actions') {
    return {
      dataLevel: 'AUCTION_CAMPAIGN',
      dimensions: ['campaign_id'],
      metrics: ['campaign_name', 'spend', 'conversion', 'submit_form', 'contact', 'on_web_subscribe', 'complete_payment']
    }
  }
  // 'campaign' OR shared-account 'account' (strictly filtered by campaign_ids; never sums reach)
  return {
    dataLevel: 'AUCTION_CAMPAIGN',
    dimensions: ['campaign_id'],
    metrics: ['campaign_name', ...baseMetrics]
  }
}

interface TikTokApiReportResponse {
  code: number
  message?: string
  data?: {
    list?: TikTokRawReportItem[]
    page_info?: {
      page?: number
      page_size?: number
      total_number?: number
      total_page?: number
    }
  }
}

/**
 * Fetch dealer-scoped TikTok Marketing API v1.3 insights for one contiguous window.
 *
 * - Strictly validates advertiser_id and attributed campaign_id scope on returned rows.
 * - Requests AUCTION_ADVERTISER period-unique reach ONLY when the advertiser is
 *   exclusively linked to the authenticated dealer (never reads unattributed campaigns
 *   from a shared advertiser and never sums reach across chunks/campaigns).
 */
export async function fetchTikTokReportInsights(params: {
  advertiserId: string
  accessToken: string
  detail: TikTokReportDetail
  startDate: string
  endDate: string
  campaignIds: string[]
  exclusiveAdvertiser?: boolean
  fetcher?: typeof ofetch
}): Promise<TikTokFetchResult> {
  const fetcher = params.fetcher ?? ofetch
  const advertiserId = normalizeTikTokAdvertiserId(params.advertiserId)
  const allowedIds = new Set(params.campaignIds.map(String))
  const exclusiveAdvertiser = params.exclusiveAdvertiser === true
  const useAdvertiserLevel = params.detail === 'account' && exclusiveAdvertiser

  const chunks = useAdvertiserLevel
    ? [params.campaignIds]
    : chunkArray(params.campaignIds, TIKTOK_FILTER_CHUNK_SIZE)

  // Period-unique account reach is only valid at AUCTION_ADVERTISER for an exclusive dealer.
  const reachOmittedForScope = params.detail === 'account' && !useAdvertiserLevel
  const includeReach = params.detail !== 'actions' && !reachOmittedForScope

  const spec = tiktokSpecForDetail(params.detail, useAdvertiserLevel, includeReach)
  const rows: TikTokRawReportItem[] = []
  let truncated = false

  for (const chunk of chunks) {
    let page = 1
    let totalPages = 1
    while (page <= totalPages) {
      if (page > TIKTOK_DETAIL_MAX_PAGES) {
        truncated = true
        break
      }
      const query: Record<string, string> = {
        advertiser_id: advertiserId,
        report_type: 'BASIC',
        data_level: spec.dataLevel,
        dimensions: JSON.stringify(spec.dimensions),
        metrics: JSON.stringify(spec.metrics),
        start_date: params.startDate,
        end_date: params.endDate,
        page: String(page),
        page_size: '1000'
      }
      if (!useAdvertiserLevel) {
        query.filtering = JSON.stringify([
          { field_name: 'campaign_ids', filter_type: 'IN', filter_value: JSON.stringify(chunk) }
        ])
      }

      const res = await fetcher<TikTokApiReportResponse>(`${TIKTOK_OPEN_API_BASE}/report/integrated/get/`, {
        method: 'GET',
        headers: {
          'Access-Token': params.accessToken,
          'Content-Type': 'application/json'
        },
        query,
        timeout: TIKTOK_REQUEST_TIMEOUT_MS
      })

      if (!res || res.code !== 0) {
        throw new Error(`TikTok reporting error: ${res?.message || 'unknown error'}`)
      }

      const batch = Array.isArray(res.data?.list) ? res.data.list : []
      for (const item of batch) {
        const returnedAdv = item.dimensions?.advertiser_id
        if (returnedAdv != null && String(returnedAdv) !== advertiserId) {
          throw new Error('TikTok advertiser outside report scope')
        }
        const returnedCampaign = item.dimensions?.campaign_id ?? item.metrics?.campaign_id
        if (!useAdvertiserLevel && returnedCampaign != null && !allowedIds.has(String(returnedCampaign))) {
          throw new Error('TikTok campaign outside report scope')
        }
        rows.push(item)
        if (rows.length > TIKTOK_DETAIL_MAX_ROWS) {
          rows.length = TIKTOK_DETAIL_MAX_ROWS
          truncated = true
          break
        }
      }
      if (truncated) break
      totalPages = Math.max(1, Number(res.data?.page_info?.total_page || 1))
      page++
    }
    if (truncated) break
  }

  return {
    rows,
    reachOmittedForScope,
    truncated
  }
}
