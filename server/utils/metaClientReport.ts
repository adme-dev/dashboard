import { ofetch } from 'ofetch'
import { extractConversions, extractRevenue } from '~~/server/utils/metaClient'

export const META_GRAPH_BASE = 'https://graph.facebook.com/v25.0'
export const META_DETAIL_MAX_PAGES = 10
export const META_DETAIL_MAX_ROWS = 5000
export const META_CAMPAIGN_FALLBACK_MAX_IDS = 25
export const META_CAMPAIGN_FALLBACK_CONCURRENCY = 3
export const META_FILTER_CHUNK_SIZE = 50
// Meta enforces a 13-month (~394 day) history window when requesting reach with breakdowns.
export const META_BREAKDOWN_REACH_MAX_DAYS = 394

export type MetaReportDetail = 'account' | 'campaign' | 'adset' | 'ad' | 'placement' | 'actions'

export interface MetaSyncedCampaignSnapshot {
  campaign_id: string
  campaign_name?: string | null
  account_currency?: string | null
  spend?: string | number | null
  impressions?: string | number | null
  reach?: string | number | null
  frequency?: string | number | null
  clicks?: string | number | null
  inline_link_clicks?: string | number | null
  landing_page_views?: string | number | null
  video_views?: string | number | null
  video_thruplay?: string | number | null
  actions?: MetaActionEntry[] | null
  action_values?: MetaActionEntry[] | null
  video_thruplay_watched_actions?: MetaActionEntry[] | null
}

export interface MetaSyncedAccountSnapshot {
  account_name?: string | null
  account_currency?: string | null
  campaign_ids_key?: string | null
  spend?: string | number | null
  impressions?: string | number | null
  reach?: string | number | null
  frequency?: string | number | null
  clicks?: string | number | null
  inline_link_clicks?: string | number | null
  landing_page_views?: string | number | null
  video_views?: string | number | null
  video_thruplay?: string | number | null
  actions?: MetaActionEntry[] | null
  action_values?: MetaActionEntry[] | null
  video_thruplay_watched_actions?: MetaActionEntry[] | null
}

export interface MetaScopeWindow {
  start: string
  end: string
  ids: string[]
  missingIds?: boolean
  /** Stored (synced) Meta delivery inside this window, used to tell a genuine zero from a live-read gap. */
  storedSpend?: number
  storedImpressions?: number
  /** Stored monthly media_spend total for full-month snapshot reconciliation. */
  storedMonthlySpend?: number
  /** Verified exact-scope account-level monthly snapshot for this full month. */
  syncedAccount?: MetaSyncedAccountSnapshot | null
  /** Verified complete per-campaign monthly snapshots for every campaign ID in this full month. */
  syncedCampaigns?: MetaSyncedCampaignSnapshot[] | null
  /** Verified full-month landing-page views total when every campaign row was synced. */
  syncedLandingPageViews?: number | null
}

/** True when XeroFlow has stored Meta delivery for this window, so an empty live read is a gap rather than zero. */
export function hasStoredMetaDelivery(window: MetaScopeWindow): boolean {
  return Number(window.storedSpend ?? 0) > 0 || Number(window.storedImpressions ?? 0) > 0
}

export interface MetaActionEntry {
  'action_type': string
  'value'?: string
  '7d_click'?: string
  '1d_view'?: string
  [key: string]: string | undefined
}

export interface MetaRawInsightRow {
  account_id?: string
  account_name?: string
  account_currency?: string
  campaign_id?: string
  campaign_name?: string
  adset_id?: string
  adset_name?: string
  ad_id?: string
  ad_name?: string
  publisher_platform?: string
  platform_position?: string
  date_start?: string
  date_stop?: string
  spend?: string
  impressions?: string
  clicks?: string
  inline_link_clicks?: string
  reach?: string
  frequency?: string
  actions?: MetaActionEntry[]
  action_values?: MetaActionEntry[]
  video_thruplay_watched_actions?: MetaActionEntry[]
}

export interface MetaParsedMetrics {
  spend: number
  impressions: number
  reach: number | null
  frequency: number | null
  allClicks: number
  linkClicks: number
  allCtr: number | null
  linkCtr: number | null
  allCpc: number | null
  linkCpc: number | null
  cpm: number | null
  landingPageViews: number
  videoViews3s: number
  thruPlay: number
  metaLeads: number
  metaCpl: number | null
  metaConversions: number
  revenue: number | null
}

export interface MetaFetchResult {
  rows: MetaRawInsightRow[]
  usedCampaignFallback: boolean
  truncatedFallback: boolean
  reachOmittedForHistoryLimit: boolean
}

export interface MetaUnavailableField {
  field: string
  reason: string
}

