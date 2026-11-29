/**
 * Dealer-scoped GA4 & Paid Search GA4 reporting helpers.
 *
 * Truthfulness rules:
 * - Period-unique users (`totalUsers`) MUST come from a compatible GA4 Data API
 *   period aggregate (no `date` dimension) for a single property. Never sum daily
 *   `total_users` rows into a period-unique user count.
 * - Across multiple mapped properties, users cannot be deduplicated across
 *   properties; callers must select a single property for period-unique users
 *   and Paid Search page-path views.
 * - Missing dates stay null/blank, never zero.
 * - Event category matching (vehicle enquiry, finance, phone click, form submit)
 *   is explicitly tagged as a transparent name-matched heuristic alongside real
 *   GA4 Admin key-event definitions.
 */
import { createError } from 'h3'
import { ofetch } from 'ofetch'
import { queryRows } from '~~/server/utils/db'
import { withGa4Retry } from '~~/server/utils/ga4Client'
import type { MapRow } from '~~/server/utils/ga4Sync'

const GA4_DATA_BASE = 'https://analyticsdata.googleapis.com/v1beta'
const GA4_ADMIN_BASE = 'https://analyticsadmin.googleapis.com/v1beta'
const GA4_HTTP_TIMEOUT_MS = 20_000

export const GA4_PAID_SEARCH_CHANNEL = 'Paid Search'

export const GA4_PAID_SEARCH_FILTER = {
  filter: {
    fieldName: 'sessionDefaultChannelGroup',
    stringFilter: {
      matchType: 'EXACT',
      value: GA4_PAID_SEARCH_CHANNEL
    }
  }
} as const

export type Ga4ReportScope = 'all' | 'paid_search'

export const GA4_REPORT_DIMENSIONS = {
  pagePath: {
    apiName: 'pagePath',
    label: 'Page path',
    storedType: null,
    primarySort: 'screenPageViews'
  },
  sourceMedium: {
    apiName: 'sessionSourceMedium',
    label: 'Source / Medium',
    storedType: 'sourceMedium',
    primarySort: 'sessions'
  },
  campaign: {
    apiName: 'sessionCampaignName',
    label: 'Campaign',
    storedType: 'campaign',
    primarySort: 'sessions'
  },
  landingPage: {
    apiName: 'landingPagePlusQueryString',
    label: 'Landing page',
    storedType: 'landingPage',
    primarySort: 'sessions'
  },
  device: {
    apiName: 'deviceCategory',
    label: 'Device',
    storedType: 'device',
    primarySort: 'sessions'
  },
  country: {
    apiName: 'country',
    label: 'Country',
    storedType: 'country',
    primarySort: 'sessions'
  }
} as const

export type Ga4ReportDimensionKey = keyof typeof GA4_REPORT_DIMENSIONS

export interface DealerGa4PropertyRow extends MapRow {
  property_display_name: string | null
  dimension_synced_at: string | null
  connection_status: string
  account_name: string | null
  last_run_at: string | null
  last_success_at: string | null
  last_error: string | null
}

export interface PublicGa4Property {
  propertyId: string
  displayName: string
  connectionStatus: string
  accountName: string | null
  dimensionSyncedAt: string | null
  lastSyncRunAt: string | null
  lastSyncSuccessAt: string | null
  lastSyncError: string | null
  timeZone?: string | null
  currencyCode?: string | null
}

export interface Ga4PeriodMetrics {
  periodUniqueUsers: number | null
  newUsers: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null // percentage 0..100
  avgSessionDuration: number | null // seconds
  keyEvents: number | null
  screenPageViews: number | null
}

export interface Ga4ChannelLiveRow extends Ga4PeriodMetrics {
  channel: string
}

export interface Ga4DimensionLiveRow {
  dimensionValue: string
  screenPageViews: number | null
  periodUniqueUsers: number | null
  newUsers: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null // percentage 0..100
  avgSessionDuration: number | null // seconds
  keyEvents: number | null
}

