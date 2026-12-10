import { z } from 'zod'
import { resolveMarketingReadScope, requireMarketingReadPermission, requireScopedClient, loadMarketingCoverageDelta, requireOwnerRefresh, clientScopeSql } from '../marketing/readScope'
import { resolveScopedClient } from '../marketing/clientReads'
import { readCampaignAnalytics, readLeadAttribution } from '../marketing/campaignReads'
import type { AiTool } from '../toolRegistry'
import { ok, fail, type ToolContext, type ToolResult } from '../toolContext'
import { buildDataHealth, buildSyncFreshness, paginateWithCursor, evaluatePlatformScopedHalt, PACING_HALT_HOURS } from './responseContract'
import { diagnosticDataStatus, sanitizeDiagnosticError } from '~~/server/utils/adDiagnostics'
import { queryRowsFresh } from '~~/server/utils/db'
import { findPaidCampaignGrantClient, paidCampaignGrantSql, readPaidCampaignGrant } from '~~/server/utils/reporting/paidCampaignGrant'

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
const params = z.object({
  clientName: z.string().optional(),
  platform: z.enum(['meta', 'google']).optional(),
  status: z.enum(['active', 'paused', 'ended', 'inactive', 'unknown', 'all']).default('all'),
  sortBy: z.enum(['spend', 'roas', 'cpc', 'leads', 'cpl', 'frequency']).default('spend'),
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  comparePrevious: z.boolean().default(false),
  refresh: z.boolean().default(false).describe('Owner-only live re-sync. Leave false; staff read the latest synced data.'),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(50).default(20),
}).superRefine((value, issue) => {
  if (Boolean(value.startDate) !== Boolean(value.endDate)) {
    issue.addIssue({ code: 'custom', message: 'startDate and endDate must be supplied together.' })
  }
  if (value.startDate && value.endDate && value.startDate > value.endDate) {
    issue.addIssue({ code: 'custom', message: 'startDate must be on or before endDate.' })
  }
})
type Args = z.infer<typeof params>

export type CampaignEffectiveStatus = 'active' | 'paused' | 'ended' | 'inactive' | 'unknown'

/** One campaign's model-readable delivery and efficiency data for the requested period. */
export type BreakdownCampaign = {
  clientId?: string | null
  connectionId?: string | null
  accountLeadAttribution?: { status: string }
  campaignId: string | null
  /** media_spend row UUID (latest-synced row for the campaign) — the id budget-allocation write tools take. */
  mediaSpendId: string | null
  campaignName: string
  campaignType?: string | null
  clientName: string
  platform: 'meta' | 'google'
  spend: number
  roas: number | null
  roasDataStatus?: 'unavailable'
  roasUnavailableReason?: string
  cpc: number | null
  impressions: number
  clicks: number
  observedDays?: number
  expectedDays?: number
  conversions: number | null
  conversionsDataStatus?: 'available' | 'unavailable'
  conversionsUnavailableReason?: string | null
  /** Google only: advertiser-assigned `metrics.conversions_value` — NOT verified revenue. */
  providerConversionValue?: number | null
  leadCount: number | null
  costPerLead: number | null
  metaOnsiteLeads?: number | null
  metaWebsiteLeads?: number | null
  platformLeadCount?: number | null
  platformCostPerLead?: number | null
  googleFormLeads?: number | null
  googleCallClicks?: number | null
  googleDirections?: number | null
  googleCostPerCall?: number | null
  costPerConversion?: number | null
  frequency: number | null
  campaignStatus: string | null
  effectiveStatus: CampaignEffectiveStatus
  firstServedDate: string | null
  lastServedDate: string | null
  endDate: string | null
  lastSyncedAt: string | null
  servingStatus?: string | null
  servingStatusReasons?: string[]
  providerServingStatusReasons?: string[]
  servingStatusAsOf?: string | null
  servingStatusUnavailableReason?: string | null
  impressionShare?: { share: number | null, lostBudget: number | null, lostRank: number | null, asOf: string } | null
  impressionShareAsOf?: string | null
  impressionShareUnavailableReason?: string | null
  comparison?: {
    spendDelta: number
    spendDeltaPct: number | null
    leadDelta: number | null
    leadDeltaPct: number | null
    cpcDelta: number | null
    cpcDeltaPct: number | null
  }
  comparisonStatus?: 'available' | 'no_baseline'
}

type BreakdownResult = { campaigns: BreakdownCampaign[], total: number }
export type CampaignBreakdownQuery = {
  platform?: 'meta' | 'google'
  clientName?: string
  clientId?: string
  startDate: string
  endDate: string
}

export type LeadAttributionSummary = {
  totalSubmissions: number
  campaignAttributed: number
  adAttributed: number
}

