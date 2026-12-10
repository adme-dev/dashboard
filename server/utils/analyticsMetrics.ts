/**
 * Analytics Metrics — pure computation functions shared across all analytics endpoints.
 * No DB access. Import this wherever you need computed metrics.
 */

export interface ComputedMetrics {
  cpc: number | null
  cpm: number | null
  ctr: number | null
  roas: number | null
  costPerConversion: number | null
  conversionRate: number | null
}

export interface PlatformLeadMetricsInput {
  platform: string
  spend: number
  conversions: number
  metaOnsiteLeads?: unknown
  metaWebsiteLeads?: unknown
  googleFormLeads?: unknown
  googleCallClicks?: unknown
  googleDirections?: unknown
}

export interface PlatformLeadMetrics {
  metaOnsiteLeads: number | null
  metaWebsiteLeads: number | null
  platformLeadCount: number | null
  platformCostPerLead: number | null
  googleFormLeads: number | null
  googleCallClicks: number | null
  googleDirections: number | null
  googleCostPerCall: number | null
  costPerConversion: number | null
}

export interface PeriodChange {
  absolute: number
  percent: number | null
}

export interface PacingResult {
  pacingRatio: number
  projectedSpend: number
  status: 'on-track' | 'over' | 'under'
}

/**
 * Normalize a DB DATE value to a 'YYYY-MM-DD' string.
 * The DB driver may return a DATE column as a JS Date object (local midnight) OR a string;
 * naive `String(date).slice(0,10)` corrupts a Date into "Sun May 31" which reparses to year 2001.
 * Handles both shapes and returns null for empty/unparseable values.
 */
export function toDateOnly(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
  }
  const s = String(value)
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}

/**
 * Compute derived metrics from raw aggregates.
 * Returns null for metrics that can't be computed (e.g. no clicks → no CPC).
 */
export function computeMetrics(
  spend: number,
  impressions: number,
  clicks: number,
  conversions: number,
  revenue: number | null
): ComputedMetrics {
  return {
    cpc: clicks > 0 ? spend / clicks : null,
    cpm: impressions > 0 ? (spend / impressions) * 1000 : null,
    ctr: impressions > 0 ? (clicks / impressions) * 100 : null,
    roas: spend > 0 && revenue != null && revenue > 0 ? revenue / spend : null,
    costPerConversion: conversions > 0 ? spend / conversions : null,
    conversionRate: clicks > 0 ? (conversions / clicks) * 100 : null
  }
}

/**
 * Compute change between current and previous period values.
 */
export function computeChange(current: number, previous: number): PeriodChange {
  const absolute = current - previous
  const percent = previous > 0 ? ((current - previous) / previous) * 100 : null
  return { absolute, percent }
}

/**
 * Compute spend pacing against budget.
 */
export function computePacing(
  spend: number,
  budget: number,
  daysElapsed: number,
  daysInMonth: number
): PacingResult {
  if (budget <= 0 || daysInMonth <= 0) {
    return { pacingRatio: 0, projectedSpend: 0, status: 'on-track' }
  }

  const expectedSpend = (budget / daysInMonth) * daysElapsed
  const pacingRatio = expectedSpend > 0 ? spend / expectedSpend : 0
  const projectedSpend = daysElapsed > 0 ? (spend / daysElapsed) * daysInMonth : 0

  let status: PacingResult['status'] = 'on-track'
  if (pacingRatio > 1.1) status = 'over'
  else if (pacingRatio < 0.85) status = 'under'

  return { pacingRatio, projectedSpend, status }
}

/** Consistent platform display names */
export const ANALYTICS_PLATFORM_LABELS: Record<string, string> = {
  meta: 'Meta Ads',
  google_ads: 'Google Ads',
  tiktok: 'TikTok Ads',
  linkedin: 'LinkedIn Ads',
  pinterest: 'Pinterest Ads',
  snapchat: 'Snapchat Ads',
  twitter: 'X (Twitter) Ads',
  microsoft_ads: 'Microsoft Ads'
}