export const STORED_META_UNAVAILABLE_FIELDS: MetaUnavailableField[] = [
  {
    field: 'Link clicks, Link CTR & Link CPC',
    reason: 'Stored daily_spend rows record Meta all clicks only. Open a live Meta breakdown tab for link clicks versus all clicks.'
  },
  {
    field: 'Period reach & frequency',
    reason: 'Unique reach cannot be summed from daily rows. Open a live Meta breakdown tab for period-unique reach and frequency.'
  },
  {
    field: 'Landing page views, 3s video views & ThruPlay',
    reason: 'Stored daily_spend rows do not capture video or landing-page actions. Open a live Meta breakdown tab for supported metrics.'
  },
  {
    field: 'Ad set, ad, placement & action attribution windows',
    reason: 'Stored records are synced at campaign and day grain. Open the live Ad sets, Ads, Placements or Actions tabs for deeper granularity.'
  }
]

const LEAD_ACTION_FAMILY = [
  'lead',
  'onsite_conversion.lead_grouped',
  'offsite_conversion.fb_pixel_lead'
] as const

const PUBLISHER_PLATFORM_LABELS: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  messenger: 'Messenger',
  audience_network: 'Audience Network',
  threads: 'Threads',
  whatsapp: 'WhatsApp',
  unknown: 'Unknown'
}

const PLATFORM_POSITION_LABELS: Record<string, string> = {
  feed: 'Feed',
  story: 'Stories',
  reels: 'Reels',
  reels_overlay: 'Reels Overlay',
  an_classic: 'Audience Network Classic',
  instant_article: 'Instant Article',
  marketplace: 'Marketplace',
  search: 'Search',
  video_feeds: 'Video Feeds',
  right_hand_column: 'Right Column',
  instagram_explore: 'Explore',
  instagram_explore_grid_home: 'Explore Home',
  instagram_profile_feed: 'Profile Feed',
  instagram_profile_reels: 'Profile Reels',
  instagram_reels: 'Reels',
  instagram_stories: 'Stories',
  instagram_search: 'Search',
  facebook_reels: 'Reels',
  facebook_reels_overlay: 'Reels Overlay',
  facebook_stories: 'Stories',
  instream_video: 'In-Stream Video',
  rewarded_video: 'Rewarded Video',
  messenger_inbox: 'Inbox',
  messenger_stories: 'Stories',
  biz_disco_feed: 'Business Explore',
  profile_feed: 'Profile Feed',
  unknown: 'Unknown'
}

const ACTION_LABELS: Record<string, string> = {
  'lead': 'Lead (aggregate)',
  'onsite_conversion.lead_grouped': 'On-Facebook lead',
  'offsite_conversion.fb_pixel_lead': 'Website pixel lead',
  'landing_page_view': 'Landing page view',
  'link_click': 'Link click',
  'video_view': '3-second video view',
  'thruplay': 'ThruPlay (15s / complete)',
  'omni_purchase': 'Purchase (omni)',
  'purchase': 'Purchase',
  'offsite_conversion.fb_pixel_purchase': 'Website pixel purchase',
  'post_engagement': 'Post engagement',
  'page_engagement': 'Page engagement',
  'post_reaction': 'Post reaction',
  'comment': 'Comment',
  'post': 'Share',
  'onsite_conversion.post_save': 'Post save',
  'onsite_conversion.messaging_conversation_started_7d': 'Messaging conversation started'
}

/**
 * Confirmed zero-delivery receipts for Meta ad accounts owned by a dealer.
 * Reuses migration 523 `reporting_zero_delivery_receipts` without altering its schema.
 */
export function confirmedMetaDeliverySql(client: string, start: string, end: string): string {
  return `SELECT DISTINCT greatest(r.first_day, ${start})::text AS start,
             least(r.last_day, ${end})::text AS "end"
           FROM reporting_zero_delivery_receipts r
              JOIN social_connections sc ON sc.id = r.connection_id AND sc.client_id = r.client_id
                AND sc.account_id = r.account_id AND sc.platform = 'meta'
              WHERE r.client_id = ${client} AND r.first_day <= ${end} AND r.last_day >= ${start}
                AND NOT EXISTS (SELECT 1 FROM media_spend ms JOIN daily_spend ds ON ds.media_spend_id = ms.id
                  WHERE ms.connection_id = r.connection_id AND ms.platform = 'meta'
                    AND ds.spend_date BETWEEN r.first_day AND r.last_day
                    AND (ds.spend > 0 OR ds.clicks > 0 OR ds.impressions > 0))`
}

export function normalizeCurrencyCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const code = raw.trim().toUpperCase()
  return /^[A-Z]{3}$/.test(code) ? code : null
}

export function formatMetaActId(accountId: string, metadata?: Record<string, unknown> | null): string {
  const raw = typeof metadata?.actId === 'string' && metadata.actId.trim()
    ? metadata.actId.trim()
    : String(accountId || '').trim()
  const normalized = raw.startsWith('act_') ? raw : `act_${raw}`
  if (!/^act_\d+$/.test(normalized)) {
    throw new Error('Invalid Meta ad account scope')
  }
  return normalized
}

export function isMetaTokenExpired(tokenExpiresAt: string | Date | null | undefined, nowMs = Date.now()): boolean {
  if (!tokenExpiresAt) return false
  const parsed = tokenExpiresAt instanceof Date ? tokenExpiresAt.getTime() : Date.parse(String(tokenExpiresAt))
  return Number.isFinite(parsed) && parsed <= nowMs
}