export type CampaignBreakdownDeps = {
  findPaidGrantClient?: typeof findPaidCampaignGrantClient
  loadCoverageDeltas?: (ctx: ToolContext) => Promise<Record<string, unknown> | null>

  breakdown: (ctx: ToolContext, query: CampaignBreakdownQuery) => Promise<BreakdownResult>
  leadAttribution?: (ctx: ToolContext, query: CampaignBreakdownQuery) => Promise<LeadAttributionSummary>
  refreshDiagnostics?: (mediaSpendIds: string[], ctx: ToolContext) => Promise<Array<{ available: boolean, error: string | null }>>
  now?: () => Date
}

async function readGrantedBreakdown(client: { id: string, name: string }, period: { start: string, end: string }, args: Args) {
  type GrantRow = Pick<BreakdownCampaign, 'connectionId' | 'campaignId' | 'campaignName' | 'campaignType'
    | 'platform' | 'spend' | 'impressions' | 'clicks' | 'conversions' | 'cpc' | 'lastSyncedAt'
    | 'observedDays' | 'firstServedDate' | 'lastServedDate'>
  const rows = await queryRowsFresh<GrantRow>(
    `SELECT ms.connection_id AS "connectionId", ms.campaign_id AS "campaignId",
            COALESCE(ms.campaign_name, ms.campaign_id) AS "campaignName", ms.campaign_type AS "campaignType", sc.platform,
            SUM(ds.spend)::float8 AS spend, SUM(ds.impressions)::float8 AS impressions,
            SUM(ds.clicks)::float8 AS clicks, SUM(ds.conversions)::float8 AS conversions,
            COUNT(DISTINCT ds.spend_date)::int AS "observedDays",
            MIN(ds.spend_date) FILTER (WHERE ds.spend > 0 OR ds.impressions > 0)::text AS "firstServedDate",
            MAX(ds.spend_date) FILTER (WHERE ds.spend > 0 OR ds.impressions > 0)::text AS "lastServedDate",
            (SUM(ds.spend) / NULLIF(SUM(ds.clicks), 0))::float8 AS cpc, MAX(ms.synced_at)::text AS "lastSyncedAt"
       FROM media_spend ms JOIN social_connections sc ON sc.id = ms.connection_id
       JOIN daily_spend ds ON ds.media_spend_id = ms.id
      WHERE ds.spend_date BETWEEN $1::date AND $2::date AND ${paidCampaignGrantSql(3, 1, 2)}
        AND ($4::text IS NULL OR sc.platform = $4)
        AND UPPER(BTRIM(COALESCE(sc.metadata->>'currency', sc.metadata->>'currencyCode', sc.metadata->>'currency_code'))) ~ '^[A-Z]{3}$'
      GROUP BY ms.connection_id, ms.campaign_id, ms.campaign_name, ms.campaign_type, sc.platform
      HAVING COUNT(ds.spend) = COUNT(*) AND COUNT(ds.clicks) = COUNT(*) AND COUNT(ds.impressions) = COUNT(*)
      ORDER BY sc.platform, ms.campaign_id`,
    [period.start, period.end, client.id, args.platform ?? null]
  )
  const expectedDays = (Date.parse(period.end) - Date.parse(period.start)) / 86_400_000 + 1
  return rows.map(row => ({
    ...row, clientId: client.id, clientName: client.name, mediaSpendId: null,
    campaignStatus: null, effectiveStatus: 'unknown' as const, roas: null, frequency: null,
    leadCount: null, costPerLead: null, expectedDays, endDate: null
  }))
}

export async function getLeadAttributionSummary(request: CampaignBreakdownQuery, ctx: ToolContext): Promise<LeadAttributionSummary> {
  const scope = await resolveMarketingReadScope(ctx)
  const clientId = request.clientId ?? (!scope.ownerVerified && request.clientName ? (await resolveScopedClient(scope, request.clientName))?.id : undefined)
  if (!scope.ownerVerified && request.clientName && !clientId) throw new Error('Client not found')
  return readLeadAttribution(scope, { ...request, clientId })
}

const PLATFORM_QUERY: Record<'meta' | 'google', string> = { meta: 'meta', google: 'google_ads,google' }

export type ProviderConversionMetric = {
  dataStatus: 'available' | 'unavailable'
  definition: string
  source: string
  note: string
}

/**
 * Provider conversion contract per platform.
 *
 * Meta: `extractConversions` selects one primary leaf outcome family (lead or
 * purchase) and takes its maximum attributed count so overlapping action
 * families are never double-counted. All pre-2026-08-19 historical Meta rows
 * (`media_spend` and `daily_spend`) were resynced on 2026-12-07 with the
 * non-overlapping extractor (0 stale rows remaining).
 *
 * Google: daily_spend.conversions is the single scalar `metrics.conversions`
 * from GAQL (`getDailySpend` → `processGoogleConnection`). Google de-duplicates it
 * across conversion actions and counts only actions with
 * include_in_conversions_metric (primary). No action-family summing happens on
 * our side, so the Meta overlap defect does not apply.
 */