export interface Ga4KeyEventDefinition {
  eventName: string
  countingMethod: string | null
  custom: boolean
  deletable: boolean | null
  createTime: string | null
}

export interface Ga4ObservedEvent {
  eventName: string
  eventCount: number
  keyEvents: number | null
  periodUniqueUsers: number | null
  eventValue: number
  observedDays: number | null
}

export type DealerEventCategoryKey = 'vehicle_enquiry' | 'finance' | 'phone_click' | 'form_submit'

export type Ga4EventCoverageStatus
  = | 'configured_and_observed'
    | 'configured_zero_observed'
    | 'observed_not_key_event'
    | 'observed_definition_unknown'

export interface Ga4MergedEventRow {
  eventName: string
  isConfiguredKeyEvent: boolean | null
  countingMethod: string | null
  isCustomKeyEvent: boolean | null
  coverageStatus: Ga4EventCoverageStatus
  categoryMatch: DealerEventCategoryKey | null
  eventCount: number
  keyEvents: number | null
  periodUniqueUsers: number | null
  eventValue: number
  observedDays: number | null
}

export interface DealerEventCategoryCoverage {
  key: DealerEventCategoryKey
  label: string
  matchedEventNames: string[]
  configuredKeyEventNames: string[]
  observedEventCount: number
  observedKeyEvents: number | null
  status: 'configured_and_observed' | 'observed_unconfigured' | 'configured_not_observed' | 'none_matched'
}

export interface Ga4PropertyMetadata {
  displayName: string | null
  timeZone: string | null
  currencyCode: string | null
}

interface RawGa4ReportResponse {
  rowCount?: number
  rows?: Array<{
    dimensionValues?: Array<{ value?: string }>
    metricValues?: Array<{ value?: string }>
  }>
}

const DAY_MS = 86_400_000

/**
 * Compute the comparison period matching `previousReportStartSql`:
 * - One full calendar month compares with the full preceding calendar month.
 * - Any other range compares with the same number of immediately preceding days.
 */
export function computeComparisonWindow(
  startDate: string,
  endDate: string
): { prevStart: string, prevEnd: string, isFullCalendarMonth: boolean } {
  const [sy, sm, sd] = startDate.split('-').map(Number)
  const [ey, em, ed] = endDate.split('-').map(Number)
  const lastDayOfEndMonth = new Date(Date.UTC(ey!, em!, 0)).getUTCDate()
  const isFullCalendarMonth = sy === ey && sm === em && sd === 1 && ed === lastDayOfEndMonth

  const startMs = Date.UTC(sy!, sm! - 1, sd!)
  const endMs = Date.UTC(ey!, em! - 1, ed!)
  const prevEnd = new Date(startMs - DAY_MS).toISOString().slice(0, 10)

  if (isFullCalendarMonth) {
    const prevMonthStart = new Date(Date.UTC(sy!, sm! - 2, 1)).toISOString().slice(0, 10)
    return { prevStart: prevMonthStart, prevEnd, isFullCalendarMonth: true }
  }

  const spanDays = Math.round((endMs - startMs) / DAY_MS) + 1
  const prevStart = new Date(startMs - spanDays * DAY_MS).toISOString().slice(0, 10)
  return { prevStart, prevEnd, isFullCalendarMonth: false }
}

/** Enumerate every inclusive ISO calendar date in `[startDate, endDate]`. */
export function enumerateDates(startDate: string, endDate: string): string[] {
  const dates: string[] = []
  const startMs = Date.parse(`${startDate}T00:00:00Z`)
  const endMs = Date.parse(`${endDate}T00:00:00Z`)
  for (let t = startMs; t <= endMs; t += DAY_MS) {
    dates.push(new Date(t).toISOString().slice(0, 10))
  }
  return dates
}

