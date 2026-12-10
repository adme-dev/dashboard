import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryRows, queryRowsFresh } from '~~/server/utils/db'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import { paidCampaignGrantSql, readPaidCampaignGrant } from '~~/server/utils/reporting/paidCampaignGrant'

import { confirmedGoogleDeliverySql, previousReportStartSql } from '~~/server/utils/googleCampaignReportCoverage'

const filters = z.object({
  channel: z.enum(['PERFORMANCE_MAX', 'SEARCH']),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  level: z.enum(['Total', 'Campaign', 'Day']).default('Total'),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

interface ReportRow {
  period: 'Selected' | 'Previous period'
  start: string
  end: string
  level: 'Total' | 'Campaign' | 'Day'
  accountId: string | null
  campaignId: string | null
  campaign: string | null
  day: string | null
  currency: string | null
  spend: number | null
  clicks: number | null
  impressions: number | null
  conversions: number | null
  cpc: number | null
  ctr: number | null
  cpa: number | null
  syncedAt: string | null
  observedDays: number
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Choose a valid channel and a date range of up to one year' })
  const { startDate, endDate, channel, format } = parsed.data
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const grant = await readPaidCampaignGrant(client.clientId, startDate, endDate)

  // A full calendar month compares to the full preceding month, including February.
  const rows = await (grant ? queryRowsFresh : queryRows)<ReportRow>(`
    WITH windows(period, first_day, last_day) AS (
      VALUES ('Selected', $1::date, $2::date)${grant
        ? ''
        : `,
        ('Previous period',
          ${previousReportStartSql('$1', '$2')}, $1::date - 1)`}
    ), facts AS (
      SELECT ds.*, sc.account_id, ms.campaign_name, ms.campaign_id, ms.connection_id, ms.synced_at,
        upper(trim(coalesce(sc.metadata->>'currencyCode', sc.metadata->>'currency', sc.metadata->>'currency_code'))) AS currency
      FROM media_spend ms JOIN daily_spend ds ON ds.media_spend_id = ms.id
      LEFT JOIN social_connections sc ON sc.id = ms.connection_id
      WHERE ms.platform = 'google_ads' AND ms.campaign_type = $4
        AND ds.spend_date BETWEEN (SELECT MIN(first_day) FROM windows) AND $2::date
        AND ${grant ? paidCampaignGrantSql(3, 1, 2) : buildClientCondition(3)}
    ), grouped AS (
      SELECT w.period, w.first_day::text AS start, w.last_day::text AS "end",
        CASE WHEN GROUPING(f.spend_date) = 0 THEN 'Day'
             WHEN GROUPING(f.campaign_id) = 0 THEN 'Campaign' ELSE 'Total' END AS level,
        CASE WHEN GROUPING(f.campaign_id) = 0 THEN MAX(f.account_id) END AS "accountId",
        CASE WHEN GROUPING(f.campaign_id) = 0 THEN f.campaign_id END AS "campaignId",
        CASE WHEN GROUPING(f.campaign_id) = 0 THEN (array_agg(f.campaign_name ORDER BY f.spend_date DESC))[1] END AS campaign,
        MAX(f.synced_at) AS "syncedAt", f.spend_date::text AS day, COUNT(DISTINCT f.spend_date)::int AS "observedDays",
        CASE WHEN bool_and(coalesce(f.currency ~ '^[A-Z]{3}$', false)) AND COUNT(DISTINCT f.currency) = 1
          THEN MIN(f.currency) END AS currency,
        SUM(f.spend) AS raw_spend, SUM(f.clicks) AS clicks, SUM(f.impressions) AS impressions,
        SUM(f.conversions) AS conversions
      FROM windows w LEFT JOIN facts f ON f.spend_date BETWEEN w.first_day AND w.last_day
      GROUP BY w.period, w.first_day, w.last_day, GROUPING SETS ((), (f.spend_date), (f.connection_id, f.campaign_id))
      HAVING COUNT(f.id) > 0 OR (GROUPING(f.campaign_id) = 1 AND GROUPING(f.spend_date) = 1)
    ), amounts AS (
      SELECT grouped.*, CASE WHEN currency IS NOT NULL THEN raw_spend END AS spend FROM grouped
    )
    SELECT period, start, "end", level, "accountId", "campaignId", campaign, day, "observedDays", "syncedAt",
      currency, spend::float8, clicks::float8, impressions::float8, conversions::float8,
      (spend / NULLIF(clicks, 0))::float8 AS cpc,
      (100.0 * clicks / NULLIF(impressions, 0))::float8 AS ctr,
      (spend / NULLIF(conversions, 0))::float8 AS cpa
    FROM amounts ORDER BY period DESC, level DESC, day, spend DESC NULLS LAST, campaign
  `, [startDate, endDate, client.clientId, channel])
  if (format === 'csv') {
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(event, 'Content-Disposition', `attachment; filename="google-${channel.toLowerCase()}-${parsed.data.level.toLowerCase()}-${startDate}-${endDate}.csv"`)
    let receipts: { start: string, end: string }[] = []
    let exported: Partial<ReportRow>[] = rows.filter(r =>
      r.level === parsed.data.level && (r.period === 'Selected' || r.level === 'Total'))
    if (parsed.data.level === 'Day') {
      if (!grant) {
        receipts = await queryRows<{ start: string, end: string }>(confirmedGoogleDeliverySql('$1', '$2::date', '$3::date'), [client.clientId, startDate, endDate])
      }
      const observed = new Map(exported.map(row => [row.day, row]))
      exported = []
      for (let t = Date.parse(startDate); t <= Date.parse(endDate); t += 86400000) {
        const day = new Date(t).toISOString().slice(0, 10)
        exported.push(observed.get(day) ?? { period: 'Selected', level: 'Day', start: startDate, end: endDate, day, observedDays: 0 })
      }
    }
    return serializeSafeCsv(
      ['Channel', 'Period', 'Start date', 'End date', 'Level', 'Coverage', 'Campaign', 'Day', 'Observed days', 'Latest campaign sync', 'Spend', 'Impressions', 'Clicks', 'Avg. CPC', 'CTR (%)', 'Conversions', 'Cost / conversion', 'Currency'],
      exported.map(r => [channel, r.period, r.start, r.end, r.level, r.observedDays ? 'Stored campaign rows' : receipts.some(p => r.day && r.day >= p.start && r.day <= p.end) ? 'No stored rows; linked account confirmed zero delivery' : 'No stored campaign rows', r.campaign, r.day, r.observedDays, r.syncedAt ? new Date(r.syncedAt).toISOString() : null, r.spend, r.impressions, r.clicks, r.cpc, r.ctr, r.conversions, r.cpa, r.currency])
    )
  }
  return { rows }
})
