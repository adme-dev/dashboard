import { measureReportStage, reportTimingHeader, reportTimingId } from '~~/shared/utils/reportTiming'
import { confirmedGoogleDeliverySql } from '~~/server/utils/googleCampaignReportCoverage'
/**
 * Portal Cohesive Full Client Report — dealer-scoped
 * GET /api/portal/analytics/client-report?startDate=&endDate=&format=json|csv&section=summary|conversionActions|glossary
 *
 * Powers the cohesive `/portal/analytics/report` entry page and the previously
 * unbuilt supporting sections of the nine-page Looker Studio inventory:
 *  1. Cover & Reporting Period (dealer identity, verified website(s), timezone,
 *     selected + comparison dates, channel coverage & date-preserving links)
 *  2. Auction Insights (truthful Google Ads API disclosure + dealer's own
 *     Search Impression Share where available + Garrix prerequisites)
 *  3. Benchmarks & Glossary (truthful unpublished automotive benchmark status +
 *     client-friendly metric glossary)
 *  4. About Google Ads All Conversions / Local Conversions (live dealer-scoped
 *     Google Ads conversion actions + XeroFlow server-side routing + Garrix checklist)
 */
import { createError, defineEventHandler, getHeader, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryOne, queryRows, queryRowsFresh, queryOneFresh } from '~~/server/utils/db'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'
import { GOOGLE_CREDENTIAL_PROFILE_JOIN, GOOGLE_CREDENTIAL_PROFILE_SELECT } from '~~/server/utils/googleCredentialProfiles'
import { resolveGoogleReportAccountAuth, type GoogleAiMaxConnectionRow } from '~~/server/utils/googleAiMaxConnections'
import { executeGoogleAdsQuery } from '~~/server/utils/googleAds/query'
import { resolveGoogleAdsRuntimeConfig } from '~~/server/utils/spendSync'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { getLeadSourceStatus, leadSourceStatusFromReceipt } from '~~/server/utils/leads/leadSourceStatus'
import { enumerateDates } from '~~/server/utils/portalGa4Report'
import {
  CLIENT_REPORT_GLOSSARY,
  CONVERSION_DEFINITIONS_REQUIRED_FROM_GARRIX,
  buildAuctionInsightsPolicy,
  buildBenchmarkPublicationState,
  buildDatePreservingRoute,
  buildVerifiedWebsites,
  formatPeriodLabel,
  isLocalOrGoogleHostedAction,
  labelConfiguredConversionRole,
  labelConversionCategory,
  labelExternalConversionSource,
  type ConversionActionSummary,
  type LookerTemplatePageStatus,
  type OwnImpressionShareRow
} from '~~/server/utils/portalClientReport'

import { enquiryKeys, getEnquiryActivity } from '~~/server/utils/reporting/enquiryActivity'
import { readPlatformSource } from '~~/server/utils/reporting/platformSources'
import { paidCampaignGrantSql, readPaidCampaignGrant } from '~~/server/utils/reporting/paidCampaignGrant'
import { getWeeklyQualifiedEnquiries } from '~~/server/utils/reporting/weeklyQualifiedEnquiries'

const querySchema = z.object({
  ...enquiryKeys,
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  format: z.enum(['json', 'csv']).default('json'),
  section: z.enum(['summary', 'conversionActions', 'glossary', 'enquiries', 'platformSignals', 'microsoft', 'seoEditionEligibility', 'firstFigures', 'weeklyQualifiedEnquiries']).default('summary')
}).refine(
  q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86_400_000,
  'Choose a valid date range of up to one year'
)

interface ClientIdentityRow {
  id: string
  name: string
  logo_url: string | null
  industry: string | null
  reporting_timezone: string | null
  tracking_origins: string[] | null
  search_authority_hosts: string[] | null
  measurement_hosts: string[] | null
  xero_websites: string[] | null
}

interface ChannelCoverageRow {
  allMonthsClosed?: boolean
  observedMonths?: number
  lastMonthOldestSync?: string | null
  oldestSyncedAt?: string | null
  receiptOnlyDays?: number
  platform: string
  campaignType: string | null
  observedDays: number
  spend: number | null
  currency?: string | null
  currencies?: string[] | null
  hasUnknownCurrency?: boolean | null
  impressions: number
  clicks: number
  conversions: number
  latestSyncedAt: string | null
  deliveryDates?: string[] | null
}

interface Ga4CoverageRow {
  mappedProperties: number
  propertyNames: string[] | null
  observedDays: number
  paidSearchObservedDays: number
  latestSyncedAt: string | null
  gbpActiveLocations?: number
  gbpObservedDays?: number
  gbpLatestSyncedAt?: string | null
  tiktokConnectedAccounts?: number
}

interface ResolvedChannelMonetary {
  spend: number | null
  currency: string | null
  currencies: string[]
  hasUnknownCurrency: boolean
  spendWithheldReason: string | null
}

interface CoverCurrencySummary {
  currency: string | null
  currencies: string[]
  currencyStatus: 'single' | 'mixed' | 'unknown' | 'none'
  currencyNote: string | null
}

interface ScopedGoogleConnection extends GoogleAiMaxConnectionRow {
  status: string
  windows: Array<{ start: string, end: string, ids: string[], missingIds?: boolean }>
}

interface GoogleActionProviderRow {
  campaign?: { id?: string | number, name?: string, advertisingChannelType?: string }
  segments?: {
    conversionAction?: string
    conversionActionName?: string
    conversionActionCategory?: string
    externalConversionSource?: string
  }
  metrics?: Record<string, number | string>
}

interface GoogleConversionActionMetaRow {
  conversionAction?: {
    resourceName?: string
    name?: string
    type?: string
    origin?: string
    primaryForGoal?: boolean
    includeInConversionsMetric?: boolean
  }
}

interface GoogleConversionActionMeta {
  type: string | null
  origin: string | null
  primaryForGoal: boolean | null
  includeInConversionsMetric: boolean | null
}

interface GoogleImpressionShareProviderRow {
  campaign?: { id?: string | number, name?: string, advertisingChannelType?: string }
  metrics?: Record<string, number | string>
}

interface ServerRoutingRow {
  platform: string
  enabled: boolean
  healthStatus: string | null
  canonicalEventName: string | null
  providerEventName: string | null
  mappingActive: boolean | null
}