/**
 * Combine adjacent monthly scopes ONLY when their dealer-attributed campaign ID
 * membership is identical. Never merge across a reassignment boundary.
 */
export function mergeScopedWindows(windows: MetaScopeWindow[]): {
  merged: MetaScopeWindow[]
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
        throw new Error('Invalid Meta campaign scope')
      }
      const scoped: MetaScopeWindow = { start: w.start, end: w.end, ids: uniqueIds }
      if (w.storedSpend != null) scoped.storedSpend = Number(w.storedSpend) || 0
      if (w.storedImpressions != null) scoped.storedImpressions = Number(w.storedImpressions) || 0
      if (w.storedMonthlySpend != null) scoped.storedMonthlySpend = Number(w.storedMonthlySpend) || 0
      if (w.syncedAccount != null) scoped.syncedAccount = w.syncedAccount
      if (Array.isArray(w.syncedCampaigns)) scoped.syncedCampaigns = w.syncedCampaigns
      if (w.syncedLandingPageViews != null) scoped.syncedLandingPageViews = Number(w.syncedLandingPageViews)
      return scoped
    })
    .sort((a, b) => a.start.localeCompare(b.start))

  const merged: MetaScopeWindow[] = []
  for (const w of valid) {
    const last = merged.at(-1)
    if (
      last
      && Date.parse(w.start) - Date.parse(last.end) === 86400000
      && last.ids.join(',') === w.ids.join(',')
    ) {
      last.end = w.end
      if (w.storedSpend != null || last.storedSpend != null) {
        last.storedSpend = (last.storedSpend ?? 0) + (w.storedSpend ?? 0)
      }
      if (w.storedImpressions != null || last.storedImpressions != null) {
        last.storedImpressions = (last.storedImpressions ?? 0) + (w.storedImpressions ?? 0)
      }
      if (w.storedMonthlySpend != null || last.storedMonthlySpend != null) {
        last.storedMonthlySpend = (last.storedMonthlySpend ?? 0) + (w.storedMonthlySpend ?? 0)
      }
      // Monthly snapshots only apply to one full calendar month; never sum reach across months.
      delete last.syncedAccount
      delete last.syncedCampaigns
      delete last.syncedLandingPageViews
    } else {
      merged.push({ ...w })
    }
  }
  return { merged, incomplete }
}

