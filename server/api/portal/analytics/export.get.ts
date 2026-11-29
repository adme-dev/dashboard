/**
 * Portal Analytics Export (CSV) — client-scoped
 * GET /api/portal/analytics/export
 *
 * Query params: startDate, endDate, platform?, search?
 */
import { z } from 'zod'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import { queryRows } from '~~/server/utils/db'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { dailySpendWindow, computeMetrics, toNum, ANALYTICS_PLATFORM_LABELS, buildClientCondition } from '~~/server/utils/analyticsMetrics'
import {
  PORTAL_LEAD_STATUS_SELECT,
  PORTAL_VISIBLE_LEADS_EXISTS,
  leadSourceForPlatformSql
} from '~~/server/utils/leads/portalAnalytics'

export default defineEventHandler(async (event) => {
  const clientUser = await requireClientAuth(event)

  if (!clientUser.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access not enabled' })
  }

  const clientId = clientUser.clientId
  const q = getQuery(event)

  const startDate = q.startDate as string
  const endDate = q.endDate as string
  if (!z.iso.date().safeParse(startDate).success || !z.iso.date().safeParse(endDate).success || startDate > endDate) {
    throw createError({ statusCode: 400, statusMessage: 'startDate and endDate are required' })
  }

  const platforms = q.platform ? String(q.platform).split(',').map(p => p.trim()).filter(Boolean) : null
  const runningOnly = ['1', 'true'].includes(String(q.runningOnly || '').toLowerCase())
  const search = q.search as string | undefined

  const conditions: string[] = [dailySpendWindow(1, 2), buildClientCondition(3)]
  const params: unknown[] = [startDate, endDate, clientId]
  let idx = 4

  if (platforms && platforms.length > 0) {
    conditions.push(`ms.platform = ANY($${idx})`)
    params.push(platforms)
    idx++
  }
  if (runningOnly) {
    if (!platforms?.length) conditions.push('ms.platform IN (\'google_ads\', \'meta\')')
    conditions.push(`(ms.end_date IS NULL OR ms.end_date >= CURRENT_DATE)
      AND (ms.campaign_status IS NULL OR UPPER(ms.campaign_status) IN ('ACTIVE', 'ENABLED', 'DELIVERING', 'RUNNING'))`)
  }
  if (search) {
    const escaped = String(search).replace(/%/g, '\\%').replace(/_/g, '\\_')
    conditions.push(`ms.campaign_name ILIKE $${idx}`)
    params.push(`%${escaped}%`)
    idx++
  }

  const where = conditions.join(' AND ')

  try {
    params.push(startDate)
    const leadStartIdx = idx
    idx++
    params.push(endDate)
    const leadEndIdx = idx
    idx++
    const timezoneIdx = idx
    params.push(await resolveClientTimezone(clientId))

    const rows = await queryRows(`
      WITH campaigns AS (
        SELECT
          (array_agg(ms.campaign_name ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] AS campaign_name,
          ms.platform,
          ms.campaign_id,
          SUM(ds.spend) as spend,
          SUM(ds.impressions) as impressions,
          SUM(ds.clicks) as clicks,
          SUM(ds.conversions) as conversions,
          NULLIF(SUM(ds.revenue), 0) as revenue
        FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id
        WHERE ${where}
        GROUP BY ms.platform, ms.campaign_id, CASE WHEN ms.campaign_id IS NULL THEN ms.campaign_name END
      )
      SELECT
        c.*,
        COALESCE(la.lead_count, 0) AS lead_count,
        COALESCE(la.lead_new_count, 0) AS lead_new_count,
        COALESCE(la.lead_contacted_count, 0) AS lead_contacted_count,
        COALESCE(la.lead_qualified_count, 0) AS lead_qualified_count,
        COALESCE(la.lead_won_count, 0) AS lead_won_count,
        COALESCE(la.lead_lost_count, 0) AS lead_lost_count
      FROM campaigns c
      LEFT JOIN LATERAL (
        SELECT ${PORTAL_LEAD_STATUS_SELECT}
        FROM leads l
        WHERE l.client_id = $3
          AND l.deleted_at IS NULL
          AND l.submitted_at >= ($${leadStartIdx}::timestamp AT TIME ZONE $${timezoneIdx}::text)
          AND l.submitted_at < (($${leadEndIdx}::date + 1)::timestamp AT TIME ZONE $${timezoneIdx}::text)
          AND l.source = ${leadSourceForPlatformSql('c')}
          AND (
            (c.campaign_id IS NOT NULL AND l.campaign_id = c.campaign_id)
            OR (c.campaign_id IS NULL AND c.campaign_name IS NOT NULL AND l.campaign_name = c.campaign_name)
          )
          AND ${PORTAL_VISIBLE_LEADS_EXISTS}
      ) la ON TRUE
      ORDER BY c.spend DESC
    `, params)

    const headers = [
      'Platform',
      'Campaign',
      'Spend',
      'Impressions',
      'Clicks',
      'Leads',
      'New Leads',
      'Contacted Leads',
      'Qualified Leads',
      'Won Leads',
      'Lost Leads',
      'Cost Per Lead',
      'Conversions',
      'Revenue',
      'CPC',
      'CPM',
      'CTR',
      'ROAS'
    ]

    const csvRows = rows.map((r) => {
      const spend = toNum(r.spend)
      const impressions = toNum(r.impressions)
      const clicks = toNum(r.clicks)
      const conversions = toNum(r.conversions)
      const revenue = r.revenue == null ? null : toNum(r.revenue)
      const leadCount = Number(r.lead_count || 0)
      const m = computeMetrics(spend, impressions, clicks, conversions, revenue)

      return [
        ANALYTICS_PLATFORM_LABELS[r.platform] || r.platform,
        r.campaign_name || '',
        spend.toFixed(2),
        impressions,
        clicks,
        leadCount,
        Number(r.lead_new_count || 0),
        Number(r.lead_contacted_count || 0),
        Number(r.lead_qualified_count || 0),
        Number(r.lead_won_count || 0),
        Number(r.lead_lost_count || 0),
        leadCount > 0 ? (spend / leadCount).toFixed(2) : '',
        conversions,
        revenue?.toFixed(2) ?? '',
        m.cpc !== null ? m.cpc.toFixed(2) : '',
        m.cpm !== null ? m.cpm.toFixed(2) : '',
        m.ctr !== null ? m.ctr.toFixed(2) : '',
        m.roas !== null ? m.roas.toFixed(2) : ''
      ]
    })

    const csv = serializeSafeCsv(headers, csvRows)
    setResponseHeader(event, 'Cache-Control', 'private, no-store')

    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(event, 'Content-Disposition', `attachment; filename="portal-analytics-${startDate}-${endDate}.csv"`)

    return csv
  } catch (error) {
    console.error('Portal analytics export failed:', error)
    throw createError({ statusCode: 500, statusMessage: 'Failed to export analytics data' })
  }
})