function formatTodayInTimezone(timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

function numMetric(metrics: Record<string, number | string> | undefined, key: string): number {
  const v = Number(metrics?.[key] ?? 0)
  return Number.isFinite(v) ? v : 0
}

function parseImpressionShare(
  metrics: Record<string, number | string> | undefined,
  key: 'searchImpressionShare' | 'searchBudgetLostImpressionShare' | 'searchRankLostImpressionShare'
): number | string | null {
  const raw = metrics?.[key]
  if (raw === undefined || raw === null || raw === '') return null
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  if (key === 'searchImpressionShare') return parsed < 0.1 ? '< 10%' : Number((parsed * 100).toFixed(2))
  return parsed > 0.9 ? '> 90%' : Number((parsed * 100).toFixed(2))
}

function formatChannelTypeLabel(raw?: string | null): string {
  switch (raw) {
    case 'PERFORMANCE_MAX': return 'Performance Max'
    case 'SEARCH': return 'Search'
    case 'DISPLAY': return 'Display'
    case 'VIDEO': return 'Video'
    case 'DEMAND_GEN': return 'Demand Gen'
    case 'SHOPPING': return 'Shopping'
    default: return raw || 'Other'
  }
}

function normalizeCurrencyCode(value?: string | null): string | null {
  const normalized = value?.trim().toUpperCase() || ''
  return /^[A-Z]{3}$/.test(normalized) ? normalized : null
}

function resolveChannelMonetary(row: ChannelCoverageRow | null): ResolvedChannelMonetary {
  if (!row || row.observedDays <= 0) {
    return {
      spend: null,
      currency: null,
      currencies: [],
      hasUnknownCurrency: false,
      spendWithheldReason: null
    }
  }

  const normalizedSet = new Set<string>()
  for (const code of row.currencies || []) {
    const normalized = normalizeCurrencyCode(code)
    if (normalized) normalizedSet.add(normalized)
  }
  const singleCurrency = normalizeCurrencyCode(row.currency)
  if (singleCurrency) normalizedSet.add(singleCurrency)

  const currencies = [...normalizedSet].sort()
  const hasUnknownCurrency = Boolean(row.hasUnknownCurrency) || currencies.length === 0

  if (currencies.length > 1) {
    return {
      spend: null,
      currency: null,
      currencies,
      hasUnknownCurrency,
      spendWithheldReason: hasUnknownCurrency
        ? `Spend withheld: mixed account currencies (${currencies.join(', ')}) plus unverified currency rows cannot be combined.`
        : `Spend withheld: mixed account currencies (${currencies.join(', ')}) cannot be combined.`
    }
  }

  if (hasUnknownCurrency) {
    return {
      spend: null,
      currency: null,
      currencies,
      hasUnknownCurrency: true,
      spendWithheldReason: currencies.length === 1
        ? `Spend withheld: includes rows without verified account currency alongside ${currencies[0]}.`
        : 'Spend withheld: account currency metadata is missing or unverified.'
    }
  }

  return {
    spend: row.spend != null && Number.isFinite(Number(row.spend)) ? Number(row.spend) : null,
    currency: currencies[0]!,
    currencies,
    hasUnknownCurrency: false,
    spendWithheldReason: null
  }
}

function summarizeCoverCurrency(rows: ChannelCoverageRow[]): CoverCurrencySummary {
  const observed = rows.filter(r => r.observedDays > 0).map(resolveChannelMonetary)
  if (observed.length === 0) {
    return {
      currency: null,
      currencies: [],
      currencyStatus: 'none',
      currencyNote: null
    }
  }

  const allCurrencies = new Set<string>()
  let anyUnknown = false
  for (const item of observed) {
    for (const code of item.currencies) allCurrencies.add(code)
    if (item.hasUnknownCurrency) anyUnknown = true
  }
  const currencies = [...allCurrencies].sort()

  if (currencies.length > 1) {
    return {
      currency: null,
      currencies,
      currencyStatus: 'mixed',
      currencyNote: anyUnknown
        ? `Multiple account currencies (${currencies.join(', ')}) plus unverified currency rows are present across channels. Spend is withheld where currencies are mixed or unverified.`
        : `Multiple account currencies (${currencies.join(', ')}) are present across channels. Do not combine spend across currencies; mixed-currency channels have spend withheld.`
    }
  }

  if (anyUnknown) {
    return {
      currency: null,
      currencies,
      currencyStatus: 'unknown',
      currencyNote: currencies.length === 1
        ? `Some stored spend rows are missing verified account currency metadata alongside ${currencies[0]}; affected channel spend is withheld.`
        : 'Stored spend rows are missing verified account currency metadata; affected channel spend is withheld.'
    }
  }

  return {
    currency: currencies[0]!,
    currencies,
    currencyStatus: 'single',
    currencyNote: null
  }
}

function mergeContiguousWindows(
  windows: Array<{ start: string, end: string, ids: string[], missingIds?: boolean }>
): { windows: Array<{ start: string, end: string, ids: string[] }>, incomplete: boolean } {
  let incomplete = false
  const valid = windows.filter((w) => {
    if (w.missingIds) incomplete = true
    if (w.ids?.length) return true
    incomplete = true
    return false
  }).map((w) => {
    if (!w.ids.every(id => typeof id === 'string' && /^\d+$/.test(id))) {
      throw new Error('Invalid campaign scope')
    }
    return { start: w.start, end: w.end, ids: [...w.ids].sort() }
  })

  const merged: Array<{ start: string, end: string, ids: string[] }> = []
  for (const w of valid.sort((a, b) => a.start.localeCompare(b.start))) {
    const last = merged.at(-1)
    if (last && Date.parse(w.start) - Date.parse(last.end) === 86_400_000 && last.ids.join(',') === w.ids.join(',')) {
      last.end = w.end
    } else {
      merged.push(w)
    }
  }
  return { windows: merged, incomplete }
}

function readSpendCoverage(clientId: string, startDate: string, endDate: string, checkMonthlySync = false, granted = false) {
  return queryRowsFresh<ChannelCoverageRow>(
    `WITH scoped_spend AS (
         SELECT ms.platform,
                CASE WHEN ms.platform = 'google_ads' THEN ms.campaign_type ELSE NULL END AS campaign_type,
                ds.spend_date,
                ds.spend,
                ds.impressions,
                ds.clicks,
                ds.conversions,
                ms.synced_at,
                CASE
                  WHEN NULLIF(UPPER(BTRIM(COALESCE(sc.metadata->>'currency', sc.metadata->>'currencyCode', sc.metadata->>'currency_code'))), '') ~ '^[A-Z]{3}$'
                    THEN UPPER(BTRIM(COALESCE(sc.metadata->>'currency', sc.metadata->>'currencyCode', sc.metadata->>'currency_code')))
                  ELSE NULL
                END AS account_currency
         FROM media_spend ms
         JOIN daily_spend ds ON ds.media_spend_id = ms.id
         LEFT JOIN social_connections sc ON sc.id = ms.connection_id
         WHERE ds.spend_date BETWEEN $1::date AND $2::date
           AND ${granted ? paidCampaignGrantSql(3, 1, 2) : buildClientCondition(3)}
       ), receipt_days AS (
         ${granted
            ? 'SELECT NULL::date AS day WHERE FALSE'
            : `
           SELECT DISTINCT generate_series(r.start::date, r."end"::date, interval '1 day')::date AS day
           FROM (${confirmedGoogleDeliverySql('$3', '$1::date', '$2::date')}) r`}
       )
       SELECT platform,
              CASE WHEN platform = 'google_ads' AND campaign_type = 'SEARCH' THEN
                (SELECT COUNT(*)::int FROM receipt_days r WHERE NOT EXISTS (
                   SELECT 1 FROM scoped_spend s WHERE s.platform = 'google_ads'
                     AND s.campaign_type = 'SEARCH' AND s.spend_date = r.day))
              END AS "receiptOnlyDays",
              campaign_type AS "campaignType",
              COUNT(DISTINCT spend_date)::int AS "observedDays",
              CASE
                WHEN COUNT(*) > 0
                 AND COUNT(*) FILTER (WHERE account_currency IS NULL) = 0
                 AND COUNT(DISTINCT account_currency) = 1
                THEN COALESCE(SUM(spend), 0)::float8
                ELSE NULL
              END AS spend,
              CASE
                WHEN COUNT(*) > 0
                 AND COUNT(*) FILTER (WHERE account_currency IS NULL) = 0
                 AND COUNT(DISTINCT account_currency) = 1
                THEN MIN(account_currency)
                ELSE NULL
              END AS currency,
              COALESCE(
                array_agg(DISTINCT account_currency ORDER BY account_currency) FILTER (WHERE account_currency IS NOT NULL),
                ARRAY[]::text[]
              ) AS currencies,
              BOOL_OR(account_currency IS NULL) AS "hasUnknownCurrency",
              COALESCE(SUM(impressions), 0)::float8 AS impressions,
              COALESCE(SUM(clicks), 0)::float8 AS clicks,
              COALESCE(SUM(conversions), 0)::float8 AS conversions,
              CASE WHEN COUNT(synced_at) = COUNT(*) THEN MIN(synced_at)::text END AS "oldestSyncedAt",
              MAX(synced_at)::text AS "latestSyncedAt",
              ${checkMonthlySync
                ? `BOOL_AND(synced_at IS NOT NULL AND synced_at >=
                ((date_trunc('month', spend_date::timestamp) + interval '1 month 1 day') AT TIME ZONE 'UTC')) AS "allMonthsClosed",
              COUNT(DISTINCT date_trunc('month', spend_date::timestamp))::int AS "observedMonths",
              (MIN(synced_at) FILTER (WHERE spend_date >= date_trunc('month', $2::date::timestamp)::date))::text AS "lastMonthOldestSync",`
                : ''}
              COALESCE(
                array_agg(DISTINCT spend_date::text ORDER BY spend_date::text)
                  FILTER (WHERE COALESCE(spend, 0) > 0 OR COALESCE(impressions, 0) > 0),
                ARRAY[]::text[]
              ) AS "deliveryDates"
       FROM scoped_spend
       GROUP BY platform, campaign_type`,
    [startDate, endDate, clientId]
  )
}

function readMetaOwnership(clientId: string) {
  return queryOneFresh<{ verified: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM social_connections
        WHERE client_id = $1
          AND platform = 'meta'
          AND attribution_hold IS NOT TRUE
     ) AS verified`,
    [clientId]
  )
}

export default defineEventHandler(async (event) => {
  const timingId = reportTimingId(getHeader(event, reportTimingHeader))
  const client = await measureReportStage(timingId, 'portalAuth', () => requireClientAuth(event))
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }

  const parsed = querySchema.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Choose a valid report date range of up to one year'
    })
  }

  const { startDate, endDate, format, section } = parsed.data
  if (section === 'weeklyQualifiedEnquiries') {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    const grant = await readPaidCampaignGrant(client.clientId, startDate, endDate)
    const crmAllowed = !grant && client.permissions.canViewCrm && client.leadCaptureMode !== 'analytics_only'
    return getWeeklyQualifiedEnquiries(client.clientId, { startDate, endDate },
      await resolveClientTimezone(client.clientId), crmAllowed)
  }
  if (section === 'enquiries') {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    const { enquiryWeekday, enquiryHour, enquiryModel } = parsed.data
    return getEnquiryActivity(client.clientId, startDate, endDate, await resolveClientTimezone(client.clientId),
      client.leadCaptureMode === 'full_crm', { enquiryWeekday, enquiryHour, enquiryModel })
  }
  if (section === 'platformSignals' || section === 'microsoft') {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    return readPlatformSource(section, client.clientId, startDate, endDate, await resolveClientTimezone(client.clientId))
  }
  if (section === 'seoEditionEligibility') {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    const owner = await queryOneFresh<{ verified: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM social_connections
        WHERE client_id=$1 AND platform='meta' AND status='active' AND attribution_hold IS NOT TRUE)
        AND NOT EXISTS (
          SELECT 1 FROM social_connections sc WHERE sc.platform='meta' AND sc.attribution_hold
            AND (sc.client_id=$1 OR EXISTS (SELECT 1 FROM media_spend ms WHERE ms.connection_id=sc.id AND ms.client_id=$1)
              OR EXISTS (SELECT 1 FROM ad_account_client_map m JOIN agency_clients c
                ON c.name=m.xero_client_name OR c.xero_contact_id=NULLIF(m.xero_client_code,'')
                WHERE m.connection_id=sc.id AND c.id=$1))
        ) AS verified`, [client.clientId])
    const eligible = owner?.verified === true && client.clientId !== '4ec4a3ba-c670-4e84-8ff5-7afa8415874d'
    return { clientId: client.clientId, startDate, endDate, template: 'six-month-seo',
      eligibility: eligible ? 'eligible' : 'withheld' }
  }
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const grant = await readPaidCampaignGrant(client.clientId, startDate, endDate)
  const comparison = formatPeriodLabel(startDate, endDate)
  const period = grant ? { ...comparison, prevStart: null, prevEnd: null } : comparison
  const expectedDays = enumerateDates(startDate, endDate).length
  if (section === 'firstFigures') {
    // Never cache portal authority. Both report shapes use the same scoped
    // materialised spend, currency rules, and current connection ownership.
    const [rows, meta] = await Promise.all([
      measureReportStage(timingId, 'spendCoverage', () => readSpendCoverage(client.clientId, startDate, endDate, true, !!grant)),
      grant ? null : measureReportStage(timingId, 'ownership', () => readMetaOwnership(client.clientId))
    ])
    // The November Knox Ford ownership review also withholds Meta in Riley's
    // standard report. A mapped connection alone does not clear that hold.
    const metaVerified = grant
      ? rows.some(row => row.platform === 'meta')
      : meta?.verified === true && client.clientId !== '4ec4a3ba-c670-4e84-8ff5-7afa8415874d'
    const observedRows: ChannelCoverageRow[] = []
    const channels = ([
      ['google_pmax', 'Google Performance Max', 'google_ads', 'PERFORMANCE_MAX'],
      ['google_search', 'Google Search', 'google_ads', 'SEARCH'],
      ['meta', 'Meta Ads', 'meta', null],
      ['tiktok', 'TikTok Ads', 'tiktok', null]
    ] as const).filter(([key]) => !grant || key !== 'tiktok').map(([key, label, platform, campaignType]) => {
      const row = rows.find(r => r.platform === platform && r.campaignType === campaignType)
      const unverified = key === 'meta' && !metaVerified
      if (!unverified && row && row.observedDays > 0) observedRows.push(row)
      const monetary = resolveChannelMonetary(unverified ? null : row ?? null)
      const finalMonthSync = Date.parse(row?.lastMonthOldestSync ?? '')
      return {
        key, label, available: !unverified && !!row && row.observedDays > 0,
        observedDays: unverified ? null : row?.observedDays ?? 0, expectedDays,
        spend: monetary.spend, currency: monetary.currency,
        spendWithheldReason: unverified ? 'Meta account ownership is unverified.' : monetary.spendWithheldReason,
        finalMonthOldestSyncedAt: unverified || !Number.isFinite(finalMonthSync) ? null : new Date(finalMonthSync).toISOString(),
        oldestSyncedAt: unverified ? null : row?.oldestSyncedAt ?? null
      }
    })
    // Sparse windows can still report their observed days if every contributing
    // row was recently synced after the entire requested window closed.
    const now = Date.now()
    const recentCutoff = now - 7 * 86400000
    const periodClosed = Date.parse(endDate + 'T00:00:00Z') + 2 * 86400000
    if (!observedRows.length || now < periodClosed) return { state: 'miss' }
    const stamps = observedRows.map(row => Date.parse(row.oldestSyncedAt ?? ''))
    const validTimes = observedRows.every((row, i) => {
      const latest = Date.parse(row.latestSyncedAt ?? '')
      return Number.isFinite(stamps[i]) && latest >= stamps[i]! && latest <= now
    })
    if (!validTimes) return { state: 'miss' }
    const asOf = Math.min(...stamps)
    const monthly = asOf < periodClosed || asOf < recentCutoff
    if (monthly) {
      // Older syncs require independent post-close evidence from every requested
      // month of each reported channel, including a recent final-month sync.
      const monthNumber = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7))
      const monthCount = monthNumber(endDate) - monthNumber(startDate) + 1
      const verified = observedRows.every(row => row.allMonthsClosed === true
        && row.observedMonths === monthCount && Date.parse(row.lastMonthOldestSync ?? '') >= recentCutoff)
      if (!verified) return { state: 'miss' }
    }
    return { state: 'hit', clientId: client.clientId, startDate, endDate,
      asOf: new Date(asOf).toISOString(),
      freshnessAsOf: new Date(monthly ? Math.min(...observedRows.map(row => Date.parse(row.lastMonthOldestSync!))) : asOf).toISOString(),
      channelSummaries: channels.map(channel => ({ ...channel, freshnessAsOf: channel.available && channel.oldestSyncedAt
        ? (monthly ? channel.finalMonthOldestSyncedAt : new Date(channel.oldestSyncedAt).toISOString())
        : null })) }
  }
  const timezone = await resolveClientTimezone(client.clientId)
  const today = formatTodayInTimezone(timezone)
  const provisional = endDate >= today && startDate <= today

  // Read-only, dealer-scoped database lookups.
  const readOwnedSources = () => Promise.all([
    queryOne<ClientIdentityRow>(
      `SELECT ac.id, ac.name, ac.logo_url, ac.industry, ac.reporting_timezone,
              (SELECT array_agg(DISTINCT o) FROM tracking_sites ts, unnest(ts.allowed_origins) o
               WHERE ts.client_id = ac.id AND ts.is_active) AS tracking_origins,
              (SELECT array_agg(DISTINCT sas.canonical_hostname) FROM search_authority_sites sas
               WHERE sas.client_id = ac.id AND sas.canonical_hostname IS NOT NULL) AS search_authority_hosts,
              (SELECT array_agg(DISTINCT cmp.first_party_hostname) FROM client_measurement_profiles cmp
               WHERE cmp.client_id = ac.id AND cmp.first_party_hostname IS NOT NULL) AS measurement_hosts,
              (SELECT array_agg(DISTINCT xcc.website) FROM xero_contacts_cache xcc
               WHERE xcc.contact_id = ac.xero_contact_id AND xcc.website IS NOT NULL AND xcc.website <> '') AS xero_websites
       FROM agency_clients ac
       WHERE ac.id = $1`,
      [client.clientId]
    ),
    readSpendCoverage(client.clientId, startDate, endDate),
    queryOne<Ga4CoverageRow>(
      `SELECT (SELECT COUNT(*)::int FROM ga4_property_map WHERE client_id = $1) AS "mappedProperties",
              (SELECT array_agg(COALESCE(property_display_name, property_id) ORDER BY property_display_name)
               FROM ga4_property_map WHERE client_id = $1) AS "propertyNames",
              (SELECT COUNT(DISTINCT metric_date)::int FROM ga4_daily_channel
               WHERE client_id = $1 AND metric_date BETWEEN $2::date AND $3::date) AS "observedDays",
              (SELECT COUNT(DISTINCT metric_date)::int FROM ga4_daily_channel
               WHERE client_id = $1 AND channel_group = 'Paid Search'
                 AND metric_date BETWEEN $2::date AND $3::date) AS "paidSearchObservedDays",
              (SELECT MAX(synced_at)::text FROM ga4_daily_channel WHERE client_id = $1) AS "latestSyncedAt",
              (SELECT COUNT(*)::int FROM social_accounts
               WHERE client_id = $1 AND platform = 'google-business' AND is_active) AS "gbpActiveLocations",
              (SELECT COUNT(DISTINCT m.metric_date)::int
               FROM search_authority_google_business_metrics m
               JOIN social_accounts sa ON sa.id = m.social_account_id AND sa.client_id = m.client_id
               WHERE m.client_id = $1 AND sa.platform = 'google-business'
                 AND m.metric_date BETWEEN $2::date AND $3::date) AS "gbpObservedDays",
              (SELECT MAX(m.synced_at)::text
               FROM search_authority_google_business_metrics m
               JOIN social_accounts sa ON sa.id = m.social_account_id AND sa.client_id = m.client_id
               WHERE m.client_id = $1 AND sa.platform = 'google-business') AS "gbpLatestSyncedAt",
              (SELECT COUNT(*)::int
               FROM social_connections sc
               WHERE sc.platform = 'tiktok' AND (
                 sc.client_id = $1
                 OR EXISTS (
                   SELECT 1 FROM ad_account_client_map acm
                   JOIN agency_clients ac ON ac.name = acm.xero_client_name
                     OR (NULLIF(acm.xero_client_code, '') IS NOT NULL AND ac.xero_contact_id = acm.xero_client_code)
                   WHERE ac.id = $1 AND acm.connection_id = sc.id
                 )
               )) AS "tiktokConnectedAccounts"`,
      [client.clientId, startDate, endDate]
    ),
    queryOne<{ leads: number, firstReceiptOn: string | null }>(
      `SELECT COUNT(*)::int AS leads,
              (SELECT (MIN(r.created_at) AT TIME ZONE $4)::date::text FROM leads r
                WHERE r.client_id = $1 AND r.deleted_at IS NULL) AS "firstReceiptOn"
       FROM leads l
       WHERE l.client_id = $1
         AND l.deleted_at IS NULL
         AND ${PORTAL_VISIBLE_LEADS_EXISTS}
         AND l.submitted_at >= ($2::timestamp AT TIME ZONE $4)
         AND l.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE $4)`,
      [client.clientId, startDate, endDate, timezone]
    ),
    queryRows<ServerRoutingRow>(
      `SELECT cd.platform,
              cd.enabled,
              cd.health_status AS "healthStatus",
              cem.canonical_event_name AS "canonicalEventName",
              cem.provider_event_name AS "providerEventName",
              cem.is_active AS "mappingActive"
       FROM conversion_destinations cd
       LEFT JOIN conversion_event_mappings cem
         ON cem.destination_id = cd.id AND cem.client_id = cd.client_id
       WHERE cd.client_id = $1
       ORDER BY cd.platform, cem.canonical_event_name`,
      [client.clientId]
    ),
    queryRows<ScopedGoogleConnection>(
      `WITH months AS (
         SELECT ms.connection_id, ms.period,
                bool_or(ms.campaign_id IS NULL) AS missing_ids,
                array_agg(DISTINCT ms.campaign_id) FILTER (WHERE ms.campaign_id IS NOT NULL) AS ids
         FROM media_spend ms
         WHERE ms.platform = 'google_ads'
           AND ms.period BETWEEN left($1, 7) AND left($2, 7)
           AND ${buildClientCondition(3)}
         GROUP BY ms.connection_id, ms.period
       ), scopes AS (
         SELECT connection_id,
                jsonb_agg(jsonb_build_object(
                  'ids', ids,
                  'missingIds', missing_ids,
                  'start', greatest($1::date, (period || '-01')::date)::text,
                  'end', least($2::date, ((period || '-01')::date + interval '1 month - 1 day')::date)::text
                )) AS windows
         FROM months
         GROUP BY connection_id
       )
       SELECT sc.id, sc.account_id, sc.account_name, sc.metadata, sc.status, sc.access_token,
              sc.refresh_token, sc.token_expires_at, scopes.windows, ${GOOGLE_CREDENTIAL_PROFILE_SELECT}
       FROM scopes
       LEFT JOIN social_connections sc ON sc.id = scopes.connection_id AND sc.platform = 'google'
       ${GOOGLE_CREDENTIAL_PROFILE_JOIN}`,
      [startDate, endDate, client.clientId]
    ),
    getLeadSourceStatus(client.clientId)
  ])

  const [identity, spendCoverage, ga4Coverage, crmLeadsRow, serverRoutingRows, googleScopes, leadSource] = grant
    ? [null, await readSpendCoverage(client.clientId, startDate, endDate, false, true), null, null, [], [],
        { ...leadSourceStatusFromReceipt(null), reason: 'CRM enquiries are outside the paid campaign reporting scope.' }] as const
    : await readOwnedSources()

  const websites = buildVerifiedWebsites({
    trackingOrigins: identity?.tracking_origins,
    searchAuthorityHosts: identity?.search_authority_hosts,
    measurementHosts: identity?.measurement_hosts,
    xeroWebsites: identity?.xero_websites
  })

  // Live dealer-scoped Google Ads reads for Conversion Actions (All vs Primary/Local)
  // and dealer's own Search Impression Share (for Auction Insights context).
  let liveGoogleStatus: 'live' | 'no_mapped_campaigns' | 'partial' | 'unavailable' = 'no_mapped_campaigns'
  let liveGoogleIncomplete = false
  let liveGoogleNotice: string | null = null
  const conversionActions: ConversionActionSummary[] = []
  const ownImpressionShare: OwnImpressionShareRow[] = []

  if (googleScopes.length > 0) {
    const config = resolveGoogleAdsRuntimeConfig(undefined, event)
    const actionAgg = new Map<string, {
      accountId: string
      actionName: string
      category: string
      externalSource: string
      resourceNames: Set<string>
      channels: Set<string>
      campaigns: Set<string>
      conversions: number
      allConversions: number
    }>()
    const actionMetaByResource = new Map<string, GoogleConversionActionMeta>()
    const actionMetaByAccountName = new Map<string, GoogleConversionActionMeta>()
    const isByCampaign = new Map<string, OwnImpressionShareRow>()
    let queriedAny = false

    try {
      for (const source of googleScopes) {
        if (source.status !== 'active') {
          liveGoogleIncomplete = true
          continue
        }
        const merged = mergeContiguousWindows(source.windows)
        if (merged.incomplete) liveGoogleIncomplete = true
        if (!merged.windows.length) continue

        const auth = await resolveGoogleReportAccountAuth(source, config)
        const currencyCode = String(source.metadata?.currencyCode ?? source.metadata?.currency ?? source.metadata?.currency_code ?? '').trim().toUpperCase()
        const currency = /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : null
        let sourceObservedActions = false
        for (const w of merged.windows) {
          queriedAny = true
          const [actionsRes, isRes] = await Promise.all([
            executeGoogleAdsQuery<GoogleActionProviderRow>({
              auth: { ...auth, developerToken: config.googleDeveloperToken },
              customerId: source.account_id,
              maxRows: 10000,
              retries: 1,
              query: `SELECT campaign.id, campaign.name, campaign.advertising_channel_type,
                segments.conversion_action, segments.conversion_action_name, segments.conversion_action_category,
                segments.external_conversion_source, metrics.conversions, metrics.all_conversions
                FROM campaign
                WHERE campaign.id IN (${w.ids.join(',')})
                  AND segments.date BETWEEN '${w.start}' AND '${w.end}'`
            }),
            executeGoogleAdsQuery<GoogleImpressionShareProviderRow>({
              auth: { ...auth, developerToken: config.googleDeveloperToken },
              customerId: source.account_id,
              maxRows: 5000,
              retries: 1,
              query: `SELECT campaign.id, campaign.name, campaign.advertising_channel_type,
                metrics.impressions, metrics.clicks, metrics.cost_micros,
                metrics.search_impression_share, metrics.search_budget_lost_impression_share,
                metrics.search_rank_lost_impression_share
                FROM campaign
                WHERE campaign.advertising_channel_type IN ('SEARCH', 'PERFORMANCE_MAX')
                  AND campaign.id IN (${w.ids.join(',')})
                  AND segments.date BETWEEN '${w.start}' AND '${w.end}'`
            })
          ])

          if (actionsRes.more || isRes.more) throw new Error('Google Ads detail exceeds response limit')

          for (const row of actionsRes.rows) {
            const campId = String(row.campaign?.id ?? '')
            if (!w.ids.includes(campId)) throw new Error('Campaign outside dealer report scope')
            sourceObservedActions = true
            const actionName = row.segments?.conversionActionName || '(Unnamed conversion action)'
            const category = row.segments?.conversionActionCategory || 'UNSPECIFIED'
            const externalSource = row.segments?.externalConversionSource || 'UNSPECIFIED'
            const resourceName = row.segments?.conversionAction || null
            const key = `${actionName}::${category}::${externalSource}`
            const existing = actionAgg.get(key) || {
              accountId: source.account_id,
              actionName,
              category,
              externalSource,
              resourceNames: new Set<string>(),
              channels: new Set<string>(),
              campaigns: new Set<string>(),
              conversions: 0,
              allConversions: 0
            }
            if (resourceName) existing.resourceNames.add(resourceName)
            existing.channels.add(formatChannelTypeLabel(row.campaign?.advertisingChannelType))
            existing.campaigns.add(campId)
            existing.conversions += numMetric(row.metrics, 'conversions')
            existing.allConversions += numMetric(row.metrics, 'allConversions')
            actionAgg.set(key, existing)
          }

          for (const row of isRes.rows) {
            const campId = String(row.campaign?.id ?? '')
            if (!w.ids.includes(campId)) throw new Error('Campaign outside dealer report scope')
            const campaignKey = `${source.account_id}/${campId}`
            const existing = isByCampaign.get(campaignKey)
            const impressions = numMetric(row.metrics, 'impressions')
            const clicks = numMetric(row.metrics, 'clicks')
            const spend = currency && row.metrics?.costMicros != null ? numMetric(row.metrics, 'costMicros') / 1e6 : null
            const sis = parseImpressionShare(row.metrics, 'searchImpressionShare')
            const blis = parseImpressionShare(row.metrics, 'searchBudgetLostImpressionShare')
            const rlis = parseImpressionShare(row.metrics, 'searchRankLostImpressionShare')
            if (!existing) {
              isByCampaign.set(campaignKey, {
                currency,
                campaignId: campId,
                campaignName: row.campaign?.name || `Campaign ${campId}`,
                channel: formatChannelTypeLabel(row.campaign?.advertisingChannelType),
                impressions,
                clicks,
                spend,
                searchImpressionShare: sis,
                searchBudgetLostImpressionShare: blis,
                searchRankLostImpressionShare: rlis
              })
            } else {
              // Across disjoint multi-month scope windows, impression share percentages cannot be averaged safely.
              existing.impressions += impressions
              existing.clicks += clicks
              existing.spend = existing.spend !== null && spend !== null ? existing.spend + spend : null
              existing.searchImpressionShare = null
              existing.searchBudgetLostImpressionShare = null
              existing.searchRankLostImpressionShare = null
            }
          }
        }

        // Best-effort account-level conversion_action metadata read so Primary vs Secondary
        // configuration and GA4 import sources are never misread from metrics alone (e.g. during
        // Google's 14-day multi-source / Data Manager additional-source bidding trial).
        if (sourceObservedActions) {
          try {
            const metaRes = await executeGoogleAdsQuery<GoogleConversionActionMetaRow>({
              auth: { ...auth, developerToken: config.googleDeveloperToken },
              customerId: source.account_id,
              maxRows: 500,
              retries: 1,
              query: `SELECT conversion_action.resource_name, conversion_action.name,
                conversion_action.type, conversion_action.origin,
                conversion_action.primary_for_goal, conversion_action.include_in_conversions_metric
                FROM conversion_action
                WHERE conversion_action.status != 'REMOVED'`
            })
            for (const row of metaRes?.rows || []) {
              const ca = row.conversionAction
              if (!ca) continue
              const meta: GoogleConversionActionMeta = {
                type: ca.type ?? null,
                origin: ca.origin ?? null,
                primaryForGoal: typeof ca.primaryForGoal === 'boolean' ? ca.primaryForGoal : null,
                includeInConversionsMetric: typeof ca.includeInConversionsMetric === 'boolean' ? ca.includeInConversionsMetric : null
              }
              if (ca.resourceName) actionMetaByResource.set(ca.resourceName, meta)
              if (ca.name) actionMetaByAccountName.set(`${source.account_id}::${ca.name}`, meta)
            }
          } catch {
            // Non-fatal: keep observed campaign actions even if metadata lookup is unavailable.
          }
        }
      }

      for (const agg of actionAgg.values()) {
        let meta: GoogleConversionActionMeta | undefined
        for (const rn of agg.resourceNames) {
          meta = actionMetaByResource.get(rn)
          if (meta) break
        }
        if (!meta) {
          meta = actionMetaByAccountName.get(`${agg.accountId}::${agg.actionName}`)
        }
        const conversions = Number(agg.conversions.toFixed(2))
        const allConversions = Number(agg.allConversions.toFixed(2))
        const primaryForGoal = meta?.primaryForGoal ?? null
        const includeInConversionsMetric = meta?.includeInConversionsMetric ?? null
        conversionActions.push({
          actionName: agg.actionName,
          category: agg.category,
          categoryLabel: labelConversionCategory(agg.category),
          externalSource: agg.externalSource,
          externalSourceLabel: labelExternalConversionSource(agg.externalSource, {
            actionType: meta?.type,
            actionOrigin: meta?.origin,
            actionName: agg.actionName
          }),
          channels: [...agg.channels].sort(),
          campaignCount: agg.campaigns.size,
          conversions,
          allConversions,
          nonPrimaryDelta: Number((agg.allConversions - agg.conversions).toFixed(2)),
          isLocalOrGoogleHosted: isLocalOrGoogleHostedAction(agg.category, agg.externalSource),
          primaryForGoal,
          includeInConversionsMetric,
          configuredRoleLabel: labelConfiguredConversionRole({
            primaryForGoal,
            includeInConversionsMetric,
            conversions,
            allConversions
          })
        })
      }
      conversionActions.sort((a, b) =>
        (b.allConversions - a.allConversions)
        || (b.conversions - a.conversions)
        || a.actionName.localeCompare(b.actionName, 'en-AU')
      )

      ownImpressionShare.push(...[...isByCampaign.values()].sort((a, b) =>
        ((b.spend ?? -1) - (a.spend ?? -1)) || a.campaignName.localeCompare(b.campaignName, 'en-AU')
      ))

      if (!queriedAny) {
        liveGoogleStatus = 'unavailable'
        liveGoogleIncomplete = true
        liveGoogleNotice = 'Mapped Google Ads accounts for this period are inactive or missing campaign IDs.'
      } else if (liveGoogleIncomplete) {
        liveGoogleStatus = 'partial'
        liveGoogleNotice = 'Some mapped Google Ads months or connections are inactive or missing campaign IDs; live conversion actions and own impression share are partial.'
      } else {
        liveGoogleStatus = 'live'
      }
    } catch {
      liveGoogleStatus = 'unavailable'
      liveGoogleIncomplete = true
      liveGoogleNotice = 'Live Google Ads conversion-action definitions and own Search Impression Share could not be loaded right now. Check the Google Ads connection or try a shorter date range.'
    }
  } else if (grant) {
    liveGoogleStatus = 'unavailable'
    liveGoogleNotice = 'Live conversion definitions are outside the stored paid campaign reporting scope.'
  } else {
    liveGoogleNotice = 'No mapped Google Ads campaigns were found for this dealer in the selected reporting period.'
  }

  // Channel summaries for Cover & 9-page Looker inventory links
  const pmax = spendCoverage.find(r => r.platform === 'google_ads' && r.campaignType === 'PERFORMANCE_MAX') || null
  const search = spendCoverage.find(r => r.platform === 'google_ads' && r.campaignType === 'SEARCH') || null
  const meta = spendCoverage.find(r => r.platform === 'meta') || null
  const tiktok = spendCoverage.find(r => r.platform === 'tiktok') || null
  const pmaxMonetary = resolveChannelMonetary(pmax)
  const searchMonetary = resolveChannelMonetary(search)
  const metaMonetary = resolveChannelMonetary(meta)
  const tiktokMonetary = resolveChannelMonetary(tiktok)
  const coverCurrency = summarizeCoverCurrency(spendCoverage)
  const mappedGa4Count = ga4Coverage?.mappedProperties ?? 0
  const gbpActiveLocations = ga4Coverage?.gbpActiveLocations ?? 0
  const gbpObservedDays = ga4Coverage?.gbpObservedDays ?? 0
  const gbpLatestSyncedAt = ga4Coverage?.gbpLatestSyncedAt ?? null

  const links = {
    report: buildDatePreservingRoute('/portal/analytics/report', startDate, endDate),
    overview: buildDatePreservingRoute('/portal/analytics', startDate, endDate, { metric: 'leads' }),
    googleAds: buildDatePreservingRoute('/portal/analytics/google', startDate, endDate),
    metaAds: buildDatePreservingRoute('/portal/analytics/meta', startDate, endDate),
    ga4: buildDatePreservingRoute('/portal/analytics/website', startDate, endDate),
    paidSearchGa4: buildDatePreservingRoute('/portal/analytics/website', startDate, endDate, { scope: 'paid_search' }),
    googleBusinessProfile: buildDatePreservingRoute('/portal/analytics/google-business-profile', startDate, endDate),
    tiktok: buildDatePreservingRoute('/portal/analytics/tiktok', startDate, endDate)
  }

  const verifiedMetaAccount = grant ? null : await readMetaOwnership(client.clientId)
  const metaAccountUnverified = grant ? !meta : verifiedMetaAccount?.verified === false

  const channelSummaries = [
    {
      key: 'google_pmax',
      label: 'Google Ads — Performance Max',
      route: links.googleAds,
      available: Boolean(pmax && pmax.observedDays > 0),
      observedDays: pmax?.observedDays ?? 0,
      expectedDays,
      spend: pmaxMonetary.spend,
      currency: pmaxMonetary.currency,
      currencies: pmaxMonetary.currencies,
      spendWithheldReason: pmaxMonetary.spendWithheldReason,
      impressions: pmax ? pmax.impressions : null,
      clicks: pmax ? pmax.clicks : null,
      conversions: pmax ? pmax.conversions : null,
      oldestSyncedAt: pmax?.oldestSyncedAt ?? null,
      latestSyncedAt: pmax?.latestSyncedAt ?? null,
      deliveryDates: pmax?.deliveryDates ?? [],
      statusNote: pmax ? `${pmax.observedDays}/${expectedDays} stored days` : 'No stored Performance Max rows in period'
    },
    {
      key: 'google_search',
      receiptOnlyDays: search?.receiptOnlyDays ?? 0,
      label: 'Google Ads — Search',
      route: links.googleAds,
      available: Boolean(search && search.observedDays > 0),
      observedDays: search?.observedDays ?? 0,
      expectedDays,
      spend: searchMonetary.spend,
      currency: searchMonetary.currency,
      currencies: searchMonetary.currencies,
      spendWithheldReason: searchMonetary.spendWithheldReason,
      impressions: search ? search.impressions : null,
      clicks: search ? search.clicks : null,
      conversions: search ? search.conversions : null,
      oldestSyncedAt: search?.oldestSyncedAt ?? null,
      latestSyncedAt: search?.latestSyncedAt ?? null,
      deliveryDates: search?.deliveryDates ?? [],
      statusNote: search ? `${search.observedDays}/${expectedDays} stored days` : 'No stored Search rows in period'
    },
    {
      key: 'meta',
      label: 'Meta Ads',
      route: links.metaAds,
      available: Boolean(meta && meta.observedDays > 0),
      observedDays: meta?.observedDays ?? 0,
      expectedDays,
      spend: metaMonetary.spend,
      currency: metaMonetary.currency,
      currencies: metaMonetary.currencies,
      spendWithheldReason: metaMonetary.spendWithheldReason,
      impressions: meta ? meta.impressions : null,
      clicks: meta ? meta.clicks : null,
      conversions: meta ? meta.conversions : null,
      oldestSyncedAt: meta?.oldestSyncedAt ?? null,
      latestSyncedAt: meta?.latestSyncedAt ?? null,
      deliveryDates: meta?.deliveryDates ?? [],
      statusNote: meta
        ? `${meta.observedDays}/${expectedDays} stored days`
        : metaAccountUnverified
          ? 'Meta unavailable (account unverified)'
          : 'No stored Meta rows in period'
    },
    {
      key: 'ga4',
      label: 'Google Analytics 4 & Paid Search GA4',
      route: links.ga4,
      available: mappedGa4Count > 0,
      observedDays: ga4Coverage?.observedDays ?? 0,
      expectedDays,
      spend: null,
      currency: null,
      currencies: [] as string[],
      spendWithheldReason: null,
      impressions: null,
      clicks: null,
      conversions: null,
      latestSyncedAt: ga4Coverage?.latestSyncedAt ?? null,
      statusNote: mappedGa4Count > 0
        ? `${mappedGa4Count} mapped ${mappedGa4Count === 1 ? 'property' : 'properties'} · ${ga4Coverage?.observedDays ?? 0}/${expectedDays} stored days`
        : 'No GA4 property mapped for this dealer'
    },
    {
      key: 'gbp',
      label: 'Google Business Profile',
      route: links.googleBusinessProfile,
      available: gbpObservedDays > 0,
      observedDays: gbpObservedDays,
      expectedDays,
      spend: null,
      currency: null,
      currencies: [] as string[],
      spendWithheldReason: null,
      impressions: null,
      clicks: null,
      conversions: null,
      latestSyncedAt: gbpLatestSyncedAt,
      statusNote: gbpObservedDays > 0
        ? `${gbpActiveLocations > 0 ? `${gbpActiveLocations} active ${gbpActiveLocations === 1 ? 'location' : 'locations'} · ` : ''}${gbpObservedDays}/${expectedDays} stored days`
        : gbpActiveLocations > 0
          ? `${gbpActiveLocations} active ${gbpActiveLocations === 1 ? 'location' : 'locations'} · 0/${expectedDays} stored days — open GBP report to verify sync status`
          : 'Dedicated GBP report route — open to verify location mapping and coverage'
    },
    {
      key: 'tiktok',
      label: 'TikTok Ads',
      route: links.tiktok,
      available: Boolean(tiktok && tiktok.observedDays > 0),
      observedDays: tiktok?.observedDays ?? 0,
      expectedDays,
      spend: tiktokMonetary.spend,
      currency: tiktokMonetary.currency,
      currencies: tiktokMonetary.currencies,
      spendWithheldReason: tiktokMonetary.spendWithheldReason,
      impressions: tiktok ? tiktok.impressions : null,
      clicks: tiktok ? tiktok.clicks : null,
      conversions: tiktok ? tiktok.conversions : null,
      oldestSyncedAt: tiktok?.oldestSyncedAt ?? null,
      latestSyncedAt: tiktok?.latestSyncedAt ?? null,
      deliveryDates: tiktok?.deliveryDates ?? [],
      statusNote: tiktok
        ? `${tiktok.observedDays}/${expectedDays} stored days`
        : (ga4Coverage?.tiktokConnectedAccounts ?? 0) > 0
            ? 'No stored TikTok rows in period — open TikTok report to verify coverage'
            : 'No TikTok Ads account connected for this dealer'
    }
  ].filter(channel => !grant || ['google_pmax', 'google_search', 'meta'].includes(channel.key))

  const templatePages: LookerTemplatePageStatus[] = [
    {
      pageNumber: 1,
      lookerPage: 'Cover',
      sectionType: 'on_page',
      status: websites.length > 0 ? 'ready' : 'partial',
      statusLabel: websites.length > 0 ? 'Verified' : 'Website missing',
      summary: websites.length > 0
        ? `Dealer identity, verified website (${websites[0]!.url}) and reporting period.`
        : 'Dealer identity and reporting period verified; no website hostname is recorded in XeroFlow for this dealer.',
      routePath: null,
      anchor: '#cover'
    },
    {
      pageNumber: 2,
      lookerPage: 'Performance Max',
      sectionType: 'linked_route',
      status: pmax && pmax.observedDays > 0 ? 'ready' : 'partial',
      statusLabel: pmax && pmax.observedDays > 0 ? `${pmax.observedDays}/${expectedDays} days` : 'No stored rows',
      summary: 'Period totals, previous-month comparison, daily trends, campaign table and conversion actions.',
      routePath: links.googleAds,
      anchor: null
    },
    {
      pageNumber: 3,
      lookerPage: 'Search',
      sectionType: 'linked_route',
      status: search && search.observedDays > 0 ? 'ready' : 'partial',
      statusLabel: search && search.observedDays > 0 ? `${search.observedDays}/${expectedDays} days` : 'No stored rows',
      summary: 'Search campaign performance, impressions, clicks, CPC, CTR, conversions and CPA.',
      routePath: links.googleAds,
      anchor: null
    },
    {
      pageNumber: 4,
      lookerPage: 'Search – Ad Sets',
      sectionType: 'linked_route',
      status: search && search.observedDays > 0 ? 'ready' : 'partial',
      statusLabel: search && search.observedDays > 0 ? 'Live Google Ads detail' : 'No Search campaigns',
      summary: 'Ad groups (including calls), keywords, search terms, devices and networks in Google Ads detail.',
      routePath: links.googleAds,
      anchor: null
    },
    {
      pageNumber: 5,
      lookerPage: 'Auction Insights',
      sectionType: 'on_page',
      status: 'unsupported_api',
      statusLabel: 'Competitor shares unsupported by API',
      summary: 'See the share of eligible Search impressions your campaigns received. Competitor shares are unavailable.',
      routePath: null,
      anchor: '#auction-insights'
    },
    {
      pageNumber: 6,
      lookerPage: 'Google Analytics 4',
      sectionType: 'linked_route',
      status: mappedGa4Count > 0 ? 'ready' : 'blocked_prerequisite',
      statusLabel: mappedGa4Count > 0 ? `${mappedGa4Count} mapped` : 'Not mapped',
      summary: 'Dealer-wide GA4 period-unique users, sessions, channels, dimensions and key-event definitions.',
      routePath: links.ga4,
      anchor: null
    },
    {
      pageNumber: 7,
      lookerPage: 'Paid Search Google Analytics 4',
      sectionType: 'linked_route',
      status: mappedGa4Count > 0 ? 'ready' : 'blocked_prerequisite',
      statusLabel: mappedGa4Count > 0
        ? `${ga4Coverage?.paidSearchObservedDays ?? 0}/${expectedDays} days`
        : 'Not mapped',
      summary: 'Paid Search filtered GA4 metrics and paginated ranked page paths & views.',
      routePath: links.paidSearchGa4,
      anchor: null
    },
    {
      pageNumber: 8,
      lookerPage: 'Benchmarks & Glossary',
      sectionType: 'on_page',
      status: 'blocked_prerequisite',
      statusLabel: 'Glossary available · Benchmarks pending',
      summary: 'Metric definitions are available. Australian automotive benchmarks require a verified source.',
      routePath: null,
      anchor: '#benchmarks-glossary'
    },
    {
      pageNumber: 9,
      lookerPage: 'About Google Ads All Conversions',
      sectionType: 'on_page',
      status: liveGoogleStatus === 'live' ? 'partial' : 'blocked_prerequisite',
      statusLabel: liveGoogleStatus === 'live'
        ? `${conversionActions.length} observed actions`
        : 'Google Ads actions unavailable',
      summary: 'See which Google Ads actions contribute to Conversions, All conversions and local conversions.',
      routePath: null,
      anchor: '#conversion-actions'
    }
  ]

  const benchmarks = buildBenchmarkPublicationState()
  const auctionInsightsPolicy = buildAuctionInsightsPolicy()

  if (format === 'csv') {
    if (section === 'conversionActions') {
      if (liveGoogleIncomplete || liveGoogleStatus === 'unavailable') {
        throw createError({
          statusCode: 409,
          statusMessage: 'Complete conversion-action CSV unavailable for disconnected, partial, or unreachable Google Ads scope'
        })
      }
      setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
      setResponseHeader(
        event,
        'Content-Disposition',
        `attachment; filename="client-report-conversion-actions-${startDate}-${endDate}.csv"`
      )
      return serializeSafeCsv(
        [
          'Dealer', 'Start date', 'End date', 'Conversion action', 'Category',
          'External source', 'Configured goal role', 'Local / Google hosted', 'Channels', 'Campaigns',
          'Primary conversions', 'All conversions', 'Non-primary / local delta'
        ],
        conversionActions.map(a => [
          identity?.name || client.clientName,
          startDate,
          endDate,
          a.actionName,
          a.categoryLabel,
          a.externalSourceLabel,
          a.configuredRoleLabel || 'Not verified',
          a.isLocalOrGoogleHosted ? 'Yes' : 'No',
          a.channels.join('; '),
          a.campaignCount,
          a.conversions,
          a.allConversions,
          a.nonPrimaryDelta
        ])
      )
    }

    if (section === 'glossary') {
      setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
      setResponseHeader(
        event,
        'Content-Disposition',
        `attachment; filename="client-report-glossary-${startDate}-${endDate}.csv"`
      )
      return serializeSafeCsv(
        ['Category', 'Metric / Term', 'Definition', 'Formula / System of record', 'Reporting notes'],
        CLIENT_REPORT_GLOSSARY.map(item => [
          item.category,
          item.term,
          item.definition,
          item.formulaOrSource,
          item.notes
        ])
      )
    }

    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(
      event,
      'Content-Disposition',
      `attachment; filename="client-report-summary-${startDate}-${endDate}.csv"`
    )
    return serializeSafeCsv(
      [
        'Dealer', 'Verified website', 'Reporting timezone', 'Start date', 'End date',
        'Comparison start', 'Comparison end', 'Channel / source', 'Observed days', 'Expected days',
        'Currency', 'Spend', 'Impressions', 'Clicks', 'Provider conversions', 'Latest sync', 'Coverage note'
      ],
      channelSummaries.map(ch => [
        identity?.name || client.clientName,
        websites[0]?.url ?? null,
        timezone,
        startDate,
        endDate,
        period.prevStart,
        period.prevEnd,
        ch.label,
        ch.observedDays,
        ch.expectedDays,
        ch.currency,
        ch.spend,
        ch.impressions,
        ch.clicks,
        ch.conversions,
        ch.latestSyncedAt ? new Date(ch.latestSyncedAt).toISOString() : null,
        [ch.statusNote, ch.spendWithheldReason].filter(Boolean).join(' · ')
      ])
    )
  }

  return {
    cover: {
      clientId: client.clientId,
      clientName: identity?.name || client.clientName,
      clientLogo: identity?.logo_url ?? client.clientLogo ?? null,
      industry: identity?.industry ?? null,
      reportingTimezone: timezone,
      currency: coverCurrency.currency,
      currencies: coverCurrency.currencies,
      currencyStatus: coverCurrency.currencyStatus,
      currencyNote: coverCurrency.currencyNote,
      today,
      provisional,
      websites,
      period,
      expectedDays,
      // Unavailable (null), not zero, until a trusted lead source has delivered.
      crmLeadsSelected: leadSource.connected && leadSource.lastReceiptAt && crmLeadsRow?.firstReceiptOn
        && crmLeadsRow.firstReceiptOn <= endDate
        ? crmLeadsRow.leads
        : null,
      crmLeadSource: { ...leadSource, firstReceiptOn: crmLeadsRow?.firstReceiptOn ?? null },
      ga4MappedProperties: mappedGa4Count,
      ga4PropertyNames: ga4Coverage?.propertyNames || [],
      ...(grant ? { paidCampaignReportOnly: true, reportingSourceOwner: grant.ownerName } : {}),
      metaAccountUnverified
    },
    links,
    channelSummaries,
    templatePages,
    auctionInsights: {
      ...auctionInsightsPolicy,
      ownImpressionShareStatus: liveGoogleStatus,
      ownImpressionShareNotice: liveGoogleNotice,
      ownImpressionShare
    },
    benchmarks,
    glossary: CLIENT_REPORT_GLOSSARY,
    conversionDefinitions: {
      liveStatus: liveGoogleStatus,
      incomplete: liveGoogleIncomplete,
      notice: liveGoogleNotice,
      actions: conversionActions,
      serverRouting: serverRoutingRows,
      requiredFromGarrix: CONVERSION_DEFINITIONS_REQUIRED_FROM_GARRIX
    }
  }
})