export const PROVIDER_CONVERSION_METRICS: Record<'meta' | 'google', ProviderConversionMetric> = {
  meta: {
    dataStatus: 'available',
    definition: 'meta_insights_deduplicated_outcomes',
    source: 'meta_insights_actions',
    note: 'Meta Ads primary outcomes extracted with non-overlapping lead/purchase family de-duplication (`extractConversions`). Historical Feb–Jul 2026 periods have been resynced.',
  },
  google: {
    dataStatus: 'available',
    definition: 'google_ads_metrics_conversions',
    source: 'google_ads_api.campaign.metrics.conversions',
    note: 'Google Ads "Conversions" column: de-duplicated by Google across primary conversion actions (include_in_conversions_metric), attributed to the interaction date, and may be fractional under data-driven attribution. What counts as a conversion is each account\'s own conversion-action configuration (forms, calls, etc.).',
  },
}

/**
 * ROAS is not served for any platform.
 * - Meta: revenue comes from purchase action_values, which shared the overlapping
 *   action-family defect and has not been resynced.
 * - Google: revenue is `metrics.conversions_value`, an advertiser-assigned value per
 *   conversion action — not verified sales revenue. Many dealer accounts use Google's
 *   default value of 1 per conversion, so value/spend is not a return on ad spend.
 */
export const ROAS_UNAVAILABLE_REASONS: Record<'meta' | 'google', string> = {
  meta: 'meta_revenue_pending_historical_resync',
  google: 'google_conversion_value_not_verified_revenue',
}

function normaliseStatus(rawStatus: unknown, endDate: string | null): CampaignEffectiveStatus {
  if (endDate && endDate < new Date().toISOString().slice(0, 10)) return 'ended'
  const raw = String(rawStatus ?? '').trim().toUpperCase()
  if (raw === 'ACTIVE' || raw === 'ENABLED') return 'active'
  if (raw === 'PAUSED') return 'paused'
  if (['DELETED', 'ARCHIVED', 'REMOVED', 'DISABLED'].includes(raw)) return 'inactive'
  return 'unknown'
}

function mapCampaign(it: any): BreakdownCampaign {
  const rawPlatform = String(it?.platform ?? '')
  const platform: 'meta' | 'google' = rawPlatform.startsWith('google') ? 'google' : 'meta'
  const endDate = it?.endDate ? String(it.endDate) : null
  const impressionShareAsOf = it?.impressionShareAsOf ? String(it.impressionShareAsOf) : null
  const impressionValues = [it?.impressionShare, it?.lostImpressionShareBudget, it?.lostImpressionShareRank]
  const hasImpressionShare = impressionValues.some(value => value != null)
  return {
    clientId: it?.clientId, connectionId: it?.connectionId, accountLeadAttribution: it?.accountLeadAttribution,
    campaignId: it?.campaignId == null ? null : String(it.campaignId),
    mediaSpendId: it?.mediaSpendId == null ? null : String(it.mediaSpendId),
    campaignName: String(it?.campaignName ?? 'Unknown'),
    campaignType: it?.campaignType == null ? null : String(it.campaignType).toUpperCase(),
    clientName: String(it?.clientName ?? 'Unassigned'),
    platform,
    spend: Number(it?.spend ?? 0),
    roas: it?.roas == null ? null : Number(it.roas),
    cpc: it?.cpc == null ? null : Number(it.cpc),
    impressions: Number(it?.impressions ?? 0),
    clicks: Number(it?.clicks ?? 0),
    conversions: it?.conversions == null ? null : Number(it.conversions),
    providerConversionValue: it?.revenue == null ? null : Number(it.revenue),
    leadCount: it?.accountLeadAttribution?.status === 'ambiguous' ? null : Number(it?.leadCount ?? 0),
    costPerLead: it?.costPerLead == null ? null : Number(it.costPerLead),
    metaOnsiteLeads: it?.metaOnsiteLeads == null ? null : Number(it.metaOnsiteLeads),
    metaWebsiteLeads: it?.metaWebsiteLeads == null ? null : Number(it.metaWebsiteLeads),
    platformLeadCount: it?.platformLeadCount == null ? null : Number(it.platformLeadCount),
    platformCostPerLead: it?.platformCostPerLead == null ? null : Number(it.platformCostPerLead),
    googleFormLeads: it?.googleFormLeads == null ? null : Number(it.googleFormLeads),
    googleCallClicks: it?.googleCallClicks == null ? null : Number(it.googleCallClicks),
    googleDirections: it?.googleDirections == null ? null : Number(it.googleDirections),
    googleCostPerCall: it?.googleCostPerCall == null ? null : Number(it.googleCostPerCall),
    costPerConversion: it?.costPerConversion == null ? null : Number(it.costPerConversion),
    frequency: it?.frequency == null ? null : Number(it.frequency),
    campaignStatus: it?.campaignStatus == null ? null : String(it.campaignStatus),
    effectiveStatus: normaliseStatus(it?.campaignStatus, endDate),
    firstServedDate: it?.firstServedDate ? String(it.firstServedDate) : null,
    lastServedDate: it?.lastServedDate ? String(it.lastServedDate) : null,
    endDate,
    lastSyncedAt: it?.lastSynced ? String(it.lastSynced) : null,
    servingStatus: it?.servingStatus == null ? null : String(it.servingStatus),
    servingStatusReasons: Array.isArray(it?.servingStatusReasons) ? it.servingStatusReasons.map(String) : [],
    providerServingStatusReasons: Array.isArray(it?.providerServingStatusReasons) ? it.providerServingStatusReasons.map(String) : [],
    servingStatusAsOf: it?.servingStatusAsOf ? String(it.servingStatusAsOf) : null,
    servingStatusUnavailableReason: it?.servingStatusUnavailableReason == null ? null : String(it.servingStatusUnavailableReason),
    impressionShare: hasImpressionShare && impressionShareAsOf ? {
      share: it?.impressionShare == null ? null : Number(it.impressionShare),
      lostBudget: it?.lostImpressionShareBudget == null ? null : Number(it.lostImpressionShareBudget),
      lostRank: it?.lostImpressionShareRank == null ? null : Number(it.lostImpressionShareRank),
      asOf: impressionShareAsOf,
    } : null,
    impressionShareAsOf,
    impressionShareUnavailableReason: it?.impressionShareUnavailableReason == null ? null : String(it.impressionShareUnavailableReason),
  }
}

