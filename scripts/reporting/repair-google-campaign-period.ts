/**
 * Bounded, strictly scoped, idempotent Google Ads campaign-period warehouse repair.
 *
 * Unlike syncGoogleSpend(month, year) — which iterates every active Google connection
 * across all dealers, all campaigns, and updates shared coverage baselines — this tool
 * repairs ONE verified (clientId, period, channel, campaignId) media_spend row and its
 * daily_spend children inside a single transaction.
 *
 * Defaults to dry-run; pass --apply to persist changes.
 *
 * Usage:
 *   NODE_PATH="$PWD/node_modules" pnpm exec tsx --tsconfig .nuxt/tsconfig.server.json \
 *     --env-file=/path/to/.env scripts/reporting/repair-google-campaign-period.ts \
 *     --client-id <UUID> --period YYYY-MM --channel SEARCH --campaign-id <DIGITS> [--apply]
 */
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { queryRows, transaction } from '~~/server/utils/db'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { GOOGLE_CREDENTIAL_PROFILE_JOIN, GOOGLE_CREDENTIAL_PROFILE_SELECT } from '~~/server/utils/googleCredentialProfiles'
import { resolveGoogleReportAccountAuth, type GoogleAiMaxConnectionRow } from '~~/server/utils/googleAiMaxConnections'
import { executeGoogleAdsQuery } from '~~/server/utils/googleAds/query'
import { resolveGoogleAdsRuntimeConfig } from '~~/server/utils/spendSync'
import {
  getGoogleCampaignDiagnostics,
  googleBudgetTypeFromPeriod,
  normalizeGoogleEndDate,
  type GoogleCampaignDiagnostic
} from '~~/server/utils/googleAdsClient'

export const RepairArgsSchema = z.object({
  clientId: z.uuid(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Period must be YYYY-MM'),
  channel: z.enum(['SEARCH', 'PERFORMANCE_MAX']),
  campaignId: z.string().regex(/^\d+$/, 'Campaign ID must be digits'),
  expectedCurrency: z.string().length(3).default('AUD'),
  apply: z.boolean().default(false)
})

export type RepairArgs = z.input<typeof RepairArgsSchema>

export interface StoredMediaSpendRow {
  id: string
  connection_id: string
  client_id: string | null
  period: string
  campaign_id: string
  campaign_name: string | null
  campaign_type: string | null
  campaign_status: string | null
  actual_spend: string | number
  impressions: number
  clicks: number
  conversions: string | number
  revenue: string | number | null
  synced_at: string | null
}

export interface StoredDailySpendRow {
  spend_date: string
  spend: string | number
  impressions: number
  clicks: number
  conversions: string | number
  revenue: string | number | null
}

export interface LiveMonthlyCampaign {
  campaignId: string
  campaignName: string
  status: string
  channelType: string
  endDate: string | null
  bidStrategy: string | null
  budgetType: 'daily' | 'lifetime' | null
  spend: number
  impressions: number
  clicks: number
  conversions: number
  revenue: number
}

export interface LiveDailyCampaignRow {
  campaignId: string
  date: string
  spend: number
  impressions: number
  clicks: number
  conversions: number
  revenue: number
}

export interface DayDiffEntry {
  date: string
  kind: 'absent' | 'restated' | 'unchanged' | 'zero_delivery' | 'stored_only'
  before: { spend: number, impressions: number, clicks: number, conversions: number, revenue: number } | null
  after: { spend: number, impressions: number, clicks: number, conversions: number, revenue: number } | null
}

export interface AggregateSnapshot {
  mediaSpend: {
    actualSpend: number
    impressions: number
    clicks: number
    conversions: number
    revenue: number
    campaignStatus: string | null
    syncedAt: string | null
  }
  dailySpend: {
    rowCount: number
    spend: number
    impressions: number
    clicks: number
    conversions: number
    revenue: number
  }
}

export interface RepairPlan {
  scope: {
    clientId: string
    mediaSpendId: string
    connectionId: string
    period: string
    since: string
    until: string
    channel: 'SEARCH' | 'PERFORMANCE_MAX'
    currency: string
    timeZone: string | null
  }
  before: AggregateSnapshot
  expectedAfter: {
    mediaSpend: {
      actualSpend: number
      impressions: number
      clicks: number
      conversions: number
      revenue: number
      campaignStatus: string
    }
    dailySpend: {
      rowCount: number
      spend: number
      impressions: number
      clicks: number
      conversions: number
      revenue: number
    }
  }
  diagnostics: {
    servingStatus: string | null
    impressionShare: number | null
    lostImpressionShareBudget: number | null
    lostImpressionShareRank: number | null
  } | null
  diffSummary: {
    calendarDays: number
    absentDaysToInsert: number
    restatedDaysToUpdate: number
    unchangedDays: number
    zeroDeliveryDays: number
    storedOnlyDays: number
    absentDates: string[]
    restatedDates: string[]
    zeroDeliveryDates: string[]
  }
  days: DayDiffEntry[]
  monthly: LiveMonthlyCampaign
  dailyRows: LiveDailyCampaignRow[]
  rawDiagnostic: GoogleCampaignDiagnostic | null
}

export interface RepairReceipt {
  mode: 'dry-run' | 'apply'
  applied: boolean
  scope: RepairPlan['scope']
  before: AggregateSnapshot
  after: AggregateSnapshot
  diffSummary: RepairPlan['diffSummary']
  diagnostics: RepairPlan['diagnostics']
}

export interface RepairTxClient {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[], rowCount?: number | null }>
}

