import { verifiedMetaLeadSplit, type MetaLeadSplit } from '~~/server/utils/metaLeadSplit'
import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { queryRows } from '~~/server/utils/db'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import {
  fetchMetaReportInsights,
  formatMetaActId,
  formatMetaActionLabel,
  formatPlatformPosition,
  formatPublisherPlatform,
  hasStoredMetaDelivery,
  isMetaTokenExpired,
  mergeScopedWindows,
  META_CAMPAIGN_FALLBACK_MAX_IDS,
  normalizeCurrencyCode,
  parseMetaInsightMetrics,
  resolveSyncedMetaDetailFallback,
  type MetaActionEntry,
  type MetaParsedMetrics,
  type MetaRawInsightRow,
  type MetaReportDetail,
  type MetaScopeWindow,
  type MetaUnavailableField
} from '~~/server/utils/metaClientReport'

const FULL_MONTH_SQL = `($1::date <= (ms.period || '-01')::date
  AND $2::date >= ((ms.period || '-01')::date + interval '1 month - 1 day')::date)`

const filters = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  detail: z.enum(['account', 'campaign', 'adset', 'ad', 'placement', 'actions']),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

interface ScopedMetaConnection {
  id: string | null
  account_id: string | null
  account_name: string | null
  metadata: Record<string, unknown> | null
  status: string | null
  access_token: string | null
  token_expires_at: string | Date | null
  stored_split?: MetaLeadSplit | null
  windows: MetaScopeWindow[]
}

// A window can open three campaign fallback requests. Two windows keep the
// per-request Graph concurrency bounded while preserving monthly ownership.
async function* readScopedWindows(windows: MetaScopeWindow[], actId: string, accessToken: string, detail: MetaReportDetail) {
  const batchSize = 2
  for (let i = 0; i < windows.length; i += batchSize) {
    const batch = windows.slice(i, i + batchSize)
    const reads = await Promise.all(batch.map(async window => ({
      window,
      result: await fetchMetaReportInsights({
        actId, accessToken, detail, since: window.start, until: window.end, campaignIds: window.ids
      })
    })))
    yield* reads
  }
}

const METRIC_COLUMNS = [
  'Spend',
  'Impressions',
  'Period reach',
  'Frequency',
  'All clicks',
  'Link clicks',
  'All-click CTR (%)',
  'Link CTR (%)',
  'CPC (all clicks)',
  'CPC (link clicks)',
  'CPM',
  'Landing page views',
  '3s video views',
  'ThruPlay',
  'Meta leads',
  'Meta CPL'
]

function columnsForDetail(detail: MetaReportDetail): string[] {
  if (detail === 'actions') {
    return [
      'Start date',
      'End date',
      'Account',
      'Currency',
      'Campaign',
      'Action',
      'Action type',
      'Default attribution',
      '7d click',
      '1d view',
      'Action value'
    ]
  }
  const dimensions: Record<Exclude<MetaReportDetail, 'actions'>, string[]> = {
    account: ['Account', 'Currency'],
    campaign: ['Account', 'Currency', 'Campaign'],
    adset: ['Account', 'Currency', 'Campaign', 'Ad set'],
    ad: ['Account', 'Currency', 'Campaign', 'Ad set', 'Ad'],
    placement: ['Account', 'Currency', 'Campaign', 'Platform', 'Placement']
  }
  return ['Start date', 'End date', ...dimensions[detail], ...METRIC_COLUMNS]
}

function metricCells(m: MetaParsedMetrics): (number | null)[] {
  return [
    m.spend,
    m.impressions,
    m.reach,
    m.frequency,
    m.allClicks,
    m.linkClicks,
    m.allCtr,
    m.linkCtr,
    m.allCpc,
    m.linkCpc,
    m.cpm,
    m.landingPageViews,
    m.videoViews3s,
    m.thruPlay,
    m.metaLeads,
    m.metaCpl
  ]
}

function parseOptionalCount(raw: string | undefined): number | null {
  if (raw == null || raw === '') return null
  const num = Number.parseFloat(raw)
  return Number.isFinite(num) ? num : null
}

