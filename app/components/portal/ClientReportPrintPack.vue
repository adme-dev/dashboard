<script setup lang="ts">
import ClientReportFirstPage from './ClientReportFirstPage.vue'
import ClientReportAudiencePack from './ClientReportAudiencePack.vue'
import { buildClientReportFirstPage } from '~/utils/clientReportFirstPage'
import {
  buildClientReportAudiencePack,
  type AudienceDemandPayload,
  type CampaignCtrCandidate,
  type MetaDetailTable,
  type ResolvedChannelMoney
} from '~/utils/clientReportAudiencePack'
import ClientReportFirstPartyActivity from './ClientReportFirstPartyActivity.vue'
import type { MetaEngagement, MetaEngagementFigures } from '~/utils/clientReportMetaEngagement'
import { buildFirstPartyViewModel, hasClientFacingFirstPartyData, type FirstPartyActivityReport } from '~/utils/clientReportFirstParty'
import {
  CLIENT_REPORT_PRINT_LIMITS,
  boundPrintRows,
  clipReceiptRanges,
  computeGoogleDayCoverage,
  formatRelativeChange,
  type CompleteCsvLinks,
  type GoogleChannelDayCoverage
} from '~/utils/clientReportPrint'

export interface GoogleCampaignRow {
  period: string
  start: string
  end: string
  level: string
  campaign: string | null
  day: string | null
  currency?: string | null
  syncedAt: string | null
  observedDays: number
  spend: number | null
  clicks: number | null
  impressions: number | null
  cpc: number | null
  ctr: number | null
  conversions: number | null
  cpa: number | null
}

export interface GoogleDetailResponse {
  columns: string[]
  rows: Array<Array<number | string | null>>
  incomplete?: boolean
  notes?: string[]
  currency?: string | null
}

export interface MetaStoredRow {
  period: string
  start: string
  end: string
  level: string
  accountId: string | null
  accountName: string | null
  accountCurrency?: string | null
  campaign: string | null
  day: string | null
  syncedAt: string | null
  observedDays: number
  spend: number | null
  impressions: number | null
  allClicks: number | null
  metaConversions: number | null
  allCpc: number | null
  allCtr: number | null
  cpm: number | null
  costPerMetaConversion: number | null
}

export interface MetaReportPayload {
  rows: MetaStoredRow[]
  context: {
    metaCrmLeadsSelected: number
    metaCrmLeadsPrevious: number
    allCrmLeadsSelected: number
    today: string
    timezone: string
    earliestMetaConversionDate: string | null
    activeMetaAccounts: number
    inactiveMetaAccounts: number
    receipts: Array<{ start: string, end: string }>
  }
  currency?: string | null
  currencies?: string[]
  unavailableFields?: Array<{ field: string, reason: string }>
}

export interface Ga4SummaryPayload {
  mapped: boolean
  scope: 'all' | 'paid_search'
  selectedPropertyId: string | null
  isMultiPropertyRollup: boolean
  properties: Array<{ propertyId: string, displayName: string, timeZone?: string | null, currencyCode?: string | null }>
  liveMetricsStatus: string
  liveMetricsNotice: string | null
  prerequisites: string[]
  historyBounds: { minDate: string | null, maxDate: string | null, latestSyncedAt: string | null }
  totals: Array<{
    period: string
    start: string
    end: string
    observedDays: number
    expectedDays: number
    missingDateRanges: string[]
    periodUniqueUsers: number | null
    newUsers: number | null
    sessions: number | null
    engagedSessions: number | null
    engagementRate: number | null
    avgSessionDuration: number | null
    screenPageViews: number | null
    keyEvents: number | null
  }>
  channels: Array<{
    channel: string
    periodUniqueUsers: number | null
    newUsers: number | null
    sessions: number | null
    engagedSessions: number | null
    engagementRate: number | null
    screenPageViews: number | null
    keyEvents: number | null
  }>
}

export interface Ga4DimensionPayload {
  mapped: boolean
  source: string
  requiresSingleProperty: boolean
  totalRows: number
  matchedRows: number
  notice: string | null
  rows: Array<{
    rank: number
    dimensionValue: string
    screenPageViews: number | null
    periodUniqueUsers: number | null
    sessions: number | null
    engagedSessions: number | null
    engagementRate: number | null
    keyEvents: number | null
  }>
}

export interface Ga4EventsPayload {
  mapped: boolean
  definitionsStatus: string
  observedSource: string
  requiresSingleProperty: boolean
  notice: string | null
  categories: Array<{
    key: string
    label: string
    matchedEventNames: string[]
    observedEventCount: number
    observedKeyEvents: number | null
    status: string
  }>
  events: Array<{
    eventName: string
    isConfiguredKeyEvent: boolean | null
    countingMethod: string | null
    coverageStatus: string
    eventCount: number
    keyEvents: number | null
    periodUniqueUsers: number | null
  }>
}

export interface GbpReportPayload {
  rows: Array<{
    period: string
    start: string
    end: string
    level: string
    locationName?: string | null
    observedDays: number
    searchDesktopImpressions: number | null
    searchMobileImpressions: number | null
    mapsDesktopImpressions: number | null
    mapsMobileImpressions: number | null
    totalImpressions: number | null
    websiteClicks: number | null
    callClicks: number | null
    directionRequests: number | null
    messages: number | null
  }>
  locations: Array<{ locationId: string, locationName: string }>
  context: {
    timezone: string
    messagesAvailability?: { status: string, note: string }
  }
  unavailableMetrics?: Array<{ metric: string, reason: string }>
}

export interface TikTokReportPayload {
  rows: Array<{
    period: string
    start: string
    end: string
    level: string
    campaign: string | null
    observedDays: number
    spend: number | null
    impressions: number | null
    clicks: number | null
    cpc: number | null
    ctr: number | null
    cpm: number | null
    conversions: number | null
    cpa: number | null
  }>
  context: {
    activeTikTokAccounts: number
    inactiveTikTokAccounts: number
  }
  currency?: string | null
  currencies?: string[]
  unavailableFields?: Array<{ field: string, reason: string }>
}

export interface DealerContextPayload {
  leads: number
  calls: number | null
  journeys: number | null
  today: string
  timezone: string
  receipts: Array<{ start: string, end: string }>
}

/** Live Google Ads metrics.phone_calls for the dealer's campaigns (google-call-metrics). */
export interface GoogleCallMetricsPayload {
  calls: number | null
  campaigns: number
  complete: boolean
}

export interface ClientReportPrintPackData {
  generatedAt: string
  startDate: string
  endDate: string
  csvLinks: CompleteCsvLinks
  core: {
    cover: {
      clientId: string
      clientName: string
      clientLogo: string | null
      reportingTimezone: string
      today: string
      provisional: boolean
      currency?: string | null
      currencies?: string[]
      currencyStatus?: 'single' | 'mixed' | 'unknown' | 'none'
      currencyNote?: string | null
      websites: Array<{ url: string, sourceLabel: string }>
      period: {
        startDate: string
        endDate: string
        prevStart: string | null
        prevEnd: string | null
        isFullCalendarMonth: boolean
      }
      expectedDays: number
      crmLeadsSelected: number
      ga4MappedProperties: number
      ga4PropertyNames: string[]
      metaAccountUnverified?: boolean
    }
    channelSummaries?: Array<{
      available?: boolean
      observedDays?: number
      spend?: number | null
      conversions?: number | null
      key: string
      currency?: string | null
      currencies?: string[]
      spendWithheldReason?: string | null
      impressions?: number | null
      clicks?: number | null
      deliveryDates?: string[] | null
    }>
    auctionInsights: {
      competitorMetricsAvailable: false
      apiLimitation: string
      currentImportStatus: string
      ownImpressionShareStatus: string
      ownImpressionShareNotice: string | null
      ownImpressionShare: Array<{
        campaignId: string
        campaignName: string
        channel: string
        impressions: number
        clicks: number
        spend: number
        currency?: string | null
        searchImpressionShare: number | string | null
        searchBudgetLostImpressionShare: number | string | null
        searchRankLostImpressionShare: number | string | null
      }>
    }
    benchmarks: {
      published: boolean
      statusMessage: string
    }
    glossary: Array<{
      term: string
      category: string
      definition: string
      formulaOrSource?: string
      notes?: string
    }>
    conversionDefinitions: {
      liveStatus: string
      incomplete: boolean
      notice: string | null
      actions: Array<{
        actionName: string
        categoryLabel: string
        externalSourceLabel: string
        channels: string[]
        campaignCount: number
        conversions: number
        allConversions: number
        nonPrimaryDelta: number
        isLocalOrGoogleHosted: boolean
        primaryForGoal?: boolean | null
        includeInConversionsMetric?: boolean | null
        configuredRoleLabel?: string
      }>
      serverRouting: Array<{
        platform: string
        enabled: boolean
        healthStatus: string | null
        canonicalEventName: string | null
        providerEventName: string | null
        mappingActive: boolean | null
      }>
    }
  }
  dealerContext: DealerContextPayload | null
  googleCalls?: GoogleCallMetricsPayload | null
  googlePmax: { rows: GoogleCampaignRow[], currency?: string | null } | null
  googleSearch: { rows: GoogleCampaignRow[], currency?: string | null } | null
  googleSearchAdGroups: GoogleDetailResponse | null
  googleSearchKeywords: GoogleDetailResponse | null
  metaLeadSplit?: { onsite: number, website: number } | null
  /** Live Meta reach / link clicks / landing-page views; figures are null when not fully reported. */
  metaEngagement?: MetaEngagement | null
  /** Live Meta account totals (reach, link clicks, landing-page views). Omitted when the read did not resolve. */
  metaAccount?: MetaDetailTable | null
  /** Full Meta actions table. Showroom pixel rows are classified from this; generic leads stay in the Meta chapter. */
  metaActionsTable?: MetaDetailTable | null
  previousMetaAccount?: MetaDetailTable | null
  previousMetaActions?: MetaDetailTable | null
  meta: MetaReportPayload | null
  ga4All: Ga4SummaryPayload | null
  ga4PaidSearch: Ga4SummaryPayload | null
  ga4PaidSearchPages: Ga4DimensionPayload | null
  ga4Events: Ga4EventsPayload | null
  gbp: GbpReportPayload | null
  tiktok: TikTokReportPayload | null
  /** Optional so older callers and fixtures keep rendering without the section. */
  firstPartyActivity?: FirstPartyActivityReport | null
  previousFirstPartyActivity?: FirstPartyActivityReport | null
  /** Model demand, session attribution, devices and the six-month trend. */
  audience?: AudienceDemandPayload | null
  sectionErrors: Record<string, string>
}

const props = defineProps<{
  pack: ClientReportPrintPackData
  /** Graphical chapter. The standard report leaves this off. */
  visual?: boolean
}>()

const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
const decFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const plainMoneyFmt = new Intl.NumberFormat('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

function validIsoCurrency(code: string | null | undefined): string | null {
  if (!code) return null
  const normalized = code.trim().toUpperCase()
  return /^[A-Z]{3}$/.test(normalized) ? normalized : null
}

/**
 * Format a monetary value ONLY with a verified ISO currency code and when not withheld.
 * Returns the unavailable glyph ("—") for unknown/mixed currencies or withheld spend —
 * never defaults to AUD and never prints an unlabelled numeric sum without a unit.
 */
function fmtMoney(
  v: number | null | undefined,
  currencyCode?: string | null,
  withheldReason?: string | null
): string {
  if (withheldReason) return '—'
  if (v == null || !Number.isFinite(v)) return '—'
  const iso = validIsoCurrency(currencyCode)
  if (!iso) return '—'
  try {
    return new Intl.NumberFormat('en-AU', {
      style: 'currency',
      currency: iso,
      currencyDisplay: iso === 'AUD' ? 'symbol' : 'code',
      maximumFractionDigits: 2
    }).format(v)
  } catch {
    return `${iso} ${plainMoneyFmt.format(v)}`
  }
}

/**
 * Omit relative monetary change whenever either period lacks a verified ISO currency,
 * when currencies differ across periods, or when spend is withheld.
 */
function formatMonetaryRelativeChange(
  current: number | null | undefined,
  currentCurrency: string | null | undefined,
  previous: number | null | undefined,
  previousCurrency: string | null | undefined,
  withheldReason?: string | null
): string {
  if (withheldReason) return '—'
  const currIso = validIsoCurrency(currentCurrency)
  const prevIso = validIsoCurrency(previousCurrency)
  if (!currIso || !prevIso || currIso !== prevIso) return '—'
  return formatRelativeChange(current, previous)
}

function fmtInt(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? '—' : intFmt.format(Math.round(v))
}

function fmtDec(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? '—' : decFmt.format(v)
}

function fmtPct(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(1)}%`
}

function fmtShare(v: number | string | null | undefined): string {
  if (v == null) return '—'
  if (typeof v === 'string') return v
  return `${v.toFixed(1)}%`
}

function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const total = Math.round(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`
}

