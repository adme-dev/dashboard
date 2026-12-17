import { createError } from 'h3'
import { ownerClientNameSql } from './clientReads'
import { escapeLike } from '../toolContext'
import { clientScopeSql, requireMarketingReadPermission, requireScopedClient, resolveStoredReportingTenant, type MarketingReadScope } from './readScope'
import { queryRowsFresh as queryRows, queryOneFresh as queryOne } from '~~/server/utils/db'
import { computeMetrics, computePlatformLeadMetrics, toNum, toDateOnly, ANALYTICS_PLATFORM_LABELS, PLATFORM_COLORS, buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { buildCampaignDeepLink } from '~~/server/utils/platformDeepLinks'
import {
  PORTAL_LEAD_STATUS_SELECT,
  leadMatchesCampaignSql,
  leadPlatformForSourceSql
} from '~~/server/utils/leads/portalAnalytics'
import { scoreCampaignHealth } from '~~/server/utils/campaignHealth'
import { normalizeBudgetPlatform, buildCampaignBudgetIdentity } from '~~/server/utils/campaignBudgetIdentity'

const ALLOWED_SORT = ['spend', 'budget', 'impressions', 'clicks', 'conversions', 'revenue', 'campaign_name', 'platform', 'lead_count', 'cost_per_lead', 'reach', 'cost_per_result', 'end_date', 'health_score'] as const

export type CampaignReadQuery = { startDate: string, endDate: string, clientId?: string, clientName?: string, platforms?: string[], search?: string, showInactive: boolean, sortBy: string, sortDir: 'ASC' | 'DESC', limit: number, offset: number }
export function parseCampaignBrowserQuery(q: Record<string, unknown>): CampaignReadQuery {
  if (q.clientId != null && (typeof q.clientId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(q.clientId))) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid reporting client' })
  }
  return {
    startDate: typeof q.startDate === 'string' ? q.startDate : '',
    endDate: typeof q.endDate === 'string' ? q.endDate : '',
    clientId: typeof q.clientId === 'string' ? q.clientId : undefined,
    platforms: q.platform ? String(q.platform).split(',').map(p => p.trim()).filter(Boolean).map(normalizeBudgetPlatform) : undefined,
    search: typeof q.search === 'string' ? q.search : undefined,
    showInactive: q.showInactive === 'true',
    sortBy: String(q.sortBy || 'spend'),
    sortDir: q.sortDir === 'asc' ? 'ASC' : 'DESC',
    limit: Math.min(Math.max(Number(q.limit) || 50, 1), 200),
    offset: Math.max(Number(q.offset) || 0, 0)
  }
}

type CampaignBreakdown = {
  dimension_type: string
  dimension_value: string
  spend: number
  impressions: number
  clicks: number
  conversions: number
  revenue: number
}

