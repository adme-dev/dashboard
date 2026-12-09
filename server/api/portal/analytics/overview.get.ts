import { previousWindow } from '~~/server/utils/ga4Funnel'
/**
 * Portal Analytics Overview — client-scoped
 * GET /api/portal/analytics/overview
 *
 * Query params: startDate, endDate, platform?, runningOnly
 * Strips commission/budget data (clients shouldn't see those).
 */
import { queryOne, queryRows } from '~~/server/utils/db'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { dailySpendWindow, computeMetrics, computePlatformLeadMetrics, computeBlendedPlatformLeadTotals, toNum, ANALYTICS_PLATFORM_LABELS, PLATFORM_COLORS, buildClientCondition } from '~~/server/utils/analyticsMetrics'
import {
  PORTAL_LEAD_STATUS_SELECT,
  PORTAL_VISIBLE_LEADS_EXISTS,
  leadPlatformForSourceSql
} from '~~/server/utils/leads/portalAnalytics'

function normalizePlatform(raw: string): string {
  const value = raw.trim().toLowerCase()
  if (value === 'google') {
    return 'google_ads'
  }
  if (value === 'meta_ads' || value === 'facebook' || value === 'instagram' || value === 'fb') {
    return 'meta'
  }
  return value
}

function normalizePlatformList(values: string[] | null): string[] | null {
  if (!values || values.length === 0) return null
  const normalized = values
    .map(value => normalizePlatform(value))
    .map(value => value.trim())
    .filter(Boolean)
  return normalized.length > 0 ? normalized : null
}

