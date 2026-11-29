import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryRows } from '~~/server/utils/db'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'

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
  campaign: string | null
  day: string | null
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

  // A full calendar month compares to the full preceding month, including February.
  const rows = await queryRows<ReportRow>(`
    WITH windows(period, first_day, last_day) AS (
      VALUES ('Selected', $1::date, $2::date),
        ('Previous period',
          CASE WHEN $1::date = date_trunc('month', $2::date)::date
            AND $2::date = (date_trunc('month', $2::date) + interval '1 month - 1 day')::date
            THEN ($1::date - interval '1 month')::date
            ELSE $1::date - ($2::date - $1::date + 1) END, $1::date - 1)
    ), facts AS (
      SELECT ds.*, ms.campaign_name, ms.campaign_id, ms.connection_id, ms.synced_at
      FROM media_spend ms JOIN daily_spend ds ON ds.media_spend_id = ms.id
      WHERE ms.platform = 'google_ads' AND ms.campaign_type = $4
        AND ds.spend_date BETWEEN (SELECT MIN(first_day) FROM windows) AND $2::date
        AND ${buildClientCondition(3)}
    ), grouped AS (
      SELECT w.period, w.first_day::text AS start, w.last_day::text AS "end",
        CASE WHEN GROUPING(f.spend_date) = 0 THEN 'Day'
             WHEN GROUPING(f.campaign_id) = 0 THEN 'Campaign' ELSE 'Total' END AS level,
        CASE WHEN GROUPING(f.campaign_id) = 0 THEN (array_agg(f.campaign_name ORDER BY f.spend_date DESC))[1] END AS campaign,
        MAX(f.synced_at) AS "syncedAt", f.spend_date::text AS day, COUNT(DISTINCT f.spend_date)::int AS "observedDays",
        SUM(f.spend) AS spend, SUM(f.clicks) AS clicks, SUM(f.impressions) AS impressions,
        SUM(f.conversions) AS conversions
      FROM windows w LEFT JOIN facts f ON f.spend_date BETWEEN w.first_day AND w.last_day
      GROUP BY w.period, w.first_day, w.last_day, GROUPING SETS ((), (f.spend_date), (f.connection_id, f.campaign_id))
      HAVING COUNT(f.id) > 0 OR (GROUPING(f.campaign_id) = 1 AND GROUPING(f.spend_date) = 1)
    )
    SELECT period, start, "end", level, campaign, day, "observedDays", "syncedAt",
      spend::float8, clicks::float8, impressions::float8, conversions::float8,
      (spend / NULLIF(clicks, 0))::float8 AS cpc,
      (100.0 * clicks / NULLIF(impressions, 0))::float8 AS ctr,
      (spend / NULLIF(conversions, 0))::float8 AS cpa
    FROM grouped ORDER BY period DESC, level DESC, day, spend DESC NULLS LAST, campaign
  `, [startDate, endDate, client.clientId, channel])
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  if (format === 'csv') {
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(event, 'Content-Disposition', `attachment; filename="google-${channel.toLowerCase()}-${parsed.data.level.toLowerCase()}-${startDate}-${endDate}.csv"`)
    return serializeSafeCsv(
      ['Channel', 'Period', 'Start date', 'End date', 'Level', 'Campaign', 'Day', 'Observed days', 'Latest campaign sync', 'Spend', 'Impressions', 'Clicks', 'Avg. CPC', 'CTR (%)', 'Conversions', 'Cost / conversion'],
      rows.filter(r => r.level === parsed.data.level && (r.period === 'Selected' || r.level === 'Total')).map(r => [channel, r.period, r.start, r.end, r.level, r.campaign, r.day, r.observedDays, r.syncedAt ? new Date(r.syncedAt).toISOString() : null, r.spend, r.impressions, r.clicks, r.cpc, r.ctr, r.conversions, r.cpa])
    )
  }
  return { rows }
})