function fmtDateTime(iso: string | null | undefined, tz: string): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('en-AU', { timeZone: tz, timeZoneName: 'short' })
  } catch {
    return iso
  }
}

function fmtDetailCell(
  value: string | number | null | undefined,
  header?: string,
  currencyCode?: string | null,
  withheldReason?: string | null
): string {
  if (['Spend', 'Avg. CPC', 'Cost / conversion'].includes(header || '')) {
    if (typeof value === 'number') return fmtMoney(value, currencyCode, withheldReason)
    return '—'
  }
  if (value == null || value === '') return '—'
  if (typeof value !== 'number') return String(value)
  if ((header || '').includes('(%)')) return `${value.toFixed(1)}%`
  return fmtDec(value)
}

function findChannelSummary(key: string) {
  return props.pack.core.channelSummaries?.find(c => c.key === key) || null
}

const coverCurrency = computed(() => validIsoCurrency(props.pack.core.cover.currency))
const pmaxSummary = computed(() => findChannelSummary('google_pmax'))
const searchSummary = computed(() => findChannelSummary('google_search'))
const metaSummary = computed(() => findChannelSummary('meta'))
const tiktokSummary = computed(() => findChannelSummary('tiktok'))

const pmaxSpendWithheldReason = computed(() => pmaxSummary.value?.spendWithheldReason ?? null)
const searchSpendWithheldReason = computed(() => searchSummary.value?.spendWithheldReason ?? null)

// Selected-period channel currency fallback (never falls back to cover.currency).
const pmaxChannelCurrency = computed(() => {
  if (pmaxSpendWithheldReason.value) return null
  return validIsoCurrency(props.pack.googlePmax?.currency)
    ?? validIsoCurrency(pmaxSummary.value?.currency)
})
const searchChannelCurrency = computed(() => {
  if (searchSpendWithheldReason.value) return null
  return validIsoCurrency(props.pack.googleSearch?.currency)
    ?? validIsoCurrency(searchSummary.value?.currency)
})

function resolveGoogleSelectedRowCurrency(
  row: { currency?: string | null } | null | undefined,
  channelFallback: string | null,
  withheldReason?: string | null
): string | null {
  if (withheldReason) return null
  if (!row) return null
  if (row.currency !== undefined) return validIsoCurrency(row.currency)
  return channelFallback
}

/**
 * Historical / previous-period rows must carry their own verified row currency —
 * never infer from selected period or cover.currency.
 */
function resolveGooglePreviousRowCurrency(row: { currency?: string | null } | null | undefined): string | null {
  return validIsoCurrency(row?.currency)
}

const tiktokCurrency = computed(() =>
  validIsoCurrency(props.pack.tiktok?.currency)
  ?? validIsoCurrency(tiktokSummary.value?.currency)
)

const coverCurrencyLabel = computed(() => {
  if (coverCurrency.value) return coverCurrency.value
  if (props.pack.core.cover.currencyStatus === 'mixed' && props.pack.core.cover.currencies?.length) {
    return `Mixed currencies (${props.pack.core.cover.currencies.join(', ')})`
  }
  return null
})

function resolveOwnImpressionShareCurrency(row: { channel: string, currency?: string | null }): string | null {
  if (row.currency !== undefined) return validIsoCurrency(row.currency)
  return row.channel === 'Performance Max' ? pmaxChannelCurrency.value : searchChannelCurrency.value
}

function formatGoogleCoverageMeta(cov: GoogleChannelDayCoverage | null, fallbackDays: number, expectedDays: number): string {
  if (!cov) return `${fallbackDays}/${expectedDays} stored delivery days`
  if (!cov.hasDailyBreakdown) return `${cov.observedDaysCount}/${cov.expectedDays} stored delivery days`
  if (cov.receiptedZeroDaysCount > 0) {
    return `${cov.observedDaysCount} stored delivery + ${cov.receiptedZeroDaysCount} linked-account confirmed zero = ${cov.accountedDaysCount}/${cov.expectedDays} accounted (${cov.unexplainedMissingDaysCount} without report coverage)`
  }
  if (cov.unexplainedMissingDaysCount > 0) {
    return `${cov.observedDaysCount}/${cov.expectedDays} stored delivery days (${cov.unexplainedMissingDaysCount} without report coverage)`
  }
  return `${cov.observedDaysCount}/${cov.expectedDays} stored delivery days`
}

function formatGa4CategoryStatus(status: string): string {
  switch (status) {
    case 'configured_and_observed': return 'Active key event'
    case 'observed_unconfigured': return 'Observed (not marked as key event)'
    case 'configured_not_observed': return 'Configured (no activity in period)'
    default: return 'None observed'
  }
}

const selectedGoogleReceipts = computed(() =>
  clipReceiptRanges(props.pack.startDate, props.pack.endDate, props.pack.dealerContext?.receipts)
)
const selectedGoogleReceiptLabels = computed(() =>
  selectedGoogleReceipts.value.map(r => r.start === r.end ? r.start : `${r.start} – ${r.end}`)
)

// --- Google Ads Performance Max ---
const pmaxTotals = computed(() => (props.pack.googlePmax?.rows || []).filter(r => r.level === 'Total'))
const pmaxSelected = computed(() => pmaxTotals.value.find(r => r.period === 'Selected') || null)
const pmaxPrevious = computed(() => pmaxTotals.value.find(r => r.period === 'Previous period') || null)
const pmaxSelectedCurrency = computed(() =>
  resolveGoogleSelectedRowCurrency(pmaxSelected.value, pmaxChannelCurrency.value, pmaxSpendWithheldReason.value)
)
const pmaxPreviousCurrency = computed(() => resolveGooglePreviousRowCurrency(pmaxPrevious.value))
const pmaxMoneyAvailable = computed(() => Boolean(pmaxSelectedCurrency.value && !pmaxSpendWithheldReason.value))
const pmaxHasData = computed(() => Boolean(pmaxSelected.value && pmaxSelected.value.observedDays > 0))
const pmaxCampaigns = computed(() => {
  const rows = (props.pack.googlePmax?.rows || [])
    .filter(r => r.level === 'Campaign' && r.period === 'Selected')
    .sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0))
  return boundPrintRows(rows, CLIENT_REPORT_PRINT_LIMITS.campaigns, 'Performance Max campaigns', 'Performance Max Campaign CSV')
})
const pmaxCoverage = computed(() => {
  if (!pmaxSelected.value) return null
  const days = (props.pack.googlePmax?.rows || [])
    .filter(r => r.level === 'Day' && r.period === 'Selected' && r.day)
    .map(r => r.day!)
  return computeGoogleDayCoverage(
    pmaxSelected.value.start,
    pmaxSelected.value.end,
    days,
    pmaxSelected.value.observedDays,
    props.pack.dealerContext?.receipts
  )
})

// --- Google Ads Search ---
const searchTotals = computed(() => (props.pack.googleSearch?.rows || []).filter(r => r.level === 'Total'))
const searchSelected = computed(() => searchTotals.value.find(r => r.period === 'Selected') || null)
const searchPrevious = computed(() => searchTotals.value.find(r => r.period === 'Previous period') || null)
const searchSelectedCurrency = computed(() =>
  resolveGoogleSelectedRowCurrency(searchSelected.value, searchChannelCurrency.value, searchSpendWithheldReason.value)
)
const searchPreviousCurrency = computed(() => resolveGooglePreviousRowCurrency(searchPrevious.value))
const searchMoneyAvailable = computed(() => Boolean(searchSelectedCurrency.value && !searchSpendWithheldReason.value))
const searchHasData = computed(() => Boolean(searchSelected.value && searchSelected.value.observedDays > 0))
const searchCampaigns = computed(() => {
  const rows = (props.pack.googleSearch?.rows || [])
    .filter(r => r.level === 'Campaign' && r.period === 'Selected')
    .sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0))
  return boundPrintRows(rows, CLIENT_REPORT_PRINT_LIMITS.campaigns, 'Search campaigns', 'Search Campaign CSV')
})
const searchCoverage = computed(() => {
  if (!searchSelected.value) return null
  const days = (props.pack.googleSearch?.rows || [])
    .filter(r => r.level === 'Day' && r.period === 'Selected' && r.day)
    .map(r => r.day!)
  return computeGoogleDayCoverage(
    searchSelected.value.start,
    searchSelected.value.end,
    days,
    searchSelected.value.observedDays,
    props.pack.dealerContext?.receipts
  )
})
const searchAdGroups = computed(() =>
  boundPrintRows(
    props.pack.googleSearchAdGroups?.rows || [],
    CLIENT_REPORT_PRINT_LIMITS.adGroups,
    'Search ad groups',
    'Search Ad Groups CSV'
  )
)
const searchKeywords = computed(() =>
  boundPrintRows(
    props.pack.googleSearchKeywords?.rows || [],
    CLIENT_REPORT_PRINT_LIMITS.keywords,
    'Search keywords',
    'Search Keywords CSV'
  )
)

// Keep a repeated campaign name out of every row of a wide print table.
function sharedCampaign(detail: GoogleDetailResponse | null, rows: GoogleDetailResponse['rows']): string | null {
  if (detail?.columns[2] !== 'Campaign') return null
  const first = rows[0]?.[2]
  return typeof first === 'string' && first && rows.every(row => row[2] === first) ? first : null
}
const adGroupCampaign = computed(() => sharedCampaign(props.pack.googleSearchAdGroups, searchAdGroups.value.rows))
const keywordCampaign = computed(() => sharedCampaign(props.pack.googleSearchKeywords, searchKeywords.value.rows))

// --- Meta Ads ---
const metaTotals = computed(() => (props.pack.meta?.rows || []).filter(r => r.level === 'Total'))
const metaSelected = computed(() => metaTotals.value.find(r => r.period === 'Selected') || null)
const metaPrevious = computed(() => metaTotals.value.find(r => r.period === 'Previous period') || null)
const metaSelectedCurrency = computed(() => {
  if (metaSelected.value?.accountCurrency !== undefined) return validIsoCurrency(metaSelected.value.accountCurrency)
  return validIsoCurrency(props.pack.meta?.currency) ?? validIsoCurrency(metaSummary.value?.currency)
})
const metaPreviousCurrency = computed(() => {
  if (metaPrevious.value?.accountCurrency !== undefined) return validIsoCurrency(metaPrevious.value.accountCurrency)
  return null
})
function resolveMetaRowCurrency(row: { accountCurrency?: string | null }): string | null {
  if (row.accountCurrency !== undefined) return validIsoCurrency(row.accountCurrency)
  return metaSelectedCurrency.value
}
const metaHasData = computed(() => Boolean(metaSelected.value && metaSelected.value.observedDays > 0))
const metaAccountUnverified = computed(() => props.pack.core.cover.metaAccountUnverified === true && !metaHasData.value)
const metaCampaigns = computed(() => {
  const rows = (props.pack.meta?.rows || [])
    .filter(r => r.level === 'Campaign' && r.period === 'Selected')
    .sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0))
  return boundPrintRows(rows, CLIENT_REPORT_PRINT_LIMITS.campaigns, 'Meta campaigns', 'Meta Campaign CSV')
})

