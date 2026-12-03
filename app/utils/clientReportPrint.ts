/**
 * Pure helpers for the cohesive Full Client Report print pack (`/portal/analytics/report-print`).
 *
 * Guarantees:
 * - Preserves inclusive ISO `startDate` and `endDate` on every linked route and CSV URL.
 * - Bounds print tables deterministically so monthly PDFs stay readable (never dumping
 *   hundreds of search-term rows into print) while explicitly labelling omitted counts and
 *   pointing to the complete dealer-scoped CSV download.
 * - Classifies every walkthrough section truthfully as included or excluded with its reason.
 */

export const CLIENT_REPORT_PRINT_LIMITS = {
  campaigns: 15,
  adGroups: 15,
  keywords: 20,
  ga4Channels: 10,
  paidSearchPages: 20,
  ga4Events: 20,
  gbpLocations: 10,
  impressionShare: 15,
  conversionActions: 25
} as const

export interface BoundedPrintTable<T> {
  rows: T[]
  totalCount: number
  shownCount: number
  truncated: boolean
  omittedCount: number
  caption: string | null
}

export function boundPrintRows<T>(
  rows: T[],
  limit: number,
  entityPluralLabel: string,
  csvLabel: string,
  totalOverride?: number
): BoundedPrintTable<T> {
  const safeLimit = Math.max(1, Math.floor(limit))
  const totalCount = typeof totalOverride === 'number' && totalOverride > rows.length ? totalOverride : rows.length
  const sliced = rows.slice(0, safeLimit)
  const truncated = totalCount > sliced.length
  const omittedCount = Math.max(0, totalCount - sliced.length)
  return {
    rows: sliced,
    totalCount,
    shownCount: sliced.length,
    truncated,
    omittedCount,
    caption: truncated
      ? `Showing top ${sliced.length} of ${totalCount} ${entityPluralLabel} in print. Use ${csvLabel} for the complete dataset.`
      : null
  }
}

type QueryValue = string | string[] | null | undefined

function firstQueryValue(value: QueryValue): string | undefined {
  if (Array.isArray(value)) return value[0]
  return value ?? undefined
}

function formatDateISO(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-')
}

function validDate(value: QueryValue, fallback: string): string {
  const candidate = firstQueryValue(value)
  return candidate && /^\d{4}-\d{2}-\d{2}$/.test(candidate) ? candidate : fallback
}

export interface ClientReportPrintQuery {
  startDate: string
  endDate: string
  ga4PropertyId?: string
  /** Graphical report. Absent on the standard print route. */
  view?: 'visual'
}

export function normalizeClientReportPrintQuery(
  query: Record<string, QueryValue>,
  now = new Date()
): ClientReportPrintQuery {
  const thirtyDaysAgo = new Date(now)
  thirtyDaysAgo.setDate(now.getDate() - 30)

  const rawStart = validDate(query.startDate, formatDateISO(thirtyDaysAgo))
  const rawEnd = validDate(query.endDate, formatDateISO(now))
  const startDate = rawStart <= rawEnd ? rawStart : rawEnd
  const endDate = rawStart <= rawEnd ? rawEnd : rawStart

  const rawPropertyId = firstQueryValue(query.ga4PropertyId)?.trim()
  const ga4PropertyId = rawPropertyId && /^\d+$/.test(rawPropertyId) ? rawPropertyId : undefined
  const view = firstQueryValue(query.view) === 'visual' ? 'visual' as const : undefined

  return { startDate, endDate, ga4PropertyId, ...(view ? { view } : {}) }
}

export function isClientReportVisualView(query: Record<string, QueryValue>): boolean {
  return firstQueryValue(query.view) === 'visual'
}

export function buildClientReportPrintUrl(opts: ClientReportPrintQuery): string {
  const params = new URLSearchParams({
    startDate: opts.startDate,
    endDate: opts.endDate
  })
  if (opts.ga4PropertyId) params.set('ga4PropertyId', opts.ga4PropertyId)
  if (opts.view === 'visual') params.set('view', 'visual')
  return `/portal/analytics/report-print?${params.toString()}`
}

export function buildClientReportBackUrl(opts: { startDate: string, endDate: string }): string {
  return `/portal/analytics/report?${new URLSearchParams({
    startDate: opts.startDate,
    endDate: opts.endDate
  }).toString()}`
}

export interface CompleteCsvLinks {
  reportSummary: string
  conversionActions: string
  glossary: string
  googlePmaxTotals: string
  googlePmaxCampaigns: string
  googlePmaxDaily: string
  googleSearchTotals: string
  googleSearchCampaigns: string
  googleSearchDaily: string
  googleSearchAdGroups: string
  googleSearchKeywords: string
  googleSearchTerms: string
  metaTotals: string
  metaCampaigns: string
  metaDaily: string
  ga4Totals: string
  ga4Channels: string
  ga4Daily: string
  paidSearchPages: string
  ga4Events: string
  gbpTotals: string
  gbpLocations: string
  gbpDaily: string
  tiktokTotals: string
  tiktokCampaigns: string
  tiktokDaily: string
}