export interface RepairDeps {
  loadTarget: (input: z.output<typeof RepairArgsSchema>) => Promise<{
    mediaSpend: StoredMediaSpendRow
    dailyRows: StoredDailySpendRow[]
    connection: GoogleAiMaxConnectionRow & { status: string }
  }>
  fetchLive: (input: {
    connection: GoogleAiMaxConnectionRow & { status: string }
    campaignId: string
    channel: 'SEARCH' | 'PERFORMANCE_MAX'
    since: string
    until: string
  }) => Promise<{
    currencyCode: string | null
    timeZone: string | null
    monthly: LiveMonthlyCampaign
    dailyRows: LiveDailyCampaignRow[]
    diagnostic: GoogleCampaignDiagnostic | null
  }>
  runInTransaction: <T>(fn: (tx: RepairTxClient) => Promise<T>) => Promise<T>
  loadAfterSnapshot: (mediaSpendId: string) => Promise<AggregateSnapshot>
}

export function periodDateRange(period: string): { since: string, until: string, calendarDays: number } {
  const [y, m] = period.split('-').map(Number)
  const calendarDays = new Date(Date.UTC(y!, m!, 0)).getUTCDate()
  return {
    since: `${period}-01`,
    until: `${period}-${String(calendarDays).padStart(2, '0')}`,
    calendarDays
  }
}

const round2 = (value: number) => Math.round(value * 100) / 100
const round4 = (value: number) => Math.round(value * 10000) / 10000

function snapshotFromRows(ms: StoredMediaSpendRow, ds: StoredDailySpendRow[]): AggregateSnapshot {
  let spend = 0
  let impressions = 0
  let clicks = 0
  let conversions = 0
  let revenue = 0
  for (const row of ds) {
    spend += Number(row.spend)
    impressions += Number(row.impressions)
    clicks += Number(row.clicks)
    conversions += Number(row.conversions)
    revenue += Number(row.revenue ?? 0)
  }
  return {
    mediaSpend: {
      actualSpend: round2(Number(ms.actual_spend)),
      impressions: Number(ms.impressions),
      clicks: Number(ms.clicks),
      conversions: round2(Number(ms.conversions)),
      revenue: round2(Number(ms.revenue ?? 0)),
      campaignStatus: ms.campaign_status,
      syncedAt: ms.synced_at ? new Date(ms.synced_at).toISOString() : null
    },
    dailySpend: {
      rowCount: ds.length,
      spend: round2(spend),
      impressions,
      clicks,
      conversions: round2(conversions),
      revenue: round2(revenue)
    }
  }
}