/** Group dates missing from `observedDates` into contiguous readable ranges. */
export function computeMissingDateRanges(
  startDate: string,
  endDate: string,
  observedDates: Iterable<string>
): string[] {
  const observed = new Set(observedDates)
  const ranges: Array<{ first: string, last: string }> = []
  let inGap = false
  for (const day of enumerateDates(startDate, endDate)) {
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

export function sanitizePublicProperty(
  row: DealerGa4PropertyRow,
  meta?: Ga4PropertyMetadata | null
): PublicGa4Property {
  return {
    propertyId: row.property_id,
    displayName: meta?.displayName || row.property_display_name || `GA4 Property ${row.property_id}`,
    connectionStatus: row.connection_status,
    accountName: row.account_name,
    dimensionSyncedAt: row.dimension_synced_at,
    lastSyncRunAt: row.last_run_at,
    lastSyncSuccessAt: row.last_success_at,
    lastSyncError: row.last_error,
    timeZone: meta?.timeZone ?? null,
    currencyCode: meta?.currencyCode ?? null
  }
}

/** Load GA4 property mappings strictly for the authenticated dealer. */
export async function loadDealerGa4Properties(clientId: string): Promise<DealerGa4PropertyRow[]> {
  return queryRows<DealerGa4PropertyRow>(
    `SELECT m.property_id, m.client_id, m.connection_id,
            m.property_display_name, m.dimension_synced_at,
            c.status AS connection_status, c.account_name,
            c.access_token, c.refresh_token, c.token_expires_at,
            s.last_run_at, s.last_success_at, s.last_error
     FROM ga4_property_map m
     JOIN social_connections c ON c.id = m.connection_id AND c.platform = 'ga4'
     LEFT JOIN ga4_sync_status s ON s.connection_id = m.connection_id
     WHERE m.client_id = $1
     ORDER BY COALESCE(m.property_display_name, m.property_id) ASC`,
    [clientId]
  )
}

/**
 * Resolve which mapped properties to report on. Rejects any `requestedPropertyId`
 * not owned by the authenticated client before any provider or data lookup.
 */
export function resolveSelectedGa4Properties(
  mapped: DealerGa4PropertyRow[],
  requestedPropertyId?: string
): {
  activeProperties: DealerGa4PropertyRow[]
  selectedPropertyId: string | null
  singleProperty: DealerGa4PropertyRow | null
  isMultiPropertyRollup: boolean
} {
  if (requestedPropertyId) {
    const match = mapped.find(p => p.property_id === requestedPropertyId)
    if (!match) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Requested GA4 property is not mapped to this client'
      })
    }
    return {
      activeProperties: [match],
      selectedPropertyId: match.property_id,
      singleProperty: match,
      isMultiPropertyRollup: false
    }
  }
  if (mapped.length === 1) {
    return {
      activeProperties: mapped,
      selectedPropertyId: mapped[0]!.property_id,
      singleProperty: mapped[0]!,
      isMultiPropertyRollup: false
    }
  }
  return {
    activeProperties: mapped,
    selectedPropertyId: null,
    singleProperty: null,
    isMultiPropertyRollup: mapped.length > 1
  }
}

export function buildUnmappedPrerequisites(): string[] {
  return [
    'Grant an active agency GA4 OAuth connection read access to the dealer’s production GA4 property.',
    'Map the production GA4 property to this dealer in GA4 property mappings (excluding staging or unrelated franchise properties).',
    'Run the GA4 daily channel and dimension sync to populate historical coverage.'
  ]
}

const PERIOD_SUMMARY_METRICS = [
  'totalUsers',
  'newUsers',
  'sessions',
  'engagedSessions',
  'engagementRate',
  'averageSessionDuration',
  'keyEvents',
  'screenPageViews'
] as const

function parsePeriodMetrics(metricValues?: Array<{ value?: string }>): Ga4PeriodMetrics {
  const num = (i: number) => Number(metricValues?.[i]?.value ?? 0)
  return {
    periodUniqueUsers: num(0),
    newUsers: num(1),
    sessions: num(2),
    engagedSessions: num(3),
    engagementRate: num(4) * 100,
    avgSessionDuration: num(5),
    keyEvents: num(6),
    screenPageViews: num(7)
  }
}