/** Consistent platform colors for charts (dark-mode safe) */
export const PLATFORM_COLORS: Record<string, string> = {
  meta: '#1877F2',
  google_ads: '#4285F4',
  tiktok: '#69C9D0',
  linkedin: '#0A66C2',
  pinterest: '#E60023',
  snapchat: '#F7D731',
  twitter: '#1DA1F2',
  microsoft_ads: '#00A4EF'
}

/** All supported platform keys */
export const ALL_PLATFORMS = ['meta', 'google_ads', 'tiktok', 'linkedin', 'pinterest', 'snapchat', 'twitter', 'microsoft_ads'] as const

export type PlatformKey = typeof ALL_PLATFORMS[number]

/**
 * Format a number as AUD currency string.
 */
export function formatCurrency(value: number, decimals = 0): string {
  return new Intl.NumberFormat('en-AU', {
    style: 'currency',
    currency: 'AUD',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  }).format(value)
}

/**
 * Format large numbers compactly (e.g. 1.2K, 3.4M).
 */
export function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return value.toFixed(0)
}

/** Resolve one reporting owner. Conflicting or unresolved mappings at the
 * winning priority suppress the row for every client. */
export function buildClientCondition(paramIdx: number): string {
  return `($${paramIdx}::uuid = ${reportingOwnerSql})`
}

export const reportingOwnerSql = `(
    SELECT CASE WHEN COUNT(owner) = COUNT(*) AND COUNT(DISTINCT owner) = 1
                THEN MIN(owner::text)::uuid END
    FROM (
      SELECT ac.id AS owner,
        CASE WHEN acm.campaign_id IS NOT NULL THEN 1
             WHEN acm.campaign_name_pattern IS NOT NULL THEN 2 ELSE 4 END AS priority
      FROM ad_account_client_map acm
      LEFT JOIN agency_clients ac ON ac.name = acm.xero_client_name
        OR (NULLIF(acm.xero_client_code, '') IS NOT NULL AND ac.xero_contact_id = acm.xero_client_code)
      WHERE acm.connection_id = ms.connection_id
        AND NOT EXISTS (
          SELECT 1 FROM social_connections held
          WHERE held.id = acm.connection_id AND held.attribution_hold
        )
        AND (
        acm.campaign_id = ms.campaign_id OR
        (acm.campaign_id IS NULL AND (acm.campaign_name_pattern IS NULL OR
          ms.campaign_name ILIKE '%' || acm.campaign_name_pattern || '%')))
      UNION ALL SELECT ms.client_id, 3
        WHERE ms.client_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM social_connections held
            WHERE held.id = ms.connection_id AND held.attribution_hold
          )
      UNION ALL SELECT sc.client_id, 5 FROM social_connections sc
        WHERE sc.id = ms.connection_id AND sc.client_id IS NOT NULL
          AND sc.attribution_hold IS NOT TRUE
    ) candidates GROUP BY priority ORDER BY priority LIMIT 1
  )`

/**
 * Inclusive day-window WHERE fragment for the daily_spend grain.
 * Use with a `daily_spend ds JOIN media_spend ms ON ms.id = ds.media_spend_id`
 * source (the pattern funnel.get.ts uses) instead of the month-bucketed
 * `ms.period` filter, which silently widens sub-month windows to whole months.
 * Caller pushes the ISO start/end dates into params at the given indices.
 *
 * @example
 *   const where = `${dailySpendWindow(1, 2)} AND ${buildClientCondition(3)}`
 *   queryRows(`... WHERE ${where}`, [startDate, endDate, clientId])
 */
export function dailySpendWindow(startIdx: number, endIdx: number): string {
  return `ds.spend_date BETWEEN $${startIdx} AND $${endIdx}`
}

// Legacy campaigns without provider IDs retain their name-based identity.
export const campaignGroupSql = 'ms.platform, ms.campaign_id, CASE WHEN ms.campaign_id IS NULL THEN ms.campaign_name END'