export function buildRepairPlan(input: {
  args: z.output<typeof RepairArgsSchema>
  mediaSpend: StoredMediaSpendRow
  storedDailyRows: StoredDailySpendRow[]
  connectionStatus: string
  currencyCode: string | null
  timeZone: string | null
  monthly: LiveMonthlyCampaign
  liveDailyRows: LiveDailyCampaignRow[]
  diagnostic: GoogleCampaignDiagnostic | null
}): RepairPlan {
  const { args, mediaSpend, storedDailyRows, connectionStatus, currencyCode, timeZone, monthly, liveDailyRows, diagnostic } = input
  if (connectionStatus !== 'active') throw new Error(`Google connection is not active (status: ${connectionStatus})`)
  if (mediaSpend.client_id !== args.clientId) throw new Error('Stored media_spend row client_id does not match requested dealer')
  if (String(mediaSpend.campaign_id) !== args.campaignId) throw new Error('Stored media_spend campaign_id does not match requested campaign')
  if (mediaSpend.period !== args.period) throw new Error('Stored media_spend period does not match requested period')
  if (mediaSpend.campaign_type !== args.channel) throw new Error('Stored media_spend campaign_type does not match requested channel')
  if (currencyCode !== args.expectedCurrency) {
    throw new Error(`Google Ads account currency ${currencyCode ?? 'UNKNOWN'} does not match expected ${args.expectedCurrency}`)
  }
  if (String(monthly.campaignId) !== args.campaignId || monthly.channelType !== args.channel) {
    throw new Error('Live Google Ads monthly row outside requested campaign/channel scope')
  }

  const { since, until, calendarDays } = periodDateRange(args.period)
  for (const row of liveDailyRows) {
    if (String(row.campaignId) !== args.campaignId) throw new Error('Live daily row outside requested campaign scope')
    if (row.date < since || row.date > until) throw new Error(`Live daily row date ${row.date} outside period ${since}..${until}`)
  }

  // Require aggregate consistency between live monthly total and live daily rows before touching DB.
  const dailyExactSpend = liveDailyRows.reduce((s, r) => s + r.spend, 0)
  const dailyImpr = liveDailyRows.reduce((s, r) => s + r.impressions, 0)
  const dailyClicks = liveDailyRows.reduce((s, r) => s + r.clicks, 0)
  const dailyConv = liveDailyRows.reduce((s, r) => s + r.conversions, 0)
  const dailyRev = liveDailyRows.reduce((s, r) => s + r.revenue, 0)
  if (dailyImpr !== monthly.impressions) throw new Error(`Daily impressions (${dailyImpr}) do not equal monthly (${monthly.impressions})`)
  if (dailyClicks !== monthly.clicks) throw new Error(`Daily clicks (${dailyClicks}) do not equal monthly (${monthly.clicks})`)
  if (Math.abs(dailyExactSpend - monthly.spend) > 0.01) {
    throw new Error(`Daily spend (${dailyExactSpend}) does not reconcile with monthly (${monthly.spend})`)
  }
  if (Math.abs(dailyConv - monthly.conversions) > 0.01) {
    throw new Error(`Daily conversions (${dailyConv}) do not reconcile with monthly (${monthly.conversions})`)
  }
  if (Math.abs(dailyRev - monthly.revenue) > 0.01) {
    throw new Error(`Daily revenue (${dailyRev}) does not reconcile with monthly (${monthly.revenue})`)
  }

  const storedByDay = new Map(storedDailyRows.map(r => [r.spend_date.slice(0, 10), r]))
  const liveByDay = new Map(liveDailyRows.map(r => [r.date, r]))
  const days: DayDiffEntry[] = []
  const absentDates: string[] = []
  const restatedDates: string[] = []
  const zeroDeliveryDates: string[] = []
  let unchangedDays = 0
  let storedOnlyDays = 0

  for (let d = 1; d <= calendarDays; d++) {
    const date = `${args.period}-${String(d).padStart(2, '0')}`
    const st = storedByDay.get(date)
    const lv = liveByDay.get(date)
    const beforeDay = st
      ? {
          spend: round2(Number(st.spend)),
          impressions: Number(st.impressions),
          clicks: Number(st.clicks),
          conversions: round2(Number(st.conversions)),
          revenue: round2(Number(st.revenue ?? 0))
        }
      : null
    const afterDay = lv
      ? {
          spend: round2(lv.spend),
          impressions: lv.impressions,
          clicks: lv.clicks,
          conversions: round2(lv.conversions),
          revenue: round2(lv.revenue)
        }
      : null

    if (!st && !lv) {
      zeroDeliveryDates.push(date)
      days.push({ date, kind: 'zero_delivery', before: null, after: null })
    } else if (!st && lv) {
      absentDates.push(date)
      days.push({ date, kind: 'absent', before: null, after: afterDay })
    } else if (st && !lv) {
      storedOnlyDays++
      days.push({ date, kind: 'stored_only', before: beforeDay, after: null })
    } else if (beforeDay && afterDay) {
      const same = beforeDay.spend === afterDay.spend
        && beforeDay.impressions === afterDay.impressions
        && beforeDay.clicks === afterDay.clicks
        && beforeDay.conversions === afterDay.conversions
        && beforeDay.revenue === afterDay.revenue
      if (same) {
        unchangedDays++
        days.push({ date, kind: 'unchanged', before: beforeDay, after: afterDay })
      } else {
        restatedDates.push(date)
        days.push({ date, kind: 'restated', before: beforeDay, after: afterDay })
      }
    }
  }

  if (storedOnlyDays > 0) {
    throw new Error(`Refusing repair: ${storedOnlyDays} stored daily rows have no matching live Google Ads row`)
  }

  const ratioPercent = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? null : round4(value * 100)
  const expectedDailyRoundedSpend = round2(liveDailyRows.reduce((s, r) => s + round2(r.spend), 0))
  const expectedDailyRoundedConv = round2(liveDailyRows.reduce((s, r) => s + round2(r.conversions), 0))
  const expectedDailyRoundedRev = round2(liveDailyRows.reduce((s, r) => s + round2(r.revenue), 0))

  return {
    scope: {
      clientId: args.clientId,
      mediaSpendId: mediaSpend.id,
      connectionId: mediaSpend.connection_id,
      period: args.period,
      since,
      until,
      channel: args.channel,
      currency: currencyCode,
      timeZone
    },
    before: snapshotFromRows(mediaSpend, storedDailyRows),
    expectedAfter: {
      mediaSpend: {
        actualSpend: round2(monthly.spend),
        impressions: monthly.impressions,
        clicks: monthly.clicks,
        conversions: round2(monthly.conversions),
        revenue: round2(monthly.revenue),
        campaignStatus: monthly.status
      },
      dailySpend: {
        rowCount: liveDailyRows.length,
        spend: expectedDailyRoundedSpend,
        impressions: dailyImpr,
        clicks: dailyClicks,
        conversions: expectedDailyRoundedConv,
        revenue: expectedDailyRoundedRev
      }
    },
    diagnostics: diagnostic
      ? {
          servingStatus: diagnostic.servingStatus,
          impressionShare: ratioPercent(diagnostic.impressionShare),
          lostImpressionShareBudget: ratioPercent(diagnostic.lostImpressionShareBudget),
          lostImpressionShareRank: ratioPercent(diagnostic.lostImpressionShareRank)
        }
      : null,
    diffSummary: {
      calendarDays,
      absentDaysToInsert: absentDates.length,
      restatedDaysToUpdate: restatedDates.length,
      unchangedDays,
      zeroDeliveryDays: zeroDeliveryDates.length,
      storedOnlyDays,
      absentDates,
      restatedDates,
      zeroDeliveryDates
    },
    days,
    monthly,
    dailyRows: liveDailyRows,
    rawDiagnostic: diagnostic
  }
}