// Reach, link clicks and landing-page views: only metrics Meta actually reported are shown.
const META_ENGAGEMENT_METRICS: Array<{ key: keyof Omit<MetaEngagementFigures, 'currency'>, label: string, money?: boolean }> = [
  { key: 'reach', label: 'Reach' },
  { key: 'linkClicks', label: 'Link clicks' },
  { key: 'landingPageViews', label: 'Landing-page views' },
  { key: 'costPerLandingPageView', label: 'Cost / landing-page view', money: true }
]
function fmtMetaEngagement(f: MetaEngagementFigures | null | undefined, m: typeof META_ENGAGEMENT_METRICS[number]): string {
  if (!f) return '—'
  return m.money ? fmtMoney(f[m.key], f.currency) : fmtInt(f[m.key])
}
const metaEngagementTotals = computed(() => {
  const e = props.pack.metaEngagement
  if (!e?.selected) return null
  const metrics = META_ENGAGEMENT_METRICS.filter(m => e.selected![m.key] != null)
  return metrics.length ? { selected: e.selected, previous: e.previous, metrics } : null
})
const metaEngagementAccounts = computed(() => {
  const accounts = props.pack.metaEngagement?.accounts || []
  return accounts.filter(account => account.figures.reach != null)
})
const metaEngagementCampaigns = computed(() => {
  const byName = props.pack.metaEngagement?.campaigns || {}
  const rows = metaCampaigns.value.rows
    .map(c => ({ campaign: c.campaign || 'Unnamed campaign', figures: c.campaign ? byName[c.campaign] : undefined }))
    .filter((r): r is { campaign: string, figures: MetaEngagementFigures } => Boolean(r.figures))
  const metrics = META_ENGAGEMENT_METRICS.filter(m => rows.some(r => r.figures[m.key] != null))
  return rows.length && metrics.length ? { rows, metrics } : null
})

// --- GA4 & Paid Search GA4 ---
const ga4Mapped = computed(() => Boolean(props.pack.ga4All?.mapped))
const ga4Selected = computed(() => props.pack.ga4All?.totals.find(t => t.period === 'Selected') || null)
const ga4Previous = computed(() => props.pack.ga4All?.totals.find(t => t.period === 'Previous period') || null)
const ga4PaidSelected = computed(() => props.pack.ga4PaidSearch?.totals.find(t => t.period === 'Selected') || null)
const ga4PaidPrevious = computed(() => props.pack.ga4PaidSearch?.totals.find(t => t.period === 'Previous period') || null)
// GA4 columns are printed only when GA4 returned values for them (e.g. users and
// views stay blank when a dealer has several GA4 properties that cannot be deduplicated).
type Ga4ColumnRow = { periodUniqueUsers?: number | null, screenPageViews?: number | null } | null | undefined
function ga4ColumnsFor(rows: Ga4ColumnRow[]) {
  return {
    users: rows.some(r => r?.periodUniqueUsers != null),
    views: rows.some(r => r?.screenPageViews != null)
  }
}
const ga4Columns = computed(() => ga4ColumnsFor([ga4Selected.value, ga4Previous.value]))
const ga4PaidColumns = computed(() => ga4ColumnsFor([ga4PaidSelected.value, ga4PaidPrevious.value]))
const ga4PaidHasData = computed(() => {
  const r = ga4PaidSelected.value as Record<string, unknown> | null
  if (!r) return false
  return ['periodUniqueUsers', 'newUsers', 'sessions', 'engagedSessions', 'engagementRate', 'screenPageViews', 'keyEvents']
    .some(k => typeof r[k] === 'number')
})
const ga4Channels = computed(() =>
  boundPrintRows(
    props.pack.ga4All?.channels || [],
    CLIENT_REPORT_PRINT_LIMITS.ga4Channels,
    'GA4 channels',
    'GA4 Channels CSV'
  )
)
const ga4ChannelColumns = computed(() => ga4ColumnsFor(ga4Channels.value.rows))
const ga4PaidPages = computed(() =>
  boundPrintRows(
    props.pack.ga4PaidSearchPages?.rows || [],
    CLIENT_REPORT_PRINT_LIMITS.paidSearchPages,
    'Paid Search page paths',
    'Paid Search Page Paths CSV',
    props.pack.ga4PaidSearchPages?.totalRows
  )
)
const ga4EventsBounded = computed(() =>
  boundPrintRows(
    props.pack.ga4Events?.events || [],
    CLIENT_REPORT_PRINT_LIMITS.ga4Events,
    'GA4 events',
    'GA4 Events CSV'
  )
)

// --- GBP ---
const gbpTotals = computed(() => (props.pack.gbp?.rows || []).filter(r => r.level === 'Total'))
const gbpSelected = computed(() => gbpTotals.value.find(r => r.period === 'Selected') || null)
const gbpPrevious = computed(() => gbpTotals.value.find(r => r.period === 'Previous period') || null)
const gbpHasData = computed(() => Boolean(gbpSelected.value && gbpSelected.value.observedDays > 0))
const gbpLocations = computed(() =>
  boundPrintRows(
    (props.pack.gbp?.rows || []).filter(r => r.level === 'Location' && r.period === 'Selected'),
    CLIENT_REPORT_PRINT_LIMITS.gbpLocations,
    'GBP locations',
    'GBP Locations CSV'
  )
)

// --- TikTok ---
const tiktokTotals = computed(() => (props.pack.tiktok?.rows || []).filter(r => r.level === 'Total'))
const tiktokSelected = computed(() => tiktokTotals.value.find(r => r.period === 'Selected') || null)
const tiktokPrevious = computed(() => tiktokTotals.value.find(r => r.period === 'Previous period') || null)
const tiktokHasData = computed(() => Boolean(tiktokSelected.value && tiktokSelected.value.observedDays > 0))
const tiktokCampaigns = computed(() =>
  boundPrintRows(
    (props.pack.tiktok?.rows || []).filter(r => r.level === 'Campaign' && r.period === 'Selected'),
    CLIENT_REPORT_PRINT_LIMITS.campaigns,
    'TikTok campaigns',
    'TikTok Campaign CSV'
  )
)

// --- Auction Insights & Conversion Actions ---
const ownImpressionShare = computed(() =>
  boundPrintRows(
    (props.pack.core.auctionInsights.ownImpressionShare || []).filter(r => r.channel.toLowerCase() === 'search'),
    CLIENT_REPORT_PRINT_LIMITS.impressionShare,
    'Google Ads campaigns',
    'Google Ads detail CSV'
  )
)
const ownImpressionShareHasUnverifiedCurrency = computed(() =>
  ownImpressionShare.value.rows.some(r => !resolveOwnImpressionShareCurrency(r))
)
const conversionActions = computed(() =>
  boundPrintRows(
    props.pack.core.conversionDefinitions.actions || [],
    CLIENT_REPORT_PRINT_LIMITS.conversionActions,
    'observed Google Ads conversion actions',
    'Conversion Actions CSV'
  )
)

// Client-facing dealer outcome, shown only when Google Ads reports calls.
// Primary source: live metrics.phone_calls across the dealer's campaigns, used
// only when every mapped account was read (a partial count is never shown as
// the total). Fallback: stored call_view records. Neither → card hidden.
const recordedCalls = computed(() => {
  const live = props.pack.googleCalls
  if (live?.complete && typeof live.calls === 'number' && live.calls > 0) return Math.round(live.calls)
  const stored = props.pack.dealerContext?.calls
  return typeof stored === 'number' && stored > 0 ? stored : null
})

const firstPartyModel = computed(() => props.pack.firstPartyActivity ? buildFirstPartyViewModel(props.pack.firstPartyActivity) : null)

// Opening page — same builder as the portal report so both read identically.
const firstPage = computed(() => buildClientReportFirstPage({
  clientName: props.pack.core.cover.clientName,
  timezone: props.pack.core.cover.reportingTimezone,
  period: props.pack.core.cover.period,
  expectedDays: props.pack.core.cover.expectedDays,
  shopper: props.pack.firstPartyActivity?.shopper,
  metaLeadSplit: props.pack.metaLeadSplit,
  provisional: props.pack.core.cover.provisional,
  crmEnquiries: props.pack.core.cover.crmLeadsSelected,
  ga4MappedProperties: props.pack.core.cover.ga4MappedProperties,
  metaAccountUnverified: props.pack.core.cover.metaAccountUnverified === true,
  channels: props.pack.core.channelSummaries ?? [],
  conversionDefinitions: props.pack.core.conversionDefinitions,
  ownImpressionShare: props.pack.core.auctionInsights.ownImpressionShare,
  searchKeywords: props.pack.googleSearchKeywords
}))

function finiteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

interface MoneyPart {
  present: boolean
  spend: number | null
  currency: string | null
  previousSpend: number | null
  previousCurrency: string | null
  clicks: number | null
  previousClicks: number | null
}

function moneyPart(
  present: boolean,
  spend: number | null | undefined,
  currency: string | null,
  previousSpend: number | null | undefined,
  previousCurrency: string | null,
  clicks: number | null | undefined,
  previousClicks: number | null | undefined
): MoneyPart {
  const moneyOk = present && Boolean(currency) && finiteNumber(spend)
  const previousOk = moneyOk && previousCurrency === currency && finiteNumber(previousSpend)
  return {
    present,
    spend: moneyOk ? spend : null,
    currency: moneyOk ? currency : null,
    previousSpend: previousOk ? previousSpend : null,
    previousCurrency: previousOk ? previousCurrency : null,
    clicks: present && finiteNumber(clicks) ? clicks : null,
    previousClicks: present && finiteNumber(previousClicks) ? previousClicks : null
  }
}

function combineMoney(parts: MoneyPart[]): ResolvedChannelMoney {
  const active = parts.filter(part => part.present)
  if (active.length === 0) {
    return { present: false, spend: null, previousSpend: null, clicks: null, previousClicks: null, currency: null }
  }
  const currencies = [...new Set(active.map(part => part.currency).filter((code): code is string => Boolean(code)))]
  const spendOk = currencies.length === 1 && active.every(part => part.currency === currencies[0] && finiteNumber(part.spend))
  const clicksOk = active.every(part => finiteNumber(part.clicks))
  const previousOk = spendOk && active.every(part => part.previousCurrency === currencies[0] && finiteNumber(part.previousSpend))
  const previousClicksOk = active.every(part => finiteNumber(part.previousClicks))
  const sum = (pick: (part: MoneyPart) => number | null) => Math.round(active.reduce((total, part) => total + (pick(part) ?? 0), 0) * 100) / 100
  return {
    present: true,
    spend: spendOk ? sum(part => part.spend) : null,
    previousSpend: previousOk ? sum(part => part.previousSpend) : null,
    clicks: clicksOk ? sum(part => part.clicks) : null,
    previousClicks: previousClicksOk ? sum(part => part.previousClicks) : null,
    currency: spendOk ? currencies[0]! : null
  }
}

function resolvedSessions(report: FirstPartyActivityReport | null | undefined): number | null {
  if (report?.coverage.status !== 'available' || !report.shopper || !finiteNumber(report.shopper.sessions)) return null
  return report.shopper.sessions
}