// Match a campaign across the whole selected period, preserving all its daily rows.
export function campaignHavingSql(searchParam?: number, runningOnly = false) {
  const filters: string[] = []
  if (searchParam) filters.push(`bool_or(ms.campaign_name ILIKE $${searchParam})`)
  if (runningOnly) {
    const latest = 'ORDER BY ds.spend_date DESC, ms.synced_at DESC NULLS LAST, ms.id'
    filters.push(`(array_agg((ms.end_date IS NULL OR ms.end_date >= CURRENT_DATE)
      AND (ms.campaign_status IS NULL OR upper(ms.campaign_status) IN ('ACTIVE', 'ENABLED', 'DELIVERING', 'RUNNING'))
      ${latest}))[1]`)
  }
  return filters.length ? 'HAVING ' + filters.join(' AND ') : ''
}

/**
 * Parse numeric DB values that may come as strings.
 */
export function toNum(val: unknown): number {
  if (val == null) return 0
  const n = typeof val === 'number' ? val : parseFloat(String(val))
  return isNaN(n) ? 0 : n
}

/**
 * Parse nullable numeric DB values, preserving null/undefined/empty as null.
 */
export function toNullableNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null
  const n = typeof val === 'number' ? val : parseFloat(String(val))
  return Number.isFinite(n) ? n : null
}

/**
 * Compute strictly separated ad-platform lead metrics and Google conversion-category
 * splits. Never conflates ad-platform counts with CRM `leadCount`/`costPerLead`.
 */
export function computePlatformLeadMetrics(input: PlatformLeadMetricsInput): PlatformLeadMetrics {
  const isMeta = input.platform === 'meta'
  const isGoogle = input.platform === 'google_ads' || input.platform === 'google'

  const metaOnsiteLeads = isMeta ? toNullableNum(input.metaOnsiteLeads) : null
  const metaWebsiteLeads = isMeta ? toNullableNum(input.metaWebsiteLeads) : null
  const googleFormLeads = isGoogle ? toNullableNum(input.googleFormLeads) : null
  const googleCallClicks = isGoogle ? toNullableNum(input.googleCallClicks) : null
  const googleDirections = isGoogle ? toNullableNum(input.googleDirections) : null

  let platformLeadCount: number | null = null
  if (isMeta && metaOnsiteLeads != null && metaWebsiteLeads != null) {
    platformLeadCount = metaOnsiteLeads + metaWebsiteLeads
  } else if (isGoogle && googleFormLeads != null) {
    platformLeadCount = googleFormLeads
  }

  return {
    metaOnsiteLeads,
    metaWebsiteLeads,
    platformLeadCount,
    platformCostPerLead: platformLeadCount != null && platformLeadCount > 0
      ? input.spend / platformLeadCount
      : null,
    googleFormLeads,
    googleCallClicks,
    googleDirections,
    googleCostPerCall: googleCallClicks != null && googleCallClicks > 0
      ? input.spend / googleCallClicks
      : null,
    costPerConversion: input.conversions > 0 ? input.spend / input.conversions : null
  }
}

/**
 * Aggregate blended ad-platform lead totals across platform rows.
 * Only includes spend from platforms with synced platformLeadCount so an
 * unsynced platform never distorts blended platform CPL.
 */
export function computeBlendedPlatformLeadTotals(
  rows: Array<{ spend: number, platformLeadCount: number | null }>
): { platformLeadCount: number | null, platformCostPerLead: number | null } {
  let hasSynced = false
  let syncedLeads = 0
  let syncedSpend = 0
  for (const row of rows) {
    if (row.platformLeadCount != null) {
      hasSynced = true
      syncedLeads += row.platformLeadCount
      syncedSpend += row.spend
    }
  }
  if (!hasSynced) {
    return { platformLeadCount: null, platformCostPerLead: null }
  }
  return {
    platformLeadCount: syncedLeads,
    platformCostPerLead: syncedLeads > 0 ? syncedSpend / syncedLeads : null
  }
}