function aggregateAdditiveMetrics(rows: MetaRawInsightRow[]): MetaParsedMetrics {
  let spend = 0
  let impressions = 0
  let allClicks = 0
  let linkClicks = 0
  let landingPageViews = 0
  let videoViews3s = 0
  let thruPlay = 0
  let metaLeads = 0
  let metaConversions = 0
  let revenue = 0

  for (const row of rows) {
    const m = parseMetaInsightMetrics(row, { allowReach: false })
    spend += m.spend
    impressions += m.impressions
    allClicks += m.allClicks
    linkClicks += m.linkClicks
    landingPageViews += m.landingPageViews
    videoViews3s += m.videoViews3s
    thruPlay += m.thruPlay
    metaLeads += m.metaLeads
    metaConversions += m.metaConversions
    revenue += m.revenue ?? 0
  }

  return {
    spend,
    impressions,
    reach: null,
    frequency: null,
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
    revenue: revenue > 0 ? revenue : null
  }
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }

  const input = filters.safeParse(getQuery(event))
  if (!input.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Meta report dates or detail level' })
  }

  const { startDate, endDate, detail, format } = input.data

  // A Meta ad account connection can serve multiple dealers. Restrict every live
  // Graph API read to the exact campaign IDs attributed to this dealer per month.
  const sources = await queryRows<ScopedMetaConnection>(`
    WITH months AS (
      SELECT ms.connection_id, ms.period,
        bool_or(ms.campaign_id IS NULL) AS missing_ids,
        (${FULL_MONTH_SQL}) AS is_full_month,
        CASE WHEN ${FULL_MONTH_SQL} AND COUNT(*) = COUNT(DISTINCT ms.campaign_id)
          AND COUNT(*) = COUNT(ms.meta_onsite_leads) AND COUNT(*) = COUNT(ms.meta_website_leads)
          THEN jsonb_build_object('onsite', SUM(ms.meta_onsite_leads), 'website', SUM(ms.meta_website_leads))
          END AS stored_split,
        array_agg(DISTINCT ms.campaign_id ORDER BY ms.campaign_id) FILTER (WHERE ms.campaign_id IS NOT NULL) AS ids,
        array_to_string(array_agg(DISTINCT ms.campaign_id ORDER BY ms.campaign_id) FILTER (WHERE ms.campaign_id IS NOT NULL), ',') AS campaign_ids_key,
        -- Stored delivery inside the requested dates. Daily rows are exact; a
        -- month without daily rows counts its monthly totals only when the
        -- request covers that whole month (otherwise delivery is unknown → 0,
        -- so a genuine zero in a partial window is never relabelled a gap).
        COALESCE(SUM(CASE WHEN d.has_daily THEN d.spend WHEN ${FULL_MONTH_SQL} THEN ms.actual_spend ELSE 0 END), 0) AS stored_spend,
        COALESCE(SUM(CASE WHEN d.has_daily THEN d.impressions WHEN ${FULL_MONTH_SQL} THEN ms.impressions ELSE 0 END), 0) AS stored_impressions,
        CASE WHEN ${FULL_MONTH_SQL} THEN COALESCE(SUM(ms.actual_spend), 0) END AS stored_monthly_spend,
        CASE WHEN ${FULL_MONTH_SQL}
              AND COUNT(*) > 0
              AND COUNT(*) = COUNT(DISTINCT ms.campaign_id)
              AND COUNT(*) = COUNT(ms.meta_detail_synced_at)
             THEN jsonb_agg(jsonb_build_object(
               'campaign_id', ms.campaign_id,
               'campaign_name', ms.campaign_name,
               'account_currency', ms.meta_account_currency,
               'spend', ms.actual_spend,
               'impressions', ms.impressions,
               'reach', ms.reach,
               'frequency', ms.frequency,
               'clicks', ms.clicks,
               'inline_link_clicks', ms.link_clicks,
               'landing_page_views', ms.landing_page_views,
               'video_views', ms.video_views,
               'video_thruplay', ms.video_thruplay,
               'actions', ms.meta_actions,
               'action_values', ms.meta_action_values,
               'video_thruplay_watched_actions', ms.meta_thruplay_actions
             ) ORDER BY ms.campaign_id)
        END AS synced_campaigns
      FROM media_spend ms
      LEFT JOIN LATERAL (
        SELECT COUNT(*) > 0 AS has_daily,
          SUM(ds.spend) FILTER (WHERE ds.spend_date BETWEEN $1::date AND $2::date) AS spend,
          SUM(ds.impressions) FILTER (WHERE ds.spend_date BETWEEN $1::date AND $2::date) AS impressions
        FROM daily_spend ds WHERE ds.media_spend_id = ms.id
      ) d ON true
      WHERE ms.platform = 'meta'
        AND ms.period BETWEEN left($1::text, 7) AND left($2::text, 7)
        AND ${buildClientCondition(3)}
      GROUP BY ms.connection_id, ms.period
    ), scopes AS (
      SELECT m.connection_id, CASE WHEN COUNT(*) = 1 THEN (jsonb_agg(m.stored_split)->0) END AS stored_split,
        jsonb_agg(jsonb_build_object(
        'ids', m.ids,
        'missingIds', m.missing_ids,
        'storedSpend', m.stored_spend,
        'storedImpressions', m.stored_impressions,
        'storedMonthlySpend', m.stored_monthly_spend,
        'syncedCampaigns', m.synced_campaigns,
        'syncedAccount', CASE WHEN m.is_full_month AND NOT m.missing_ids AND snap.id IS NOT NULL THEN jsonb_build_object(
          'account_name', snap.account_name,
          'account_currency', snap.account_currency,
          'campaign_ids_key', snap.campaign_ids_key,
          'spend', snap.spend,
          'impressions', snap.impressions,
          'reach', snap.reach,
          'frequency', snap.frequency,
          'clicks', snap.clicks,
          'inline_link_clicks', snap.link_clicks,
          'landing_page_views', snap.landing_page_views,
          'video_views', snap.video_views,
          'video_thruplay', snap.video_thruplay,
          'actions', snap.actions,
          'action_values', snap.action_values,
          'video_thruplay_watched_actions', snap.thruplay_actions
        ) END,
        'start', greatest($1::date, (m.period || '-01')::date)::text,
        'end', least($2::date, ((m.period || '-01')::date + interval '1 month - 1 day')::date)::text
      )) AS windows
      FROM months m
      LEFT JOIN meta_monthly_account_snapshots snap
        ON snap.connection_id = m.connection_id
       AND snap.period = m.period
       AND snap.campaign_ids_key = m.campaign_ids_key
      GROUP BY m.connection_id
    )
    SELECT sc.id, sc.account_id, sc.account_name, sc.metadata, sc.status,
      sc.access_token, sc.token_expires_at, scopes.windows, scopes.stored_split
    FROM scopes
    LEFT JOIN social_connections sc ON sc.id = scopes.connection_id AND sc.platform = 'meta'
  `, [startDate, endDate, client.clientId])

  const monthEnd = new Date(Date.UTC(Number(startDate.slice(0, 4)), Number(startDate.slice(5, 7)), 0)).toISOString().slice(0, 10)
  const storedSplit = detail === 'actions' && startDate.endsWith('-01') && endDate === monthEnd && sources.length
    && sources.every(source => source.id && source.stored_split)
    ? sources.reduce((total, source) => ({
        onsite: total.onsite + source.stored_split!.onsite,
        website: total.website + source.stored_split!.website
      }), { onsite: 0, website: 0 })
    : null
  const columns = columnsForDetail(detail)
  const rows: (number | string | null)[][] = []
  const unavailableByField = new Map<string, string>()
  const coverageNotes = new Set<string>()
  const observedCurrencies = new Set<string>()
  let splitVerified = false
  let invalidSplit = false
  const leadSplit = { onsite: 0, website: 0 }
  let incomplete = false
  // Live Graph reads that came back empty although stored delivery exists.
  let liveDetailUnavailable = false
  let usedSyncedSnapshot = false
  let usedSyncedActions = false

  const addUnavailable = (field: string, reason: string) => {
    if (!unavailableByField.has(field)) {
      unavailableByField.set(field, reason)
    }
  }

  const resolveRowCurrency = (rowCurrency: string | undefined, fallbackMetadata: Record<string, unknown> | null): string | null => {
    const resolved = normalizeCurrencyCode(rowCurrency) ?? normalizeCurrencyCode(fallbackMetadata?.currency)
    if (resolved) observedCurrencies.add(resolved)
    return resolved
  }

  if (sources.length === 0) {
    coverageNotes.add('No synced Meta campaigns were attributed to this dealer in the selected period.')
  } else if (sources.length > 1 && detail !== 'actions') {
    coverageNotes.add('Period-unique reach and frequency are reported per Meta ad account and cannot be summed across accounts.')
  }

  try {
    for (const source of sources) {
      const accountLabel = source.account_name || source.account_id || 'Unlinked Meta account'
      if (!source.id || !source.account_id) {
        incomplete = true
        coverageNotes.add('Some stored Meta spend rows are not linked to a Meta ad account connection.')
        continue
      }
      if (source.status !== 'active') {
        incomplete = true
        coverageNotes.add(`Meta account ${accountLabel} is disconnected or inactive; reconnect to load live detail.`)
        continue
      }
      if (!source.access_token || isMetaTokenExpired(source.token_expires_at)) {
        incomplete = true
        coverageNotes.add(`Meta access token for ${accountLabel} is missing or expired; reconnect to load live detail.`)
        continue
      }

      const { merged: windows, incomplete: scopeIncomplete } = mergeScopedWindows(source.windows || [])
      if (scopeIncomplete) {
        incomplete = true
        coverageNotes.add(`Some stored Meta rows in ${accountLabel} lack campaign IDs and are omitted from live detail.`)
      }
      if (!windows.length) continue
      if (windows.length > 1 && detail !== 'actions') {
        coverageNotes.add(`Campaign attribution in ${accountLabel} changed during this period; rows are split by historical scope window so period-unique reach is not summed across scopes.`)
      }

      const actId = formatMetaActId(source.account_id, source.metadata)

      for await (const { window: w, result } of readScopedWindows(windows, actId, source.access_token, detail)) {
        if (result.rows.length === 0 && hasStoredMetaDelivery(w)) {
          const syncedFallback = resolveSyncedMetaDetailFallback(detail, w)
          if (syncedFallback) {
            result.rows = syncedFallback.rows
            result.usedCampaignFallback = syncedFallback.usedCampaignFallback
            result.truncatedFallback = false
            usedSyncedSnapshot = true
            if (detail === 'actions') usedSyncedActions = true
            coverageNotes.add(`Live Meta egress returned no rows for ${accountLabel} (${w.start} to ${w.end}); showing verified synced monthly Meta insights for the attributed campaigns.`)
          } else {
            // Meta answered 200 with no rows, but XeroFlow holds synced delivery for
            // these exact campaigns and dates: this is a live-read gap, not zero.
            incomplete = true
            liveDetailUnavailable = true
            coverageNotes.add(`Meta did not return live detail for ${accountLabel} (${w.start} to ${w.end}) although recorded Meta delivery exists for these campaigns. Live breakdowns are unavailable for this period; the stored campaign totals remain the reported figures.`)
            continue
          }
        }

        if (result.truncatedFallback) {
          incomplete = true
          coverageNotes.add(`Live Meta fallback for ${accountLabel} was capped at ${META_CAMPAIGN_FALLBACK_MAX_IDS} campaigns.`)
        }

        if (result.reachOmittedForHistoryLimit) {
          addUnavailable(
            'Period reach & frequency',
            'Meta Marketing API does not return reach with placement breakdowns for dates older than 13 months.'
          )
        }

        if (detail === 'account') {
          if (result.rows.length === 0) continue
          const aggregatedFromParts = result.usedCampaignFallback || result.rows.length > 1
          if (aggregatedFromParts) {
            addUnavailable(
              'Period reach & frequency',
              result.usedCampaignFallback
                ? 'Account-level insights were unavailable under the current Meta app access tier; period-unique reach cannot be summed from campaign reads.'
                : 'Period-unique reach cannot be summed across chunked campaign filters (>50 campaigns).'
            )
            const rowCurrency = resolveRowCurrency(result.rows.find(r => r.account_currency)?.account_currency, source.metadata)
            const metrics = aggregateAdditiveMetrics(result.rows)
            rows.push([w.start, w.end, accountLabel, rowCurrency, ...metricCells(metrics)])
          } else {
            const firstRow = result.rows[0]!
            const rowCurrency = resolveRowCurrency(firstRow.account_currency, source.metadata)
            const metrics = parseMetaInsightMetrics(firstRow, { allowReach: true })
            rows.push([w.start, w.end, firstRow.account_name || accountLabel, rowCurrency, ...metricCells(metrics)])
          }
          continue
        }

        if (detail === 'actions') {
          for (const r of result.rows) {
            const rowCurrency = resolveRowCurrency(r.account_currency, source.metadata)
            const campaignName = r.campaign_name || r.campaign_id || 'Unnamed campaign'
            const split = verifiedMetaLeadSplit(r.actions)
            if (!split) invalidSplit = true
            else {
              splitVerified = true
              leadSplit.onsite += split.onsite
              leadSplit.website += split.website
            }
            const valueByType = new Map<string, number>()
            for (const av of r.action_values || []) {
              const parsedVal = parseOptionalCount(av.value)
              if (av.action_type && parsedVal != null) {
                valueByType.set(av.action_type, parsedVal)
              }
            }
            for (const action of r.actions || []) {
              if (!action.action_type) continue
              rows.push([
                w.start,
                w.end,
                accountLabel,
                rowCurrency,
                campaignName,
                formatMetaActionLabel(action.action_type),
                action.action_type,
                parseOptionalCount(action.value),
                parseOptionalCount(action['7d_click']),
                parseOptionalCount(action['1d_view']),
                valueByType.get(action.action_type) ?? null
              ])
            }
            const thruEntry: MetaActionEntry | undefined = r.video_thruplay_watched_actions?.find(a => a.action_type === 'video_view')
              ?? r.video_thruplay_watched_actions?.[0]
            if (thruEntry) {
              rows.push([
                w.start,
                w.end,
                accountLabel,
                rowCurrency,
                campaignName,
                formatMetaActionLabel('thruplay'),
                'video_thruplay_watched_actions',
                parseOptionalCount(thruEntry.value),
                parseOptionalCount(thruEntry['7d_click']),
                parseOptionalCount(thruEntry['1d_view']),
                null
              ])
            }
          }
          continue
        }

        for (const r of result.rows) {
          const rowCurrency = resolveRowCurrency(r.account_currency, source.metadata)
          const metrics = parseMetaInsightMetrics(r, { allowReach: !result.reachOmittedForHistoryLimit })
          const campaignName = r.campaign_name || r.campaign_id || 'Unnamed campaign'
          if (detail === 'campaign') {
            rows.push([w.start, w.end, accountLabel, rowCurrency, campaignName, ...metricCells(metrics)])
          } else if (detail === 'adset') {
            rows.push([
              w.start,
              w.end,
              accountLabel,
              rowCurrency,
              campaignName,
              r.adset_name || r.adset_id || 'Unnamed ad set',
              ...metricCells(metrics)
            ])
          } else if (detail === 'ad') {
            rows.push([
              w.start,
              w.end,
              accountLabel,
              rowCurrency,
              campaignName,
              r.adset_name || r.adset_id || 'Unnamed ad set',
              r.ad_name || r.ad_id || 'Unnamed ad',
              ...metricCells(metrics)
            ])
          } else if (detail === 'placement') {
            rows.push([
              w.start,
              w.end,
              accountLabel,
              rowCurrency,
              campaignName,
              formatPublisherPlatform(r.publisher_platform),
              formatPlatformPosition(r.platform_position),
              ...metricCells(metrics)
            ])
          }
        }
      }
    }
  } catch {
    if (!storedSplit || format === 'csv') {
      throw createError({ statusCode: 502, statusMessage: 'Meta detail unavailable. Try a shorter period or check the Meta account connection.' })
    }
    incomplete = true
    liveDetailUnavailable = true
    coverageNotes.add('Live Meta detail could not be refreshed.')
  }
  const sortColumn = columns.indexOf(detail === 'actions' ? 'Default attribution' : 'Spend')
  rows.sort((a, b) => Number(b[sortColumn] ?? -1) - Number(a[sortColumn] ?? -1)
    || JSON.stringify(a).localeCompare(JSON.stringify(b), 'en-AU'))

  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  if (format === 'csv') {
    if (incomplete) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Complete export unavailable for disconnected, expired, or unmapped Meta campaigns'
      })
    }
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(event, 'Content-Disposition', `attachment; filename="meta-${detail}-${startDate}-${endDate}.csv"`)
    return serializeSafeCsv(columns, rows)
  }

  const currencies = [...observedCurrencies].sort()
  if (currencies.length > 1) {
    coverageNotes.add(`Multiple Meta account currencies detected (${currencies.join(', ')}); compare monetary figures per row currency only.`)
  } else if (currencies.length === 1 && currencies[0] !== 'AUD') {
    coverageNotes.add(`Meta account reports in ${currencies[0]} rather than AUD.`)
  }

  const unavailableFields: MetaUnavailableField[] = [...unavailableByField.entries()]
    .map(([field, reason]) => ({ field, reason }))

  const liveSplit = splitVerified && !invalidSplit && !incomplete && !liveDetailUnavailable ? leadSplit : null
  const fallback = !invalidSplit && incomplete ? storedSplit : null
  if (fallback) coverageNotes.add('The lead split uses verified synced campaign-month actions.')
  return {
    detail,
    columns,
    rows,
    incomplete,
    liveDetailUnavailable,
    startDate, endDate,
    leadSplit: liveSplit ?? fallback,
    leadSplitSource: liveSplit
      ? (usedSyncedActions ? 'synced_campaign_month' : 'live_meta')
      : fallback
        ? 'synced_campaign_month'
        : null,
    source: usedSyncedSnapshot ? ('synced_monthly_snapshot' as const) : ('live_meta' as const),
    currency: currencies.length === 1 ? currencies[0] : null,
    currencies,
    attributionNote: detail === 'actions'
      ? 'Meta actions show default, 7-day click and 1-day view attribution windows separately from XeroFlow CRM leads.'
      : 'Link clicks and all clicks are reported separately. Period-unique reach and frequency are scoped to each row and are not summed across rows.',
    unavailableFields,
    coverageNotes: [...coverageNotes]
  }
})