const defaultDeps: CampaignBreakdownDeps = {
  findPaidGrantClient: findPaidCampaignGrantClient,
  breakdown: async (ctx, request) => {
    const scope = await resolveMarketingReadScope(ctx)
    requireMarketingReadPermission(scope, 'campaigns')
    const clientId = request.clientId ?? (!scope.ownerVerified && request.clientName ? (await resolveScopedClient(scope, request.clientName))?.id : undefined)
    if (!scope.ownerVerified && request.clientName && !clientId) throw new Error('Client not found')
    const campaigns: BreakdownCampaign[] = []
    let total = 0
    let offset = 0
    const limit = 200

    while (true) {
      const r = await readCampaignAnalytics(scope, { startDate: request.startDate, endDate: request.endDate, clientId, clientName: request.clientName,
        platforms: request.platform ? PLATFORM_QUERY[request.platform].split(',') : undefined,
        sortBy: 'spend', sortDir: 'DESC', showInactive: true, limit, offset })
      const items: any[] = Array.isArray(r?.campaigns) ? r.campaigns : []
      campaigns.push(...items.map(mapCampaign))
      total = Number(r?.total ?? campaigns.length)
      offset += items.length
      if (items.length === 0 || offset >= total) break
    }

    return { campaigns, total }
  },
  leadAttribution: async (ctx, request) => getLeadAttributionSummary(request, ctx),
  refreshDiagnostics: async (mediaSpendIds, ctx) => {
    const scope = await requireOwnerRefresh(ctx)
    const values: unknown[] = [mediaSpendIds]
    const predicate = clientScopeSql(scope, 'ms.client_id', values)
    const { queryRowsFresh } = await import('~~/server/utils/db')
    const authorized = await queryRowsFresh<{ id: string }>(`SELECT ms.id FROM media_spend ms WHERE ms.id = ANY($1::uuid[]) AND ${predicate}`, values)
    const authorizedIds = authorized.map(row => row.id)
    const { syncCampaignDeliveryDiagnostics } = await import('~~/server/utils/onDemandSync')
    return await Promise.all(authorizedIds.map(async (id) => {
      const result = await syncCampaignDeliveryDiagnostics(id)
      return { available: result.available, error: result.error }
    }))
  },
}

