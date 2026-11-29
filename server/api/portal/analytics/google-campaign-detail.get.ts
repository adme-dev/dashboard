import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { queryRows } from '~~/server/utils/db'
import { GOOGLE_CREDENTIAL_PROFILE_JOIN, GOOGLE_CREDENTIAL_PROFILE_SELECT } from '~~/server/utils/googleCredentialProfiles'
import { resolveGoogleReportAccountAuth, type GoogleAiMaxConnectionRow } from '~~/server/utils/googleAiMaxConnections'
import { executeGoogleAdsQuery } from '~~/server/utils/googleAds/query'
import { resolveGoogleAdsRuntimeConfig } from '~~/server/utils/spendSync'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'

const DETAIL_VALUES = ['actions', 'adGroups', 'keywords', 'searchTerms', 'devices', 'networks', 'impressionShare'] as const
type DetailType = typeof DETAIL_VALUES[number]
type ChannelType = 'PERFORMANCE_MAX' | 'SEARCH'

const filters = z.object({
  startDate: z.iso.date(), endDate: z.iso.date(),
  detail: z.enum(DETAIL_VALUES),
  channel: z.enum(['PERFORMANCE_MAX', 'SEARCH']).optional(),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

interface ScopedConnection extends GoogleAiMaxConnectionRow {
  windows: { start: string, end: string, ids: string[], missingIds?: boolean }[]
  status: string
}
interface ProviderRow {
  campaign: { id: string, name: string }
  segments?: {
    conversionActionName?: string
    externalConversionSource?: string
    searchTermMatchType?: string
    device?: string
    adNetworkType?: string
  }
  adGroup?: { name: string }
  adGroupCriterion?: { keyword?: { text: string, matchType: string } }
  searchTermView?: { searchTerm?: string, status?: string }
  campaignSearchTermView?: { searchTerm?: string }
  metrics?: Record<string, number | string>
}

const PERFORMANCE_METRICS = 'metrics.impressions, metrics.clicks, metrics.interactions, metrics.cost_micros, metrics.conversions, metrics.conversions_from_interactions_rate'
const PERFORMANCE_HEADERS = ['Spend', 'Impressions', 'Clicks', 'Interactions', 'Avg. CPC', 'CTR (%)', 'Conversions', 'Conv. rate (%)', 'Cost / conversion']

const DEVICE_LABELS: Record<string, string> = {
  MOBILE: 'Mobile',
  DESKTOP: 'Desktop',
  TABLET: 'Tablet',
  CONNECTED_TV: 'Connected TV',
  OTHER: 'Other',
  UNKNOWN: 'Unknown',
  UNSPECIFIED: 'Unspecified'
}

const NETWORK_LABELS: Record<string, string> = {
  SEARCH: 'Google Search',
  SEARCH_PARTNERS: 'Search partners',
  CONTENT: 'Display Network',
  YOUTUBE: 'YouTube',
  YOUTUBE_SEARCH: 'YouTube Search',
  YOUTUBE_WATCH: 'YouTube',
  MIXED: 'Cross-network',
  DISCOVER: 'Discover',
  GMAIL: 'Gmail',
  MAPS: 'Maps',
  GOOGLE_TV: 'Google TV',
  GOOGLE_OWNED_CHANNELS: 'Google Owned channels',
  UNKNOWN: 'Unknown',
  UNSPECIFIED: 'Unspecified'
}

function labelEnum(value: string | undefined, labels: Record<string, string>): string | null {
  if (!value) return null
  return labels[value] ?? value
}

function metricCount(metrics: Record<string, number | string> | undefined, key: string): number {
  const value = Number(metrics?.[key] ?? 0)
  return Number.isFinite(value) ? value : 0
}

function conversionRatePercent(metrics: Record<string, number | string> | undefined): number | null {
  const interactions = metricCount(metrics, 'interactions')
  if (interactions <= 0) return null
  const reported = metrics?.conversionsFromInteractionsRate
  if (reported !== undefined && reported !== null && reported !== '') {
    const parsed = Number(reported)
    if (Number.isFinite(parsed)) return parsed * 100
  }
  const conversions = metricCount(metrics, 'conversions')
  return (100 * conversions) / interactions
}

function impressionSharePercent(
  metrics: Record<string, number | string> | undefined,
  key: 'searchImpressionShare' | 'searchBudgetLostImpressionShare' | 'searchRankLostImpressionShare'
): number | string | null {
  const raw = metrics?.[key]
  if (raw === undefined || raw === null || raw === '') return null
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  if (key === 'searchImpressionShare') return parsed < 0.1 ? '< 10%' : parsed * 100
  return parsed > 0.9 ? '> 90%' : parsed * 100
}

function selectClause(detail: DetailType, channel: ChannelType): string {
  switch (detail) {
    case 'actions':
      return 'segments.conversion_action_name, segments.external_conversion_source, metrics.conversions, metrics.all_conversions FROM campaign'
    case 'adGroups':
      return `ad_group.name, ${PERFORMANCE_METRICS}, metrics.all_conversions, metrics.phone_calls, metrics.search_impression_share, metrics.search_rank_lost_impression_share FROM ad_group`
    case 'keywords':
      return `ad_group.name, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ${PERFORMANCE_METRICS} FROM keyword_view`
    case 'searchTerms':
      return channel === 'SEARCH'
        ? `ad_group.name, search_term_view.search_term, search_term_view.status, segments.search_term_match_type, ${PERFORMANCE_METRICS} FROM search_term_view`
        : `campaign_search_term_view.search_term, ${PERFORMANCE_METRICS} FROM campaign_search_term_view`
    case 'devices':
      return channel === 'SEARCH'
        ? `segments.device, ${PERFORMANCE_METRICS}, metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share FROM campaign`
        : `segments.device, ${PERFORMANCE_METRICS} FROM campaign`
    case 'networks':
      return `segments.ad_network_type, ${PERFORMANCE_METRICS} FROM campaign`
    case 'impressionShare':
      return `${PERFORMANCE_METRICS}, metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share FROM campaign`
  }
}

function detailHeaders(detail: DetailType, channel: ChannelType): string[] {
  switch (detail) {
    case 'actions':
      return ['Campaign', 'Conversion action', 'Data source', 'Conversions', 'All conversions']
    case 'adGroups':
      return ['Campaign', 'Ad group', ...PERFORMANCE_HEADERS, 'All conversions', 'Phone calls', 'Search impr. share (%)', 'Rank lost IS (%)']
    case 'keywords':
      return ['Campaign', 'Ad group', 'Keyword', 'Match type', ...PERFORMANCE_HEADERS]
    case 'searchTerms':
      return channel === 'SEARCH'
        ? ['Campaign', 'Ad group', 'Search term', 'Match type', 'Status', ...PERFORMANCE_HEADERS]
        : ['Campaign', 'Search term', ...PERFORMANCE_HEADERS]
    case 'devices':
      return channel === 'SEARCH'
        ? ['Campaign', 'Device', ...PERFORMANCE_HEADERS, 'Search impr. share (%)', 'Budget lost IS (%)', 'Rank lost IS (%)']
        : ['Campaign', 'Device', ...PERFORMANCE_HEADERS]
    case 'networks':
      return ['Campaign', 'Network', ...PERFORMANCE_HEADERS]
    case 'impressionShare':
      return ['Campaign', ...PERFORMANCE_HEADERS, 'Search impr. share (%)', 'Budget lost IS (%)', 'Rank lost IS (%)']
  }
}

function detailNotes(detail: DetailType, channel: ChannelType): string[] {
  switch (detail) {
    case 'actions':
      return ['Conversion actions do not include an interaction denominator in Google Ads, so conversion rate is omitted.']
    case 'adGroups':
      return ['Conversion rate uses Google Ads interactions and remains blank when interactions are zero. Budget-lost impression share is campaign-level only in Google Ads; ad groups report search impression share and rank-lost share where available.']
    case 'keywords':
      return ['Conversion rate uses Google Ads interactions and remains blank when interactions are zero. Google Ads does not report search impression share at keyword grain.']
    case 'searchTerms':
      return channel === 'PERFORMANCE_MAX'
        ? ['Google exposes limited campaign-level search-term reporting for Performance Max and omits low-volume queries under privacy thresholds. Conversion rate uses Google Ads interactions and remains blank when interactions are zero.']
        : ['Google omits low-volume search terms under privacy thresholds. Conversion rate uses Google Ads interactions and remains blank when interactions are zero.']
    case 'devices':
      return channel === 'SEARCH'
        ? ['Conversion rate uses Google Ads interactions and remains blank when interactions are zero. Search impression share below 10% is reported by Google as < 10%, lost share above 90% as > 90%, and unavailable values remain blank.']
        : ['Conversion rate uses Google Ads interactions (including non-click ad interactions) and remains blank when interactions are zero. Search impression share is not reported by device for Performance Max.']
    case 'networks':
      return ['Conversion rate uses Google Ads interactions and remains blank when interactions are zero. Google Ads does not support search impression share segmented by network.']
    case 'impressionShare':
      return channel === 'SEARCH'
        ? ['Conversion rate uses Google Ads interactions and remains blank when interactions are zero. Search impression share below 10% is reported by Google as < 10%, lost share above 90% as > 90%, and unavailable values remain blank.']
        : ['Conversion rate uses Google Ads interactions (including non-click ad interactions) and remains blank when interactions are zero. Google reports Performance Max search impression share only where Search and Shopping eligibility meets thresholds; unavailable values remain blank.']
  }
}

function performanceValues(metrics: Record<string, number | string> | undefined): (number | null)[] {
  const impressions = metricCount(metrics, 'impressions')
  const clicks = metricCount(metrics, 'clicks')
  const interactions = metricCount(metrics, 'interactions')
  const spend = metricCount(metrics, 'costMicros') / 1e6
  const conversions = metricCount(metrics, 'conversions')
  return [
    spend,
    impressions,
    clicks,
    interactions,
    clicks > 0 ? spend / clicks : null,
    impressions > 0 ? (100 * clicks) / impressions : null,
    conversions,
    conversionRatePercent(metrics),
    conversions > 0 ? spend / conversions : null
  ]
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  const input = filters.safeParse(getQuery(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: 'Invalid report dates or detail' })
  const { startDate, endDate, detail, format } = input.data
  const channel: ChannelType = input.data.channel ?? (detail === 'actions' ? 'PERFORMANCE_MAX' : 'SEARCH')
  if ((detail === 'adGroups' || detail === 'keywords') && channel !== 'SEARCH') {
    throw createError({ statusCode: 400, statusMessage: 'Select Search for keyword or ad group detail' })
  }
  // A connection can serve multiple dealers. Limit Google reads to the campaign IDs
  // attributed to this client in each stored month, even when dates span a reassignment.
  const sources = await queryRows<ScopedConnection>(`
    WITH months AS (
      SELECT ms.connection_id, ms.period, bool_or(ms.campaign_id IS NULL) AS missing_ids, array_agg(DISTINCT ms.campaign_id) FILTER (WHERE ms.campaign_id IS NOT NULL) AS ids
      FROM media_spend ms WHERE ms.platform = 'google_ads' AND ms.campaign_type = $4
        AND ms.period BETWEEN left($1,7) AND left($2,7) AND ${buildClientCondition(3)}
      GROUP BY ms.connection_id, ms.period
    ), scopes AS (
      SELECT connection_id, jsonb_agg(jsonb_build_object(
        'ids', ids, 'missingIds', missing_ids, 'start', greatest($1::date, (period || '-01')::date)::text,
        'end', least($2::date, ((period || '-01')::date + interval '1 month - 1 day')::date)::text)) AS windows
      FROM months GROUP BY connection_id
    )
    SELECT sc.id, sc.account_id, sc.account_name, sc.metadata, sc.status, sc.access_token,
      sc.refresh_token, sc.token_expires_at, scopes.windows, ${GOOGLE_CREDENTIAL_PROFILE_SELECT}
    FROM scopes LEFT JOIN social_connections sc ON sc.id = scopes.connection_id AND sc.platform = 'google'
    ${GOOGLE_CREDENTIAL_PROFILE_JOIN}
  `, [startDate, endDate, client.clientId, channel])
  const config = resolveGoogleAdsRuntimeConfig(undefined, event)
  const headers = detailHeaders(detail, channel)
  const notes = detailNotes(detail, channel)
  const rows: (number | string | null)[][] = []
  let incomplete = false
  try {
    for (const source of sources) {
      if (source.status !== 'active') {
        incomplete = true
        continue
      }
      const conditions = source.windows.filter((w) => {
        if (w.missingIds) incomplete = true
        if (w.ids?.length) return true
        incomplete = true
        return false
      }).map((w) => {
        if (!w.ids.every(id => typeof id === 'string' && /^\d+$/.test(id))) throw new Error('Invalid campaign scope')
        return w
      })
      // GAQL does not accept OR across disjoint scopes. Combine only adjacent
      // months with identical campaign membership, and label each returned interval.
      const windows: ScopedConnection['windows'] = []
      for (const w of conditions.sort((a, b) => a.start.localeCompare(b.start))) {
        w.ids.sort()
        const last = windows.at(-1)
        if (last && Date.parse(w.start) - Date.parse(last.end) === 86400000 && last.ids.join(',') === w.ids.join(',')) last.end = w.end
        else windows.push(w)
      }
      if (!windows.length) continue
      const auth = await resolveGoogleReportAccountAuth(source, config)
      for (const w of windows) {
        const result = await executeGoogleAdsQuery<ProviderRow>({
          auth: { ...auth, developerToken: config.googleDeveloperToken }, customerId: source.account_id,
          maxRows: 10000, retries: 1,
          query: `SELECT campaign.id, campaign.name, ${selectClause(detail, channel)}
            WHERE campaign.advertising_channel_type = '${channel}' AND campaign.id IN (${w.ids.join(',')})
            AND segments.date BETWEEN '${w.start}' AND '${w.end}'`
        })
        if (result.more) throw new Error('Detail exceeds response limit')
        for (const r of result.rows) {
          if (!w.ids.includes(String(r.campaign.id))) throw new Error('Campaign outside report scope')
          let values: (number | string | null | undefined)[]
          switch (detail) {
            case 'actions':
              values = [
                r.segments?.conversionActionName,
                r.segments?.externalConversionSource,
                metricCount(r.metrics, 'conversions'),
                metricCount(r.metrics, 'allConversions')
              ]
              break
            case 'adGroups':
              values = [
                r.adGroup?.name,
                ...performanceValues(r.metrics),
                metricCount(r.metrics, 'allConversions'),
                metricCount(r.metrics, 'phoneCalls'),
                impressionSharePercent(r.metrics, 'searchImpressionShare'),
                impressionSharePercent(r.metrics, 'searchRankLostImpressionShare')
              ]
              break
            case 'keywords':
              values = [
                r.adGroup?.name,
                r.adGroupCriterion?.keyword?.text,
                r.adGroupCriterion?.keyword?.matchType,
                ...performanceValues(r.metrics)
              ]
              break
            case 'searchTerms':
              values = channel === 'SEARCH'
                ? [
                    r.adGroup?.name,
                    r.searchTermView?.searchTerm,
                    r.segments?.searchTermMatchType,
                    r.searchTermView?.status,
                    ...performanceValues(r.metrics)
                  ]
                : [
                    r.campaignSearchTermView?.searchTerm,
                    ...performanceValues(r.metrics)
                  ]
              break
            case 'devices':
              values = [
                labelEnum(r.segments?.device, DEVICE_LABELS),
                ...performanceValues(r.metrics),
                ...(channel === 'SEARCH'
                  ? [
                      impressionSharePercent(r.metrics, 'searchImpressionShare'),
                      impressionSharePercent(r.metrics, 'searchBudgetLostImpressionShare'),
                      impressionSharePercent(r.metrics, 'searchRankLostImpressionShare')
                    ]
                  : [])
              ]
              break
            case 'networks':
              values = [
                labelEnum(r.segments?.adNetworkType, NETWORK_LABELS),
                ...performanceValues(r.metrics)
              ]
              break
            case 'impressionShare':
              values = [
                ...performanceValues(r.metrics),
                impressionSharePercent(r.metrics, 'searchImpressionShare'),
                impressionSharePercent(r.metrics, 'searchBudgetLostImpressionShare'),
                impressionSharePercent(r.metrics, 'searchRankLostImpressionShare')
              ]
              break
          }
          rows.push([w.start, w.end, r.campaign.name ?? null, ...values.map(v => v ?? null)])
        }
      }
    }
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'Google detail unavailable. Try a shorter period or check the account connection.' })
  }
  const columns = ['Start date', 'End date', ...headers]
  const sortColumn = columns.indexOf(detail === 'actions' ? 'Conversions' : 'Spend')
  rows.sort((a, b) => Number(b[sortColumn]) - Number(a[sortColumn])
    || JSON.stringify(a).localeCompare(JSON.stringify(b), 'en-AU'))
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  if (format === 'csv') {
    if (incomplete) throw createError({ statusCode: 409, statusMessage: 'Complete export unavailable for disconnected or unmapped campaigns' })
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(event, 'Content-Disposition', `attachment; filename="google-${channel.toLowerCase()}-${detail}-${startDate}-${endDate}.csv"`)
    return serializeSafeCsv(columns, rows)
  }
  return { columns, rows, incomplete, notes }
})