export function buildCompleteCsvLinks(
  startDate: string,
  endDate: string,
  ga4PropertyId?: string
): CompleteCsvLinks {
  const qs = (base: string, extra: Record<string, string | undefined>) => {
    const params = new URLSearchParams({ startDate, endDate })
    for (const [k, v] of Object.entries(extra)) {
      if (v) params.set(k, v)
    }
    params.set('format', 'csv')
    return `${base}?${params.toString()}`
  }

  return {
    reportSummary: qs('/api/portal/analytics/client-report', { section: 'summary' }),
    conversionActions: qs('/api/portal/analytics/client-report', { section: 'conversionActions' }),
    glossary: qs('/api/portal/analytics/client-report', { section: 'glossary' }),
    googlePmaxTotals: qs('/api/portal/analytics/google-campaign-report', { channel: 'PERFORMANCE_MAX', level: 'Total' }),
    googlePmaxCampaigns: qs('/api/portal/analytics/google-campaign-report', { channel: 'PERFORMANCE_MAX', level: 'Campaign' }),
    googlePmaxDaily: qs('/api/portal/analytics/google-campaign-report', { channel: 'PERFORMANCE_MAX', level: 'Day' }),
    googleSearchTotals: qs('/api/portal/analytics/google-campaign-report', { channel: 'SEARCH', level: 'Total' }),
    googleSearchCampaigns: qs('/api/portal/analytics/google-campaign-report', { channel: 'SEARCH', level: 'Campaign' }),
    googleSearchDaily: qs('/api/portal/analytics/google-campaign-report', { channel: 'SEARCH', level: 'Day' }),
    googleSearchAdGroups: qs('/api/portal/analytics/google-campaign-detail', { channel: 'SEARCH', detail: 'adGroups' }),
    googleSearchKeywords: qs('/api/portal/analytics/google-campaign-detail', { channel: 'SEARCH', detail: 'keywords' }),
    googleSearchTerms: qs('/api/portal/analytics/google-campaign-detail', { channel: 'SEARCH', detail: 'searchTerms' }),
    metaTotals: qs('/api/portal/analytics/meta-campaign-report', { level: 'Total' }),
    metaCampaigns: qs('/api/portal/analytics/meta-campaign-report', { level: 'Campaign' }),
    metaDaily: qs('/api/portal/analytics/meta-campaign-report', { level: 'Day' }),
    ga4Totals: qs('/api/portal/analytics/ga4-report', { scope: 'all', level: 'Total', propertyId: ga4PropertyId }),
    ga4Channels: qs('/api/portal/analytics/ga4-report', { scope: 'all', level: 'Channel', propertyId: ga4PropertyId }),
    ga4Daily: qs('/api/portal/analytics/ga4-report', { scope: 'all', level: 'Day', propertyId: ga4PropertyId }),
    paidSearchPages: qs('/api/portal/analytics/ga4-dimensions', { scope: 'paid_search', dimension: 'pagePath', propertyId: ga4PropertyId }),
    ga4Events: qs('/api/portal/analytics/ga4-events', { scope: 'all', propertyId: ga4PropertyId }),
    gbpTotals: qs('/api/portal/analytics/gbp-report', { level: 'Total' }),
    gbpLocations: qs('/api/portal/analytics/gbp-report', { level: 'Location' }),
    gbpDaily: qs('/api/portal/analytics/gbp-report', { level: 'Day' }),
    tiktokTotals: qs('/api/portal/analytics/tiktok-campaign-report', { level: 'Total' }),
    tiktokCampaigns: qs('/api/portal/analytics/tiktok-campaign-report', { level: 'Campaign' }),
    tiktokDaily: qs('/api/portal/analytics/tiktok-campaign-report', { level: 'Day' })
  }
}

export interface PrintSectionAvailability {
  key: string
  label: string
  included: boolean
  statusLabel: string
  reason: string
  completeCsvUrl?: string
}

export interface DateRangeBound {
  start: string
  end: string
}

export interface GoogleChannelDayCoverage {
  expectedDays: number
  observedDaysCount: number
  receiptedZeroDaysCount: number
  unexplainedMissingDaysCount: number
  accountedDaysCount: number
  hasDailyBreakdown: boolean
  clippedReceipts: DateRangeBound[]
  clippedReceiptLabels: string[]
  receiptedZeroRanges: string[]
  unexplainedMissingRanges: string[]
}

function mergeIsoDayRanges(days: string[]): string[] {
  if (!days.length) return []
  const sorted = [...new Set(days)].sort()
  const ranges: Array<{ first: string, last: string }> = []
  for (const day of sorted) {
    const prev = ranges.at(-1)
    if (prev && Date.parse(`${day}T00:00:00Z`) - Date.parse(`${prev.last}T00:00:00Z`) === 86_400_000) {
      prev.last = day
    } else {
      ranges.push({ first: day, last: day })
    }
  }
  return ranges.map(r => r.first === r.last ? r.first : `${r.first} – ${r.last}`)
}