function emptyZeroPeriodMetrics(): Ga4PeriodMetrics {
  return {
    periodUniqueUsers: 0,
    newUsers: 0,
    sessions: 0,
    engagedSessions: 0,
    engagementRate: null,
    avgSessionDuration: null,
    keyEvents: 0,
    screenPageViews: 0
  }
}

/**
 * Fetch period-unique totals for Selected and Previous windows (and channel
 * breakdown when `scope === 'all'`) directly from GA4 Data API `batchRunReports`.
 */
export async function fetchGa4LivePeriodSummary(
  propertyId: string,
  accessToken: string,
  opts: {
    startDate: string
    endDate: string
    prevStart: string
    prevEnd: string
    scope: Ga4ReportScope
  }
): Promise<{
  selected: Ga4PeriodMetrics
  previous: Ga4PeriodMetrics
  channels: Ga4ChannelLiveRow[] | null
}> {
  const dimensionFilter = opts.scope === 'paid_search' ? GA4_PAID_SEARCH_FILTER : undefined
  const requests: Record<string, unknown>[] = [
    {
      metrics: PERIOD_SUMMARY_METRICS.map(name => ({ name })),
      dateRanges: [
        { startDate: opts.startDate, endDate: opts.endDate },
        { startDate: opts.prevStart, endDate: opts.prevEnd }
      ],
      ...(dimensionFilter ? { dimensionFilter } : {})
    }
  ]

  if (opts.scope === 'all') {
    requests.push({
      dimensions: [{ name: 'sessionDefaultChannelGroup' }],
      metrics: PERIOD_SUMMARY_METRICS.map(name => ({ name })),
      dateRanges: [{ startDate: opts.startDate, endDate: opts.endDate }],
      orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
      limit: 100
    })
  }

  const resp = await withGa4Retry(() =>
    ofetch<{ reports?: RawGa4ReportResponse[] }>(
      `${GA4_DATA_BASE}/properties/${propertyId}:batchRunReports`,
      {
        method: 'POST',
        timeout: GA4_HTTP_TIMEOUT_MS,
        headers: { Authorization: `Bearer ${accessToken}` },
        body: { requests }
      }
    )
  )

  // GA4 returns date_range_0 and date_range_1 in arbitrary order; key by dimension value.
  const summaryRows = resp.reports?.[0]?.rows || []
  let selected = emptyZeroPeriodMetrics()
  let previous = emptyZeroPeriodMetrics()
  for (const row of summaryRows) {
    const rangeTag = row.dimensionValues?.[0]?.value
    if (rangeTag === 'date_range_0' || (!rangeTag && summaryRows.length === 1)) {
      selected = parsePeriodMetrics(row.metricValues)
    } else if (rangeTag === 'date_range_1') {
      previous = parsePeriodMetrics(row.metricValues)
    }
  }

  let channels: Ga4ChannelLiveRow[] | null = null
  if (opts.scope === 'all' && resp.reports?.[1]) {
    channels = (resp.reports[1].rows || []).map(row => ({
      channel: row.dimensionValues?.[0]?.value || '(not set)',
      ...parsePeriodMetrics(row.metricValues)
    }))
  }

  return { selected, previous, channels }
}

