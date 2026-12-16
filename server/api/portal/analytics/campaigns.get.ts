/**
 * Portal Analytics Campaigns — client-scoped
 * GET /api/portal/analytics/campaigns
 *
 * Query params: startDate, endDate, platform?, sortBy, sortDir, limit, offset, search?, runningOnly?
 */
import { queryRows, queryOne } from '~~/server/utils/db'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { dailySpendWindow, computeMetrics, computePlatformLeadMetrics, toNum, toDateOnly, ANALYTICS_PLATFORM_LABELS, PLATFORM_COLORS, buildClientCondition, campaignGroupSql, campaignHavingSql } from '~~/server/utils/analyticsMetrics'
import {
  PORTAL_LEAD_STATUS_SELECT,
  PORTAL_VISIBLE_LEADS_EXISTS,
  leadMatchesCampaignSql
} from '~~/server/utils/leads/portalAnalytics'

const ALLOWED_SORT = ['spend', 'impressions', 'clicks', 'conversions', 'revenue', 'campaign_name', 'platform', 'lead_count', 'cost_per_lead', 'reach', 'cost_per_result', 'end_date'] as const

export default defineEventHandler(async (event) => {
  const clientUser = await requireClientAuth(event)

  if (!clientUser.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access not enabled' })
  }

  const clientId = clientUser.clientId
  const q = getQuery(event)

  const startDate = q.startDate as string
  const endDate = q.endDate as string
  if (!startDate || !endDate) {
    throw createError({ statusCode: 400, statusMessage: 'startDate and endDate are required' })
  }

  const platforms = q.platform ? String(q.platform).split(',').map(p => p.trim()).filter(Boolean) : null
  const requestedSort = String(q.sortBy || '')
  const sortBy = ALLOWED_SORT.includes(requestedSort as typeof ALLOWED_SORT[number])
    ? requestedSort
    : 'spend'
  const sortDir = q.sortDir === 'asc' ? 'ASC' : 'DESC'
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200)
  const offset = Math.max(Number(q.offset) || 0, 0)
  const search = q.search as string | undefined
  const runningOnly = String(q.runningOnly || '').toLowerCase() === '1'
    || String(q.runningOnly || '').toLowerCase() === 'true'
  const explicitPlatforms = platforms && platforms.length > 0

  let effectivePlatforms = explicitPlatforms ? [...platforms!] : null
  if (runningOnly && !explicitPlatforms) {
    const hasMetaCampaigns = await queryOne<{ hasMetaCampaigns: boolean }>(`
      SELECT EXISTS (
        SELECT 1
        FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id
        WHERE ms.platform = 'meta'
          AND ${dailySpendWindow(1, 2)}
          AND ${buildClientCondition(3)}
      ) AS "hasMetaCampaigns"
    `, [startDate, endDate, clientId])

    effectivePlatforms = ['google_ads']
    if (hasMetaCampaigns?.hasMetaCampaigns) {
      effectivePlatforms.push('meta')
    }
  }

  if (runningOnly && effectivePlatforms && effectivePlatforms.length > 0) {
    const normalized = effectivePlatforms.map(p => p.trim()).filter(Boolean)
    if (normalized.length > 0) {
      effectivePlatforms.splice(0, effectivePlatforms.length, ...normalized)
    }
  }

  const conditions: string[] = [dailySpendWindow(1, 2), buildClientCondition(3)]
  const params: unknown[] = [startDate, endDate, clientId]
  let idx = 4

  if (effectivePlatforms && effectivePlatforms.length > 0) {
    conditions.push(`ms.platform = ANY($${idx})`)
    params.push(effectivePlatforms)
    idx++
  }
  const searchParam = search ? idx : undefined
  if (search) {
    const escaped = String(search).replace(/%/g, '\\%').replace(/_/g, '\\_')
    params.push(`%${escaped}%`)
    idx++
  }
  const having = campaignHavingSql(searchParam, runningOnly)
  const where = conditions.join(' AND ')

  try {
    const countResult = await queryOne(`
      SELECT COUNT(*) AS count FROM (
        SELECT 1 FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id
        WHERE ${where}
        GROUP BY ${campaignGroupSql}
        ${having}
      ) matching_campaigns
    `, params)
    const total = Number(countResult?.count || 0)

    params.push(startDate)
    const leadStartIdx = idx
    idx++
    params.push(endDate)
    const leadEndIdx = idx
    idx++
    const timezoneIdx = idx
    params.push(await resolveClientTimezone(clientId))
    idx++
    params.push(limit)
    const limitIdx = idx
    idx++
    params.push(offset)
    const offsetIdx = idx

    // Unique reach and provider cost per result are available at the monthly grain.
    const wholeCampaignMonth = `COUNT(DISTINCT ms.id) = 1
      AND MIN(ms.period) = to_char($1::date, 'YYYY-MM')
      AND $1::date = date_trunc('month', $1::date)::date
      AND $2::date = ($1::date + interval '1 month - 1 day')::date`
    const rows = await queryRows(`
      WITH campaigns AS (
        SELECT
          ms.campaign_id,
          (array_agg(ms.campaign_name ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] AS campaign_name,
          ms.platform,
          ARRAY_AGG(DISTINCT ms.connection_id) AS connection_ids,
          (array_agg(ms.campaign_type ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] AS campaign_type,
          (array_agg(ms.campaign_status ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] AS campaign_status,
          SUM(ds.spend) as spend,
          SUM(ds.impressions) as impressions,
          SUM(ds.clicks) as clicks,
          SUM(ds.conversions) as conversions,
          NULLIF(SUM(ds.revenue), 0) as revenue,
          CASE WHEN ${wholeCampaignMonth}
            THEN MAX(ms.reach) END as reach,
          CASE WHEN ${wholeCampaignMonth}
            THEN MAX(ms.cost_per_result) END as cost_per_result,
          (array_agg(ms.result_type ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] as result_type,
          (array_agg(ms.end_date ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] as end_date,
          (array_agg(ms.bid_strategy ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] as bid_strategy,
          (array_agg(ms.budget_type ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] as budget_type,
          (array_agg(ms.id ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id))[1] as media_spend_id,
          ARRAY_AGG(DISTINCT ms.id) as media_spend_ids
        FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id
        WHERE ${where}
        GROUP BY ${campaignGroupSql}
        ${having}
      )
      SELECT
        c.*,
        pm.meta_onsite_leads,
        pm.meta_website_leads,
        pm.google_form_leads,
        pm.google_call_clicks,
        pm.google_directions,
        COALESCE(la.lead_count, 0) AS lead_count,
        COALESCE(la.platform_lead_count, 0) AS platform_lead_count,
        COALESCE(la.lead_new_count, 0) AS lead_new_count,
        COALESCE(la.lead_contacted_count, 0) AS lead_contacted_count,
        COALESCE(la.lead_qualified_count, 0) AS lead_qualified_count,
        COALESCE(la.lead_won_count, 0) AS lead_won_count,
        COALESCE(la.lead_lost_count, 0) AS lead_lost_count,
        CASE WHEN COALESCE(la.lead_count, 0) > 0 THEN c.spend / la.lead_count ELSE NULL END AS cost_per_lead
      FROM campaigns c
      LEFT JOIN LATERAL (
        SELECT
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms2.meta_onsite_leads) THEN SUM(ms2.meta_onsite_leads) END AS meta_onsite_leads,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms2.meta_website_leads) THEN SUM(ms2.meta_website_leads) END AS meta_website_leads,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms2.google_form_leads) THEN SUM(ms2.google_form_leads) END AS google_form_leads,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms2.google_call_clicks) THEN SUM(ms2.google_call_clicks) END AS google_call_clicks,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms2.google_directions) THEN SUM(ms2.google_directions) END AS google_directions
        FROM media_spend ms2
        WHERE ms2.id = ANY(c.media_spend_ids)
      ) pm ON TRUE
      LEFT JOIN LATERAL (
        SELECT ${PORTAL_LEAD_STATUS_SELECT}, COUNT(*) FILTER (WHERE l.source <> 'driveagent')::int AS platform_lead_count
        FROM leads l
        WHERE l.client_id = $3
          AND l.deleted_at IS NULL
          AND l.submitted_at >= ($${leadStartIdx}::timestamp AT TIME ZONE $${timezoneIdx}::text)
          AND l.submitted_at < (($${leadEndIdx}::date + 1)::timestamp AT TIME ZONE $${timezoneIdx}::text)
          AND ${leadMatchesCampaignSql('c', 'l', 'ms.connection_id = ANY(c.connection_ids)')}
          AND ${PORTAL_VISIBLE_LEADS_EXISTS}
      ) la ON TRUE
      ORDER BY ${sortBy === 'cost_per_lead' ? 'cost_per_lead' : sortBy} ${sortDir} NULLS LAST
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `, params)

    const campaigns = rows.map((r) => {
      const spend = toNum(r.spend)
      const impressions = toNum(r.impressions)
      const clicks = toNum(r.clicks)
      const conversions = toNum(r.conversions)
      const revenue = r.revenue == null ? null : toNum(r.revenue)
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
        campaignId: r.campaign_id,
        campaignName: r.campaign_name,
        platform: r.platform,
        platformDisplayName: ANALYTICS_PLATFORM_LABELS[r.platform] || r.platform,
        platformColor: PLATFORM_COLORS[r.platform] || '#888888',
        campaignType: r.campaign_type,
        campaignStatus: r.campaign_status,
        spend,
        impressions,
        clicks,
        conversions,
        revenue,
        ...metrics,
        ...platformMetrics,
        reach: r.reach == null ? null : toNum(r.reach),
        costPerResult: r.cost_per_result != null
          ? toNum(r.cost_per_result)
          : (r.platform === 'google_ads' && conversions > 0 ? metrics.costPerConversion ?? null : null),
        resultType: r.result_type || (r.platform === 'google_ads' && conversions > 0 ? 'Conversions' : null),
        endDate: toDateOnly(r.end_date),
        bidStrategy: r.bid_strategy || null,
        budgetType: r.budget_type || null,
        leadCount: Number(r.lead_count || 0),
        platformLeadCount: Number(r.platform_lead_count || 0),
        leadNewCount: Number(r.lead_new_count || 0),
        leadContactedCount: Number(r.lead_contacted_count || 0),
        leadQualifiedCount: Number(r.lead_qualified_count || 0),
        leadWonCount: Number(r.lead_won_count || 0),
        leadLostCount: Number(r.lead_lost_count || 0),
        costPerLead: r.cost_per_lead == null ? null : toNum(r.cost_per_lead),
        mediaSpendId: r.media_spend_id
      }
    })

    return { campaigns, total, limit, offset }
  } catch (error) {
    console.error('Portal analytics campaigns failed:', error)
    throw createError({ statusCode: 500, statusMessage: 'Failed to fetch campaigns' })
  }
})
