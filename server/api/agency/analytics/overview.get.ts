/**
 * Analytics Overview
 * GET /api/agency/analytics/overview
 *
 * Query params: startDate, endDate, clientId?, platform? (comma-separated)
 */
import { queryRows } from '~~/server/utils/db'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { requireAuth } from '~~/server/utils/auth'
import { computeMetrics, computePlatformLeadMetrics, computeBlendedPlatformLeadTotals, toNum, ANALYTICS_PLATFORM_LABELS, PLATFORM_COLORS, buildClientCondition, dailySpendWindow } from '~~/server/utils/analyticsMetrics'
import { previousWindow } from '~~/server/utils/ga4Funnel'
import { cachedAnalytics, analyticsCacheKey } from '~~/server/utils/analyticsCache'
import {
  PORTAL_LEAD_STATUS_SELECT,
  leadPlatformForSourceSql
} from '~~/server/utils/leads/portalAnalytics'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const q = getQuery(event)

  const startDate = q.startDate as string
  const endDate = q.endDate as string
  if (!startDate || !endDate) {
    throw createError({ statusCode: 400, statusMessage: 'startDate and endDate are required' })
  }

  const clientId = q.clientId as string | undefined
  const platforms = q.platform ? String(q.platform).split(',').map(p => p.trim()).filter(Boolean) : null

  // Build dynamic WHERE conditions on the daily_spend grain (day-accurate).
  // Campaign metadata (budget, rolling, counts) still lives on media_spend, so
  // we aggregate at the campaign (media_spend.id) level first, then roll up.
  const conditions: string[] = [dailySpendWindow(1, 2)]
  const params: unknown[] = [startDate, endDate]
  let idx = 3

  if (clientId) {
    conditions.push(buildClientCondition(idx))
    params.push(clientId)
    idx++
  }
  if (platforms && platforms.length > 0) {
    conditions.push(`ms.platform = ANY($${idx})`)
    params.push(platforms)
    idx++
  }

  const where = conditions.join(' AND ')

  // Previous period: equal-length window ending the day before startDate (day-accurate).
  const { prevStart, prevEnd } = previousWindow(startDate, endDate)

  const cacheKey = analyticsCacheKey('overview-daily-v3', { clientId, startDate, endDate, platforms: platforms?.join(',') })

  try {
    return await cachedAnalytics(event, cacheKey, { endDate }, async () => {
    // By platform — daily metrics from daily_spend, budget/counts from media_spend.
      const byPlatformRows = await queryRows(`
      WITH cam AS (
        SELECT
          ms.id,
          ms.platform,
          ms.campaign_id,
          (array_agg(ms.budget_allocated ORDER BY ms.synced_at DESC NULLS LAST))[1] as budget,
          BOOL_OR(ms.budget_rolling) as budget_rolling,
          SUM(ds.spend) as spend,
          SUM(ds.impressions) as impressions,
          SUM(ds.clicks) as clicks,
          SUM(ds.conversions) as conversions,
          SUM(ds.revenue) as revenue,
          MAX(ms.meta_onsite_leads) as meta_onsite_leads,
          MAX(ms.meta_website_leads) as meta_website_leads,
          MAX(ms.google_form_leads) as google_form_leads,
          MAX(ms.google_call_clicks) as google_call_clicks,
          MAX(ms.google_directions) as google_directions
        FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id AND ${dailySpendWindow(1, 2)}
        WHERE ${where}
        GROUP BY ms.id, ms.platform, ms.campaign_id
      )
      SELECT
        platform,
        SUM(spend) as spend,
        SUM(budget) as budget,
        SUM(impressions) as impressions,
        SUM(clicks) as clicks,
        SUM(conversions) as conversions,
        SUM(revenue) as revenue,
        CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(meta_onsite_leads) THEN SUM(meta_onsite_leads) END as meta_onsite_leads,
        CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(meta_website_leads) THEN SUM(meta_website_leads) END as meta_website_leads,
        CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(google_form_leads) THEN SUM(google_form_leads) END as google_form_leads,
        CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(google_call_clicks) THEN SUM(google_call_clicks) END as google_call_clicks,
        CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(google_directions) THEN SUM(google_directions) END as google_directions,
        COUNT(DISTINCT id) as campaign_count,
        COUNT(DISTINCT CASE WHEN budget_rolling THEN id END) as rolling_count
      FROM cam
      GROUP BY platform
      ORDER BY spend DESC
    `, params)

      // By client (group unlinked campaigns under "Unassigned")
      const byClientRows = await queryRows(`
      WITH cam AS (
        SELECT
          ms.id,
          ms.client_id,
          ms.platform,
          ms.campaign_id,
          (array_agg(ms.budget_allocated ORDER BY ms.synced_at DESC NULLS LAST))[1] as budget,
          BOOL_OR(ms.budget_rolling) as budget_rolling,
          SUM(ds.spend) as spend,
          SUM(ds.impressions) as impressions,
          SUM(ds.clicks) as clicks,
          SUM(ds.conversions) as conversions,
          SUM(ds.revenue) as revenue
        FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id AND ${dailySpendWindow(1, 2)}
        WHERE ${where}
        GROUP BY ms.id, ms.client_id, ms.platform, ms.campaign_id
      )
      SELECT
        cam.client_id,
        COALESCE(c.name, 'Unassigned') as client_name,
        SUM(cam.spend) as spend,
        SUM(cam.budget) as budget,
        SUM(cam.impressions) as impressions,
        SUM(cam.clicks) as clicks,
        SUM(cam.conversions) as conversions,
        SUM(cam.revenue) as revenue,
        ARRAY_AGG(DISTINCT cam.platform) as platforms,
        COUNT(DISTINCT cam.id) as campaign_count,
        COUNT(DISTINCT CASE WHEN cam.budget_rolling THEN cam.id END) as rolling_count
      FROM cam
      LEFT JOIN agency_clients c ON cam.client_id = c.id
      GROUP BY cam.client_id, c.name
      ORDER BY spend DESC
    `, params)

      // Previous period totals (same daily-grain shape, previous window)
      const prevConditions: string[] = [dailySpendWindow(1, 2)]
      const prevParams: unknown[] = [prevStart, prevEnd]
      let prevIdx = 3
      if (clientId) {
        prevConditions.push(buildClientCondition(prevIdx))
        prevParams.push(clientId)
        prevIdx++
      }
      if (platforms && platforms.length > 0) {
        prevConditions.push(`ms.platform = ANY($${prevIdx})`)
        prevParams.push(platforms)
        prevIdx++
      }
      const prevWhere = prevConditions.join(' AND ')

      const prevRows = await queryRows(`
      WITH cam AS (
        SELECT
          ms.id,
          (array_agg(ms.budget_allocated ORDER BY ms.synced_at DESC NULLS LAST))[1] as budget,
          SUM(ds.spend) as spend,
          SUM(ds.impressions) as impressions,
          SUM(ds.clicks) as clicks,
          SUM(ds.conversions) as conversions,
          SUM(ds.revenue) as revenue
        FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id AND ${dailySpendWindow(1, 2)}
        WHERE ${prevWhere}
        GROUP BY ms.id
      )
      SELECT
        SUM(spend) as spend,
        SUM(budget) as budget,
        SUM(impressions) as impressions,
        SUM(clicks) as clicks,
        SUM(conversions) as conversions,
        SUM(revenue) as revenue
      FROM cam
    `, prevParams)

      const timezone = clientId ? await resolveClientTimezone(clientId) : 'UTC'
      const leadConditions = [
        'l.deleted_at IS NULL',
        'l.is_test = FALSE',
        'l.submitted_at >= ($1::timestamp AT TIME ZONE $3::text)',
        `l.submitted_at < (($2::date + 1)::timestamp AT TIME ZONE $3::text)`
      ]
      const leadParams: unknown[] = [startDate, endDate, timezone]
      let leadIdx = 4
      if (clientId) {
        leadConditions.push(`l.client_id = $${leadIdx}`)
        leadParams.push(clientId)
        leadIdx++
      }
      if (platforms && platforms.length > 0) {
        leadConditions.push(`${leadPlatformForSourceSql('l')} = ANY($${leadIdx})`)
        leadParams.push(platforms)
        leadIdx++
      }

      const leadRows = await queryRows(`
      SELECT
        ${PORTAL_LEAD_STATUS_SELECT},
        AVG(EXTRACT(EPOCH FROM (l.contacted_at - l.submitted_at)) / 60)
          FILTER (WHERE l.contacted_at IS NOT NULL) AS avg_response_minutes
      FROM leads l
      WHERE ${leadConditions.join(' AND ')}
    `, leadParams)

      const prevLeadConditions = [
        'l.deleted_at IS NULL',
        'l.is_test = FALSE',
        'l.submitted_at >= ($1::timestamp AT TIME ZONE $3::text)',
        `l.submitted_at < (($2::date + 1)::timestamp AT TIME ZONE $3::text)`
      ]
      const prevLeadParams: unknown[] = [prevStart, prevEnd, timezone]
      let prevLeadIdx = 4
      if (clientId) {
        prevLeadConditions.push(`l.client_id = $${prevLeadIdx}`)
        prevLeadParams.push(clientId)
        prevLeadIdx++
      }
      if (platforms && platforms.length > 0) {
        prevLeadConditions.push(`${leadPlatformForSourceSql('l')} = ANY($${prevLeadIdx})`)
        prevLeadParams.push(platforms)
        prevLeadIdx++
      }

      const prevLeadRows = await queryRows(`
      SELECT ${PORTAL_LEAD_STATUS_SELECT}
      FROM leads l
      WHERE ${prevLeadConditions.join(' AND ')}
    `, prevLeadParams)

      // Compute totals
      let totalSpend = 0, totalBudget = 0, totalImpressions = 0, totalClicks = 0, totalConversions = 0, totalRevenue = 0, totalRollingCount = 0
      for (const r of byPlatformRows) {
        totalSpend += toNum(r.spend)
        totalBudget += toNum(r.budget)
        totalImpressions += toNum(r.impressions)
        totalClicks += toNum(r.clicks)
        totalConversions += toNum(r.conversions)
        totalRevenue += toNum(r.revenue)
        totalRollingCount += Number(r.rolling_count || 0)
      }

      const totalsMetrics = computeMetrics(totalSpend, totalImpressions, totalClicks, totalConversions, totalRevenue)

      const byPlatform = byPlatformRows.map((r) => {
        const spend = toNum(r.spend)
        const budget = toNum(r.budget)
        const impressions = toNum(r.impressions)
        const clicks = toNum(r.clicks)
        const conversions = toNum(r.conversions)
        const revenue = toNum(r.revenue) || null
        const metrics = computeMetrics(spend, impressions, clicks, conversions, revenue)
        const platformMetrics = computePlatformLeadMetrics({
          platform: r.platform,
          spend,
          conversions,
          metaOnsiteLeads: r.meta_onsite_leads,
          metaWebsiteLeads: r.meta_website_leads,
          googleFormLeads: r.google_form_leads,
          googleCallClicks: r.google_call_clicks,
          googleDirections: r.google_directions
        })
        return {
          platform: r.platform,
          displayName: ANALYTICS_PLATFORM_LABELS[r.platform] || r.platform,
          color: PLATFORM_COLORS[r.platform] || '#888888',
          spend,
          budget,
          impressions,
          clicks,
          conversions,
          revenue,
          ...metrics,
          ...platformMetrics,
          campaignCount: Number(r.campaign_count || 0),
          rollingCount: Number(r.rolling_count || 0),
          pctOfTotal: totalSpend > 0 ? Math.round((spend / totalSpend) * 10000) / 100 : 0
        }
      })

      const byClient = byClientRows.map((r) => {
        const spend = toNum(r.spend)
        const budget = toNum(r.budget)
        const impressions = toNum(r.impressions)
        const clicks = toNum(r.clicks)
        const conversions = toNum(r.conversions)
        const revenue = toNum(r.revenue) || null
        const metrics = computeMetrics(spend, impressions, clicks, conversions, revenue)
        return {
          clientId: r.client_id,
          clientName: r.client_name || 'Unknown',
          spend,
          budget,
          platforms: r.platforms || [],
          campaignCount: Number(r.campaign_count || 0),
          rollingCount: Number(r.rolling_count || 0),
          cpc: metrics.cpc,
          ctr: metrics.ctr
        }
      })

      const prev = prevRows[0] || {}
      const pSpend = toNum(prev.spend)
      const pBudget = toNum(prev.budget)
      const pImpressions = toNum(prev.impressions)
      const pClicks = toNum(prev.clicks)
      const pConversions = toNum(prev.conversions)
      const pRevenue = toNum(prev.revenue) || null
      const prevMetrics = computeMetrics(pSpend, pImpressions, pClicks, pConversions, pRevenue)
      const leadTotals = leadRows[0] || {}
      const previousLeadTotals = prevLeadRows[0] || {}

      const blendedPlatformLeads = computeBlendedPlatformLeadTotals(byPlatform)

      return {
        totals: {
          spend: byPlatformRows.length ? totalSpend : null,
          budget: totalBudget,
          rollingCount: totalRollingCount,
          impressions: byPlatformRows.length ? totalImpressions : null,
          clicks: byPlatformRows.length ? totalClicks : null,
          conversions: byPlatformRows.length ? totalConversions : null,
          revenue: totalRevenue || null,
          leads: Number(leadTotals.lead_count || 0),
          leadNew: Number(leadTotals.lead_new_count || 0),
          leadContacted: Number(leadTotals.lead_contacted_count || 0),
          leadQualified: Number(leadTotals.lead_qualified_count || 0),
          leadWon: Number(leadTotals.lead_won_count || 0),
          leadLost: Number(leadTotals.lead_lost_count || 0),
          costPerLead: byPlatformRows.length && Number(leadTotals.lead_count || 0) > 0
            ? totalSpend / Number(leadTotals.lead_count || 0)
            : null,
          platformLeadCount: blendedPlatformLeads.platformLeadCount,
          platformCostPerLead: blendedPlatformLeads.platformCostPerLead,
          avgResponseMinutes: leadTotals.avg_response_minutes == null
            ? null
            : toNum(leadTotals.avg_response_minutes),
          ...totalsMetrics
        },
        byPlatform,
        byClient,
        previousPeriod: {
          spend: prev.spend != null ? pSpend : null,
          budget: pBudget,
          impressions: prev.spend != null ? pImpressions : null,
          clicks: prev.spend != null ? pClicks : null,
          conversions: prev.spend != null ? pConversions : null,
          revenue: pRevenue,
          leads: Number(previousLeadTotals.lead_count || 0),
          leadNew: Number(previousLeadTotals.lead_new_count || 0),
          leadContacted: Number(previousLeadTotals.lead_contacted_count || 0),
          leadQualified: Number(previousLeadTotals.lead_qualified_count || 0),
          leadWon: Number(previousLeadTotals.lead_won_count || 0),
          leadLost: Number(previousLeadTotals.lead_lost_count || 0),
          costPerLead: prev.spend != null && Number(previousLeadTotals.lead_count || 0) > 0
            ? pSpend / Number(previousLeadTotals.lead_count || 0)
            : null,
          ...prevMetrics
        }
      }
    })
  } catch (error) {
    console.error('Analytics overview failed:', error)
    throw createError({ statusCode: 500, statusMessage: 'Failed to fetch analytics overview' })
  }
})