export async function runBoundedGoogleCampaignRepair(
  rawArgs: RepairArgs,
  deps: RepairDeps = defaultDeps
): Promise<RepairReceipt> {
  const args = RepairArgsSchema.parse(rawArgs)
  const { since, until } = periodDateRange(args.period)
  const target = await deps.loadTarget(args)
  const live = await deps.fetchLive({
    connection: target.connection,
    campaignId: args.campaignId,
    channel: args.channel,
    since,
    until
  })
  const plan = buildRepairPlan({
    args,
    mediaSpend: target.mediaSpend,
    storedDailyRows: target.dailyRows,
    connectionStatus: target.connection.status,
    currencyCode: live.currencyCode,
    timeZone: live.timeZone,
    monthly: live.monthly,
    liveDailyRows: live.dailyRows,
    diagnostic: live.diagnostic
  })

  if (!args.apply) {
    return {
      mode: 'dry-run',
      applied: false,
      scope: plan.scope,
      before: plan.before,
      after: plan.before,
      diffSummary: plan.diffSummary,
      diagnostics: plan.diagnostics
    }
  }

  const ratioPercent = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? null : value * 100
  const diag = plan.rawDiagnostic
  const missingDiagReason = !diag ? 'No Google diagnostic row returned for this campaign.' : null

  await deps.runInTransaction(async (tx) => {
    const updated = await tx.query(
      `UPDATE media_spend SET
         actual_spend = $1,
         campaign_name = $2,
         impressions = $3,
         clicks = $4,
         conversions = $5,
         campaign_status = $6,
         revenue = $7,
         end_date = COALESCE($8, media_spend.end_date),
         bid_strategy = COALESCE($9, media_spend.bid_strategy),
         budget_type = COALESCE($10, media_spend.budget_type),
         serving_status = CASE WHEN $14::timestamptz IS NOT NULL THEN $11 ELSE media_spend.serving_status END,
         serving_status_reasons = CASE WHEN $14::timestamptz IS NOT NULL THEN $12::text[] ELSE media_spend.serving_status_reasons END,
         provider_serving_status_reasons = CASE WHEN $14::timestamptz IS NOT NULL THEN $13::text[] ELSE media_spend.provider_serving_status_reasons END,
         serving_status_synced_at = COALESCE($14::timestamptz, media_spend.serving_status_synced_at),
         serving_status_unavailable_reason = $15,
         impression_share = CASE WHEN $19::timestamptz IS NOT NULL THEN $16 ELSE media_spend.impression_share END,
         lost_impression_share_budget = CASE WHEN $19::timestamptz IS NOT NULL THEN $17 ELSE media_spend.lost_impression_share_budget END,
         lost_impression_share_rank = CASE WHEN $19::timestamptz IS NOT NULL THEN $18 ELSE media_spend.lost_impression_share_rank END,
         impression_share_synced_at = COALESCE($19::timestamptz, media_spend.impression_share_synced_at),
         impression_share_unavailable_reason = $20,
         synced_at = NOW(),
         updated_at = NOW()
       WHERE id = $21
         AND client_id = $22
         AND connection_id = $23
         AND platform = 'google_ads'
         AND period = $24
         AND campaign_type = $25
         AND campaign_id = $26
       RETURNING id`,
      [
        plan.monthly.spend,
        plan.monthly.campaignName || target.mediaSpend.campaign_name,
        plan.monthly.impressions,
        plan.monthly.clicks,
        plan.monthly.conversions,
        plan.monthly.status,
        plan.monthly.revenue,
        plan.monthly.endDate,
        plan.monthly.bidStrategy,
        plan.monthly.budgetType,
        diag?.servingStatus || null,
        diag?.servingStatusReasons || [],
        diag?.providerServingStatusReasons || [],
        diag?.servingSyncedAt || null,
        diag?.servingUnavailableReason || missingDiagReason,
        ratioPercent(diag?.impressionShare),
        ratioPercent(diag?.lostImpressionShareBudget),
        ratioPercent(diag?.lostImpressionShareRank),
        diag?.impressionShareSyncedAt || null,
        diag?.impressionShareUnavailableReason || missingDiagReason,
        plan.scope.mediaSpendId,
        plan.scope.clientId,
        plan.scope.connectionId,
        plan.scope.period,
        plan.scope.channel,
        args.campaignId
      ]
    )
    if ((updated.rowCount ?? updated.rows.length) !== 1) {
      throw new Error(`Expected exactly 1 media_spend row updated, got ${updated.rowCount ?? updated.rows.length}`)
    }

    for (const day of plan.dailyRows) {
      await tx.query(
        `INSERT INTO daily_spend (media_spend_id, spend_date, spend, impressions, clicks, conversions, revenue)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (media_spend_id, spend_date)
         DO UPDATE SET spend = $3, impressions = $4, clicks = $5, conversions = $6, revenue = $7`,
        [
          plan.scope.mediaSpendId,
          day.date,
          day.spend,
          day.impressions,
          day.clicks,
          day.conversions,
          day.revenue
        ]
      )
    }
  })

  const after = await deps.loadAfterSnapshot(plan.scope.mediaSpendId)
  if (after.dailySpend.rowCount !== plan.expectedAfter.dailySpend.rowCount
    || after.dailySpend.impressions !== plan.expectedAfter.dailySpend.impressions
    || after.dailySpend.clicks !== plan.expectedAfter.dailySpend.clicks
    || Math.abs(after.dailySpend.conversions - plan.expectedAfter.dailySpend.conversions) > 0.01
    || Math.abs(after.mediaSpend.actualSpend - plan.expectedAfter.mediaSpend.actualSpend) > 0.01) {
    throw new Error('Post-apply verification failed: persisted aggregates do not match expected repair plan')
  }

  return {
    mode: 'apply',
    applied: true,
    scope: plan.scope,
    before: plan.before,
    after,
    diffSummary: plan.diffSummary,
    diagnostics: plan.diagnostics
  }
}