const audienceModel = computed(() => {
  const google = combineMoney([
    moneyPart(
      pmaxHasData.value,
      pmaxSelected.value?.spend,
      pmaxSelectedCurrency.value,
      pmaxPrevious.value?.spend,
      pmaxPreviousCurrency.value,
      pmaxSelected.value?.clicks,
      pmaxPrevious.value?.clicks
    ),
    moneyPart(
      searchHasData.value,
      searchSelected.value?.spend,
      searchSelectedCurrency.value,
      searchPrevious.value?.spend,
      searchPreviousCurrency.value,
      searchSelected.value?.clicks,
      searchPrevious.value?.clicks
    )
  ])
  const metaMoney = combineMoney([
    moneyPart(
      metaHasData.value,
      metaSelected.value?.spend,
      metaSelectedCurrency.value,
      metaPrevious.value?.spend,
      metaPreviousCurrency.value,
      metaSelected.value?.allClicks,
      metaPrevious.value?.allClicks
    )
  ])
  const tiktokMoney = combineMoney([
    moneyPart(
      tiktokHasData.value,
      tiktokSelected.value?.spend,
      tiktokCurrency.value,
      null,
      null,
      tiktokSelected.value?.clicks,
      null
    )
  ])
  const coverageReady = props.pack.firstPartyActivity?.coverage.status === 'available'
  const shopper = coverageReady ? props.pack.firstPartyActivity?.shopper : null
  const googleCampaigns: CampaignCtrCandidate[] = [
    ...(props.pack.googlePmax?.rows ?? []),
    ...(props.pack.googleSearch?.rows ?? [])
  ]
    .filter(row => row.level === 'Campaign' && row.period === 'Selected' && row.campaign)
    .map(row => ({
      name: row.campaign!,
      platform: 'Google Ads' as const,
      impressions: row.impressions,
      clicks: row.clicks,
      ctr: row.ctr
    }))
  const metaCampaigns: CampaignCtrCandidate[] = (props.pack.meta?.rows ?? [])
    .filter(row => row.level === 'Campaign' && row.period === 'Selected' && row.campaign)
    .map(row => ({
      name: row.campaign!,
      platform: 'Meta' as const,
      impressions: row.impressions,
      clicks: row.allClicks,
      ctr: row.allCtr
    }))
  return buildClientReportAudiencePack({
    google,
    meta: metaMoney,
    tiktok: tiktokMoney,
    metaLive: props.pack.metaAccount ?? null,
    metaLivePrevious: props.pack.previousMetaAccount ?? null,
    metaActions: props.pack.metaActionsTable ?? null,
    metaActionsPrevious: props.pack.previousMetaActions ?? null,
    sessions: shopper && finiteNumber(shopper.sessions)
      ? { sessions: shopper.sessions, visitors: shopper.visitors, vehicleViews: shopper.vehicleViews }
      : null,
    previousSessions: resolvedSessions(props.pack.previousFirstPartyActivity),
    demandReady: coverageReady,
    demand: coverageReady ? (props.pack.audience ?? null) : null,
    campaigns: [...googleCampaigns, ...metaCampaigns]
  })
})
</script>