function defaultPeriod() {
  const now = new Date()
  const format = (date: Date) => {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  return { start: format(new Date(now.getFullYear(), now.getMonth(), 1)), end: format(now) }
}

/**
 * Instant the requested range closed: midnight after `end`, taken at UTC+10 (AEST). For the
 * agency's eastern-AU accounts that is at or after the real local day end (AEST/AEDT), so a sync at
 * or after this instant captured the whole final day.
 */
export function rangeClosedAt(end: string): string {
  const nextDay = new Date(Date.parse(`${end}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  return new Date(`${nextDay}T00:00:00+10:00`).toISOString()
}

function previousPeriod(start: string, end: string) {
  const startTime = Date.parse(`${start}T00:00:00Z`)
  const endTime = Date.parse(`${end}T00:00:00Z`)
  const durationDays = Math.round((endTime - startTime) / 86_400_000) + 1
  const previousEnd = new Date(startTime - 86_400_000)
  const previousStart = new Date(previousEnd.getTime() - (durationDays - 1) * 86_400_000)
  return {
    start: previousStart.toISOString().slice(0, 10),
    end: previousEnd.toISOString().slice(0, 10),
  }
}

function campaignKey(row: BreakdownCampaign) {
  return `${row.clientId ?? row.clientName}|${row.platform}|${row.connectionId ?? 'unlinked'}|${row.campaignId || row.campaignName}`
}

function round(value: number) {
  return Math.round(value * 100) / 100
}

function withComparison(current: BreakdownCampaign[], previous: BreakdownCampaign[]) {
  const prior = new Map(previous.map(row => [campaignKey(row), row]))
  return current.map(row => {
    const old = prior.get(campaignKey(row))
    if (!old) return { ...row, comparisonStatus: 'no_baseline' as const }
    const priorSpend = old.spend
    const priorLeads = old.leadCount
    const cpcDelta = row.cpc != null && old?.cpc != null ? round(row.cpc - old.cpc) : null
    return {
      ...row,
      comparisonStatus: 'available' as const,
      comparison: {
        spendDelta: round(row.spend - priorSpend),
        spendDeltaPct: priorSpend > 0 ? round(((row.spend - priorSpend) / priorSpend) * 100) : null,
        leadDelta: row.leadCount == null || priorLeads == null ? null : row.leadCount - priorLeads,
        leadDeltaPct: row.leadCount != null && priorLeads != null && priorLeads > 0 ? round(((row.leadCount - priorLeads) / priorLeads) * 100) : null,
        cpcDelta,
        cpcDeltaPct: cpcDelta != null && old?.cpc ? round((cpcDelta / old.cpc) * 100) : null,
      },
    }
  })
}

function metric(row: BreakdownCampaign, sortBy: Args['sortBy']) {
  if (sortBy === 'leads') return row.leadCount
  if (sortBy === 'cpl') return row.costPerLead
  return row[sortBy]
}

function sortCampaigns(rows: BreakdownCampaign[], sortBy: Args['sortBy']): BreakdownCampaign[] {
  const asc = sortBy === 'cpc' || sortBy === 'cpl'
  return [...rows].sort((a, b) => {
    const av = metric(a, sortBy)
    const bv = metric(b, sortBy)
    if (av == null && bv == null) return 0
    if (av == null) return 1
    if (bv == null) return -1
    return asc ? av - bv : bv - av
  })
}

export async function getCampaignBreakdown(args: Args, ctx: ToolContext, deps: CampaignBreakdownDeps = defaultDeps): Promise<ToolResult> {
  try {
    const scope = await resolveMarketingReadScope(ctx)
    requireMarketingReadPermission(scope, 'campaigns')
    if (args.refresh && !scope.ownerRefreshAllowed) return fail('Live refresh is owner-only. Retry the same call without `refresh` (or with refresh:false) to read the latest synced data.', 'MARKETING_REFRESH_REQUIRES_REVIEW')
    const sortBy = args.sortBy ?? 'spend'
    const period = args.startDate && args.endDate
      ? { start: args.startDate, end: args.endDate }
      : defaultPeriod()
    const grantedClient = args.clientName ? await deps.findPaidGrantClient?.(args.clientName) : null
    if (grantedClient) {
      await requireScopedClient(scope, grantedClient.id)
      if (!await readPaidCampaignGrant(grantedClient.id, period.start, period.end)) return fail('Campaign reporting grant is unavailable.')
      if (args.refresh) return fail('This report grants stored campaign reads only.', 'MARKETING_REFRESH_REQUIRES_REVIEW')
      const rows = await readGrantedBreakdown(grantedClient, period, args)
      const now = deps.now?.() ?? new Date()
      const closedAt = rangeClosedAt(period.end)
      const freshness = buildSyncFreshness(rows.map(row => row.lastSyncedAt), { now })
      const { halt } = evaluatePlatformScopedHalt(rows, {
        platformOf: row => row.platform,
        freshnessOf: () => ({
          ...freshness,
          // A fresh campaign cannot establish freshness for another campaign in the grant.
          lastSyncedAt: rows.every(row => Date.parse(row.lastSyncedAt ?? '') <= now.getTime()) ? freshness.oldestSyncedAt : null
        }),
        requestedPlatform: args.platform,
        haltAfterHours: PACING_HALT_HOURS,
        rangeClosedAt: closedAt,
        now
      })
      const preCloseSync = Date.parse(closedAt) <= now.getTime()
        && Date.parse(freshness.oldestSyncedAt ?? '') < Date.parse(closedAt)
      if (halt.halted || preCloseSync) {
        return ok({ period, source: 'synced_campaign_analytics', halted: true, asOf: freshness,
          haltReason: halt.halted === true ? halt.haltReason : 'stale_sync',
          haltDetail: halt.halted === true ? halt.haltDetail : 'A campaign has no sync recorded after the selected period closed.',
          campaigns: [], total: 0, nextCursor: null, more: 0, truncatedAtSource: false })
      }
      const visible = args.status && !['all', 'unknown'].includes(args.status) ? [] : rows
      const page = paginateWithCursor(sortCampaigns(visible, sortBy === 'roas' ? 'spend' : sortBy), args.cursor, args.limit)
      return ok({ period, source: 'synced_campaign_analytics', halted: false, ...freshness, campaigns: page.items, total: page.total,
        nextCursor: page.nextCursor, more: page.more, truncatedAtSource: page.truncatedAtSource })
    }
    const requestedClientMatch = !scope.ownerVerified && args.clientName ? await resolveScopedClient(scope, args.clientName) : null
    const clientId = requestedClientMatch?.id
    if (!scope.ownerVerified && args.clientName && !clientId) return fail('Client not found')
    const request = { clientId, platform: args.platform, clientName: args.clientName, startDate: period.start, endDate: period.end }
    const matchesRequestedClient = (row: BreakdownCampaign) => scope.ownerVerified ? (!args.clientName || row.clientName.toLowerCase().includes(args.clientName.toLowerCase())) : !requestedClientMatch || (row.clientId != null ? row.clientId === requestedClientMatch.id : row.clientName === requestedClientMatch.name)
    let current = await deps.breakdown(ctx, request)
    const refreshTargets = (args.refresh && scope.ownerRefreshAllowed ? current.campaigns : [])
      .filter(row => {
        if (!row.mediaSpendId || !matchesRequestedClient(row)) return false
        if (args.platform && row.platform !== args.platform) return false
        return !args.status || args.status === 'all' || row.effectiveStatus === args.status
      })
      .slice(0, 20)
      .map(row => row.mediaSpendId as string)
    const diagnosticRefreshResults = deps.refreshDiagnostics && refreshTargets.length
      ? await deps.refreshDiagnostics(refreshTargets, ctx)
      : []
    if (diagnosticRefreshResults.length) current = await deps.breakdown(ctx, request)
    const leadCounts = deps.leadAttribution ? await deps.leadAttribution(ctx, request) : null
    const priorPeriod = args.comparePrevious ? previousPeriod(period.start, period.end) : null
    const prior = priorPeriod
      ? await deps.breakdown(ctx, { ...request, startDate: priorPeriod.start, endDate: priorPeriod.end })
      : null
    const comparisonStatus = prior
      ? (prior.campaigns.length > 0 ? 'available' : 'no_baseline')
      : undefined
    const compared = prior?.campaigns.length
      ? withComparison(current.campaigns, prior.campaigns)
      : current.campaigns.map(row => prior ? { ...row, comparisonStatus: 'no_baseline' as const } : row)
    const all = compared.map((row) => {
      const servingUnavailableReason = row.servingStatusUnavailableReason
        || (!row.servingStatusAsOf ? 'Serving diagnostics have not been collected for this campaign.' : null)
      const servingStatusDataStatus = row.servingStatus == null
        ? 'unavailable' as const
        : diagnosticDataStatus({ supported: true, asOf: row.servingStatusAsOf ?? null, unavailableReason: servingUnavailableReason, now: deps.now?.() })
      const impressionShareSupported = row.platform === 'google' && ['SEARCH', 'SHOPPING'].includes(row.campaignType || '')
      const impressionShareUnavailableReason = row.impressionShareUnavailableReason
        || (!impressionShareSupported
          ? 'Search impression share is not supported for this platform or campaign type.'
          : !row.impressionShareAsOf
            ? 'Google impression-share diagnostics have not been collected for this campaign.'
            : !row.impressionShare ? 'Google Ads returned no impression-share figures for this campaign window.' : null)
      const impressionShareDataStatus = !impressionShareSupported
        ? 'unsupported' as const
        : !row.impressionShare
          ? 'unavailable' as const
          : diagnosticDataStatus({ supported: true, asOf: row.impressionShareAsOf ?? null, unavailableReason: impressionShareUnavailableReason, now: deps.now?.() })
      const conversionMetric = PROVIDER_CONVERSION_METRICS[row.platform]
      const conversionsAvailable = conversionMetric.dataStatus === 'available' && row.conversions != null && Number.isFinite(row.conversions)
      return {
        ...row,
        conversions: conversionsAvailable ? row.conversions : null,
        conversionsDataStatus: conversionsAvailable ? 'available' as const : 'unavailable' as const,
        conversionsUnavailableReason: conversionsAvailable
          ? null
          : conversionMetric.dataStatus === 'available' ? 'provider_conversions_not_synced' : conversionMetric.definition,
        providerConversionValue: row.platform === 'google' && row.providerConversionValue != null && Number.isFinite(row.providerConversionValue)
          ? row.providerConversionValue
          : null,
        roas: null,
        roasDataStatus: 'unavailable' as const,
        roasUnavailableReason: ROAS_UNAVAILABLE_REASONS[row.platform],
        // Some Google campaign resources can return metric-shaped values outside
        // the campaign types whose impression-share contract we support. Keep the
        // block absent for those types rather than implying comparable evidence.
        impressionShare: impressionShareSupported ? row.impressionShare : null,
        servingStatusDataStatus,
        servingStatusUnavailableReason: servingUnavailableReason,
        impressionShareDataStatus,
        impressionShareUnavailableReason,
      }
    })

    const filtered = all.filter((campaign) => {
      if (!matchesRequestedClient(campaign)) return false
      if (args.platform && campaign.platform !== args.platform) return false
      if (args.status && args.status !== 'all' && campaign.effectiveStatus !== args.status) return false
      return true
    })
    const coverageDelta = await (deps.loadCoverageDeltas ? deps.loadCoverageDeltas(ctx) : loadMarketingCoverageDelta(scope)).catch(() => null)
    // P-02, platform-scoped: untrusted data ⇒ say so and return no figures for THAT platform. A
    // combined read keeps the healthy platforms' rows and names each withheld platform explicitly.
    const scopedHalt = evaluatePlatformScopedHalt(current.campaigns, {
      platformOf: row => row.platform,
      clientOf: row => row.clientName,
      freshnessOf: rows => buildSyncFreshness(rows.map(row => row.lastSyncedAt), { now: deps.now?.() }),
      platforms: ['meta', 'google'],
      requestedPlatform: args.platform ?? null,
      haltAfterHours: PACING_HALT_HOURS,
      // A finished range is no longer re-synced after month rollover; figures synced after it
      // closed are final, so it is not held to the rolling 23.5h age gate.
      rangeClosedAt: rangeClosedAt(period.end),
      now: deps.now?.(),
      coverageDelta: coverageDelta as Record<string, { deltaPct?: number | null, staleBaseline?: boolean }> | null,
    })
    const halt = scopedHalt.halt
    const withheldPlatforms = new Set(scopedHalt.unavailablePlatforms.map(entry => entry.platform))
    const platformHalts = scopedHalt.platformAvailability
      ? { platformAvailability: scopedHalt.platformAvailability, unavailablePlatforms: scopedHalt.unavailablePlatforms }
      : {}
    const visible = filtered.filter(campaign => !withheldPlatforms.has(campaign.platform))
    // ROAS is never served (see ROAS_UNAVAILABLE_REASONS), so a ROAS ranking would be
    // meaningless — rank by spend and say so instead of implying an order.
    const effectiveSort = sortBy === 'roas' ? 'spend' : sortBy
    const page = paginateWithCursor(sortCampaigns(visible, effectiveSort), args.cursor, args.limit)
    const note = sortBy === 'roas'
      ? 'ROAS is unavailable (see roasMetric), so campaigns are ranked by spend instead.'
      : (sortBy !== 'spend' && current.total > current.campaigns.length)
        ? `Ranked by ${sortBy} over the ${current.campaigns.length} highest-spend campaigns (of ${current.total}); lower-spend campaigns are not included in this ranking.`
        : undefined
    const requestedPlatforms: Array<'meta' | 'google'> = args.platform ? [args.platform] : ['meta', 'google']
    const conversionMetricsByPlatform = Object.fromEntries(requestedPlatforms.map(p => [p, PROVIDER_CONVERSION_METRICS[p]]))
    const conversionMetric = args.platform
      ? PROVIDER_CONVERSION_METRICS[args.platform]
      : {
          dataStatus: 'available' as const,
          definition: 'per_platform',
          note: 'Google and Meta conversions are both available (de-duplicated per platform). See byPlatform and each campaign\'s conversionsDataStatus.',
          byPlatform: conversionMetricsByPlatform,
        }
    const freshness = buildSyncFreshness(scopedHalt.rows.map(row => row.lastSyncedAt), { now: deps.now?.() })
    const health = buildDataHealth({ configured: true, expected: current.total, withData: halt.halted ? current.campaigns.length : scopedHalt.rows.length })
    if (halt.halted) {
      return ok({
        period,
        source: 'synced_campaign_analytics',
        coverageDeltaStatus: scope.ownerVerified && scope.clientIds === null ? 'owner_global_available' : 'unavailable_for_client_scope',
        halted: true,
        haltReason: halt.haltReason,
        haltDetail: halt.haltDetail,
        asOf: halt.asOf,
        ...(coverageDelta ? { coverageDelta } : {}),
        ...platformHalts,
        ...health,
        campaigns: [],
        total: 0,
        appliedLimit: args.limit ?? 20,
        nextCursor: null,
        more: 0,
        truncatedAtSource: false,
      })
    }
    return ok({
      period,
      ...(priorPeriod ? { previousPeriod: priorPeriod } : {}),
      ...(comparisonStatus ? { comparisonStatus } : {}),
      source: 'synced_campaign_analytics',
      coverageDeltaStatus: scope.ownerVerified && scope.clientIds === null ? 'owner_global_available' : 'unavailable_for_client_scope',
      halted: false,
      ...freshness,
      ...(coverageDelta ? { coverageDelta } : {}),
      ...platformHalts,
      ...health,
      diagnosticRefresh: {
        attempted: refreshTargets.length,
        ...(!scope.ownerRefreshAllowed ? { unavailableReason: 'Refresh requires a reviewed owner operation.' } : {}),
        succeeded: diagnosticRefreshResults.filter(result => result.available).length,
        failed: diagnosticRefreshResults.filter(result => !result.available).length,
        targetCap: 20,
        errors: [...new Set(diagnosticRefreshResults.map(result => result.error).filter(Boolean))].slice(0, 3),
      },
      conversionMetric,
      roasMetric: {
        dataStatus: 'unavailable',
        definition: 'not_served',
        byPlatform: Object.fromEntries(requestedPlatforms.map(p => [p, ROAS_UNAVAILABLE_REASONS[p]])),
        note: 'ROAS is null for every campaign. Meta purchase revenue is pending historical resync; Google conversions_value is advertiser-assigned (often a default of 1 per conversion), not verified revenue. Google rows expose the raw value as providerConversionValue for context only — do not present it as revenue or ROAS.',
      },
      costPerLeadMetric: {
        dataStatus: 'available',
        definition: 'spend_per_submitted_non_test_lead',
        source: 'leads table (submitted, non-test, matched by client + campaign) ÷ synced spend',
        note: 'CPL does not use provider conversions. It is null when no leads matched or when the campaign identity is ambiguous across ad accounts.',
      },
      ...(leadCounts ? {
        leadAttribution: {
          ...leadCounts,
          unattributed: Math.max(0, leadCounts.totalSubmissions - leadCounts.campaignAttributed),
          coveragePct: leadCounts.totalSubmissions > 0
            ? Math.round((leadCounts.campaignAttributed / leadCounts.totalSubmissions) * 10_000) / 100
            : null,
          definition: 'submitted_non_test_leads',
        },
      } : {}),
      campaigns: page.items,
      total: page.total,
      appliedLimit: args.limit ?? 20,
      nextCursor: page.nextCursor,
      more: page.more,
      truncatedAtSource: page.truncatedAtSource || current.total > current.campaigns.length,
      ...(note ? { note } : {}),
    })
  } catch (error) {
    console.error('[CampaignBreakdown] Failed to load campaign evidence:', sanitizeDiagnosticError(error))
    return fail('Could not load campaign breakdown — the spend sync may be unavailable or the requested date window is invalid.')
  }
}

export const campaignBreakdownTool: AiTool<Args> = {
  name: 'get_campaign_breakdown',
  description: 'Campaign delivery and performance for a requested date range across Meta and Google: live/effective and provider serving status, normalized plus exact limitation reasons, Google Search impression-share/budget-loss/rank-loss evidence, delivery dates, spend, ROAS, CPC, frequency, submitted leads and CPL. Serving and impression-share families each include their own asOf/dataStatus/unavailableReason, and unsupported campaign types are absent rather than zero-filled. Ordinary staff read stored diagnostics only; a verified owner may refresh up to 20 authorized campaigns. Provider conversions: Google returns Google Ads metrics.conversions (de-duplicated primary conversions); Meta returns de-duplicated primary lead/purchase outcomes from Meta Insights actions (`extractConversions`, historical periods resynced). ROAS is always null with roasUnavailableReason — Meta purchase revenue is not verified vehicle sale revenue and Google conversions_value is advertiser-assigned, not verified revenue (raw value in providerConversionValue, Google only). CPL = spend ÷ submitted non-test leads from the leads table. Unavailable values are null, never zero. Pagination, comparison and lead-attribution coverage retain their existing contracts. Freshness/coverage halts are platform-scoped: in a combined request an untrusted platform is withheld and listed in `unavailablePlatforms` (reason, asOf, affectedScope) while healthy platforms\' campaigns still return — unavailable is unassessed, never zero.',
  parameters: params,
  requiredPermission: 'MEDIA_BUYING',
  handler: (a, c) => getCampaignBreakdown(a, c),
}
