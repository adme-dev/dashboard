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

const filters = z.object({
  startDate: z.iso.date(), endDate: z.iso.date(),
  detail: z.enum(['actions', 'adGroups', 'keywords']),
  channel: z.enum(['PERFORMANCE_MAX', 'SEARCH']).optional(),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

interface ScopedConnection extends GoogleAiMaxConnectionRow {
  windows: { start: string, end: string, ids: string[], missingIds?: boolean }[]
  status: string
}
interface ProviderRow {
  campaign: { id: string, name: string }
  segments?: { conversionActionName?: string, externalConversionSource?: string }
  adGroup?: { name: string }
  adGroupCriterion?: { keyword?: { text: string, matchType: string } }
  metrics?: Record<string, number | string>
}

const fields = {
  actions: 'segments.conversion_action_name, segments.external_conversion_source, metrics.conversions, metrics.all_conversions FROM campaign',
  adGroups: 'ad_group.name, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.all_conversions, metrics.phone_calls FROM ad_group',
  keywords: 'ad_group.name, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM keyword_view'
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  const input = filters.safeParse(getQuery(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: 'Invalid report dates or detail' })
  const { startDate, endDate, detail, format } = input.data
  const channel = input.data.channel ?? (detail === 'actions' ? 'PERFORMANCE_MAX' : 'SEARCH')
  if (detail !== 'actions' && channel !== 'SEARCH') throw createError({ statusCode: 400, statusMessage: 'Select Search for keyword or ad group detail' })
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
  const headers = detail === 'actions'
    ? ['Campaign', 'Conversion action', 'Data source', 'Conversions', 'All conversions']
    : ['Campaign', 'Ad group', ...(detail === 'keywords' ? ['Keyword', 'Match type'] : []), 'Spend', 'Impressions', 'Clicks', 'Avg. CPC', 'CTR (%)', 'Conversions', 'Cost / conversion',
        ...(detail === 'adGroups' ? ['All conversions', 'Phone calls'] : [])]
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
          query: `SELECT campaign.id, campaign.name, ${fields[detail]}
            WHERE campaign.advertising_channel_type = '${channel}' AND campaign.id IN (${w.ids.join(',')})
            AND segments.date BETWEEN '${w.start}' AND '${w.end}'`
        })
        if (result.more) throw new Error('Detail exceeds response limit')
        for (const r of result.rows) {
          if (!w.ids.includes(String(r.campaign.id))) throw new Error('Campaign outside report scope')
          const metric = (key: string) => Number(r.metrics?.[key] ?? 0)
          const clicks = metric('clicks'), impressions = metric('impressions'), micros = metric('costMicros')
          const values = detail === 'actions'
            ? [r.segments?.conversionActionName, r.segments?.externalConversionSource, metric('conversions'), metric('allConversions')]
            : [r.adGroup?.name, ...(detail === 'keywords' ? [r.adGroupCriterion?.keyword?.text, r.adGroupCriterion?.keyword?.matchType] : []),
                micros / 1e6, impressions, clicks, clicks ? micros / 1e6 / clicks : null,
                impressions ? 100 * clicks / impressions : null, metric('conversions'), metric('conversions') ? micros / 1e6 / metric('conversions') : null,
                ...(detail === 'adGroups' ? [metric('allConversions'), metric('phoneCalls')] : [])]
          rows.push([w.start, w.end, r.campaign.name, ...values.map(v => v ?? null)])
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
    setResponseHeader(event, 'Content-Disposition', `attachment; filename="google-${detail}-${startDate}-${endDate}.csv"`)
    return serializeSafeCsv(columns, rows)
  }
  return { columns, rows, incomplete }
})