const defaultDeps: RepairDeps = {
  async loadTarget(input) {
    const msRows = await queryRows<StoredMediaSpendRow>(`
      SELECT ms.id, ms.connection_id, ms.client_id, ms.period, ms.campaign_id, ms.campaign_name,
        ms.campaign_type, ms.campaign_status, ms.actual_spend, ms.impressions, ms.clicks,
        ms.conversions, ms.revenue, ms.synced_at
      FROM media_spend ms
      WHERE ms.platform = 'google_ads'
        AND ms.period = $1
        AND ms.campaign_type = $2
        AND ms.campaign_id = $3
        AND ${buildClientCondition(4)}
    `, [input.period, input.channel, input.campaignId, input.clientId])
    if (msRows.length !== 1) {
      throw new Error(`Expected exactly 1 scoped media_spend row, found ${msRows.length}`)
    }
    const mediaSpend = msRows[0]!
    const dailyRows = await queryRows<StoredDailySpendRow>(`
      SELECT spend_date::text AS spend_date, spend, impressions, clicks, conversions, revenue
      FROM daily_spend
      WHERE media_spend_id = $1
      ORDER BY spend_date
    `, [mediaSpend.id])
    const connRows = await queryRows<GoogleAiMaxConnectionRow & { status: string }>(`
      SELECT sc.id, sc.account_id, sc.account_name, sc.metadata, sc.status, sc.access_token,
        sc.refresh_token, sc.token_expires_at, ${GOOGLE_CREDENTIAL_PROFILE_SELECT}
      FROM social_connections sc
      ${GOOGLE_CREDENTIAL_PROFILE_JOIN}
      WHERE sc.id = $1 AND sc.platform = 'google'
    `, [mediaSpend.connection_id])
    if (connRows.length !== 1) throw new Error('Scoped Google social_connection not found')
    return { mediaSpend, dailyRows, connection: connRows[0]! }
  },
  async fetchLive({ connection, campaignId, channel, since, until }) {
    const config = resolveGoogleAdsRuntimeConfig()
    const auth = await resolveGoogleReportAccountAuth(connection, config)
    const gAuth = { ...auth, developerToken: config.googleDeveloperToken }

    const cust = await executeGoogleAdsQuery<{ customer: { currencyCode?: string, timeZone?: string } }>({
      auth: gAuth,
      customerId: connection.account_id,
      maxRows: 1,
      query: 'SELECT customer.currency_code, customer.time_zone FROM customer LIMIT 1'
    })
    const monthlyRes = await executeGoogleAdsQuery<{
      campaign: { id: string, name?: string, status?: string, advertisingChannelType?: string, endDateTime?: string, biddingStrategyType?: string }
      campaignBudget?: { period?: string }
      metrics?: { costMicros?: string, impressions?: string, clicks?: string, conversions?: string, conversionsValue?: string }
    }>({
      auth: gAuth,
      customerId: connection.account_id,
      maxRows: 10,
      query: `
        SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
          campaign.end_date_time, campaign.bidding_strategy_type, campaign_budget.period,
          metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value
        FROM campaign
        WHERE campaign.id = ${campaignId}
          AND campaign.advertising_channel_type = '${channel}'
          AND segments.date BETWEEN '${since}' AND '${until}'
      `
    })
    if (monthlyRes.rows.length !== 1) {
      throw new Error(`Expected 1 live monthly Google campaign row, got ${monthlyRes.rows.length}`)
    }
    const m = monthlyRes.rows[0]!
    const dailyRes = await executeGoogleAdsQuery<{
      campaign: { id: string }
      segments: { date: string }
      metrics?: { costMicros?: string, impressions?: string, clicks?: string, conversions?: string, conversionsValue?: string }
    }>({
      auth: gAuth,
      customerId: connection.account_id,
      maxRows: 100,
      query: `
        SELECT campaign.id, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value
        FROM campaign
        WHERE campaign.id = ${campaignId}
          AND campaign.advertising_channel_type = '${channel}'
          AND segments.date BETWEEN '${since}' AND '${until}'
        ORDER BY segments.date
      `
    })
    const diagnostics = await getGoogleCampaignDiagnostics(
      connection.account_id,
      auth.accessToken,
      config.googleDeveloperToken,
      since,
      until,
      campaignId,
      auth.loginCustomerId
    )
    return {
      currencyCode: cust.rows[0]?.customer?.currencyCode ?? null,
      timeZone: cust.rows[0]?.customer?.timeZone ?? null,
      monthly: {
        campaignId: String(m.campaign.id),
        campaignName: m.campaign.name ?? '',
        status: m.campaign.status || 'UNKNOWN',
        channelType: m.campaign.advertisingChannelType || 'UNKNOWN',
        endDate: normalizeGoogleEndDate(m.campaign.endDateTime),
        bidStrategy: m.campaign.biddingStrategyType || null,
        budgetType: googleBudgetTypeFromPeriod(m.campaignBudget?.period),
        spend: Number(m.metrics?.costMicros || 0) / 1e6,
        impressions: Number(m.metrics?.impressions || 0),
        clicks: Number(m.metrics?.clicks || 0),
        conversions: Number(m.metrics?.conversions || 0),
        revenue: Number(m.metrics?.conversionsValue || 0)
      },
      dailyRows: dailyRes.rows.map(r => ({
        campaignId: String(r.campaign.id),
        date: r.segments.date,
        spend: Number(r.metrics?.costMicros || 0) / 1e6,
        impressions: Number(r.metrics?.impressions || 0),
        clicks: Number(r.metrics?.clicks || 0),
        conversions: Number(r.metrics?.conversions || 0),
        revenue: Number(r.metrics?.conversionsValue || 0)
      })),
      diagnostic: diagnostics.find(d => d.campaignId === campaignId) ?? null
    }
  },
  async runInTransaction(fn) {
    return transaction(async client => fn(client as unknown as RepairTxClient))
  },
  async loadAfterSnapshot(mediaSpendId) {
    const msRows = await queryRows<StoredMediaSpendRow>(`
      SELECT id, connection_id, client_id, period, campaign_id, campaign_name,
        campaign_type, campaign_status, actual_spend, impressions, clicks,
        conversions, revenue, synced_at
      FROM media_spend WHERE id = $1
    `, [mediaSpendId])
    if (msRows.length !== 1) throw new Error('Unable to reload repaired media_spend row')
    const dsRows = await queryRows<StoredDailySpendRow>(`
      SELECT spend_date::text AS spend_date, spend, impressions, clicks, conversions, revenue
      FROM daily_spend WHERE media_spend_id = $1 ORDER BY spend_date
    `, [mediaSpendId])
    return snapshotFromRows(msRows[0]!, dsRows)
  }
}

function parseCliArgs(argv: string[]): RepairArgs {
  const map = new Map<string, string | boolean>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--apply') {
      map.set('apply', true)
    } else if (arg.startsWith('--') && i + 1 < argv.length) {
      map.set(arg.slice(2), argv[++i]!)
    }
  }
  return {
    clientId: String(map.get('client-id') || ''),
    period: String(map.get('period') || ''),
    channel: String(map.get('channel') || '') as 'SEARCH' | 'PERFORMANCE_MAX',
    campaignId: String(map.get('campaign-id') || ''),
    expectedCurrency: String(map.get('currency') || 'AUD'),
    apply: Boolean(map.get('apply'))
  }
}

const isDirectExecution = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]!).href
if (isDirectExecution) {
  ;(globalThis as Record<string, unknown>).useRuntimeConfig = () => ({})
  runBoundedGoogleCampaignRepair(parseCliArgs(process.argv.slice(2)))
    .then(receipt => console.log(JSON.stringify(receipt, null, 2)))
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err))
      process.exit(1)
    })
}