<template>
  <article class="client-print-pack">
    <!-- 0. OPENING PAGE: dealer, period, KPIs, spend allocation, conversions, retail takeaway -->
    <ClientReportFirstPage
      :model="firstPage"
      :logo="pack.core.cover.clientLogo"
      :websites="pack.core.cover.websites.map(w => w.url)"
      variant="print"
      class="print-chapter"
    />

    <ClientReportAudiencePack
      v-if="visual && audienceModel"
      :model="audienceModel"
      class="print-chapter print-page-break"
    />

    <!-- 1. COVER, REPORTING PERIOD & DEALER OUTCOMES -->
    <section class="print-chapter print-cover">
      <header class="print-header">
        <div class="print-brand">
          <img
            v-if="pack.core.cover.clientLogo"
            :src="pack.core.cover.clientLogo"
            :alt="pack.core.cover.clientName"
            class="print-logo"
          >
          <div>
            <p class="print-eyebrow">
              Monthly Digital Marketing Report
            </p>
            <h1 class="print-title">
              {{ pack.core.cover.clientName }}
            </h1>
            <p class="print-subtitle">
              <template v-if="pack.core.cover.websites.length">
                Website: {{ pack.core.cover.websites.map(w => w.url).join(' · ') }}
              </template>
            </p>
          </div>
        </div>
        <div class="print-period-box">
          <div class="print-period-dates">
            {{ pack.core.cover.period.startDate }} – {{ pack.core.cover.period.endDate }}
          </div>
          <div v-if="pack.core.cover.period.prevStart && pack.core.cover.period.prevEnd" class="print-period-meta">
            Compared with {{ pack.core.cover.period.prevStart }} – {{ pack.core.cover.period.prevEnd }}
          </div>
          <div class="print-period-meta">
            {{ pack.core.cover.reportingTimezone }}<template v-if="coverCurrencyLabel">
              · {{ coverCurrencyLabel }}
            </template> · Prepared {{ fmtDateTime(pack.generatedAt, pack.core.cover.reportingTimezone) }}
          </div>
        </div>
      </header>

      <div v-if="pack.core.cover.provisional" class="print-notice">
        <strong>Provisional period:</strong> The selected window includes today ({{ pack.core.cover.today }} in {{ pack.core.cover.reportingTimezone }}). Advertising platforms and Google Analytics can restate recent activity.
      </div>

      <div v-if="pack.core.cover.currencyNote" class="print-notice">
        <strong>Currency note:</strong> {{ pack.core.cover.currencyNote }}
      </div>

      <!-- Dealer Outcomes: only verified figures reach the client report. An
           unavailable call count is hidden rather than shown as "Not available". -->
      <div v-if="recordedCalls != null" class="print-subsection">
        <h2>
          Dealership outcomes ({{ pack.startDate }} – {{ pack.endDate }})
        </h2>
        <div class="print-kpi-grid">
          <div class="print-kpi-card">
            <span class="print-kpi-label">Recorded phone calls (Google Ads)</span>
            <strong class="print-kpi-value">{{ fmtInt(recordedCalls) }}</strong>
            <span class="print-kpi-note">Google Ads call reporting across campaigns</span>
          </div>
        </div>
      </div>
      <p v-if="selectedGoogleReceiptLabels.length" class="print-footnote">
        Google Ads source zero-delivery receipts (linked Google Ads account, selected period {{ pack.startDate }} – {{ pack.endDate }} only): {{ selectedGoogleReceiptLabels.join(', ') }}. Each receipt confirms zero spend, clicks and impressions for a linked Google Ads account (it does not prove zero across every account where a dealership links multiple Google Ads accounts, and does not apply to the previous period).
      </p>
    </section>

    <!-- 2. GOOGLE ADS — PERFORMANCE MAX -->
    <section v-if="pmaxHasData && pmaxSelected" class="print-chapter print-page-break">
      <h2>
        Google Ads — Performance Max
      </h2>
      <p class="print-meta">
        Selected: {{ pmaxSelected.start }} – {{ pmaxSelected.end }} · {{ formatGoogleCoverageMeta(pmaxCoverage, pmaxSelected.observedDays, pack.core.cover.expectedDays) }}
        <span v-if="pmaxMoneyAvailable"> · Currency: {{ pmaxSelectedCurrency }}</span>
        <span v-if="pmaxSelected.syncedAt"> · Last updated: {{ fmtDateTime(pmaxSelected.syncedAt, pack.core.cover.reportingTimezone) }}</span>
      </p>
      <p v-if="!pmaxMoneyAvailable" class="print-footnote">
        {{ pmaxSpendWithheldReason || 'Monetary figures (Spend, Avg. CPC, Cost / conv.) are withheld (“—”) because verified Google Ads account currency metadata is missing or mixed.' }}
      </p>
      <div v-if="pmaxCoverage && (pmaxCoverage.clippedReceiptLabels.length || pmaxCoverage.unexplainedMissingDaysCount > 0 || pmaxCoverage.receiptedZeroDaysCount > 0)" class="print-coverage-box">
        <p v-if="pmaxCoverage.clippedReceiptLabels.length" class="print-footnote">
          <strong>Source zero-delivery receipt ranges (linked Google Ads account, selected period {{ pmaxSelected.start }} – {{ pmaxSelected.end }} only):</strong> {{ pmaxCoverage.clippedReceiptLabels.join(', ') }}. Each receipt confirms zero spend, clicks and impressions for a linked Google Ads account; it does not prove zero across every account for a multi-account dealer, and does not apply to the previous period.
        </p>
        <p v-if="pmaxCoverage.hasDailyBreakdown && pmaxCoverage.receiptedZeroRanges.length" class="print-footnote">
          <strong>Linked-account confirmed zero-delivery days (no stored Performance Max rows; covered by a linked Google Ads account receipt):</strong> {{ pmaxCoverage.receiptedZeroDaysCount }} day(s) ({{ pmaxCoverage.receiptedZeroRanges.join(', ') }}).
        </p>
        <p v-if="pmaxCoverage.hasDailyBreakdown && pmaxCoverage.unexplainedMissingRanges.length" class="print-footnote">
          <strong>Days without report coverage (no stored Performance Max rows and no linked-account zero-delivery receipt):</strong> {{ pmaxCoverage.unexplainedMissingDaysCount }} day(s) ({{ pmaxCoverage.unexplainedMissingRanges.join(', ') }}).
        </p>
        <p v-else-if="pmaxCoverage.hasDailyBreakdown && pmaxCoverage.receiptedZeroRanges.length" class="print-footnote">
          <strong>Days without report coverage:</strong> 0 (every unobserved selected-period day falls within a linked Google Ads account zero-delivery receipt).
        </p>
        <p v-else-if="!pmaxCoverage.hasDailyBreakdown && pmaxCoverage.unexplainedMissingDaysCount > 0" class="print-footnote">
          Daily breakdown rows were not included for this channel; {{ pmaxCoverage.unexplainedMissingDaysCount }} day(s) had no stored Performance Max rows.
        </p>
      </div>

      <table class="print-table">
        <thead>
          <tr>
            <th>
              Reporting period
            </th>
            <th class="num">
              Spend (daily sum)
            </th>
            <th class="num">
              Impressions
            </th>
            <th class="num">
              Clicks
            </th>
            <th class="num">
              Avg. CPC
            </th>
            <th class="num">
              CTR
            </th>
            <th class="num">
              Conversions
            </th>
            <th class="num">
              Cost / conv.
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              Selected · {{ pmaxSelected.start }} – {{ pmaxSelected.end }}
            </td>
            <td class="num">
              {{ fmtMoney(pmaxSelected.spend, pmaxSelectedCurrency, pmaxSpendWithheldReason) }}
            </td>
            <td class="num">
              {{ fmtInt(pmaxSelected.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(pmaxSelected.clicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(pmaxSelected.cpc, pmaxSelectedCurrency, pmaxSpendWithheldReason) }}
            </td>
            <td class="num">
              {{ fmtPct(pmaxSelected.ctr) }}
            </td>
            <td class="num">
              {{ fmtDec(pmaxSelected.conversions) }}
            </td>
            <td class="num">
              {{ fmtMoney(pmaxSelected.cpa, pmaxSelectedCurrency, pmaxSpendWithheldReason) }}
            </td>
          </tr>
          <tr v-if="pmaxPrevious">
            <td>
              Previous · {{ pmaxPrevious.start }} – {{ pmaxPrevious.end }}
            </td>
            <td class="num">
              {{ fmtMoney(pmaxPrevious.spend, pmaxPreviousCurrency) }}
            </td>
            <td class="num">
              {{ fmtInt(pmaxPrevious.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(pmaxPrevious.clicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(pmaxPrevious.cpc, pmaxPreviousCurrency) }}
            </td>
            <td class="num">
              {{ fmtPct(pmaxPrevious.ctr) }}
            </td>
            <td class="num">
              {{ fmtDec(pmaxPrevious.conversions) }}
            </td>
            <td class="num">
              {{ fmtMoney(pmaxPrevious.cpa, pmaxPreviousCurrency) }}
            </td>
          </tr>
          <tr v-if="pmaxPrevious" class="print-delta-row">
            <td>
              Relative change
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(pmaxSelected.spend, pmaxSelectedCurrency, pmaxPrevious.spend, pmaxPreviousCurrency, pmaxSpendWithheldReason) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(pmaxSelected.impressions, pmaxPrevious.impressions) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(pmaxSelected.clicks, pmaxPrevious.clicks) }}
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(pmaxSelected.cpc, pmaxSelectedCurrency, pmaxPrevious.cpc, pmaxPreviousCurrency, pmaxSpendWithheldReason) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(pmaxSelected.ctr, pmaxPrevious.ctr) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(pmaxSelected.conversions, pmaxPrevious.conversions) }}
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(pmaxSelected.cpa, pmaxSelectedCurrency, pmaxPrevious.cpa, pmaxPreviousCurrency, pmaxSpendWithheldReason) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p class="print-footnote">
        Spend is calculated as the sum of rounded daily rows and may differ from the provider monthly aggregate by cents.
      </p>

      <h3>
        Performance Max campaigns
      </h3>
      <table class="print-table">
        <thead>
          <tr>
            <th>
              Campaign
            </th>
            <th class="num">
              Spend (daily sum)
            </th>
            <th class="num">
              Impressions
            </th>
            <th class="num">
              Clicks
            </th>
            <th class="num">
              Avg. CPC
            </th>
            <th class="num">
              CTR
            </th>
            <th class="num">
              Conversions
            </th>
            <th class="num">
              Cost / conv.
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(c, idx) in pmaxCampaigns.rows" :key="(c.campaign || 'pmax') + idx">
            <td>
              {{ c.campaign || 'Unnamed campaign' }}
            </td>
            <td class="num">
              {{ fmtMoney(c.spend, resolveGoogleSelectedRowCurrency(c, pmaxChannelCurrency, pmaxSpendWithheldReason)) }}
            </td>
            <td class="num">
              {{ fmtInt(c.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(c.clicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(c.cpc, resolveGoogleSelectedRowCurrency(c, pmaxChannelCurrency, pmaxSpendWithheldReason)) }}
            </td>
            <td class="num">
              {{ fmtPct(c.ctr) }}
            </td>
            <td class="num">
              {{ fmtDec(c.conversions) }}
            </td>
            <td class="num">
              {{ fmtMoney(c.cpa, resolveGoogleSelectedRowCurrency(c, pmaxChannelCurrency, pmaxSpendWithheldReason)) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="pmaxCampaigns.caption" class="print-bounded-note">
        {{ pmaxCampaigns.caption }}
      </p>
    </section>

    <!-- 3. GOOGLE ADS — SEARCH, AD GROUPS & KEYWORDS -->
    <section v-if="searchHasData && searchSelected" class="print-chapter print-page-break">
      <h2>
        Google Ads — Search, Ad Groups &amp; Keywords
      </h2>
      <p class="print-meta">
        Selected: {{ searchSelected.start }} – {{ searchSelected.end }} · {{ formatGoogleCoverageMeta(searchCoverage, searchSelected.observedDays, pack.core.cover.expectedDays) }}
        <span v-if="searchMoneyAvailable"> · Currency: {{ searchSelectedCurrency }}</span>
        <span v-if="searchSelected.syncedAt"> · Last updated: {{ fmtDateTime(searchSelected.syncedAt, pack.core.cover.reportingTimezone) }}</span>
      </p>
      <p v-if="!searchMoneyAvailable" class="print-footnote">
        {{ searchSpendWithheldReason || 'Monetary figures (Spend, Avg. CPC, Cost / conv.) are withheld (“—”) because verified Google Ads account currency metadata is missing or mixed.' }}
      </p>
      <div v-if="searchCoverage && (searchCoverage.clippedReceiptLabels.length || searchCoverage.unexplainedMissingDaysCount > 0 || searchCoverage.receiptedZeroDaysCount > 0)" class="print-coverage-box">
        <p v-if="searchCoverage.clippedReceiptLabels.length" class="print-footnote">
          <strong>Source zero-delivery receipt ranges (linked Google Ads account, selected period {{ searchSelected.start }} – {{ searchSelected.end }} only):</strong> {{ searchCoverage.clippedReceiptLabels.join(', ') }}. Each receipt confirms zero spend, clicks and impressions for a linked Google Ads account; it does not prove zero across every account for a multi-account dealer, and does not apply to the previous period.
        </p>
        <p v-if="searchCoverage.hasDailyBreakdown && searchCoverage.receiptedZeroRanges.length" class="print-footnote">
          <strong>Linked-account confirmed zero-delivery days (no stored Search rows; covered by a linked Google Ads account receipt):</strong> {{ searchCoverage.receiptedZeroDaysCount }} day(s) ({{ searchCoverage.receiptedZeroRanges.join(', ') }}).
        </p>
        <p v-if="searchCoverage.hasDailyBreakdown && searchCoverage.unexplainedMissingRanges.length" class="print-footnote">
          <strong>Days without report coverage (no stored Search rows and no linked-account zero-delivery receipt):</strong> {{ searchCoverage.unexplainedMissingDaysCount }} day(s) ({{ searchCoverage.unexplainedMissingRanges.join(', ') }}).
        </p>
        <p v-else-if="searchCoverage.hasDailyBreakdown && searchCoverage.receiptedZeroRanges.length" class="print-footnote">
          <strong>Days without report coverage:</strong> 0 (every unobserved selected-period day falls within a linked Google Ads account zero-delivery receipt).
        </p>
        <p v-else-if="!searchCoverage.hasDailyBreakdown && searchCoverage.unexplainedMissingDaysCount > 0" class="print-footnote">
          Daily breakdown rows were not included for this channel; {{ searchCoverage.unexplainedMissingDaysCount }} day(s) had no stored Search rows.
        </p>
      </div>

      <table class="print-table">
        <thead>
          <tr>
            <th>
              Reporting period
            </th>
            <th class="num">
              Spend (daily sum)
            </th>
            <th class="num">
              Impressions
            </th>
            <th class="num">
              Clicks
            </th>
            <th class="num">
              Avg. CPC
            </th>
            <th class="num">
              CTR
            </th>
            <th class="num">
              Conversions
            </th>
            <th class="num">
              Cost / conv.
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              Selected · {{ searchSelected.start }} – {{ searchSelected.end }}
            </td>
            <td class="num">
              {{ fmtMoney(searchSelected.spend, searchSelectedCurrency, searchSpendWithheldReason) }}
            </td>
            <td class="num">
              {{ fmtInt(searchSelected.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(searchSelected.clicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(searchSelected.cpc, searchSelectedCurrency, searchSpendWithheldReason) }}
            </td>
            <td class="num">
              {{ fmtPct(searchSelected.ctr) }}
            </td>
            <td class="num">
              {{ fmtDec(searchSelected.conversions) }}
            </td>
            <td class="num">
              {{ fmtMoney(searchSelected.cpa, searchSelectedCurrency, searchSpendWithheldReason) }}
            </td>
          </tr>
          <tr v-if="searchPrevious">
            <td>
              Previous · {{ searchPrevious.start }} – {{ searchPrevious.end }}
            </td>
            <td class="num">
              {{ fmtMoney(searchPrevious.spend, searchPreviousCurrency) }}
            </td>
            <td class="num">
              {{ fmtInt(searchPrevious.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(searchPrevious.clicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(searchPrevious.cpc, searchPreviousCurrency) }}
            </td>
            <td class="num">
              {{ fmtPct(searchPrevious.ctr) }}
            </td>
            <td class="num">
              {{ fmtDec(searchPrevious.conversions) }}
            </td>
            <td class="num">
              {{ fmtMoney(searchPrevious.cpa, searchPreviousCurrency) }}
            </td>
          </tr>
          <tr v-if="searchPrevious" class="print-delta-row">
            <td>
              Relative change
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(searchSelected.spend, searchSelectedCurrency, searchPrevious.spend, searchPreviousCurrency, searchSpendWithheldReason) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(searchSelected.impressions, searchPrevious.impressions) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(searchSelected.clicks, searchPrevious.clicks) }}
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(searchSelected.cpc, searchSelectedCurrency, searchPrevious.cpc, searchPreviousCurrency, searchSpendWithheldReason) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(searchSelected.ctr, searchPrevious.ctr) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(searchSelected.conversions, searchPrevious.conversions) }}
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(searchSelected.cpa, searchSelectedCurrency, searchPrevious.cpa, searchPreviousCurrency, searchSpendWithheldReason) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p class="print-footnote">
        Spend is calculated as the sum of rounded daily rows and may differ from the provider monthly aggregate by cents.
      </p>

      <h3>
        Search campaigns
      </h3>
      <table class="print-table">
        <thead>
          <tr>
            <th>
              Campaign
            </th>
            <th class="num">
              Spend (daily sum)
            </th>
            <th class="num">
              Impressions
            </th>
            <th class="num">
              Clicks
            </th>
            <th class="num">
              Avg. CPC
            </th>
            <th class="num">
              CTR
            </th>
            <th class="num">
              Conversions
            </th>
            <th class="num">
              Cost / conv.
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(c, idx) in searchCampaigns.rows" :key="(c.campaign || 'search') + idx">
            <td>
              {{ c.campaign || 'Unnamed campaign' }}
            </td>
            <td class="num">
              {{ fmtMoney(c.spend, resolveGoogleSelectedRowCurrency(c, searchChannelCurrency, searchSpendWithheldReason)) }}
            </td>
            <td class="num">
              {{ fmtInt(c.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(c.clicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(c.cpc, resolveGoogleSelectedRowCurrency(c, searchChannelCurrency, searchSpendWithheldReason)) }}
            </td>
            <td class="num">
              {{ fmtPct(c.ctr) }}
            </td>
            <td class="num">
              {{ fmtDec(c.conversions) }}
            </td>
            <td class="num">
              {{ fmtMoney(c.cpa, resolveGoogleSelectedRowCurrency(c, searchChannelCurrency, searchSpendWithheldReason)) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="searchCampaigns.caption" class="print-bounded-note">
        {{ searchCampaigns.caption }}
      </p>

      <!-- Search Ad Groups (live Google Ads detail, bounded) -->
      <div v-if="pack.googleSearchAdGroups && searchAdGroups.rows.length" class="print-subsection">
        <h3>
          Search ad groups
        </h3>
        <p v-if="adGroupCampaign" class="print-footnote">
          Campaign: {{ adGroupCampaign }}
        </p>
        <table class="print-table print-table-dense print-detail-table">
          <thead>
            <tr>
              <th v-for="col in pack.googleSearchAdGroups.columns.slice(adGroupCampaign ? 3 : 2)" :key="col">
                {{ col }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, rIdx) in searchAdGroups.rows" :key="'ag-' + rIdx">
              <td v-for="(cell, cIdx) in row.slice(adGroupCampaign ? 3 : 2)" :key="cIdx" :class="{ num: typeof cell === 'number' }">
                {{ fmtDetailCell(cell, pack.googleSearchAdGroups.columns[cIdx + (adGroupCampaign ? 3 : 2)], pack.googleSearchAdGroups.currency !== undefined ? pack.googleSearchAdGroups.currency : searchChannelCurrency, searchSpendWithheldReason) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="searchAdGroups.caption" class="print-bounded-note">
          {{ searchAdGroups.caption }}
        </p>
      </div>

      <!-- Search Keywords (live Google Ads detail, bounded) -->
      <div v-if="pack.googleSearchKeywords && searchKeywords.rows.length" class="print-subsection print-keywords">
        <h3>
          Top Search keywords
        </h3>
        <p v-if="keywordCampaign" class="print-footnote">
          Campaign: {{ keywordCampaign }}
        </p>
        <table class="print-table print-table-dense print-detail-table">
          <thead>
            <tr>
              <th v-for="col in pack.googleSearchKeywords.columns.slice(keywordCampaign ? 3 : 2)" :key="col">
                {{ col }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, rIdx) in searchKeywords.rows" :key="'kw-' + rIdx">
              <td v-for="(cell, cIdx) in row.slice(keywordCampaign ? 3 : 2)" :key="cIdx" :class="{ num: typeof cell === 'number' }">
                {{ fmtDetailCell(cell, pack.googleSearchKeywords.columns[cIdx + (keywordCampaign ? 3 : 2)], pack.googleSearchKeywords.currency !== undefined ? pack.googleSearchKeywords.currency : searchChannelCurrency, searchSpendWithheldReason) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="searchKeywords.caption" class="print-bounded-note">
          {{ searchKeywords.caption }}
        </p>
      </div>

      <div class="print-notice">
        <strong>Search terms omitted from PDF print:</strong> Full search-term tables are omitted from the printed PDF to keep the report concise. Export the complete <strong>Search Terms CSV</strong> from the portal report view when full query-level detail is needed.
      </div>
    </section>

    <!-- 4. META ADS -->
    <section v-if="metaAccountUnverified" class="print-chapter print-page-break">
      <h2>
        Meta Ads
      </h2>
      <p class="print-meta">
        Meta unavailable (account unverified).
      </p>
      <p class="print-footnote">
        Verified spend on other channels is shown separately and is not a combined paid total. Meta is not treated as zero. No Meta comparison is shown for this period or the previous period.
      </p>
    </section>
    <section v-if="metaHasData && metaSelected && pack.meta" class="print-chapter print-page-break">
      <h2>
        Meta Ads
      </h2>
      <p class="print-meta">
        Selected: {{ metaSelected.start }} – {{ metaSelected.end }} ({{ metaSelected.observedDays }}/{{ pack.core.cover.expectedDays }} days with reported activity)
        <span v-if="metaSelectedCurrency"> · Currency: {{ metaSelectedCurrency }}</span>
        <span v-if="pack.meta.context.earliestMetaConversionDate"> · Meta conversion history from {{ pack.meta.context.earliestMetaConversionDate }}</span>
      </p>
      <p class="print-footnote">
        {{ pack.metaLeadSplit ? `Meta-attributed leads: ${pack.metaLeadSplit.onsite} on-platform and ${pack.metaLeadSplit.website} on the website.` : 'An exclusive Meta lead split could not be verified for this period.' }}
      </p>
      <p v-if="!metaSelectedCurrency" class="print-footnote">
        Meta account currency is unspecified or mixed across linked accounts; combined monetary totals are withheld (“—”).
      </p>

      <table class="print-table">
        <thead>
          <tr>
            <th>
              Reporting period
            </th>
            <th class="num">
              Spend
            </th>
            <th class="num">
              Impressions
            </th>
            <th class="num">
              All clicks
            </th>
            <th class="num">
              Avg. CPC
            </th>
            <th class="num">
              All-click CTR
            </th>
            <th class="num">
              CPM
            </th>
            <th class="num">
              Meta conv.
            </th>
            <th class="num">
              Meta CRM leads
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              Selected · {{ metaSelected.start }} – {{ metaSelected.end }}
            </td>
            <td class="num">
              {{ fmtMoney(metaSelected.spend, metaSelectedCurrency) }}
            </td>
            <td class="num">
              {{ fmtInt(metaSelected.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(metaSelected.allClicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(metaSelected.allCpc, metaSelectedCurrency) }}
            </td>
            <td class="num">
              {{ fmtPct(metaSelected.allCtr) }}
            </td>
            <td class="num">
              {{ fmtMoney(metaSelected.cpm, metaSelectedCurrency) }}
            </td>
            <td class="num">
              {{ fmtDec(metaSelected.metaConversions) }}
            </td>
            <td class="num">
              {{ fmtInt(pack.meta.context.metaCrmLeadsSelected) }}
            </td>
          </tr>
          <tr v-if="metaPrevious">
            <td>
              Previous · {{ metaPrevious.start }} – {{ metaPrevious.end }}
            </td>
            <td class="num">
              {{ fmtMoney(metaPrevious.spend, metaPreviousCurrency) }}
            </td>
            <td class="num">
              {{ fmtInt(metaPrevious.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(metaPrevious.allClicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(metaPrevious.allCpc, metaPreviousCurrency) }}
            </td>
            <td class="num">
              {{ fmtPct(metaPrevious.allCtr) }}
            </td>
            <td class="num">
              {{ fmtMoney(metaPrevious.cpm, metaPreviousCurrency) }}
            </td>
            <td class="num">
              {{ fmtDec(metaPrevious.metaConversions) }}
            </td>
            <td class="num">
              {{ fmtInt(pack.meta.context.metaCrmLeadsPrevious) }}
            </td>
          </tr>
          <tr v-if="metaPrevious" class="print-delta-row">
            <td>
              Relative change
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(metaSelected.spend, metaSelectedCurrency, metaPrevious.spend, metaPreviousCurrency) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(metaSelected.impressions, metaPrevious.impressions) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(metaSelected.allClicks, metaPrevious.allClicks) }}
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(metaSelected.allCpc, metaSelectedCurrency, metaPrevious.allCpc, metaPreviousCurrency) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(metaSelected.allCtr, metaPrevious.allCtr) }}
            </td>
            <td class="num">
              {{ formatMonetaryRelativeChange(metaSelected.cpm, metaSelectedCurrency, metaPrevious.cpm, metaPreviousCurrency) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(metaSelected.metaConversions, metaPrevious.metaConversions) }}
            </td>
            <td class="num">
              {{ formatRelativeChange(pack.meta.context.metaCrmLeadsSelected, pack.meta.context.metaCrmLeadsPrevious) }}
            </td>
          </tr>
        </tbody>
      </table>

      <template v-if="metaEngagementTotals">
        <h3>
          Reach &amp; landing-page views
        </h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Reporting period
              </th>
              <th v-for="m in metaEngagementTotals.metrics" :key="m.key" class="num">
                {{ m.label }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                Selected · {{ metaSelected.start }} – {{ metaSelected.end }}
              </td>
              <td v-for="m in metaEngagementTotals.metrics" :key="m.key" class="num">
                {{ fmtMetaEngagement(metaEngagementTotals.selected, m) }}
              </td>
            </tr>
            <tr v-if="metaPrevious && metaEngagementTotals.previous">
              <td>
                Previous · {{ metaPrevious.start }} – {{ metaPrevious.end }}
              </td>
              <td v-for="m in metaEngagementTotals.metrics" :key="m.key" class="num">
                {{ fmtMetaEngagement(metaEngagementTotals.previous, m) }}
              </td>
            </tr>
            <tr v-if="metaPrevious && metaEngagementTotals.previous" class="print-delta-row">
              <td>
                Relative change
              </td>
              <td v-for="m in metaEngagementTotals.metrics" :key="m.key" class="num">
                {{ m.money
                  ? formatMonetaryRelativeChange(metaEngagementTotals.selected[m.key], metaEngagementTotals.selected.currency, metaEngagementTotals.previous[m.key], metaEngagementTotals.previous.currency)
                  : formatRelativeChange(metaEngagementTotals.selected[m.key], metaEngagementTotals.previous[m.key]) }}
              </td>
            </tr>
          </tbody>
        </table>
      </template>

      <h3>
        Meta campaigns
      </h3>
      <table class="print-table">
        <thead>
          <tr>
            <th>
              Campaign
            </th>
            <th class="num">
              Spend
            </th>
            <th class="num">
              Impressions
            </th>
            <th class="num">
              All clicks
            </th>
            <th class="num">
              Avg. CPC
            </th>
            <th class="num">
              All-click CTR
            </th>
            <th class="num">
              CPM
            </th>
            <th class="num">
              Meta conv.
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(c, idx) in metaCampaigns.rows" :key="(c.campaign || 'meta') + idx">
            <td>
              {{ c.campaign || 'Unnamed campaign' }}
            </td>
            <td class="num">
              {{ fmtMoney(c.spend, resolveMetaRowCurrency(c)) }}
            </td>
            <td class="num">
              {{ fmtInt(c.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(c.allClicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(c.allCpc, resolveMetaRowCurrency(c)) }}
            </td>
            <td class="num">
              {{ fmtPct(c.allCtr) }}
            </td>
            <td class="num">
              {{ fmtMoney(c.cpm, resolveMetaRowCurrency(c)) }}
            </td>
            <td class="num">
              {{ fmtDec(c.metaConversions) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="metaCampaigns.caption" class="print-bounded-note">
        {{ metaCampaigns.caption }}
      </p>
      <template v-if="metaEngagementAccounts.length">
        <h3>
          Meta account reach
        </h3>
        <p class="print-footnote">
          Each figure is that account's period-unique reach. Accounts are not added together.
        </p>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Account
              </th>
              <th class="num">
                Reach
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(account, accountIdx) in metaEngagementAccounts" :key="account.name + accountIdx">
              <td>
                {{ account.name }}
              </td>
              <td class="num">
                {{ fmtInt(account.figures.reach) }}
              </td>
            </tr>
          </tbody>
        </table>
      </template>
      <template v-if="metaEngagementCampaigns">
        <h3>
          Meta campaign reach &amp; landing-page views · {{ metaSelected.start }} – {{ metaSelected.end }}
        </h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Campaign
              </th>
              <th v-for="m in metaEngagementCampaigns.metrics" :key="m.key" class="num">
                {{ m.label }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, idx) in metaEngagementCampaigns.rows" :key="r.campaign + idx">
              <td>
                {{ r.campaign }}
              </td>
              <td v-for="m in metaEngagementCampaigns.metrics" :key="m.key" class="num">
                {{ fmtMetaEngagement(r.figures, m) }}
              </td>
            </tr>
          </tbody>
        </table>
      </template>
      <p v-if="metaEngagementTotals || metaEngagementCampaigns" class="print-footnote">
        Spend is calculated as the sum of rounded daily rows and may differ from the provider monthly aggregate by cents. Meta-reported conversions and CRM leads are reported separately. Reach, link clicks and landing-page views are read live from Meta for each period; reach is period-unique and is not summed across accounts. Frequency, video views and ad-set/placement detail are available in the portal Meta Ads view and CSV exports.
      </p>
      <p v-else class="print-footnote">
        Spend is calculated as the sum of rounded daily rows and may differ from the provider monthly aggregate by cents. Meta-reported conversions and CRM leads are reported separately. Period-unique reach, frequency, link clicks, landing-page views, video views and ad-set/placement detail are available in the portal Meta Ads view and CSV exports.
      </p>
    </section>

    <!-- 5. GOOGLE ANALYTICS 4 & PAID SEARCH GA4 -->
    <section v-if="ga4Mapped && pack.ga4All && ga4Selected" class="print-chapter print-page-break">
      <h2>
        Google Analytics 4 &amp; Paid Search GA4
      </h2>
      <p class="print-meta">
        Property: {{ pack.ga4All.properties.map(p => `${p.displayName} (${p.propertyId})`).join(', ') }}
        <span v-if="pack.ga4All.historyBounds.latestSyncedAt"> · Last updated: {{ fmtDateTime(pack.ga4All.historyBounds.latestSyncedAt, pack.core.cover.reportingTimezone) }}</span>
      </p>

      <h3>
        Website traffic summary (all channels)
      </h3>
      <table class="print-table">
        <thead>
          <tr>
            <th>
              Reporting period
            </th>
            <th v-if="ga4Columns.users" class="num">
              Period-unique users
            </th>
            <th class="num">
              New users
            </th>
            <th class="num">
              Sessions
            </th>
            <th class="num">
              Engaged sessions
            </th>
            <th class="num">
              Engagement rate
            </th>
            <th class="num">
              Avg. duration
            </th>
            <th v-if="ga4Columns.views" class="num">
              Views
            </th>
            <th class="num">
              Key events
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              Selected · {{ ga4Selected.start }} – {{ ga4Selected.end }}
            </td>
            <td v-if="ga4Columns.users" class="num">
              {{ fmtInt(ga4Selected.periodUniqueUsers) }}
            </td>
            <td class="num">
              {{ fmtInt(ga4Selected.newUsers) }}
            </td>
            <td class="num">
              {{ fmtInt(ga4Selected.sessions) }}
            </td>
            <td class="num">
              {{ fmtInt(ga4Selected.engagedSessions) }}
            </td>
            <td class="num">
              {{ fmtPct(ga4Selected.engagementRate) }}
            </td>
            <td class="num">
              {{ fmtDuration(ga4Selected.avgSessionDuration) }}
            </td>
            <td v-if="ga4Columns.views" class="num">
              {{ fmtInt(ga4Selected.screenPageViews) }}
            </td>
            <td class="num">
              {{ fmtDec(ga4Selected.keyEvents) }}
            </td>
          </tr>
          <tr v-if="ga4Previous">
            <td>
              Previous · {{ ga4Previous.start }} – {{ ga4Previous.end }}
            </td>
            <td v-if="ga4Columns.users" class="num">
              {{ fmtInt(ga4Previous.periodUniqueUsers) }}
            </td>
            <td class="num">
              {{ fmtInt(ga4Previous.newUsers) }}
            </td>
            <td class="num">
              {{ fmtInt(ga4Previous.sessions) }}
            </td>
            <td class="num">
              {{ fmtInt(ga4Previous.engagedSessions) }}
            </td>
            <td class="num">
              {{ fmtPct(ga4Previous.engagementRate) }}
            </td>
            <td class="num">
              {{ fmtDuration(ga4Previous.avgSessionDuration) }}
            </td>
            <td v-if="ga4Columns.views" class="num">
              {{ fmtInt(ga4Previous.screenPageViews) }}
            </td>
            <td class="num">
              {{ fmtDec(ga4Previous.keyEvents) }}
            </td>
          </tr>
        </tbody>
      </table>

      <div v-if="ga4Channels.rows.length" class="print-subsection">
        <h3>
          Traffic by channel
        </h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Channel group
              </th>
              <th v-if="ga4ChannelColumns.users" class="num">
                Period-unique users
              </th>
              <th class="num">
                Sessions
              </th>
              <th class="num">
                Engaged sessions
              </th>
              <th class="num">
                Engagement rate
              </th>
              <th v-if="ga4ChannelColumns.views" class="num">
                Views
              </th>
              <th class="num">
                Key events
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="ch in ga4Channels.rows" :key="ch.channel">
              <td>
                {{ ch.channel }}
              </td>
              <td v-if="ga4ChannelColumns.users" class="num">
                {{ fmtInt(ch.periodUniqueUsers) }}
              </td>
              <td class="num">
                {{ fmtInt(ch.sessions) }}
              </td>
              <td class="num">
                {{ fmtInt(ch.engagedSessions) }}
              </td>
              <td class="num">
                {{ fmtPct(ch.engagementRate) }}
              </td>
              <td v-if="ga4ChannelColumns.views" class="num">
                {{ fmtInt(ch.screenPageViews) }}
              </td>
              <td class="num">
                {{ fmtDec(ch.keyEvents) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="ga4Channels.caption" class="print-bounded-note">
          {{ ga4Channels.caption }}
        </p>
      </div>

      <!-- Paid Search GA4 & Top Page Paths -->
      <div v-if="ga4PaidSelected && ga4PaidHasData" class="print-subsection">
        <h3>
          Paid Search Google Analytics 4
        </h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Reporting period
              </th>
              <th v-if="ga4PaidColumns.users" class="num">
                Period-unique users
              </th>
              <th class="num">
                New users
              </th>
              <th class="num">
                Sessions
              </th>
              <th class="num">
                Engaged sessions
              </th>
              <th class="num">
                Engagement rate
              </th>
              <th v-if="ga4PaidColumns.views" class="num">
                Views
              </th>
              <th class="num">
                Key events
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                Selected · {{ ga4PaidSelected.start }} – {{ ga4PaidSelected.end }}
              </td>
              <td v-if="ga4PaidColumns.users" class="num">
                {{ fmtInt(ga4PaidSelected.periodUniqueUsers) }}
              </td>
              <td class="num">
                {{ fmtInt(ga4PaidSelected.newUsers) }}
              </td>
              <td class="num">
                {{ fmtInt(ga4PaidSelected.sessions) }}
              </td>
              <td class="num">
                {{ fmtInt(ga4PaidSelected.engagedSessions) }}
              </td>
              <td class="num">
                {{ fmtPct(ga4PaidSelected.engagementRate) }}
              </td>
              <td v-if="ga4PaidColumns.views" class="num">
                {{ fmtInt(ga4PaidSelected.screenPageViews) }}
              </td>
              <td class="num">
                {{ fmtDec(ga4PaidSelected.keyEvents) }}
              </td>
            </tr>
            <tr v-if="ga4PaidPrevious">
              <td>
                Previous · {{ ga4PaidPrevious.start }} – {{ ga4PaidPrevious.end }}
              </td>
              <td v-if="ga4PaidColumns.users" class="num">
                {{ fmtInt(ga4PaidPrevious.periodUniqueUsers) }}
              </td>
              <td class="num">
                {{ fmtInt(ga4PaidPrevious.newUsers) }}
              </td>
              <td class="num">
                {{ fmtInt(ga4PaidPrevious.sessions) }}
              </td>
              <td class="num">
                {{ fmtInt(ga4PaidPrevious.engagedSessions) }}
              </td>
              <td class="num">
                {{ fmtPct(ga4PaidPrevious.engagementRate) }}
              </td>
              <td v-if="ga4PaidColumns.views" class="num">
                {{ fmtInt(ga4PaidPrevious.screenPageViews) }}
              </td>
              <td class="num">
                {{ fmtDec(ga4PaidPrevious.keyEvents) }}
              </td>
            </tr>
          </tbody>
        </table>

        <div v-if="ga4PaidPages.rows.length" class="print-subsection">
          <h3>
            Paid Search page paths &amp; views
          </h3>
          <table class="print-table">
            <thead>
              <tr>
                <th class="num">
                  #
                </th>
                <th>
                  Page path
                </th>
                <th class="num">
                  Views
                </th>
                <th class="num">
                  Period-unique users
                </th>
                <th class="num">
                  Sessions
                </th>
                <th class="num">
                  Engagement rate
                </th>
                <th class="num">
                  Key events
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in ga4PaidPages.rows" :key="p.rank + p.dimensionValue">
                <td class="num">
                  {{ p.rank }}
                </td>
                <td>
                  {{ p.dimensionValue }}
                </td>
                <td class="num">
                  {{ fmtInt(p.screenPageViews) }}
                </td>
                <td class="num">
                  {{ fmtInt(p.periodUniqueUsers) }}
                </td>
                <td class="num">
                  {{ fmtInt(p.sessions) }}
                </td>
                <td class="num">
                  {{ fmtPct(p.engagementRate) }}
                </td>
                <td class="num">
                  {{ fmtDec(p.keyEvents) }}
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="ga4PaidPages.caption" class="print-bounded-note">
            {{ ga4PaidPages.caption }}
          </p>
        </div>
        <p v-else-if="pack.ga4PaidSearchPages?.notice" class="print-footnote">
          {{ pack.ga4PaidSearchPages.notice }}
        </p>
      </div>

      <!-- GA4 Event Coverage Summary -->
      <div v-if="pack.ga4Events?.mapped && pack.ga4Events.categories.length" class="print-subsection">
        <h3>
          Website conversion event coverage
        </h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Category
              </th>
              <th>
                Status
              </th>
              <th>
                Observed GA4 events
              </th>
              <th class="num">
                Event count
              </th>
              <th class="num">
                GA4 key events
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="cat in pack.ga4Events.categories" :key="cat.key">
              <td>
                {{ cat.label }}
              </td>
              <td>
                {{ formatGa4CategoryStatus(cat.status) }}
              </td>
              <td>
                {{ cat.matchedEventNames.length ? cat.matchedEventNames.join(', ') : 'None observed' }}
              </td>
              <td class="num">
                {{ fmtInt(cat.observedEventCount) }}
              </td>
              <td class="num">
                {{ fmtDec(cat.observedKeyEvents) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="ga4EventsBounded.caption" class="print-bounded-note">
          {{ ga4EventsBounded.caption }}
        </p>
      </div>
    </section>

    <!-- 6. GOOGLE BUSINESS PROFILE (ONLY WHEN OBSERVED) -->
    <section v-if="gbpHasData && gbpSelected && pack.gbp" class="print-chapter print-page-break">
      <h2>
        Google Business Profile
      </h2>
      <p class="print-meta">
        Selected: {{ gbpSelected.start }} – {{ gbpSelected.end }} ({{ gbpSelected.observedDays }}/{{ pack.core.cover.expectedDays }} days with reported activity)
      </p>
      <table class="print-table">
        <thead>
          <tr>
            <th>
              Reporting period
            </th>
            <th class="num">
              Total impr.
            </th>
            <th class="num">
              Search desktop
            </th>
            <th class="num">
              Search mobile
            </th>
            <th class="num">
              Maps desktop
            </th>
            <th class="num">
              Maps mobile
            </th>
            <th class="num">
              Website clicks
            </th>
            <th class="num">
              Calls
            </th>
            <th class="num">
              Directions
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              Selected · {{ gbpSelected.start }} – {{ gbpSelected.end }}
            </td>
            <td class="num">
              {{ fmtInt(gbpSelected.totalImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpSelected.searchDesktopImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpSelected.searchMobileImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpSelected.mapsDesktopImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpSelected.mapsMobileImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpSelected.websiteClicks) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpSelected.callClicks) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpSelected.directionRequests) }}
            </td>
          </tr>
          <tr v-if="gbpPrevious">
            <td>
              Previous · {{ gbpPrevious.start }} – {{ gbpPrevious.end }}
            </td>
            <td class="num">
              {{ fmtInt(gbpPrevious.totalImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpPrevious.searchDesktopImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpPrevious.searchMobileImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpPrevious.mapsDesktopImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpPrevious.mapsMobileImpressions) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpPrevious.websiteClicks) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpPrevious.callClicks) }}
            </td>
            <td class="num">
              {{ fmtInt(gbpPrevious.directionRequests) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="pack.gbp.context.messagesAvailability?.note" class="print-footnote">
        Messages: {{ pack.gbp.context.messagesAvailability.note }}
      </p>
      <div v-if="gbpLocations.rows.length" class="print-subsection">
        <h3>
          Locations
        </h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Location
              </th>
              <th class="num">
                Total impr.
              </th>
              <th class="num">
                Website clicks
              </th>
              <th class="num">
                Calls
              </th>
              <th class="num">
                Directions
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(loc, idx) in gbpLocations.rows" :key="(loc.locationName || 'loc') + idx">
              <td>
                {{ loc.locationName || 'Unnamed location' }}
              </td>
              <td class="num">
                {{ fmtInt(loc.totalImpressions) }}
              </td>
              <td class="num">
                {{ fmtInt(loc.websiteClicks) }}
              </td>
              <td class="num">
                {{ fmtInt(loc.callClicks) }}
              </td>
              <td class="num">
                {{ fmtInt(loc.directionRequests) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="gbpLocations.caption" class="print-bounded-note">
          {{ gbpLocations.caption }}
        </p>
      </div>
    </section>

    <!-- 7. TIKTOK ADS (ONLY WHEN OBSERVED) -->
    <section v-if="tiktokHasData && tiktokSelected && pack.tiktok" class="print-chapter print-page-break">
      <h2>
        TikTok Ads
      </h2>
      <p class="print-meta">
        Selected: {{ tiktokSelected.start }} – {{ tiktokSelected.end }} ({{ tiktokSelected.observedDays }}/{{ pack.core.cover.expectedDays }} days with reported activity)
        <span v-if="tiktokCurrency"> · Currency: {{ tiktokCurrency }}</span>
      </p>
      <p v-if="!tiktokCurrency" class="print-footnote">
        Monetary figures are withheld (“—”) because TikTok account currency metadata is unspecified or mixed.
      </p>
      <table class="print-table">
        <thead>
          <tr>
            <th>
              Reporting period
            </th>
            <th class="num">
              Spend
            </th>
            <th class="num">
              Impressions
            </th>
            <th class="num">
              Clicks
            </th>
            <th class="num">
              Avg. CPC
            </th>
            <th class="num">
              CTR
            </th>
            <th class="num">
              CPM
            </th>
            <th class="num">
              TikTok conv.
            </th>
            <th class="num">
              CPA
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              Selected · {{ tiktokSelected.start }} – {{ tiktokSelected.end }}
            </td>
            <td class="num">
              {{ fmtMoney(tiktokSelected.spend, tiktokCurrency) }}
            </td>
            <td class="num">
              {{ fmtInt(tiktokSelected.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(tiktokSelected.clicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(tiktokSelected.cpc, tiktokCurrency) }}
            </td>
            <td class="num">
              {{ fmtPct(tiktokSelected.ctr) }}
            </td>
            <td class="num">
              {{ fmtMoney(tiktokSelected.cpm, tiktokCurrency) }}
            </td>
            <td class="num">
              {{ fmtDec(tiktokSelected.conversions) }}
            </td>
            <td class="num">
              {{ fmtMoney(tiktokSelected.cpa, tiktokCurrency) }}
            </td>
          </tr>
          <tr v-if="tiktokPrevious">
            <td>
              Previous · {{ tiktokPrevious.start }} – {{ tiktokPrevious.end }}
            </td>
            <td class="num">
              {{ fmtMoney(tiktokPrevious.spend, tiktokCurrency) }}
            </td>
            <td class="num">
              {{ fmtInt(tiktokPrevious.impressions) }}
            </td>
            <td class="num">
              {{ fmtInt(tiktokPrevious.clicks) }}
            </td>
            <td class="num">
              {{ fmtMoney(tiktokPrevious.cpc, tiktokCurrency) }}
            </td>
            <td class="num">
              {{ fmtPct(tiktokPrevious.ctr) }}
            </td>
            <td class="num">
              {{ fmtMoney(tiktokPrevious.cpm, tiktokCurrency) }}
            </td>
            <td class="num">
              {{ fmtDec(tiktokPrevious.conversions) }}
            </td>
            <td class="num">
              {{ fmtMoney(tiktokPrevious.cpa, tiktokCurrency) }}
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="tiktokCampaigns.rows.length" class="print-subsection">
        <h3>
          TikTok campaigns
        </h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Campaign
              </th>
              <th class="num">
                Spend
              </th>
              <th class="num">
                Impressions
              </th>
              <th class="num">
                Clicks
              </th>
              <th class="num">
                CTR
              </th>
              <th class="num">
                TikTok conv.
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(c, idx) in tiktokCampaigns.rows" :key="(c.campaign || 'tt') + idx">
              <td>
                {{ c.campaign || 'Unnamed campaign' }}
              </td>
              <td class="num">
                {{ fmtMoney(c.spend, tiktokCurrency) }}
              </td>
              <td class="num">
                {{ fmtInt(c.impressions) }}
              </td>
              <td class="num">
                {{ fmtInt(c.clicks) }}
              </td>
              <td class="num">
                {{ fmtPct(c.ctr) }}
              </td>
              <td class="num">
                {{ fmtDec(c.conversions) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="tiktokCampaigns.caption" class="print-bounded-note">
          {{ tiktokCampaigns.caption }}
        </p>
      </div>
    </section>

    <!-- EXCLUDED / UNAVAILABLE CHANNEL SECTIONS SUMMARY -->
    <!-- 7b. WEBSITE SHOPPERS & CAMPAIGN ATTRIBUTION (first-party tag + lead intake + Customer 360) -->
    <section v-if="firstPartyModel && hasClientFacingFirstPartyData(firstPartyModel)" class="print-chapter print-page-break print-first-party">
      <ClientReportFirstPartyActivity :model="firstPartyModel" variant="print" />
    </section>

    <section v-if="ownImpressionShare.rows.length" class="print-chapter print-page-break">
      <h2>
        Search Impression Share &amp; Auction Insights
      </h2>
      <div class="print-notice">
        <strong>Competitor Auction Insights not available via API:</strong> Competitor domain shares (overlap rate, position-above rate and outranking share) are not exposed through the Google Ads API and are therefore omitted rather than estimated. Where eligible, your own Google Ads Search Impression Share is reported below.
      </div>
      <div v-if="ownImpressionShare.rows.length" class="print-subsection">
        <h3>
          Own Google Ads Search Impression Share
        </h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>
                Campaign
              </th>
              <th>
                Channel
              </th>
              <th class="num">
                Spend
              </th>
              <th class="num">
                Impressions
              </th>
              <th class="num">
                Own Search IS
              </th>
              <th class="num">
                Budget lost IS
              </th>
              <th class="num">
                Rank lost IS
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in ownImpressionShare.rows" :key="r.campaignId">
              <td>
                {{ r.campaignName }}
              </td>
              <td>
                {{ r.channel }}
              </td>
              <td class="num">
                {{ fmtMoney(r.spend, resolveOwnImpressionShareCurrency(r)) }}
              </td>
              <td class="num">
                {{ fmtInt(r.impressions) }}
              </td>
              <td class="num">
                {{ fmtShare(r.searchImpressionShare) }}
              </td>
              <td class="num">
                {{ fmtShare(r.searchBudgetLostImpressionShare) }}
              </td>
              <td class="num">
                {{ fmtShare(r.searchRankLostImpressionShare) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="ownImpressionShareHasUnverifiedCurrency" class="print-footnote">
          Spend is withheld (“—”) for campaigns whose linked Google Ads account currency metadata is missing or unverified.
        </p>
        <p v-if="ownImpressionShare.caption" class="print-bounded-note">
          {{ ownImpressionShare.caption }}
        </p>
      </div>
      <p v-else class="print-footnote">
        No Search Impression Share rows were returned for this period. Google reports Search Impression Share below 10% as “&lt; 10%”, lost share above 90% as “&gt; 90%”, and omits Performance Max Search Impression Share where eligibility thresholds are not met.
      </p>
    </section>

    <!-- 9. ABOUT GOOGLE ADS ALL CONVERSIONS & LOCAL CONVERSIONS (only when actions were returned) -->
    <section v-if="conversionActions.rows.length" class="print-chapter print-page-break">
      <h2>
        Google Ads Conversions &amp; Local Actions
      </h2>
      <p class="print-meta">
        <strong>Conversions (Primary)</strong> count actions marked “Include in Conversions” for Google Ads bidding. <strong>All Conversions</strong> include Primary conversions plus Secondary actions and <strong>Google-hosted Local Actions</strong> (such as Get Directions, Click-to-Call, Store Visits and local Website Visits).
      </p>
      <table class="print-table">
        <thead>
          <tr>
            <th>
              Conversion action
            </th>
            <th>
              Category
            </th>
            <th>
              Source
            </th>
            <th>
              Goal role
            </th>
            <th>
              Local / hosted
            </th>
            <th>
              Channels
            </th>
            <th class="num">
              Primary
            </th>
            <th class="num">
              All conv.
            </th>
            <th class="num">
              Secondary / local delta
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(a, idx) in conversionActions.rows" :key="a.actionName + idx">
            <td>
              {{ a.actionName }}
            </td>
            <td>
              {{ a.categoryLabel }}
            </td>
            <td>
              {{ a.externalSourceLabel }}
            </td>
            <td>
              {{ a.configuredRoleLabel || '—' }}
            </td>
            <td>
              {{ a.isLocalOrGoogleHosted ? 'Yes' : 'No' }}
            </td>
            <td>
              {{ a.channels.join(', ') }}
            </td>
            <td class="num">
              {{ fmtDec(a.conversions) }}
            </td>
            <td class="num">
              {{ fmtDec(a.allConversions) }}
            </td>
            <td class="num">
              {{ fmtDec(a.nonPrimaryDelta) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="conversionActions.caption" class="print-bounded-note">
        {{ conversionActions.caption }}
      </p>
    </section>

    <!-- 10. BENCHMARKS & METRIC GLOSSARY -->
    <section class="print-chapter print-page-break">
      <h2>
        Benchmarks &amp; Metric Glossary
      </h2>
      <div class="print-notice">
        <strong>Industry benchmarks:</strong> Dated Australian automotive benchmark comparisons are not published for this reporting period and are omitted rather than estimated.
      </div>

      <h3>
        Metric glossary
      </h3>
      <table class="print-table print-table-dense">
        <thead>
          <tr>
            <th>
              Metric / term
            </th>
            <th>
              Category
            </th>
            <th>
              Definition
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="g in pack.core.glossary" :key="g.term">
            <td>
              <strong>{{ g.term }}</strong>
            </td>
            <td>
              {{ g.category }}
            </td>
            <td>
              {{ g.definition }}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  </article>
</template>

<style scoped>
.client-print-pack {
  width: min(100%, 1080px);
  margin: 0 auto;
  background: #ffffff;
  color: #16202a;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12px;
  line-height: 1.45;
  padding: 28px 32px;
  border-radius: 10px;
  box-shadow: 0 10px 30px rgb(15 23 42 / 10%);
}

.print-chapter {
  margin-bottom: 24px;
}

.print-header {
  display: flex;
  flex-wrap: nowrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
  padding-bottom: 14px;
  border-bottom: 2px solid #1e293b;
  margin-bottom: 16px;
}

.print-brand {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  align-items: flex-start;
  gap: 12px;
}

.print-period-box {
  flex: 0 0 auto;
  text-align: right;
  white-space: nowrap;
}

.print-logo {
  width: 44px;
  height: 44px;
  object-fit: contain;
  border-radius: 6px;
}

.print-eyebrow {
  margin: 0;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #475569;
  font-weight: 600;
}

.print-title {
  margin: 2px 0 0;
  font-size: 22px;
  line-height: 1.2;
  color: #0f172a;
}

.print-subtitle {
  margin: 4px 0 0;
  font-size: 11px;
  color: #475569;
}

.print-period-dates {
  font-size: 14px;
  font-weight: 700;
  color: #0f172a;
}

.print-period-meta {
  font-size: 11px;
  color: #475569;
  margin-top: 2px;
}

h2 {
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
  margin: 0 0 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid #cbd5e1;
}

h3 {
  font-size: 12.5px;
  font-weight: 600;
  color: #1e293b;
  margin: 14px 0 6px;
}

.print-meta {
  font-size: 11px;
  color: #475569;
  margin: 0 0 8px;
}

.print-subsection {
  margin-top: 14px;
}

.print-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 8px;
}

.print-kpi-card {
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  padding: 10px;
  background: #f8fafc;
}

.print-kpi-label {
  display: block;
  font-size: 10px;
  color: #475569;
}

.print-kpi-value {
  display: block;
  font-size: 16px;
  color: #0f172a;
  margin-top: 3px;
  font-variant-numeric: tabular-nums;
}

.print-kpi-note {
  display: block;
  font-size: 9.5px;
  color: #64748b;
  margin-top: 2px;
}

.print-table {
  width: 100%;
  border-collapse: collapse;
  margin: 6px 0 8px;
  font-size: 11px;
}

.print-table-dense {
  font-size: 10px;
}

.print-table th,
.print-table td {
  border: 1px solid #cbd5e1;
  padding: 5px 6px;
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}

.print-table th {
  background: #f1f5f9;
  font-weight: 600;
  color: #0f172a;
}

.print-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.print-delta-row td {
  background: #f8fafc;
  font-weight: 600;
}

.print-notice {
  border: 1px solid #cbd5e1;
  border-left: 3px solid #334155;
  background: #f8fafc;
  padding: 8px 10px;
  font-size: 11px;
  margin: 8px 0;
}

.print-bounded-note {
  font-size: 10.5px;
  font-style: italic;
  color: #334155;
  margin: 4px 0 8px;
}

.print-footnote {
  font-size: 10.5px;
  color: #475569;
  margin: 4px 0 8px;
}

.print-coverage-box {
  border: 1px solid #cbd5e1;
  border-left: 3px solid #64748b;
  background: #f8fafc;
  padding: 6px 10px;
  margin: 6px 0 10px;
}

.print-coverage-box .print-footnote {
  margin: 3px 0;
}

.print-list {
  margin: 6px 0 10px;
  padding-left: 18px;
  font-size: 11px;
}

.print-list li {
  margin-bottom: 3px;
}

@media print {
  @page {
    size: A4 landscape;
    margin: 10mm;
  }

  .client-print-pack {
    width: 100%;
    max-width: none;
    margin: 0;
    padding: 0;
    box-shadow: none;
    border-radius: 0;
    font-size: 9pt;
  }

  .print-page-break {
    break-before: page;
    page-break-before: always;
  }

  .print-keywords {
    break-before: page;
    page-break-before: always;
  }

  .print-table-dense th,
  .print-table-dense td {
    padding: 2px 4px;
    line-height: 1.25;
  }

  .print-detail-table th {
    overflow-wrap: normal;
  }

  .print-chapter:last-child {
    margin-bottom: 0;
  }

  .print-table tr,
  .print-kpi-card,
  .print-notice,
  .print-coverage-box {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .print-table thead {
    display: table-header-group;
  }

  .print-cover .print-header {
    padding-bottom: 10px;
    margin-bottom: 10px;
  }

  .print-cover .print-subsection {
    margin-top: 10px;
  }

  .print-cover .print-kpi-card {
    padding: 7px 9px;
  }

  .print-cover .print-table th,
  .print-cover .print-table td {
    padding: 3.5px 6px;
  }
}
</style>
