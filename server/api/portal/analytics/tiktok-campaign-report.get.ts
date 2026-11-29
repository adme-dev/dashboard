import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryOne, queryRows } from '~~/server/utils/db'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { previousReportStartSql } from '~~/server/utils/googleCampaignReportCoverage'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import {
  confirmedTikTokDeliverySql,
  STORED_TIKTOK_UNAVAILABLE_FIELDS
} from '~~/server/utils/tiktokClientReport'

const filters = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  level: z.enum(['Total', 'Account', 'Campaign', 'Day']).default('Total'),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

export interface TikTokStoredReportRow {
  period: 'Selected' | 'Previous period'
  start: string
  end: string
  level: 'Total' | 'Account' | 'Campaign' | 'Day'
  accountId: string | null
  accountName: string | null
  accountStatus: string | null
  campaignId: string | null
  campaign: string | null
  day: string | null
  spend: number | null
  impressions: number | null
  clicks: number | null
  conversions: number | null
  cpc: number | null
  ctr: number | null
  cpm: number | null
  cpa: number | null
  syncedAt: string | null
  observedDays: number
}

interface TikTokReportContextRow {
  tiktokCrmLeadsSelected: number
  tiktokCrmLeadsPrevious: number
  allCrmLeadsSelected: number
  today: string
  timezone: string
  activeTikTokAccounts: number
  inactiveTikTokAccounts: number
  receipts: { start: string, end: string }[]
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }

  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Choose a valid date range of up to one year and a supported level' })
  }

  const { startDate, endDate, level, format } = parsed.data
  const timezone = await resolveClientTimezone(client.clientId)

  const [rows, context] = await Promise.all([
    queryRows<TikTokStoredReportRow>(`
      WITH windows(period, first_day, last_day) AS (
        VALUES ('Selected', $1::date, $2::date),
          ('Previous period',
            ${previousReportStartSql('$1', '$2')}, $1::date - 1)
      ), facts AS (
        SELECT ds.id, ds.spend_date, ds.spend, ds.clicks, ds.impressions, ds.conversions,
          ms.campaign_name, ms.campaign_id, ms.connection_id, ms.synced_at,
          COALESCE(ms.campaign_id, 'name:' || COALESCE(ms.campaign_name, '')) AS campaign_key,
          sc.account_id, sc.account_name, sc.status AS account_status
        FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id
        LEFT JOIN social_connections sc ON sc.id = ms.connection_id AND sc.platform = 'tiktok'
        WHERE ms.platform = 'tiktok'
          AND ds.spend_date BETWEEN (SELECT MIN(first_day) FROM windows) AND $2::date
          AND ${buildClientCondition(3)}
      ), grouped AS (
        SELECT w.period, w.first_day::text AS start, w.last_day::text AS "end",
          CASE WHEN GROUPING(f.spend_date) = 0 THEN 'Day'
               WHEN GROUPING(f.campaign_key) = 0 THEN 'Campaign'
               WHEN GROUPING(f.connection_id) = 0 THEN 'Account'
               ELSE 'Total' END AS level,
          CASE WHEN GROUPING(f.connection_id) = 0 THEN MAX(f.account_id) END AS "accountId",
          CASE WHEN GROUPING(f.connection_id) = 0 THEN COALESCE(MAX(f.account_name), MAX(f.account_id), 'Unlinked TikTok advertiser') END AS "accountName",
          CASE WHEN GROUPING(f.connection_id) = 0 THEN MAX(f.account_status) END AS "accountStatus",
          CASE WHEN GROUPING(f.campaign_key) = 0 THEN MAX(f.campaign_id) END AS "campaignId",
          CASE WHEN GROUPING(f.campaign_key) = 0 THEN (array_agg(f.campaign_name ORDER BY f.spend_date DESC, f.synced_at DESC NULLS LAST, f.id))[1] END AS campaign,
          MAX(f.synced_at)::text AS "syncedAt",
          f.spend_date::text AS day,
          COUNT(DISTINCT f.spend_date)::int AS "observedDays",
          SUM(f.spend) AS spend,
          SUM(f.impressions) AS impressions,
          SUM(f.clicks) AS clicks,
          SUM(f.conversions) AS conversions
        FROM windows w LEFT JOIN facts f ON f.spend_date BETWEEN w.first_day AND w.last_day
        GROUP BY w.period, w.first_day, w.last_day,
          GROUPING SETS ((), (f.spend_date), (f.connection_id), (f.connection_id, f.campaign_key))
        HAVING COUNT(f.id) > 0
          OR (GROUPING(f.connection_id) = 1 AND GROUPING(f.campaign_key) = 1 AND GROUPING(f.spend_date) = 1)
      )
      SELECT period, start, "end", level, "accountId", "accountName", "accountStatus",
        "campaignId", campaign, day, "observedDays", "syncedAt",
        spend::float8,
        impressions::float8,
        clicks::float8,
        conversions::float8,
        (spend / NULLIF(clicks, 0))::float8 AS cpc,
        (100.0 * clicks / NULLIF(impressions, 0))::float8 AS ctr,
        (1000.0 * spend / NULLIF(impressions, 0))::float8 AS cpm,
        (spend / NULLIF(conversions, 0))::float8 AS cpa
      FROM grouped
      ORDER BY period DESC, level DESC, day ASC NULLS LAST, spend DESC NULLS LAST, campaign ASC NULLS LAST
    `, [startDate, endDate, client.clientId]),
    queryOne<TikTokReportContextRow>(`
      WITH prev AS (
        SELECT ${previousReportStartSql('$2', '$3')} AS prev_start, ($2::date - 1) AS prev_end
      ), dealer_conns AS (
        SELECT sc.id, sc.status
        FROM social_connections sc
        WHERE sc.platform = 'tiktok' AND (
          sc.client_id = $1
          OR EXISTS (
            SELECT 1 FROM ad_account_client_map acm
            JOIN agency_clients ac ON ac.name = acm.xero_client_name
              OR (NULLIF(acm.xero_client_code, '') IS NOT NULL AND ac.xero_contact_id = acm.xero_client_code)
            WHERE ac.id = $1 AND acm.connection_id = sc.id
          )
        )
      )
      SELECT
        (SELECT COUNT(*)::int FROM leads l WHERE l.client_id = $1 AND l.deleted_at IS NULL
          AND l.source = 'tiktok' AND ${PORTAL_VISIBLE_LEADS_EXISTS}
          AND l.submitted_at >= ($2::timestamp AT TIME ZONE $4)
          AND l.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE $4)) AS "tiktokCrmLeadsSelected",
        (SELECT COUNT(*)::int FROM leads l, prev WHERE l.client_id = $1 AND l.deleted_at IS NULL
          AND l.source = 'tiktok' AND ${PORTAL_VISIBLE_LEADS_EXISTS}
          AND l.submitted_at >= (prev.prev_start::timestamp AT TIME ZONE $4)
          AND l.submitted_at < ((prev.prev_end + 1)::timestamp AT TIME ZONE $4)) AS "tiktokCrmLeadsPrevious",
        (SELECT COUNT(*)::int FROM leads l WHERE l.client_id = $1 AND l.deleted_at IS NULL
          AND ${PORTAL_VISIBLE_LEADS_EXISTS}
          AND l.submitted_at >= ($2::timestamp AT TIME ZONE $4)
          AND l.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE $4)) AS "allCrmLeadsSelected",
        (NOW() AT TIME ZONE $4)::date::text AS today,
        $4::text AS timezone,
        (SELECT COUNT(*)::int FROM dealer_conns WHERE status = 'active') AS "activeTikTokAccounts",
        (SELECT COUNT(*)::int FROM dealer_conns WHERE status <> 'active') AS "inactiveTikTokAccounts",
        COALESCE((SELECT jsonb_agg(to_jsonb(receipt) ORDER BY start) FROM (
          ${confirmedTikTokDeliverySql('$1', previousReportStartSql('$2', '$3'), '$3::date')}
        ) receipt), '[]'::jsonb) AS receipts
    `, [client.clientId, startDate, endDate, timezone])
  ])

  const resolvedContext: TikTokReportContextRow = context ?? {
    tiktokCrmLeadsSelected: 0,
    tiktokCrmLeadsPrevious: 0,
    allCrmLeadsSelected: 0,
    today: new Date().toISOString().slice(0, 10),
    timezone,
    activeTikTokAccounts: 0,
    inactiveTikTokAccounts: 0,
    receipts: []
  }

  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  if (format === 'csv') {
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(
      event,
      'Content-Disposition',
      `attachment; filename="tiktok-${level.toLowerCase()}-${startDate}-${endDate}.csv"`
    )
    const receipts = resolvedContext.receipts || []
    let exported: Partial<TikTokStoredReportRow>[] = rows.filter(r =>
      r.level === level && (r.period === 'Selected' || r.level === 'Total')
    )
    if (level === 'Day') {
      const observed = new Map(exported.map(r => [r.day, r]))
      exported = []
      for (let t = Date.parse(startDate); t <= Date.parse(endDate); t += 86400000) {
        const day = new Date(t).toISOString().slice(0, 10)
        exported.push(observed.get(day) ?? {
          period: 'Selected',
          level: 'Day',
          start: startDate,
          end: endDate,
          day,
          observedDays: 0
        })
      }
    }
    return serializeSafeCsv(
      [
        'Period',
        'Start date',
        'End date',
        'Level',
        'Coverage',
        'Advertiser ID',
        'Advertiser',
        'Campaign ID',
        'Campaign',
        'Day',
        'Observed days',
        'Latest campaign sync',
        'Spend',
        'Impressions',
        'Clicks',
        'Avg. CPC',
        'CTR (%)',
        'CPM',
        'TikTok conversions',
        'Cost / conversion'
      ],
      exported.map(r => [
        r.period,
        r.start,
        r.end,
        r.level,
        r.observedDays
          ? 'Stored campaign rows'
          : receipts.some(p => r.day && r.day >= p.start && r.day <= p.end)
            ? 'No stored rows; linked account confirmed zero delivery'
            : 'No stored campaign rows',
        r.accountId ?? null,
        r.accountName ?? null,
        r.campaignId ?? null,
        r.campaign ?? null,
        r.day ?? null,
        r.observedDays ?? 0,
        r.syncedAt ? new Date(r.syncedAt).toISOString() : null,
        r.spend ?? null,
        r.impressions ?? null,
        r.clicks ?? null,
        r.cpc ?? null,
        r.ctr ?? null,
        r.cpm ?? null,
        r.conversions ?? null,
        r.cpa ?? null
      ])
    )
  }

  return {
    rows,
    context: resolvedContext,
    unavailableFields: STORED_TIKTOK_UNAVAILABLE_FIELDS
  }
})