/**
 * Clip source receipt ranges strictly to `[startDate, endDate]` and merge any
 * overlapping/adjacent ranges. Ensures previous-period receipts never bleed
 * into selected-period coverage or disclosures.
 */
export function clipReceiptRanges(
  startDate: string,
  endDate: string,
  receipts: readonly DateRangeBound[] | null | undefined
): DateRangeBound[] {
  if (!receipts?.length) return []
  const clipped: DateRangeBound[] = []
  for (const r of receipts) {
    if (!r?.start || !r?.end) continue
    const start = r.start > startDate ? r.start : startDate
    const end = r.end < endDate ? r.end : endDate
    if (start <= end) clipped.push({ start, end })
  }
  clipped.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))
  const merged: DateRangeBound[] = []
  for (const r of clipped) {
    const last = merged.at(-1)
    if (last && Date.parse(`${r.start}T00:00:00Z`) <= Date.parse(`${last.end}T00:00:00Z`) + 86_400_000) {
      if (r.end > last.end) last.end = r.end
    } else {
      merged.push({ ...r })
    }
  }
  return merged
}

/**
 * Classify every selected-period calendar day for a Google Ads channel into:
 * 1. Stored delivery days (channel has stored campaign rows on that date),
 * 2. Linked-account confirmed zero-delivery days (unobserved for this channel,
 *    covered by a selected-period clipped linked-account receipt), and
 * 3. Unexplained missing days (neither stored rows nor a zero-delivery receipt).
 */
export function computeGoogleDayCoverage(
  startDate: string,
  endDate: string,
  observedDayList: Iterable<string>,
  observedDaysFallback: number,
  receipts: readonly DateRangeBound[] | null | undefined
): GoogleChannelDayCoverage {
  const clippedReceipts = clipReceiptRanges(startDate, endDate, receipts)
  const clippedReceiptLabels = clippedReceipts.map(r => r.start === r.end ? r.start : `${r.start} – ${r.end}`)

  const allDays: string[] = []
  for (let t = Date.parse(`${startDate}T00:00:00Z`); t <= Date.parse(`${endDate}T00:00:00Z`); t += 86_400_000) {
    allDays.push(new Date(t).toISOString().slice(0, 10))
  }
  const expectedDays = allDays.length

  const observedSet = new Set<string>()
  for (const d of observedDayList) {
    if (d && d >= startDate && d <= endDate) observedSet.add(d)
  }

  // If a payload supplies Total observedDays > 0 without Day-level rows, avoid misclassifying every day as missing.
  if (observedSet.size === 0 && observedDaysFallback > 0) {
    const clampedObserved = Math.min(expectedDays, Math.max(0, Math.round(observedDaysFallback)))
    return {
      expectedDays,
      observedDaysCount: clampedObserved,
      receiptedZeroDaysCount: 0,
      unexplainedMissingDaysCount: Math.max(0, expectedDays - clampedObserved),
      accountedDaysCount: clampedObserved,
      hasDailyBreakdown: false,
      clippedReceipts,
      clippedReceiptLabels,
      receiptedZeroRanges: [],
      unexplainedMissingRanges: []
    }
  }

  const receiptedZeroDays: string[] = []
  const unexplainedMissingDays: string[] = []

  for (const day of allDays) {
    if (observedSet.has(day)) continue
    const coveredByReceipt = clippedReceipts.some(r => day >= r.start && day <= r.end)
    if (coveredByReceipt) {
      receiptedZeroDays.push(day)
    } else {
      unexplainedMissingDays.push(day)
    }
  }

  const observedDaysCount = observedSet.size
  const receiptedZeroDaysCount = receiptedZeroDays.length
  const unexplainedMissingDaysCount = unexplainedMissingDays.length

  return {
    expectedDays,
    observedDaysCount,
    receiptedZeroDaysCount,
    unexplainedMissingDaysCount,
    accountedDaysCount: observedDaysCount + receiptedZeroDaysCount,
    hasDailyBreakdown: true,
    clippedReceipts,
    clippedReceiptLabels,
    receiptedZeroRanges: mergeIsoDayRanges(receiptedZeroDays),
    unexplainedMissingRanges: mergeIsoDayRanges(unexplainedMissingDays)
  }
}

export function computeMissingDateRanges(
  startDate: string,
  endDate: string,
  observedDays: Iterable<string>
): string[] {
  const observed = new Set(observedDays)
  const ranges: Array<{ first: string, last: string }> = []
  let inGap = false
  for (let t = Date.parse(`${startDate}T00:00:00Z`); t <= Date.parse(`${endDate}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10)
    if (observed.has(day)) {
      inGap = false
    } else if (inGap) {
      ranges[ranges.length - 1]!.last = day
    } else {
      ranges.push({ first: day, last: day })
      inGap = true
    }
  }
  return ranges.map(r => r.first === r.last ? r.first : `${r.first} – ${r.last}`)
}

export function formatRelativeChange(current: number | null | undefined, previous: number | null | undefined): string {
  if (current == null || previous == null || previous === 0) return '—'
  const change = ((current - previous) / previous) * 100
  return `${change > 0 ? '+' : ''}${change.toFixed(1)}%`
}