export function formatPublisherPlatform(raw?: string | null): string {
  if (!raw) return 'Unknown'
  const key = raw.trim().toLowerCase()
  return PUBLISHER_PLATFORM_LABELS[key] || raw.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

export function formatPlatformPosition(raw?: string | null): string {
  if (!raw) return 'Unknown'
  const key = raw.trim().toLowerCase()
  return PLATFORM_POSITION_LABELS[key] || raw.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

export function formatMetaActionLabel(actionType: string): string {
  const key = actionType.trim().toLowerCase()
  return ACTION_LABELS[key] || actionType.replace(/[._]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

function parseFinite(value: string | number | null | undefined): number | null {
  if (value == null || value === '') return null
  const num = typeof value === 'number' ? value : Number.parseFloat(String(value))
  return Number.isFinite(num) ? num : null
}

function spendCents(value: string | number | null | undefined): number {
  return Math.round((parseFinite(value) ?? 0) * 100)
}

/** Spend-sync field set. Rich fields (reach, inline_link_clicks, ThruPlay) are omitted because that shape returns empty from some egress paths. */
const SYNC_CAMPAIGN_INSIGHT_FIELDS = 'campaign_id,campaign_name,spend,impressions,clicks,actions,action_values'
const SYNC_ACCOUNT_INSIGHT_FIELDS = 'account_id,account_name,account_currency,spend,impressions,reach,frequency,clicks,actions,action_values'

export function extractActionValue(actions: MetaActionEntry[] | undefined, actionType: string): number {
  if (!Array.isArray(actions)) return 0
  const found = actions.find(a => a.action_type === actionType)
  const parsed = parseFinite(found?.value)
  return parsed != null ? Math.max(0, parsed) : 0
}

/**
 * Extract Meta-reported leads without double-counting overlapping aggregate and
 * leaf lead action types (lead vs onsite_conversion.lead_grouped vs fb_pixel_lead).
 */
export function extractMetaLeads(actions?: MetaActionEntry[]): number {
  if (!Array.isArray(actions)) return 0
  const values = actions
    .filter(a => (LEAD_ACTION_FAMILY as readonly string[]).includes(a.action_type))
    .map(a => parseFinite(a.value))
    .filter((v): v is number => v != null)
  return values.length > 0 ? Math.max(0, ...values) : 0
}

export function extractThruPlay(thruplayActions?: MetaActionEntry[]): number {
  if (!Array.isArray(thruplayActions)) return 0
  const match = thruplayActions.find(a => a.action_type === 'video_view') ?? thruplayActions[0]
  const parsed = parseFinite(match?.value)
  return parsed != null ? Math.max(0, parsed) : 0
}

export function parseMetaInsightMetrics(
  row: MetaRawInsightRow,
  options: { allowReach?: boolean } = {}
): MetaParsedMetrics {
  const allowReach = options.allowReach !== false
  const spend = Math.max(0, parseFinite(row.spend) ?? 0)
  const impressions = Math.max(0, parseFinite(row.impressions) ?? 0)
  const allClicks = Math.max(0, parseFinite(row.clicks) ?? 0)
  const inlineLink = parseFinite(row.inline_link_clicks)
  const linkClicks = inlineLink != null
    ? Math.max(0, inlineLink)
    : extractActionValue(row.actions, 'link_click')

  const rawReach = allowReach ? parseFinite(row.reach) : null
  const reach = rawReach != null && rawReach >= 0 ? rawReach : null
  const rawFrequency = allowReach ? parseFinite(row.frequency) : null
  const frequency = reach != null && reach > 0
    ? (rawFrequency != null ? rawFrequency : impressions / reach)
    : null

  const landingPageViews = extractActionValue(row.actions, 'landing_page_view')
  const videoViews3s = extractActionValue(row.actions, 'video_view')
  const thruPlay = extractThruPlay(row.video_thruplay_watched_actions)
  const metaLeads = extractMetaLeads(row.actions)
  const metaConversions = extractConversions(row.actions as Array<{ action_type: string, value: string }> | undefined)
  const rev = extractRevenue(row.action_values as Array<{ action_type: string, value: string }> | undefined)

  return {
    spend,
    impressions,
    reach,
    frequency,
    allClicks,
    linkClicks,
    allCtr: impressions > 0 ? (100 * allClicks) / impressions : null,
    linkCtr: impressions > 0 ? (100 * linkClicks) / impressions : null,
    allCpc: allClicks > 0 ? spend / allClicks : null,
    linkCpc: linkClicks > 0 ? spend / linkClicks : null,
    cpm: impressions > 0 ? (1000 * spend) / impressions : null,
    landingPageViews,
    videoViews3s,
    thruPlay,
    metaLeads,
    metaCpl: metaLeads > 0 ? spend / metaLeads : null,
    metaConversions,
    revenue: rev > 0 ? rev : null
  }
}

export function isBeyondMetaBreakdownReachLimit(startDate: string, nowMs = Date.now()): boolean {
  const startMs = Date.parse(startDate)
  if (!Number.isFinite(startMs)) return false
  return nowMs - startMs > META_BREAKDOWN_REACH_MAX_DAYS * 86400000
}

function buildMetaFields(detail: MetaReportDetail, includeReach: boolean): string {
  if (detail === 'actions') {
    return 'account_currency,campaign_id,campaign_name,actions,action_values,video_thruplay_watched_actions'
  }
  const entityFields: Record<Exclude<MetaReportDetail, 'actions'>, string> = {
    account: 'account_id,account_name,account_currency',
    campaign: 'account_currency,campaign_id,campaign_name',
    adset: 'account_currency,campaign_id,campaign_name,adset_id,adset_name',
    ad: 'account_currency,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name',
    placement: 'account_currency,campaign_id,campaign_name'
  }
  const metricFields = [
    'spend',
    'impressions',
    ...(includeReach ? ['reach', 'frequency'] : []),
    'clicks',
    'inline_link_clicks',
    'actions',
    'action_values',
    'video_thruplay_watched_actions'
  ]
  return `${entityFields[detail]},${metricFields.join(',')}`
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

function isBreakdownReachHistoryError(err: unknown): boolean {
  const e = err as { data?: { error?: { message?: string, error_subcode?: number } }, message?: string }
  const msg = String(e?.data?.error?.message || e?.message || '').toLowerCase()
  return msg.includes('reach') && (msg.includes('13 months') || msg.includes('394') || msg.includes('breakdown') || msg.includes('date'))
}

async function fetchPaginatedInsights(
  endpoint: string,
  query: Record<string, string>,
  fetcher: typeof ofetch
): Promise<MetaRawInsightRow[]> {
  const rows: MetaRawInsightRow[] = []
  let url: string | null = endpoint
  let pages = 0

  while (url) {
    if (pages >= META_DETAIL_MAX_PAGES) {
      throw new Error('Meta detail exceeds pagination limit')
    }
    const response: { data?: MetaRawInsightRow[], paging?: { next?: string } } = await fetcher(url, {
      method: 'GET',
      query: pages === 0 ? query : undefined
    })
    pages++
    const batch = Array.isArray(response?.data) ? response.data : []
    rows.push(...batch)
    if (rows.length > META_DETAIL_MAX_ROWS) {
      throw new Error('Meta detail exceeds response row limit')
    }
    const nextUrl = response?.paging?.next || null
    if (nextUrl) {
      let parsedNext: URL
      try {
        parsedNext = new URL(nextUrl)
      } catch {
        throw new Error('Invalid Meta pagination URL')
      }
      if (parsedNext.protocol !== 'https:' || parsedNext.hostname !== 'graph.facebook.com') {
        throw new Error('Untrusted Meta pagination host')
      }
    }
    url = nextUrl
  }

  return rows
}

/**
 * Fetch dealer-scoped Meta Marketing API v25.0 insights for one contiguous window.
 *
 * - Always filters by the exact dealer-attributed `campaign.id` list.
 * - Verifies every returned row containing `campaign_id` belongs to `campaignIds`.
 * - Falls back to bounded `/{campaignId}/insights` reads if Meta returns an empty
 *   account-level collection under a restricted app access tier.
 * - If that is also empty, retries once with the spend-sync query shape: an
 *   unfiltered campaign insights read, then keeps only this dealer's campaigns.
 *   Account-level reach is used only when that campaign set is exactly the
 *   dealer's set and the account spend matches those campaigns.
 * - Omits `reach,frequency` cleanly when requesting placement breakdowns beyond
 *   Meta's 13-month historical breakdown reach limit.
 */
export async function fetchMetaReportInsights(params: {
  actId: string
  accessToken: string
  detail: MetaReportDetail
  since: string
  until: string
  campaignIds: string[]
  nowMs?: number
  fetcher?: typeof ofetch
}): Promise<MetaFetchResult> {
  const fetcher = params.fetcher ?? ofetch
  const allowedIds = new Set(params.campaignIds)
  const level = params.detail === 'placement' || params.detail === 'actions'
    ? 'campaign'
    : params.detail

  let includeReach = params.detail !== 'actions'
  let reachOmittedForHistoryLimit = false
  if (params.detail === 'placement' && isBeyondMetaBreakdownReachLimit(params.since, params.nowMs)) {
    includeReach = false
    reachOmittedForHistoryLimit = true
  }

  const chunks = chunkArray(params.campaignIds, META_FILTER_CHUNK_SIZE)
  // Account-level reach cannot be summed across chunks; omit reach if >1 chunk.
  if (params.detail === 'account' && chunks.length > 1) {
    includeReach = false
  }

  const runAccountQuery = async (withReach: boolean): Promise<MetaRawInsightRow[]> => {
    const collected: MetaRawInsightRow[] = []
    for (const chunk of chunks) {
      const query: Record<string, string> = {
        level,
        fields: buildMetaFields(params.detail, withReach),
        time_range: JSON.stringify({ since: params.since, until: params.until }),
        filtering: JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: chunk }]),
        limit: '500',
        access_token: params.accessToken
      }
      if (params.detail === 'placement') {
        query.breakdowns = 'publisher_platform,platform_position'
      }
      if (params.detail === 'actions') {
        query.action_attribution_windows = JSON.stringify(['default', '7d_click', '1d_view'])
      }
      const batch = await fetchPaginatedInsights(`${META_GRAPH_BASE}/${params.actId}/insights`, query, fetcher)
      collected.push(...batch)
    }
    return collected
  }

  let rows: MetaRawInsightRow[]
  try {
    rows = await runAccountQuery(includeReach)
  } catch (err) {
    if (params.detail === 'placement' && includeReach && isBreakdownReachHistoryError(err)) {
      includeReach = false
      reachOmittedForHistoryLimit = true
      rows = await runAccountQuery(false)
    } else {
      throw err
    }
  }

  let usedCampaignFallback = false
  let truncatedFallback = false

  // Bounded campaign-node fallback for restricted Meta app access tiers that
  // return HTTP 200 + empty array on /{actId}/insights from datacenter egress.
  if (rows.length === 0 && params.campaignIds.length > 0) {
    const fallbackLevel = params.detail === 'account' ? 'campaign' : level
    const fallbackIncludeReach = params.detail === 'account' ? false : includeReach
    const targetIds = params.campaignIds.slice(0, META_CAMPAIGN_FALLBACK_MAX_IDS)
    truncatedFallback = params.campaignIds.length > META_CAMPAIGN_FALLBACK_MAX_IDS

    // Campaign-node reads are independent; run them with bounded concurrency so a
    // dealer with many campaigns does not wait on N sequential Graph round trips.
    const fetchCampaignNode = async (campaignId: string): Promise<MetaRawInsightRow[]> => {
      const query: Record<string, string> = {
        level: fallbackLevel,
        fields: buildMetaFields(params.detail === 'account' ? 'campaign' : params.detail, fallbackIncludeReach),
        time_range: JSON.stringify({ since: params.since, until: params.until }),
        limit: '500',
        access_token: params.accessToken
      }
      if (params.detail === 'placement') {
        query.breakdowns = 'publisher_platform,platform_position'
      }
      if (params.detail === 'actions') {
        query.action_attribution_windows = JSON.stringify(['default', '7d_click', '1d_view'])
      }
      const batch = await fetchPaginatedInsights(`${META_GRAPH_BASE}/${campaignId}/insights`, query, fetcher)
      return batch.map(item => ({
        ...item,
        campaign_id: item.campaign_id || campaignId
      }))
    }
    const perCampaign: MetaRawInsightRow[][] = new Array(targetIds.length)
    let cursor = 0
    let failed = false
    const workers = Array.from({ length: Math.min(META_CAMPAIGN_FALLBACK_CONCURRENCY, targetIds.length) }, async () => {
      // Stop issuing Graph reads once any read has failed; the request fails anyway.
      while (!failed && cursor < targetIds.length) {
        const index = cursor++
        try {
          perCampaign[index] = await fetchCampaignNode(targetIds[index]!)
        } catch (err) {
          failed = true
          throw err
        }
      }
    })
    await Promise.all(workers)
    // Preserve campaign-ID order so output stays deterministic.
    const fallbackRows = perCampaign.flat()
    if (fallbackRows.length > 0) {
      rows = fallbackRows
      usedCampaignFallback = true
    }
  }

  // Spend sync reads this same account with an unfiltered campaign query and no
  // reach / inline_link_clicks / ThruPlay fields. Some accounts return HTTP 200
  // with an empty body for the filtered report query and the rich campaign-node
  // reads, then return rows for the sync shape. Keep only this dealer's campaigns.
  // Account-wide reach is allowed only when that unfiltered campaign set is exactly
  // the dealer's campaign set. Matching spend is not enough to prove the account
  // has no other campaigns.
  const syncShapeDetail = params.detail === 'account' || params.detail === 'campaign' || params.detail === 'actions'
  let exclusiveCampaignCoverage = false
  if (rows.length === 0 && params.campaignIds.length > 0 && syncShapeDetail) {
    try {
      const query: Record<string, string> = {
        level: 'campaign',
        fields: SYNC_CAMPAIGN_INSIGHT_FIELDS,
        time_range: JSON.stringify({ since: params.since, until: params.until }),
        limit: '500',
        access_token: params.accessToken
      }
      if (params.detail === 'actions') {
        query.action_attribution_windows = JSON.stringify(['default', '7d_click', '1d_view'])
      }
      const unfiltered = await fetchPaginatedInsights(`${META_GRAPH_BASE}/${params.actId}/insights`, query, fetcher)
      const returnedIds = new Set(
        unfiltered
          .map(item => item.campaign_id == null ? '' : String(item.campaign_id))
          .filter(id => id.length > 0)
      )
      exclusiveCampaignCoverage = returnedIds.size === allowedIds.size
        && [...allowedIds].every(id => returnedIds.has(id))
      const scoped = unfiltered.filter(item => item.campaign_id != null && allowedIds.has(String(item.campaign_id)))
      if (scoped.length > 0) {
        rows = scoped
        usedCampaignFallback = true
      }
    } catch {
      // A failed retry stays an empty live read, which the caller reports as a gap.
    }
  }

  // Account-level insights can stay an empty HTTP 200 from datacenter egress even
  // with the spend-sync field set. Spend sync then reads each known campaign node
  // with that narrower field set, and those reads are what filled the stored rows.
  // This is not an exclusive account campaign set, so period reach stays omitted.
  if (rows.length === 0 && params.campaignIds.length > 0 && syncShapeDetail) {
    const targetIds = params.campaignIds.slice(0, META_CAMPAIGN_FALLBACK_MAX_IDS)
    truncatedFallback = truncatedFallback || params.campaignIds.length > META_CAMPAIGN_FALLBACK_MAX_IDS
    const fetchLeanCampaign = async (campaignId: string): Promise<MetaRawInsightRow[]> => {
      const query: Record<string, string> = {
        level: 'campaign',
        fields: 'campaign_id,campaign_name,date_start,date_stop,spend,impressions,clicks,actions,action_values',
        time_range: JSON.stringify({ since: params.since, until: params.until }),
        limit: '500',
        access_token: params.accessToken
      }
      if (params.detail === 'actions') {
        query.action_attribution_windows = JSON.stringify(['default', '7d_click', '1d_view'])
      }
      const batch = await fetchPaginatedInsights(`${META_GRAPH_BASE}/${campaignId}/insights`, query, fetcher)
      return batch.map(item => ({
        ...item,
        campaign_id: item.campaign_id || campaignId
      }))
    }
    const perCampaign: MetaRawInsightRow[][] = new Array(targetIds.length)
    let cursor = 0
    const workers = Array.from({ length: Math.min(META_CAMPAIGN_FALLBACK_CONCURRENCY, targetIds.length) }, async () => {
      while (cursor < targetIds.length) {
        const index = cursor++
        try {
          perCampaign[index] = await fetchLeanCampaign(targetIds[index]!)
        } catch {
          perCampaign[index] = []
        }
      }
    })
    await Promise.all(workers)
    const leanRows = perCampaign.flat()
    if (leanRows.length > 0) {
      rows = leanRows
      usedCampaignFallback = true
    }
  }

  // Period reach is account-scoped. Use one unfiltered account row only when the
  // unfiltered campaign list is exactly this dealer's campaigns, then check that
  // the account spend matches those campaigns. Campaign reach is never summed.
  if (params.detail === 'account' && usedCampaignFallback && exclusiveCampaignCoverage && rows.length > 0 && rows.every(row => parseFinite(row.reach) == null)) {
    try {
      const accountRows = await fetchPaginatedInsights(`${META_GRAPH_BASE}/${params.actId}/insights`, {
        level: 'account',
        fields: SYNC_ACCOUNT_INSIGHT_FIELDS,
        time_range: JSON.stringify({ since: params.since, until: params.until }),
        limit: '500',
        access_token: params.accessToken
      }, fetcher)
      const accountRow = accountRows.length === 1 ? accountRows[0] : null
      const dealerCents = rows.reduce((sum, row) => sum + spendCents(row.spend), 0)
      const accountReach = accountRow ? parseFinite(accountRow.reach) : null
      const accountId = accountRow?.account_id
      const accountMatches = accountId == null
        || (String(accountId).startsWith('act_') ? String(accountId) : `act_${accountId}`) === params.actId
      if (
        accountRow
        && accountMatches
        && accountReach != null
        && accountReach >= 0
        && Array.isArray(accountRow.actions)
        && parseFinite(accountRow.spend) != null
        && parseFinite(accountRow.impressions) != null
        && parseFinite(accountRow.clicks) != null
        && Math.abs(spendCents(accountRow.spend) - dealerCents) <= 1
      ) {
        rows = [accountRow]
        usedCampaignFallback = false
      }
    } catch {
      // Campaign rows remain. The caller omits period reach instead of summing it.
    }
  }

  // Strictly enforce dealer scope on every returned row that carries account_id or campaign_id.
  for (const row of rows) {
    if (row.account_id != null) {
      const normalizedAccountId = String(row.account_id).startsWith('act_')
        ? String(row.account_id)
        : `act_${row.account_id}`
      if (normalizedAccountId !== params.actId) {
        throw new Error('Meta account outside report scope')
      }
    }
    if (row.campaign_id != null && !allowedIds.has(String(row.campaign_id))) {
      throw new Error('Meta campaign outside report scope')
    }
  }

  return {
    rows,
    usedCampaignFallback,
    truncatedFallback,
    reachOmittedForHistoryLimit
  }
}

/** True when `start`..`end` is exactly one complete calendar month (YYYY-MM-01..monthEnd). */
export function isFullCalendarMonth(start: string, end: string): boolean {
  if (!/^\d{4}-\d{2}-01$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return false
  if (start.slice(0, 7) !== end.slice(0, 7)) return false
  const year = Number(start.slice(0, 4))
  const month = Number(start.slice(5, 7))
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return false
  const expectedEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
  return end === expectedEnd
}

function snapshotToRawInsightRow(
  snap: MetaSyncedAccountSnapshot | MetaSyncedCampaignSnapshot
): MetaRawInsightRow {
  const row: MetaRawInsightRow = {}
  if ('account_name' in snap && snap.account_name) row.account_name = snap.account_name
  if ('campaign_id' in snap && snap.campaign_id) row.campaign_id = String(snap.campaign_id)
  if ('campaign_name' in snap && snap.campaign_name) row.campaign_name = snap.campaign_name
  if (snap.account_currency) row.account_currency = snap.account_currency
  if (snap.spend != null) row.spend = String(snap.spend)
  if (snap.impressions != null) row.impressions = String(snap.impressions)
  if (snap.reach != null) row.reach = String(snap.reach)
  if (snap.frequency != null) row.frequency = String(snap.frequency)
  if (snap.clicks != null) row.clicks = String(snap.clicks)
  if (snap.inline_link_clicks != null) row.inline_link_clicks = String(snap.inline_link_clicks)

  if (Array.isArray(snap.actions)) {
    row.actions = snap.actions
  } else {
    const synthetic: MetaActionEntry[] = []
    if (snap.landing_page_views != null) {
      synthetic.push({ action_type: 'landing_page_view', value: String(snap.landing_page_views) })
    }
    if (snap.video_views != null) {
      synthetic.push({ action_type: 'video_view', value: String(snap.video_views) })
    }
    if (synthetic.length > 0) row.actions = synthetic
  }

  if (Array.isArray(snap.action_values)) {
    row.action_values = snap.action_values
  }

  if (Array.isArray(snap.video_thruplay_watched_actions)) {
    row.video_thruplay_watched_actions = snap.video_thruplay_watched_actions
  } else if (snap.video_thruplay != null && (parseFinite(snap.video_thruplay) ?? 0) > 0) {
    row.video_thruplay_watched_actions = [{ action_type: 'video_view', value: String(snap.video_thruplay) }]
  }

  return row
}

function validateSyncedCampaigns(
  window: MetaScopeWindow,
  sortedIds: string[],
  expectedSpend: number
): MetaSyncedCampaignSnapshot[] | null {
  const list = window.syncedCampaigns
  if (!Array.isArray(list) || list.length !== sortedIds.length) return null
  const byId = new Map<string, MetaSyncedCampaignSnapshot>()
  for (const item of list) {
    const id = item?.campaign_id == null ? '' : String(item.campaign_id).trim()
    if (!id || byId.has(id)) return null
    byId.set(id, item)
  }
  const ordered: MetaSyncedCampaignSnapshot[] = []
  for (const id of sortedIds) {
    const match = byId.get(id)
    if (!match) return null
    ordered.push(match)
  }
  const totalCents = ordered.reduce((sum, item) => sum + spendCents(item.spend), 0)
  const tolerance = Math.max(1, sortedIds.length)
  if (Math.abs(totalCents - spendCents(expectedSpend)) > tolerance) return null
  return ordered
}

export interface SyncedMetaDetailFallback {
  rows: MetaRawInsightRow[]
  usedCampaignFallback: boolean
}

/**
 * Resolve verified synced monthly Meta insights when a live Graph read returns
 * empty despite stored delivery (e.g. Cloudflare datacenter egress under Meta's
 * development_access tier).
 *
 * Guarantees:
 * - Only activates for a single complete calendar month (never partial or multi-month).
 * - Preserves exact dealer-attributed campaign ownership (`window.ids`).
 * - Never sums campaign reach to fabricate account reach (uses an exact-scope
 *   account snapshot when available, or marks `usedCampaignFallback = true` so
 *   the caller aggregates additive metrics only and omits period reach).
 * - Requires spend reconciliation against stored delivery before accepting rows.
 */
export function resolveSyncedMetaDetailFallback(
  detail: MetaReportDetail,
  window: MetaScopeWindow
): SyncedMetaDetailFallback | null {
  if (detail !== 'account' && detail !== 'campaign' && detail !== 'actions') return null
  if (!isFullCalendarMonth(window.start, window.end)) return null
  const sortedIds = [...new Set((window.ids || []).map(id => String(id).trim()).filter(Boolean))].sort()
  if (sortedIds.length === 0) return null

  const expectedSpend = window.storedMonthlySpend ?? window.storedSpend
  if (expectedSpend == null || !Number.isFinite(expectedSpend)) return null
  const tolerance = Math.max(1, sortedIds.length)
  const expectedKey = sortedIds.join(',')

  if (detail === 'account') {
    const snap = window.syncedAccount
    if (snap) {
      const keyMatches = snap.campaign_ids_key == null || snap.campaign_ids_key === expectedKey
      const spendVal = parseFinite(snap.spend)
      const imprVal = parseFinite(snap.impressions)
      const clicksVal = parseFinite(snap.clicks)
      if (
        keyMatches
        && spendVal != null
        && imprVal != null
        && clicksVal != null
        && Math.abs(spendCents(spendVal) - spendCents(expectedSpend)) <= tolerance
      ) {
        return {
          rows: [snapshotToRawInsightRow(snap)],
          usedCampaignFallback: false
        }
      }
    }

    // No exact-scope account snapshot: fall back to additive campaign rows ONLY
    // (usedCampaignFallback = true guarantees the caller omits period reach).
    const verified = validateSyncedCampaigns(window, sortedIds, expectedSpend)
    if (!verified) return null
    return {
      rows: verified.map(snapshotToRawInsightRow),
      usedCampaignFallback: true
    }
  }

  const verified = validateSyncedCampaigns(window, sortedIds, expectedSpend)
  if (!verified) return null
  if (detail === 'actions' && !verified.every(item => Array.isArray(item.actions))) {
    return null
  }
  return {
    rows: verified.map(snapshotToRawInsightRow),
    usedCampaignFallback: false
  }
}

/**
 * Resolve verified monthly landing-page views for the 6-month audience trajectory
 * when live Meta egress returns empty despite stored delivery.
 */
export function resolveSyncedMetaLandingPageViews(window: MetaScopeWindow): number | null {
  if (!isFullCalendarMonth(window.start, window.end)) return null
  const sortedIds = [...new Set((window.ids || []).map(id => String(id).trim()).filter(Boolean))].sort()
  if (sortedIds.length === 0) return null

  const expectedSpend = window.storedMonthlySpend ?? window.storedSpend
  if (expectedSpend == null || !Number.isFinite(expectedSpend)) return null
  const tolerance = Math.max(1, sortedIds.length)
  const expectedKey = sortedIds.join(',')

  const snap = window.syncedAccount
  if (snap) {
    const keyMatches = snap.campaign_ids_key == null || snap.campaign_ids_key === expectedKey
    const spendVal = parseFinite(snap.spend)
    if (keyMatches && spendVal != null && Math.abs(spendCents(spendVal) - spendCents(expectedSpend)) <= tolerance) {
      const lpv = parseFinite(snap.landing_page_views)
        ?? (Array.isArray(snap.actions) ? extractActionValue(snap.actions, 'landing_page_view') : null)
      if (lpv != null && lpv >= 0) return Math.max(0, lpv)
    }
  }

  const syncedLpv = parseFinite(window.syncedLandingPageViews)
  if (syncedLpv != null && syncedLpv >= 0) {
    return Math.max(0, syncedLpv)
  }

  const verified = validateSyncedCampaigns(window, sortedIds, expectedSpend)
  if (!verified) return null
  return verified.reduce((sum, item) => sum + parseMetaInsightMetrics(snapshotToRawInsightRow(item), { allowReach: false }).landingPageViews, 0)
}