export default defineEventHandler(async (event) => {
  const clientUser = await requireClientAuth(event)

  if (!clientUser.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access not enabled for your account' })
  }

  const clientId = clientUser.clientId
  const q = getQuery(event)

  const startDate = q.startDate as string
  const endDate = q.endDate as string
  const runningOnly = String(q.runningOnly || '').toLowerCase() === '1'
    || String(q.runningOnly || '').toLowerCase() === 'true'
  if (!startDate || !endDate) {
    throw createError({ statusCode: 400, statusMessage: 'startDate and endDate are required' })
  }

  const platforms = normalizePlatformList(
    q.platform ? String(q.platform).split(',').map(p => p.trim()).filter(Boolean) : null
  )
  const explicitPlatforms = platforms && platforms.length > 0

  let effectivePlatforms = explicitPlatforms ? [...platforms] : null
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

  const leadPlatforms = effectivePlatforms
    ?.map(p => (p === 'google_ads' ? 'google' : p === 'meta' ? 'meta' : null))
    .filter((p): boolean => Boolean(p))
    .map(p => p as string)

  // Build WHERE — match via direct client_id, social_connections.client_id, or ad_account_client_map
  const conditions: string[] = [dailySpendWindow(1, 2), buildClientCondition(3)]
  const params: unknown[] = [startDate, endDate, clientId]
  let idx = 4

  if (effectivePlatforms && effectivePlatforms.length > 0) {
    conditions.push(`ms.platform = ANY($${idx})`)
    params.push(effectivePlatforms)
    idx++
  }
  if (runningOnly && effectivePlatforms && effectivePlatforms.length > 0) {
    params.push(['ACTIVE', 'ENABLED', 'DELIVERING', 'RUNNING'].map(s => s.toUpperCase()))
    conditions.push(`(
      (ms.end_date IS NULL OR ms.end_date >= CURRENT_DATE)
      AND (
        ms.campaign_status IS NULL
        OR UPPER(ms.campaign_status) = ANY($${idx}::text[])
      )
    )`)
  }

  const where = conditions.join(' AND ')

  // Previous period
  const { prevStart, prevEnd } = previousWindow(startDate, endDate)

  try {
    const timezone = await resolveClientTimezone(clientId)
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    // By platform
    const byPlatformRows = await queryRows(`
      WITH base AS (
        SELECT
          ms.id,
          ms.platform,
          ms.campaign_id,
          ds.spend_date,
          ds.spend,
          ds.impressions,
          ds.clicks,
          ds.conversions,
          ds.revenue
        FROM media_spend ms
          JOIN daily_spend ds ON ds.media_spend_id = ms.id
        WHERE ${where}
      ),
      platform_leads AS (
        SELECT
          ms.platform,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms.meta_onsite_leads) THEN SUM(ms.meta_onsite_leads) END AS meta_onsite_leads,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms.meta_website_leads) THEN SUM(ms.meta_website_leads) END AS meta_website_leads,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms.google_form_leads) THEN SUM(ms.google_form_leads) END AS google_form_leads,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms.google_call_clicks) THEN SUM(ms.google_call_clicks) END AS google_call_clicks,
          CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(ms.google_directions) THEN SUM(ms.google_directions) END AS google_directions
        FROM media_spend ms
        WHERE ms.id IN (SELECT DISTINCT id FROM base)
        GROUP BY ms.platform
      )
      SELECT
        b.platform,
        SUM(b.spend) as spend,
        SUM(b.impressions) as impressions,
        SUM(b.clicks) as clicks,
        SUM(b.conversions) as conversions,
        NULLIF(SUM(b.revenue), 0) as revenue,
        (COUNT(DISTINCT b.spend_date) FILTER (WHERE b.spend_date < $${params.length + 1}::date))::int AS observed_days,
        MAX(b.spend_date)::text AS last_observed_date,
        COUNT(DISTINCT b.campaign_id) as campaign_count,
        pl.meta_onsite_leads,
        pl.meta_website_leads,
        pl.google_form_leads,
        pl.google_call_clicks,
        pl.google_directions
      FROM base b
      LEFT JOIN platform_leads pl ON pl.platform = b.platform
      GROUP BY b.platform, pl.meta_onsite_leads, pl.meta_website_leads, pl.google_form_leads, pl.google_call_clicks, pl.google_directions
      ORDER BY spend DESC
    `, [...params, today])

    // Previous period
    const prevConditions: string[] = [dailySpendWindow(1, 2), buildClientCondition(3)]
    const prevParams: unknown[] = [prevStart, prevEnd, clientId]
    let prevIdx = 4
    if (effectivePlatforms && effectivePlatforms.length > 0) {
      prevConditions.push(`ms.platform = ANY($${prevIdx})`)
      prevParams.push(effectivePlatforms)
      prevIdx++
    }
    if (runningOnly && effectivePlatforms && effectivePlatforms.length > 0) {
      prevParams.push(['ACTIVE', 'ENABLED', 'DELIVERING', 'RUNNING'].map(s => s.toUpperCase()))
      prevConditions.push(`(
        (ms.end_date IS NULL OR ms.end_date >= CURRENT_DATE)
        AND (
          ms.campaign_status IS NULL
          OR UPPER(ms.campaign_status) = ANY($${prevIdx}::text[])
        )
      )`)
      prevIdx++
    }

    const prevRows = await queryRows(`
      SELECT
        SUM(ds.spend) as spend,
        SUM(ds.impressions) as impressions,
        SUM(ds.clicks) as clicks,
        SUM(ds.conversions) as conversions,
        NULLIF(SUM(ds.revenue), 0) as revenue
      FROM media_spend ms
        JOIN daily_spend ds ON ds.media_spend_id = ms.id
      WHERE ${prevConditions.join(' AND ')}
    `, prevParams)

    const leadConditions = [
      'l.client_id = $1',
      'l.deleted_at IS NULL',
      'l.submitted_at >= ($2::timestamp AT TIME ZONE $4::text)',
      `l.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE $4::text)`,
      PORTAL_VISIBLE_LEADS_EXISTS
    ]
    const leadParams: unknown[] = [clientId, startDate, endDate, timezone]
    if (effectivePlatforms && effectivePlatforms.length > 0) {
      leadConditions.push(`${leadPlatformForSourceSql('l')} = ANY($5)`)
      leadParams.push(effectivePlatforms)
    } else if (runningOnly && leadPlatforms && leadPlatforms.length > 0) {
      leadConditions.push('l.source = ANY($5)')
      leadParams.push(leadPlatforms)
    }

    const leadRows = await queryRows(`
      SELECT
        ${PORTAL_LEAD_STATUS_SELECT},
        COUNT(*) FILTER (WHERE l.contacted_at IS NOT NULL)::int AS lead_contacted_at_count,
        COUNT(*) FILTER (
          WHERE l.contacted_at IS NULL
            AND l.status IN ('new', 'contacted', 'qualified')
        )::int AS lead_uncontacted_count,
        AVG(EXTRACT(EPOCH FROM (l.contacted_at - l.submitted_at)) / 60)
          FILTER (WHERE l.contacted_at IS NOT NULL) AS avg_response_minutes
      FROM leads l
      WHERE ${leadConditions.join(' AND ')}
    `, leadParams)

    const leadPlatformRows = await queryRows(`
      SELECT
        ${leadPlatformForSourceSql('l')} AS platform,
        ${PORTAL_LEAD_STATUS_SELECT},
        COUNT(*) FILTER (WHERE l.contacted_at IS NOT NULL)::int AS lead_contacted_at_count,
        COUNT(*) FILTER (
          WHERE l.contacted_at IS NULL
            AND l.status IN ('new', 'contacted', 'qualified')
        )::int AS lead_uncontacted_count
      FROM leads l
      WHERE ${leadConditions.join(' AND ')}
      GROUP BY ${leadPlatformForSourceSql('l')}
    `, leadParams)

    const prevLeadConditions = [
      'l.client_id = $1',
      'l.deleted_at IS NULL',
      'l.submitted_at >= ($2::timestamp AT TIME ZONE $4::text)',
      `l.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE $4::text)`,
      PORTAL_VISIBLE_LEADS_EXISTS
    ]
    const prevLeadParams: unknown[] = [
      clientId,
      prevStart,
      prevEnd,
      timezone
    ]
    if (effectivePlatforms && effectivePlatforms.length > 0) {
      prevLeadConditions.push(`${leadPlatformForSourceSql('l')} = ANY($5)`)
      prevLeadParams.push(effectivePlatforms)
    } else if (runningOnly && leadPlatforms && leadPlatforms.length > 0) {
      prevLeadConditions.push('l.source = ANY($5)')
      prevLeadParams.push(leadPlatforms)
    }

    const prevLeadRows = await queryRows(`
      SELECT ${PORTAL_LEAD_STATUS_SELECT}
      FROM leads l
      WHERE ${prevLeadConditions.join(' AND ')}
    `, prevLeadParams)

    // Compute totals
    let totalSpend = 0, totalImpressions = 0, totalClicks = 0, totalConversions = 0, totalRevenue = 0
    for (const r of byPlatformRows) {
      totalSpend += toNum(r.spend)
      totalImpressions += toNum(r.impressions)
      totalClicks += toNum(r.clicks)
      totalConversions += toNum(r.conversions)
      totalRevenue += toNum(r.revenue)
    }

    const totalsMetrics = computeMetrics(totalSpend, totalImpressions, totalClicks, totalConversions, totalRevenue)
    const leadsByPlatform = new Map(leadPlatformRows.map(row => [
      row.platform,
      {
        leads: Number(row.lead_count || 0),
        leadWon: Number(row.lead_won_count || 0),
        leadContactedAt: Number(row.lead_contacted_at_count || 0),
        leadUncontacted: Number(row.lead_uncontacted_count || 0)
      }
    ]))

    const byPlatform = byPlatformRows.map((r) => {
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
      const leadMetrics = leadsByPlatform.get(r.platform) || { leads: 0, leadWon: 0, leadContactedAt: 0, leadUncontacted: 0 }
      return {
        platform: r.platform,
        displayName: ANALYTICS_PLATFORM_LABELS[r.platform] || r.platform,
        color: PLATFORM_COLORS[r.platform] || '#888888',
        spend,
        impressions,
        clicks,
        conversions,
        revenue,
        ...metrics,
        ...platformMetrics,
        leads: leadMetrics.leads,
        leadWon: leadMetrics.leadWon,
        leadContactedAt: leadMetrics.leadContactedAt,
        leadUncontacted: leadMetrics.leadUncontacted,
        costPerLead: leadMetrics.leads > 0 ? spend / leadMetrics.leads : null,
        campaignCount: Number(r.campaign_count || 0),
        pctOfTotal: totalSpend > 0 ? Math.round((spend / totalSpend) * 10000) / 100 : 0
      }
    })

    const prev = prevRows[0] || {}
    const pSpend = toNum(prev.spend)
    const pImpressions = toNum(prev.impressions)
    const pClicks = toNum(prev.clicks)
    const pConversions = toNum(prev.conversions)
    const pRevenue = prev.revenue == null ? null : toNum(prev.revenue)
    const prevMetrics = computeMetrics(pSpend, pImpressions, pClicks, pConversions, pRevenue)
    const leadTotals = leadRows[0] || {}
    const previousLeadTotals = prevLeadRows[0] || {}

    const lastClosedDay = Math.min(Date.parse(endDate), Date.parse(today) - 86400000)
    const daysRequested = Math.max(0, 1 + (lastClosedDay - Date.parse(startDate)) / 86400000)
    const coverageNotes = byPlatformRows.flatMap((row) => {
      if (row.observed_days >= daysRequested) return []
      const name = ANALYTICS_PLATFORM_LABELS[row.platform] || row.platform
      return [`${name} has recorded data on ${row.observed_days} of ${daysRequested} closed dates. Latest recorded date: ${row.last_observed_date}.`]
    })
    for (const platform of effectivePlatforms || []) {
      if (daysRequested && !byPlatformRows.some(row => row.platform === platform)) {
        coverageNotes.push(`No daily figures are available for ${ANALYTICS_PLATFORM_LABELS[platform] || platform} in this period.`)
      }
    }
    if (daysRequested && !byPlatformRows.length && !coverageNotes.length) coverageNotes.push('No daily paid-media figures are available for this period.')

    const blendedPlatformLeads = computeBlendedPlatformLeadTotals(byPlatform)

    // Note: no budget or commission fields exposed to clients
    return {
      provisional: startDate <= today && endDate >= today,
      coverageNotes,
      totals: {
        spend: byPlatformRows.length ? totalSpend : null,
        impressions: byPlatformRows.length ? totalImpressions : null,
        clicks: byPlatformRows.length ? totalClicks : null,
        conversions: byPlatformRows.length ? totalConversions : null,
        revenue: totalRevenue || null,
        leads: Number(leadTotals.lead_count || 0),
        leadNew: Number(leadTotals.lead_new_count || 0),
        leadContacted: Number(leadTotals.lead_contacted_count || 0),
        leadContactedAt: Number(leadTotals.lead_contacted_at_count || 0),
        leadUncontacted: Number(leadTotals.lead_uncontacted_count || 0),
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
      previousPeriod: {
        spend: prev.spend == null ? null : pSpend,
        impressions: prev.spend == null ? null : pImpressions,
        clicks: prev.spend == null ? null : pClicks,
        conversions: prev.spend == null ? null : pConversions,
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
  } catch (error) {
    console.error('Portal analytics overview failed:', error)
    throw createError({ statusCode: 500, statusMessage: 'Failed to fetch analytics' })
  }
})
