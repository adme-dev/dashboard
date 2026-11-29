import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { queryRows } from '~~/server/utils/db'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import {
  fetchTikTokReportInsights,
  mergeTikTokScopedWindows,
  parseTikTokInsightMetrics,
  type TikTokReportDetail,
  type TikTokScopeWindow
} from '~~/server/utils/tiktokClientReport'

const filters = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  detail: z.enum(['account', 'campaign', 'adgroup', 'ad', 'actions']).default('campaign'),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

interface ScopedTikTokConnection {
  id: string | null
  account_id: string | null
  account_name: string | null
  status: string | null
  access_token: string | null
  exclusive_advertiser: boolean
  windows: TikTokScopeWindow[]
}

const ACTION_DEFINITIONS = [
  { key: 'submit_form', fallbacks: ['total_submit_form', 'form'], label: 'SubmitForm' },
  { key: 'contact', fallbacks: ['total_contact'], label: 'Contact' },
  { key: 'on_web_subscribe', fallbacks: [], label: 'On-Web Subscribe' },
  { key: 'complete_payment', fallbacks: [], label: 'Complete Payment' },
  { key: 'conversion', fallbacks: [], label: 'Total Conversions' }
] as const

function metricHeaders(detail: TikTokReportDetail): string[] {
  if (detail === 'actions') {
    return ['Start date', 'End date', 'Advertiser', 'Campaign', 'Action', 'Count', 'Spend', 'Cost / action']
  }
  const entityHeaders = detail === 'account'
    ? ['Advertiser']
    : detail === 'campaign'
      ? ['Advertiser', 'Campaign']
      : detail === 'adgroup'
        ? ['Advertiser', 'Campaign', 'Ad group']
        : ['Advertiser', 'Campaign', 'Ad group', 'Ad']
  return [
    'Start date',
    'End date',
    ...entityHeaders,
    'Spend',
    'Impressions',
    'Reach',
    'Clicks',
    'Avg. CPC',
    'CTR (%)',
    'CPM',
    '2s views',
    '6s views',
    'Completed views',
    'SubmitForm',
    'Cost / SubmitForm',
    'Contact',
    'Cost / Contact',
    'Conversions',
    'Cost / conversion'
  ]
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }

  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid TikTok report dates or breakdown detail' })
  }

  const { startDate, endDate, detail, format } = parsed.data

  // Limit TikTok live API reads to the campaign IDs attributed to this dealer per month.
  const sources = await queryRows<ScopedTikTokConnection>(`
    WITH months AS (
      SELECT ms.connection_id, ms.period,
        bool_or(ms.campaign_id IS NULL) AS missing_ids,
        array_agg(DISTINCT ms.campaign_id) FILTER (WHERE ms.campaign_id IS NOT NULL) AS ids
      FROM media_spend ms
      WHERE ms.platform = 'tiktok'
        AND ms.period BETWEEN left($1, 7) AND left($2, 7)
        AND ${buildClientCondition(3)}
      GROUP BY ms.connection_id, ms.period
    ), scopes AS (
      SELECT connection_id,
        jsonb_agg(jsonb_build_object(
          'ids', ids,
          'missingIds', missing_ids,
          'start', greatest($1::date, (period || '-01')::date)::text,
          'end', least($2::date, ((period || '-01')::date + interval '1 month - 1 day')::date)::text
        )) AS windows
      FROM months
      GROUP BY connection_id
    )
    SELECT sc.id, sc.account_id, sc.account_name, sc.status, sc.access_token,
      (sc.client_id = $3 AND NOT EXISTS (
        SELECT 1 FROM ad_account_client_map acm
        LEFT JOIN agency_clients ac ON ac.name = acm.xero_client_name
          OR (NULLIF(acm.xero_client_code, '') IS NOT NULL AND ac.xero_contact_id = acm.xero_client_code)
        WHERE acm.connection_id = sc.id AND (ac.id IS NULL OR ac.id <> $3)
      )) AS exclusive_advertiser,
      scopes.windows
    FROM scopes
    LEFT JOIN social_connections sc ON sc.id = scopes.connection_id AND sc.platform = 'tiktok'
  `, [startDate, endDate, client.clientId])

  const columns = metricHeaders(detail)
  const rows: (string | number | null)[][] = []
  const notes: string[] = []
  let incomplete = false
  let reachOmittedForScope = false

  try {
    for (const source of sources) {
      if (!source.id || !source.account_id || source.status !== 'active' || !source.access_token) {
        incomplete = true
        continue
      }
      const mergedResult = mergeTikTokScopedWindows(source.windows || [])
      if (mergedResult.incomplete) incomplete = true
      if (!mergedResult.merged.length) continue

      const accountLabel = source.account_name || `Advertiser ${source.account_id}`
      for (const window of mergedResult.merged) {
        const result = await fetchTikTokReportInsights({
          advertiserId: source.account_id,
          accessToken: source.access_token,
          detail,
          startDate: window.start,
          endDate: window.end,
          campaignIds: window.ids,
          exclusiveAdvertiser: source.exclusive_advertiser
        })
        if (result.truncated) incomplete = true
        if (result.reachOmittedForScope) reachOmittedForScope = true

        if (detail === 'actions') {
          for (const item of result.rows) {
            const metrics = item.metrics || {}
            const campaignName = String(metrics.campaign_name || item.dimensions?.campaign_id || 'Unnamed campaign')
            const spend = Number(metrics.spend ?? 0) || 0
            for (const def of ACTION_DEFINITIONS) {
              const keys = [def.key, ...def.fallbacks]
              let count: number | null = null
              for (const key of keys) {
                const raw = metrics[key]
                if (raw != null && raw !== '') {
                  const parsedNum = Number(raw)
                  if (Number.isFinite(parsedNum)) {
                    count = Math.max(0, parsedNum)
                    break
                  }
                }
              }
              if (count === null || count === 0) continue
              rows.push([
                window.start,
                window.end,
                accountLabel,
                campaignName,
                def.label,
                count,
                spend,
                count > 0 ? spend / count : null
              ])
            }
          }
          continue
        }

        if (detail === 'account' && !source.exclusive_advertiser) {
          // Aggregate campaign-filtered rows into one advertiser row without summing unique reach.
          let spend = 0
          let impressions = 0
          let clicks = 0
          let v2s: number | null = null
          let v6s: number | null = null
          let v100: number | null = null
          let submitForm: number | null = null
          let contact: number | null = null
          let conversions: number | null = null
          for (const item of result.rows) {
            const m = parseTikTokInsightMetrics(item.metrics, { allowReach: false })
            spend += m.spend
            impressions += m.impressions
            clicks += m.clicks
            if (m.videoViews2s != null) v2s = (v2s ?? 0) + m.videoViews2s
            if (m.videoViews6s != null) v6s = (v6s ?? 0) + m.videoViews6s
            if (m.videoViewsCompleted != null) v100 = (v100 ?? 0) + m.videoViewsCompleted
            if (m.submitForm != null) submitForm = (submitForm ?? 0) + m.submitForm
            if (m.contact != null) contact = (contact ?? 0) + m.contact
            if (m.conversions != null) conversions = (conversions ?? 0) + m.conversions
          }
          if (result.rows.length > 0) {
            rows.push([
              window.start,
              window.end,
              accountLabel,
              spend,
              impressions,
              null,
              clicks,
              clicks > 0 ? spend / clicks : null,
              impressions > 0 ? (100 * clicks) / impressions : null,
              impressions > 0 ? (1000 * spend) / impressions : null,
              v2s,
              v6s,
              v100,
              submitForm,
              submitForm != null && submitForm > 0 ? spend / submitForm : null,
              contact,
              contact != null && contact > 0 ? spend / contact : null,
              conversions,
              conversions != null && conversions > 0 ? spend / conversions : null
            ])
          }
          continue
        }

        for (const item of result.rows) {
          const metrics = item.metrics || {}
          const parsedMetrics = parseTikTokInsightMetrics(metrics, { allowReach: !result.reachOmittedForScope })
          const entityValues = detail === 'account'
            ? [accountLabel]
            : detail === 'campaign'
              ? [accountLabel, String(metrics.campaign_name || item.dimensions?.campaign_id || 'Unnamed campaign')]
              : detail === 'adgroup'
                ? [
                    accountLabel,
                    String(metrics.campaign_name || metrics.campaign_id || 'Unnamed campaign'),
                    String(metrics.adgroup_name || item.dimensions?.adgroup_id || 'Unnamed ad group')
                  ]
                : [
                    accountLabel,
                    String(metrics.campaign_name || metrics.campaign_id || 'Unnamed campaign'),
                    String(metrics.adgroup_name || metrics.adgroup_id || 'Unnamed ad group'),
                    String(metrics.ad_name || item.dimensions?.ad_id || 'Unnamed ad')
                  ]
          rows.push([
            window.start,
            window.end,
            ...entityValues,
            parsedMetrics.spend,
            parsedMetrics.impressions,
            parsedMetrics.reach,
            parsedMetrics.clicks,
            parsedMetrics.cpc,
            parsedMetrics.ctr,
            parsedMetrics.cpm,
            parsedMetrics.videoViews2s,
            parsedMetrics.videoViews6s,
            parsedMetrics.videoViewsCompleted,
            parsedMetrics.submitForm,
            parsedMetrics.submitFormCpa,
            parsedMetrics.contact,
            parsedMetrics.contactCpa,
            parsedMetrics.conversions,
            parsedMetrics.cpa
          ])
        }
      }
    }
  } catch {
    throw createError({
      statusCode: 502,
      statusMessage: 'TikTok Ads detail unavailable. Try a shorter period or verify the advertiser connection.'
    })
  }

  if (reachOmittedForScope) {
    notes.push('Account-level period reach is omitted for shared advertiser accounts because unique reach cannot be summed across campaigns.')
  }
  if (sources.length === 0) {
    notes.push('No synced TikTok campaigns are attributed to this dealer for the selected period.')
  }

  const sortCol = columns.indexOf(detail === 'actions' ? 'Count' : 'Spend')
  rows.sort((a, b) => Number(b[sortCol] ?? 0) - Number(a[sortCol] ?? 0)
    || JSON.stringify(a).localeCompare(JSON.stringify(b), 'en-AU'))

  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  if (format === 'csv') {
    if (incomplete) {
      throw createError({ statusCode: 409, statusMessage: 'Complete export unavailable for disconnected, unmapped or truncated TikTok scopes' })
    }
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(
      event,
      'Content-Disposition',
      `attachment; filename="tiktok-${detail}-${startDate}-${endDate}.csv"`
    )
    return serializeSafeCsv(columns, rows)
  }

  return {
    columns,
    rows,
    incomplete,
    notes
  }
})