export async function readCampaignAnalytics(scope: MarketingReadScope, query: CampaignReadQuery, csv?: { includeBreakdowns: boolean }) {
  requireMarketingReadPermission(scope, 'campaigns')
  const { startDate, endDate, clientId, platforms, search, showInactive } = query
  if (!isCampaignDate(startDate) || !isCampaignDate(endDate) || startDate > endDate) throw createError({ statusCode: 400, statusMessage: 'Invalid reporting range' })
  if (clientId) await requireScopedClient(scope, clientId)
  if (scope.clientIds?.length === 0) {
    return { campaigns: [], total: 0, limit: query.limit, offset: query.offset, coverageDeltaStatus: 'unavailable_for_client_scope' }
  }
  const tenantId = await resolveStoredReportingTenant(scope, 'campaigns')
  const sortBy = ALLOWED_SORT.includes(query.sortBy as any) ? query.sortBy : 'spend'
  const sortDir = query.sortDir === 'ASC' ? 'ASC' : 'DESC'
  const limit = Math.min(Math.max(query.limit || 50, 1), 200)
  const offset = Math.max(query.offset || 0, 0)
  // $1,$2 = ISO start/end dates consumed by the daily_spend window CTE (day-accurate).
  // Other filters start at $3; the lead LATERAL reuses $1/$2 for its date window.
  const params: unknown[] = [startDate, endDate]
  const authorityPredicate = clientScopeSql(scope, 'ms.client_id', params)
  const conditions: string[] = [authorityPredicate]
  let idx = params.length + 1

  if (clientId) {
    conditions.push(scope.ownerVerified ? buildClientCondition(idx) : `ms.client_id = $${idx}`)
    params.push(clientId)
    idx++
  }
  const ownerName = ownerClientNameSql(scope, query.clientName, 'ms.client_id', params)
  if (ownerName) {
    conditions.push(ownerName)
    idx = params.length + 1
  }
  if (platforms && platforms.length > 0) {
    conditions.push(`ms.platform = ANY($${idx})`)
    params.push(platforms)
    idx++
  }
  if (search) {
    const escaped = escapeLike(String(search))
    conditions.push(`ms.campaign_name ILIKE $${idx}`)
    params.push(`%${escaped}%`)
    idx++
  }
  if (!showInactive) {
    // Exclude deleted/archived/removed campaigns
    conditions.push(`(ms.campaign_status IS NULL OR ms.campaign_status NOT IN ('DELETED', 'ARCHIVED', 'REMOVED', 'deleted', 'archived', 'removed'))`)
  }

  const where = 'WHERE ' + conditions.join(' AND ')
  const scopedMedia = `SELECT ms.* FROM media_spend ms LEFT JOIN social_connections sc ON sc.id = ms.connection_id ${where}`

  try {
    // Count total (only campaigns with spend in the day-accurate window)
    const countResult = csv
      ? null
      : await queryOne(`
      WITH scoped_media AS (${scopedMedia})
      SELECT COUNT(*) as count
      FROM (
        SELECT 1
        FROM scoped_media ms
        LEFT JOIN social_connections sc ON ms.connection_id = sc.id
        JOIN (SELECT ds.media_spend_id FROM daily_spend ds JOIN scoped_media sm ON sm.id = ds.media_spend_id WHERE ds.spend_date BETWEEN $1 AND $2 GROUP BY ds.media_spend_id) d
          ON d.media_spend_id = ms.id
        GROUP BY
          ms.platform,
          ms.client_id, ms.connection_id,
          COALESCE(sc.account_id, ms.connection_id::text, 'unlinked'),
          COALESCE(ms.campaign_id, ms.id::text),
          ms.campaign_name,
          ms.campaign_type,
          ms.campaign_status
      ) grouped_campaigns
    `, params)
    const total = Number(countResult?.count || 0)

    // Fetch campaigns. Lead window reuses $1/$2 (same start/end dates).
    const leadStartIdx = 1
    const leadEndIdx = 2
    params.push(csv ? null : limit)
    const limitIdx = idx
    idx++
    params.push(csv ? 0 : offset)
    const offsetIdx = idx

    const rows = await queryRows(`
      WITH scoped_media AS (${scopedMedia}), authorized_media AS (SELECT ms.* FROM media_spend ms WHERE ${authorityPredicate}), daily AS (
        SELECT ds.media_spend_id,
               SUM(ds.spend) as spend,
               SUM(ds.impressions) as impressions,
               SUM(ds.clicks) as clicks,
               SUM(ds.conversions) as conversions,
               SUM(ds.revenue) as revenue
        FROM daily_spend ds
        JOIN scoped_media ms ON ms.id = ds.media_spend_id
        WHERE ds.spend_date BETWEEN $1 AND $2
        GROUP BY ds.media_spend_id
      ),
      lifetime AS (
        SELECT ms.client_id, ms.platform, COALESCE(ms.connection_id::text, 'unlinked') AS connection_key,
               COALESCE(ms.campaign_id, ms.id::text) AS campaign_key,
               MIN(ds.spend_date) FILTER (WHERE ds.spend > 0) AS first_served_date,
               MAX(ds.spend_date) FILTER (WHERE ds.spend > 0) AS last_served_date
        FROM daily_spend ds
        JOIN scoped_media ms ON ms.id = ds.media_spend_id
        GROUP BY ms.client_id, ms.platform, COALESCE(ms.connection_id::text, 'unlinked'), COALESCE(ms.campaign_id, ms.id::text)
      ),
      campaigns AS (
        SELECT
          ms.campaign_id,
          ms.campaign_name,
          ms.platform,
          ms.campaign_type,
          ms.campaign_status,
          ms.client_id,
          c.name as client_name,
          COALESCE(sc.account_id, ms.connection_id::text, 'unlinked') as budget_account_group,
          SUM(d.spend) as spend,
          SUM(ms.budget_allocated) as budget,
          BOOL_OR(ms.budget_rolling) as budget_rolling,
          SUM(d.impressions) as impressions,
          SUM(d.clicks) as clicks,
          SUM(d.conversions) as conversions,
          COALESCE(SUM(d.revenue), 0) as revenue,
          CASE WHEN COUNT(*) = COUNT(ms.meta_onsite_leads) THEN SUM(ms.meta_onsite_leads) END as meta_onsite_leads,
          CASE WHEN COUNT(*) = COUNT(ms.meta_website_leads) THEN SUM(ms.meta_website_leads) END as meta_website_leads,
          CASE WHEN COUNT(*) = COUNT(ms.google_form_leads) THEN SUM(ms.google_form_leads) END as google_form_leads,
          CASE WHEN COUNT(*) = COUNT(ms.google_call_clicks) THEN SUM(ms.google_call_clicks) END as google_call_clicks,
          CASE WHEN COUNT(*) = COUNT(ms.google_directions) THEN SUM(ms.google_directions) END as google_directions,
          SUM(ms.reach) as reach,
          (array_agg(ms.cost_per_result ORDER BY ms.synced_at DESC NULLS LAST))[1] as cost_per_result,
          (array_agg(ms.result_type ORDER BY ms.synced_at DESC NULLS LAST))[1] as result_type,
          (array_agg(ms.frequency ORDER BY ms.synced_at DESC NULLS LAST))[1] as frequency,
          (array_agg(ms.serving_status ORDER BY ms.serving_status_synced_at DESC NULLS LAST))[1] as serving_status,
          (array_agg(to_jsonb(ms.serving_status_reasons) ORDER BY ms.serving_status_synced_at DESC NULLS LAST))[1] as serving_status_reasons,
          (array_agg(to_jsonb(ms.provider_serving_status_reasons) ORDER BY ms.serving_status_synced_at DESC NULLS LAST))[1] as provider_serving_status_reasons,
          MAX(ms.serving_status_synced_at) as serving_status_synced_at,
          (array_agg(ms.serving_status_unavailable_reason ORDER BY ms.synced_at DESC NULLS LAST))[1] as serving_status_unavailable_reason,
          (array_agg(ms.quality_ranking ORDER BY ms.synced_at DESC NULLS LAST))[1] as quality_ranking,
          (array_agg(ms.engagement_rate_ranking ORDER BY ms.synced_at DESC NULLS LAST))[1] as engagement_rate_ranking,
          (array_agg(ms.conversion_rate_ranking ORDER BY ms.synced_at DESC NULLS LAST))[1] as conversion_rate_ranking,
          (array_agg(ms.impression_share ORDER BY ms.impression_share_synced_at DESC NULLS LAST))[1] as impression_share,
          (array_agg(ms.lost_impression_share_budget ORDER BY ms.impression_share_synced_at DESC NULLS LAST))[1] as lost_impression_share_budget,
          (array_agg(ms.lost_impression_share_rank ORDER BY ms.impression_share_synced_at DESC NULLS LAST))[1] as lost_impression_share_rank,
          MAX(ms.impression_share_synced_at) as impression_share_synced_at,
          (array_agg(ms.impression_share_unavailable_reason ORDER BY ms.synced_at DESC NULLS LAST))[1] as impression_share_unavailable_reason,
          (array_agg(ms.end_date ORDER BY ms.synced_at DESC NULLS LAST))[1] as end_date,
          (array_agg(ms.bid_strategy ORDER BY ms.synced_at DESC NULLS LAST))[1] as bid_strategy,
          (array_agg(ms.budget_type ORDER BY ms.synced_at DESC NULLS LAST))[1] as budget_type,
          (array_agg(ms.period ORDER BY ms.synced_at DESC NULLS LAST))[1] as budget_period,
          COUNT(DISTINCT ms.period)::int as budget_period_count,
          MAX(ms.synced_at) as last_synced,
          MIN(lifetime.first_served_date) as first_served_date,
          MAX(lifetime.last_served_date) as last_served_date,
          (array_agg(ms.id ORDER BY ms.synced_at DESC NULLS LAST))[1] as media_spend_id,
          (array_agg(ms.connection_id ORDER BY ms.synced_at DESC NULLS LAST))[1] as connection_id,
          (array_agg(sc.account_id ORDER BY ms.synced_at DESC NULLS LAST))[1] as connection_account_id,
          (array_agg(sc.metadata::text ORDER BY ms.synced_at DESC NULLS LAST))[1] as connection_metadata,
          ${csv?.includeBreakdowns ? 'ARRAY_AGG(DISTINCT ms.id) AS breakdown_spend_ids,' : ''}
          row_number() OVER (
            PARTITION BY ms.client_id, ms.platform, ms.connection_id, ms.campaign_id
            ORDER BY max(ms.synced_at) DESC NULLS LAST, ms.campaign_name, ms.campaign_type, ms.campaign_status
          ) = 1 AS bridge_lead_group
        FROM scoped_media ms
        JOIN daily d ON d.media_spend_id = ms.id
        LEFT JOIN lifetime
          ON lifetime.client_id IS NOT DISTINCT FROM ms.client_id AND lifetime.platform = ms.platform
         AND lifetime.connection_key = COALESCE(ms.connection_id::text, 'unlinked')
         AND lifetime.campaign_key = COALESCE(ms.campaign_id, ms.id::text)
        LEFT JOIN agency_clients c ON ms.client_id = c.id
        LEFT JOIN social_connections sc ON ms.connection_id = sc.id
        GROUP BY
          ms.campaign_id,
          ms.campaign_name,
          ms.platform,
          ms.campaign_type,
          ms.campaign_status,
          ms.client_id, ms.connection_id,
          c.name,
          COALESCE(sc.account_id, ms.connection_id::text, 'unlinked')
      )
      SELECT
        c.*,
        ${csv?.includeBreakdowns
          ? `(
          SELECT jsonb_agg(to_jsonb(sb) - 'media_spend_id' ORDER BY sb.dimension_type, sb.spend DESC)
          FROM (
            SELECT dimension_type, dimension_value, spend, impressions, clicks, conversions, revenue, media_spend_id
            FROM spend_breakdowns WHERE media_spend_id = ANY(c.breakdown_spend_ids)
          ) sb
        ) AS export_breakdowns,`
          : ''}
        account_scope.account_ambiguous,
        CASE WHEN NOT account_scope.account_ambiguous THEN COALESCE(la.lead_count, 0) END AS lead_count,
        CASE WHEN NOT account_scope.account_ambiguous THEN COALESCE(la.native_lead_count, 0) END AS native_lead_count,
        CASE WHEN NOT account_scope.account_ambiguous THEN COALESCE(la.lead_new_count, 0) END AS lead_new_count,
        CASE WHEN NOT account_scope.account_ambiguous THEN COALESCE(la.lead_contacted_count, 0) END AS lead_contacted_count,
        CASE WHEN NOT account_scope.account_ambiguous THEN COALESCE(la.lead_qualified_count, 0) END AS lead_qualified_count,
        CASE WHEN NOT account_scope.account_ambiguous THEN COALESCE(la.lead_won_count, 0) END AS lead_won_count,
        CASE WHEN NOT account_scope.account_ambiguous THEN COALESCE(la.lead_lost_count, 0) END AS lead_lost_count,
        CASE WHEN NOT account_scope.account_ambiguous AND la.lead_count > 0 THEN c.spend / la.lead_count END AS cost_per_lead
      FROM campaigns c
      CROSS JOIN LATERAL (
        SELECT COUNT(DISTINCT COALESCE(am.connection_id::text, 'unlinked')) > 1 AS account_ambiguous
        FROM authorized_media am WHERE am.client_id = c.client_id AND am.platform = c.platform
          AND (am.campaign_id = c.campaign_id OR (c.campaign_id IS NULL AND am.campaign_name = c.campaign_name))
      ) account_scope
      LEFT JOIN LATERAL (
        SELECT ${PORTAL_LEAD_STATUS_SELECT}, COUNT(*) FILTER (WHERE l.source <> 'driveagent')::int AS native_lead_count
        FROM leads l
        WHERE l.deleted_at IS NULL
          AND l.is_test = false
          AND l.submitted_at >= $${leadStartIdx}::date
          AND l.submitted_at < ($${leadEndIdx}::date + INTERVAL '1 day')
          AND ${leadMatchesCampaignSql('c', 'l', 'ms.connection_id = c.connection_id', 'c.bridge_lead_group')}
          AND l.client_id = c.client_id
      ) la ON TRUE
      ORDER BY ${sortBy === 'health_score' ? 'spend' : sortBy} ${sortDir} NULLS LAST
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `, params)

    const clientIds = [...new Set(rows.map((r: any) => r.client_id).filter(Boolean))]
    const targetRows = clientIds.length && (!csv || sortBy === 'health_score')
      ? await queryRows<{ client_id: string, result_type: string, target_cost_per_result: string, target_ctr: string | null, max_frequency: string | null }>(
          `SELECT client_id, result_type, target_cost_per_result, target_ctr, max_frequency
             FROM client_kpi_targets WHERE client_id = ANY($1)`, [clientIds])
      : []
    const targetByKey = new Map(targetRows.map(t => [`${t.client_id}|${t.result_type}`, t]))

    const campaigns = rows.map((r: any) => {
      const spend = toNum(r.spend)
      const impressions = toNum(r.impressions)
      const clicks = toNum(r.clicks)
      const conversions = toNum(r.conversions)
      const revenue = toNum(r.revenue)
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

      const tgt = r.result_type ? targetByKey.get(`${r.client_id}|${r.result_type}`) : null
      const health = scoreCampaignHealth({
        platform: r.platform,
        costPerResult: r.cost_per_result == null ? null : toNum(r.cost_per_result),
        resultCount: conversions,
        spend,
        ctr: metrics.ctr,
        frequency: r.frequency == null ? null : Number(r.frequency),
        qualityRanking: r.quality_ranking,
        engagementRateRanking: r.engagement_rate_ranking,
        conversionRateRanking: r.conversion_rate_ranking,
        impressionShare: r.impression_share == null ? null : Number(r.impression_share),
        target: tgt
          ? {
              targetCostPerResult: toNum(tgt.target_cost_per_result),
              targetCtr: tgt.target_ctr == null ? null : Number(tgt.target_ctr),
              maxFrequency: tgt.max_frequency == null ? null : Number(tgt.max_frequency)
            }
          : null
      })

      // Build deep link URL
      let connectionData: { accountId: string, metadata: unknown } | null = null
      if (r.connection_account_id) {
        let metadata: unknown = null
        try {
          metadata = typeof r.connection_metadata === 'string'
            ? JSON.parse(r.connection_metadata)
            : r.connection_metadata
        } catch { /* ignore */ }
        connectionData = { accountId: r.connection_account_id, metadata }
      }
      const deepLinkUrl = buildCampaignDeepLink(r.platform, r.campaign_id, connectionData)
      const budgetPeriod = Number(r.budget_period_count) === 1
        ? r.budget_period
        : null
      const budgetIdentity = buildCampaignBudgetIdentity({
        tenantId,
        clientId: r.client_id,
        platform: r.platform,
        accountId: r.connection_account_id,
        connectionId: r.connection_id,
        campaignExternalId: r.campaign_id,
        campaignName: r.campaign_name,
        mediaSpendId: r.media_spend_id,
        period: budgetPeriod
      })

      return {
        rowKey: budgetIdentity.fallbackKey,
        budgetKey: budgetIdentity.key,
        budgetActionable: budgetIdentity.actionable,
        budgetIdentityIssues: budgetIdentity.issues,
        budgetPeriod: budgetIdentity.period,
        campaignId: r.campaign_id,
        // The most-recently-synced media_spend row for this grouped campaign — the
        // addressable target for budget-allocation writes (MCP round-7 A-1).
        mediaSpendId: r.media_spend_id ?? null,
        campaignName: r.campaign_name,
        platform: r.platform,
        platformDisplayName: ANALYTICS_PLATFORM_LABELS[r.platform] || r.platform,
        platformColor: PLATFORM_COLORS[r.platform] || '#888888',
        campaignType: r.campaign_type,
        campaignStatus: r.campaign_status,
        clientId: r.client_id,
        connectionId: r.connection_id,
        accountLeadAttribution: r.account_ambiguous ? { status: 'ambiguous', leadCount: null, cpl: null, reason: 'multiple_accounts_match_lead_identity' } : { status: 'available', leadCount: r.account_ambiguous ? null : Number(r.lead_count || 0), cpl: r.cost_per_lead == null ? null : toNum(r.cost_per_lead) },
        clientName: r.client_name || 'Unassigned',
        spend,
        budget: toNum(r.budget),
        budgetRolling: r.budget_rolling === true,
        impressions,
        clicks,
        conversions,
        revenue,
        ...metrics,
        ...platformMetrics,
        leadCount: r.account_ambiguous ? null : Number(r.lead_count || 0),
        nativeLeadCount: r.account_ambiguous ? 0 : Number(r.native_lead_count || 0),
        leadNewCount: r.account_ambiguous ? null : Number(r.lead_new_count || 0),
        leadContactedCount: r.account_ambiguous ? null : Number(r.lead_contacted_count || 0),
        leadQualifiedCount: r.account_ambiguous ? null : Number(r.lead_qualified_count || 0),
        leadWonCount: r.account_ambiguous ? null : Number(r.lead_won_count || 0),
        leadLostCount: r.account_ambiguous ? null : Number(r.lead_lost_count || 0),
        costPerLead: r.account_ambiguous || r.cost_per_lead == null ? null : toNum(r.cost_per_lead),
        reach: toNum(r.reach),
        costPerResult: r.cost_per_result != null
          ? toNum(r.cost_per_result)
          : (r.platform === 'google_ads' && conversions > 0 ? metrics.costPerConversion ?? null : null),
        resultType: r.result_type || (r.platform === 'google_ads' && conversions > 0 ? 'Conversions' : null),
        frequency: r.frequency == null ? null : Number(r.frequency),
        servingStatus: r.serving_status || null,
        servingStatusReasons: Array.isArray(r.serving_status_reasons) ? r.serving_status_reasons : [],
        providerServingStatusReasons: Array.isArray(r.provider_serving_status_reasons) ? r.provider_serving_status_reasons : [],
        servingStatusAsOf: r.serving_status_synced_at || null,
        servingStatusUnavailableReason: r.serving_status_unavailable_reason || null,
        impressionShare: r.impression_share == null ? null : Number(r.impression_share) / 100,
        lostImpressionShareBudget: r.lost_impression_share_budget == null ? null : Number(r.lost_impression_share_budget) / 100,
        lostImpressionShareRank: r.lost_impression_share_rank == null ? null : Number(r.lost_impression_share_rank) / 100,
        impressionShareAsOf: r.impression_share_synced_at || null,
        impressionShareUnavailableReason: r.impression_share_unavailable_reason || null,
        firstServedDate: toDateOnly(r.first_served_date),
        lastServedDate: toDateOnly(r.last_served_date),
        endDate: toDateOnly(r.end_date),
        bidStrategy: r.bid_strategy || null,
        budgetType: r.budget_type || null,
        health,
        lastSynced: r.last_synced,
        deepLinkUrl,
        ...(csv?.includeBreakdowns ? { exportBreakdowns: (r.export_breakdowns || []) as CampaignBreakdown[] } : {})
      }
    })

    // health_score is computed in JS after LIMIT/OFFSET, so this sort is page-local
    // (not a global ranking). The SQL above falls back to ORDER BY spend to keep page
    // composition stable across requests.
    if (sortBy === 'health_score') {
      const dir = sortDir === 'ASC' ? 1 : -1
      campaigns.sort((a, b) => {
        const av = a.health?.score, bv = b.health?.score
        if (av == null && bv == null) return 0
        if (av == null) return 1
        if (bv == null) return -1
        return (av - bv) * dir
      })
    }

    return { campaigns, total: csv ? campaigns.length : total, limit, offset, coverageDeltaStatus: scope.ownerVerified && scope.clientIds === null ? 'owner_global_available' : 'unavailable_for_client_scope' }
  } catch (error) {
    console.error('Analytics campaigns failed:', error)
    throw createError({ statusCode: 500, statusMessage: 'Failed to fetch campaigns' })
  }
}

function isCampaignDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export async function readLeadAttribution(scope: MarketingReadScope, query: {
  startDate: string
  endDate: string
  clientId?: string
  clientName?: string
  platform?: 'meta' | 'google'
  campaignId?: string
  campaignName?: string
}) {
  requireMarketingReadPermission(scope, 'campaigns')
  if (query.clientId) await requireScopedClient(scope, query.clientId)
  const values: unknown[] = [query.startDate, query.endDate]
  const conditions = [clientScopeSql(scope, 'l.client_id', values), 'l.deleted_at IS NULL', 'l.is_test = false', 'l.submitted_at >= $1::date', 'l.submitted_at < $2::date + INTERVAL \'1 day\'']
  const ownerName = ownerClientNameSql(scope, query.clientName, 'l.client_id', values)
  if (ownerName) conditions.push(ownerName)
  const mediaScope = clientScopeSql(scope, 'matched.client_id', values)
  for (const [key, column] of [['clientId', 'l.client_id'], ['campaignId', 'l.campaign_id']] as const) {
    if (query[key]) {
      values.push(query[key])
      conditions.push(`${column} = $${values.length}`)
    }
  }
  if (query.platform) {
    values.push(query.platform === 'google' ? 'google_ads' : query.platform)
    conditions.push(`${leadPlatformForSourceSql('l')} = $${values.length}`)
  }
  const matched = `FROM media_spend matched WHERE ${mediaScope} AND matched.client_id = l.client_id
    AND ${leadMatchesCampaignSql('matched', 'l', 'ms.connection_id = matched.connection_id')}`
  const campaignVerified = `(l.source <> 'driveagent' OR EXISTS (SELECT 1 ${matched}))`
  if (query.campaignId) conditions.push(campaignVerified)
  if (query.campaignName) {
    values.push(`%${escapeLike(query.campaignName)}%`)
    conditions.push(`EXISTS (SELECT 1 ${matched} AND matched.campaign_name ILIKE $${values.length})`)
  }
  const row = await queryOne(`SELECT COUNT(DISTINCT l.id)::int AS total_submissions,
    COUNT(DISTINCT l.id) FILTER (WHERE l.campaign_id IS NOT NULL AND ${campaignVerified})::int AS campaign_attributed,
    COUNT(DISTINCT l.id) FILTER (WHERE l.ad_id IS NOT NULL)::int AS ad_attributed,
    BOOL_OR((SELECT COUNT(DISTINCT COALESCE(matched.connection_id::text, 'unlinked')) > 1 ${matched})) AS account_ambiguous
    FROM leads l WHERE ${conditions.join(' AND ')}`, values)
  return { totalSubmissions: Number(row?.total_submissions || 0), campaignAttributed: Number(row?.campaign_attributed || 0), adAttributed: Number(row?.ad_attributed || 0), accountAttributionStatus: row?.account_ambiguous ? 'ambiguous' as const : 'available' as const }
}