/** Best-effort property timezone & currency lookup via GA4 Admin API. */
export async function fetchGa4PropertyMetadata(
  propertyId: string,
  accessToken: string
): Promise<Ga4PropertyMetadata | null> {
  try {
    const resp = await ofetch<{ displayName?: string, timeZone?: string, currencyCode?: string }>(
      `${GA4_ADMIN_BASE}/properties/${propertyId}`,
      {
        timeout: 10_000,
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    )
    return {
      displayName: resp.displayName ?? null,
      timeZone: resp.timeZone ?? null,
      currencyCode: resp.currencyCode ?? null
    }
  } catch {
    return null
  }
}

const PAGE_PATH_METRICS = [
  'screenPageViews',
  'totalUsers',
  'sessions',
  'engagedSessions',
  'engagementRate',
  'averageSessionDuration',
  'keyEvents'
] as const

const SESSION_DIM_METRICS = [
  'sessions',
  'totalUsers',
  'newUsers',
  'engagedSessions',
  'engagementRate',
  'averageSessionDuration',
  'screenPageViews',
  'keyEvents'
] as const

export const GA4_LIVE_DIMENSION_LIMIT = 1000

/**
 * Fetch ranked dimension rows (including Paid Search `pagePath` + `screenPageViews`)
 * directly from the GA4 Data API so period-unique users and views are accurate.
 */
export async function fetchGa4LiveDimensionReport(
  propertyId: string,
  accessToken: string,
  opts: {
    dimension: Ga4ReportDimensionKey
    scope: Ga4ReportScope
    startDate: string
    endDate: string
    limit?: number
  }
): Promise<{ rows: Ga4DimensionLiveRow[], apiRowCount: number, truncated: boolean }> {
  const def = GA4_REPORT_DIMENSIONS[opts.dimension]
  const isPagePath = opts.dimension === 'pagePath'
  const metrics = isPagePath ? PAGE_PATH_METRICS : SESSION_DIM_METRICS
  const limit = opts.limit ?? GA4_LIVE_DIMENSION_LIMIT

  const body: Record<string, unknown> = {
    dimensions: [{ name: def.apiName }],
    metrics: metrics.map(name => ({ name })),
    dateRanges: [{ startDate: opts.startDate, endDate: opts.endDate }],
    orderBys: [
      { metric: { metricName: def.primarySort }, desc: true },
      { dimension: { dimensionName: def.apiName }, desc: false }
    ],
    limit
  }

  if (opts.scope === 'paid_search') {
    body.dimensionFilter = GA4_PAID_SEARCH_FILTER
  }

  const resp = await withGa4Retry(() =>
    ofetch<RawGa4ReportResponse>(
      `${GA4_DATA_BASE}/properties/${propertyId}:runReport`,
      {
        method: 'POST',
        timeout: GA4_HTTP_TIMEOUT_MS,
        headers: { Authorization: `Bearer ${accessToken}` },
        body
      }
    )
  )

  const rows: Ga4DimensionLiveRow[] = (resp.rows || []).map((row) => {
    const m = (i: number) => Number(row.metricValues?.[i]?.value ?? 0)
    const dimensionValue = row.dimensionValues?.[0]?.value || '(not set)'
    if (isPagePath) {
      return {
        dimensionValue,
        screenPageViews: m(0),
        periodUniqueUsers: m(1),
        newUsers: null,
        sessions: m(2),
        engagedSessions: m(3),
        engagementRate: m(4) * 100,
        avgSessionDuration: m(5),
        keyEvents: m(6)
      }
    }
    return {
      dimensionValue,
      sessions: m(0),
      periodUniqueUsers: m(1),
      newUsers: m(2),
      engagedSessions: m(3),
      engagementRate: m(4) * 100,
      avgSessionDuration: m(5),
      screenPageViews: m(6),
      keyEvents: m(7)
    }
  })

  const apiRowCount = typeof resp.rowCount === 'number' ? resp.rowCount : rows.length
  return {
    rows,
    apiRowCount,
    truncated: apiRowCount > rows.length
  }
}

/** Fetch configured Key Event definitions from the GA4 Admin API. */
export async function fetchGa4KeyEventDefinitions(
  propertyId: string,
  accessToken: string
): Promise<Ga4KeyEventDefinition[]> {
  const out: Ga4KeyEventDefinition[] = []
  let pageToken = ''
  for (let page = 0; page < 5; page++) {
    const query = pageToken
      ? `?pageSize=200&pageToken=${encodeURIComponent(pageToken)}`
      : '?pageSize=200'
    const resp = await withGa4Retry(() =>
      ofetch<{
        keyEvents?: Array<{
          eventName?: string
          countingMethod?: string
          custom?: boolean
          deletable?: boolean
          createTime?: string
        }>
        nextPageToken?: string
      }>(
        `${GA4_ADMIN_BASE}/properties/${propertyId}/keyEvents${query}`,
        {
          timeout: GA4_HTTP_TIMEOUT_MS,
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      )
    )
    for (const item of resp.keyEvents || []) {
      if (!item.eventName) continue
      out.push({
        eventName: item.eventName,
        countingMethod: item.countingMethod ?? null,
        custom: Boolean(item.custom),
        deletable: item.deletable ?? null,
        createTime: item.createTime ?? null
      })
    }
    if (!resp.nextPageToken) break
    pageToken = resp.nextPageToken
  }
  return out
}

/** Fetch live period-level event counts & key-event counts from GA4 Data API. */
export async function fetchGa4LiveEvents(
  propertyId: string,
  accessToken: string,
  opts: {
    startDate: string
    endDate: string
    scope: Ga4ReportScope
    limit?: number
  }
): Promise<{ rows: Ga4ObservedEvent[], apiRowCount: number, truncated: boolean }> {
  const body: Record<string, unknown> = {
    dimensions: [{ name: 'eventName' }],
    metrics: [
      { name: 'eventCount' },
      { name: 'totalUsers' },
      { name: 'keyEvents' },
      { name: 'eventValue' }
    ],
    dateRanges: [{ startDate: opts.startDate, endDate: opts.endDate }],
    orderBys: [
      { metric: { metricName: 'eventCount' }, desc: true },
      { dimension: { dimensionName: 'eventName' }, desc: false }
    ],
    limit: opts.limit ?? 500
  }
  if (opts.scope === 'paid_search') {
    body.dimensionFilter = GA4_PAID_SEARCH_FILTER
  }

  const resp = await withGa4Retry(() =>
    ofetch<RawGa4ReportResponse>(
      `${GA4_DATA_BASE}/properties/${propertyId}:runReport`,
      {
        method: 'POST',
        timeout: GA4_HTTP_TIMEOUT_MS,
        headers: { Authorization: `Bearer ${accessToken}` },
        body
      }
    )
  )

  const rows: Ga4ObservedEvent[] = (resp.rows || []).map(row => ({
    eventName: row.dimensionValues?.[0]?.value || '(not set)',
    eventCount: Number(row.metricValues?.[0]?.value ?? 0),
    periodUniqueUsers: Number(row.metricValues?.[1]?.value ?? 0),
    keyEvents: Number(row.metricValues?.[2]?.value ?? 0),
    eventValue: Number(row.metricValues?.[3]?.value ?? 0),
    observedDays: null
  }))
  const apiRowCount = typeof resp.rowCount === 'number' ? resp.rowCount : rows.length
  return {
    rows,
    apiRowCount,
    truncated: apiRowCount > rows.length
  }
}

/**
 * Transparent name-based classification for dealer conversion coverage review.
 * Never overrides GA4's own configured key-event definitions.
 */
export function classifyDealerEventCategory(eventName: string): DealerEventCategoryKey | null {
  const normalized = eventName.trim().toLowerCase()
  if (!normalized) return null
  if (/finance|loan|repayment|credit/.test(normalized)) return 'finance'
  if (/phone|call|tel\b|click_to_call/.test(normalized)) return 'phone_click'
  if (/enquir|inquir|test.?drive|trade.?in|valuation|book.?service|stock.*offer|make.?an.?offer|vehicle.*lead|generate_lead/.test(normalized)) {
    return 'vehicle_enquiry'
  }
  if (/form.?submit|submit.?form|\bform\b/.test(normalized) && !/form_start/.test(normalized)) {
    return 'form_submit'
  }
  return null
}

const CATEGORY_LABELS: Array<{ key: DealerEventCategoryKey, label: string }> = [
  { key: 'vehicle_enquiry', label: 'Vehicle / stock enquiry' },
  { key: 'finance', label: 'Finance' },
  { key: 'phone_click', label: 'Phone / call click' },
  { key: 'form_submit', label: 'Form submission' }
]

/** Merge GA4 Admin key-event definitions with observed events and compute category coverage. */
export function buildEventCoverageSummary(
  definitions: Ga4KeyEventDefinition[] | null,
  observedEvents: Ga4ObservedEvent[],
  observedDaysByEvent?: Map<string, number>
): {
  events: Ga4MergedEventRow[]
  categories: DealerEventCategoryCoverage[]
} {
  const defByName = new Map<string, Ga4KeyEventDefinition>()
  if (definitions) {
    for (const d of definitions) defByName.set(d.eventName, d)
  }

  const obsByName = new Map<string, Ga4ObservedEvent>()
  for (const o of observedEvents) obsByName.set(o.eventName, o)

  const allNames = new Set<string>([
    ...defByName.keys(),
    ...obsByName.keys()
  ])

  const events: Ga4MergedEventRow[] = []
  for (const eventName of allNames) {
    const def = defByName.get(eventName)
    const obs = obsByName.get(eventName)
    const observedDays = obs?.observedDays ?? observedDaysByEvent?.get(eventName) ?? null
    const eventCount = obs?.eventCount ?? 0

    let coverageStatus: Ga4EventCoverageStatus
    let isConfiguredKeyEvent: boolean | null
    if (definitions === null) {
      isConfiguredKeyEvent = null
      coverageStatus = 'observed_definition_unknown'
    } else if (def) {
      isConfiguredKeyEvent = true
      coverageStatus = eventCount > 0 ? 'configured_and_observed' : 'configured_zero_observed'
    } else {
      isConfiguredKeyEvent = false
      coverageStatus = 'observed_not_key_event'
    }

    events.push({
      eventName,
      isConfiguredKeyEvent,
      countingMethod: def?.countingMethod ?? null,
      isCustomKeyEvent: def ? def.custom : null,
      coverageStatus,
      categoryMatch: classifyDealerEventCategory(eventName),
      eventCount,
      keyEvents: obs ? obs.keyEvents : (def ? 0 : null),
      periodUniqueUsers: obs ? obs.periodUniqueUsers : null,
      eventValue: obs?.eventValue ?? 0,
      observedDays
    })
  }

  events.sort((a, b) => {
    const aKey = a.isConfiguredKeyEvent ? 1 : 0
    const bKey = b.isConfiguredKeyEvent ? 1 : 0
    if (bKey !== aKey) return bKey - aKey
    if (b.eventCount !== a.eventCount) return b.eventCount - a.eventCount
    return a.eventName.localeCompare(b.eventName, 'en-AU')
  })

  const categories: DealerEventCategoryCoverage[] = CATEGORY_LABELS.map(({ key, label }) => {
    const matched = events.filter(e => e.categoryMatch === key)
    const configured = matched.filter(e => e.isConfiguredKeyEvent === true)
    const observed = matched.filter(e => e.eventCount > 0)
    const observedEventCount = observed.reduce((sum, e) => sum + e.eventCount, 0)
    const hasKeyEventMetric = observed.some(e => e.keyEvents != null)
    const observedKeyEvents = hasKeyEventMetric
      ? observed.reduce((sum, e) => sum + (e.keyEvents ?? 0), 0)
      : null

    let status: DealerEventCategoryCoverage['status'] = 'none_matched'
    if (configured.some(e => e.eventCount > 0)) {
      status = 'configured_and_observed'
    } else if (observed.length > 0) {
      status = 'observed_unconfigured'
    } else if (configured.length > 0) {
      status = 'configured_not_observed'
    }

    return {
      key,
      label,
      matchedEventNames: matched.map(e => e.eventName),
      configuredKeyEventNames: configured.map(e => e.eventName),
      observedEventCount,
      observedKeyEvents,
      status
    }
  })

  return { events, categories }
}
