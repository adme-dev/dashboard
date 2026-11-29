import { googleBusinessLocationId } from '~~/server/utils/social-providers/google-business-performance'

export const GBP_PERFORMANCE_ORIGIN = 'https://businessprofileperformance.googleapis.com'
export const GBP_SEARCH_KEYWORDS_MAX_PAGES = 10
export const GBP_SEARCH_KEYWORDS_MAX_ROWS = 5000
export const GBP_SEARCH_KEYWORDS_TIMEOUT_MS = 15_000

const LOCATION_ID = /^[0-9]{1,40}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export interface GbpAccountRecord {
  id: string
  platform_account_id: string
  account_name: string | null
  is_active: boolean
  last_error: string | null
  access_token?: string | null
  refresh_token?: string | null
  token_expires_at?: string | null
  metadata: Record<string, unknown> | string | null
}

export interface GbpLocationSummary {
  socialAccountId: string
  locationId: string | null
  name: string
  address: string | null
  accountId: string | null
  accountName: string | null
  isActive: boolean
  healthy: boolean
  lastError: string | null
  reviewRequired: boolean
  reviewReason: string | null
  hasRefreshToken: boolean
}

export interface GbpUnavailableMetric {
  metric: string
  status: 'deprecated' | 'suppressed_when_low_volume' | 'unsupported' | 'provider_limit'
  reason: string
}

export const GBP_UNSUPPORTED_AND_SUPPRESSED_METRICS: GbpUnavailableMetric[] = [
  {
    metric: 'Messages (BUSINESS_CONVERSATIONS)',
    status: 'deprecated',
    reason: 'Google retired Business Profile Chat/Messaging on 31 July 2024. Historical rows appear only when returned by Google; absent periods are shown as unavailable rather than zero.'
  },
  {
    metric: 'Low-volume monthly search terms',
    status: 'suppressed_when_low_volume',
    reason: 'Google Business Profile Performance API suppresses exact impression counts below Google privacy thresholds and returns a threshold bound instead. Suppressed terms are listed separately with blank exact impressions.'
  },
  {
    metric: 'Period-unique profile reach / deduplicated users',
    status: 'unsupported',
    reason: 'GBP Performance API reports daily Search and Maps impressions by device only; daily counts cannot be deduplicated into period-unique users.'
  },
  {
    metric: 'Photo views, post clicks, review response speed & competitor benchmarks',
    status: 'unsupported',
    reason: 'These metrics are not exposed by the Google Business Profile Performance API v1.'
  },
  {
    metric: 'Historical retention & monthly search term lag',
    status: 'provider_limit',
    reason: 'Google retains approximately 18 months of daily GBP metrics and monthly search keyword impressions may lag several days after month close.'
  }
]

export interface GbpSearchKeywordItem {
  keyword: string
  impressions: number | null
  threshold: number | null
  suppressed: boolean
}

export interface GbpSearchKeywordsResult {
  items: GbpSearchKeywordItem[]
  startMonth: string
  endMonth: string
  truncated: boolean
  fetchedAt: string
}

export class GbpSearchKeywordsError extends Error {
  reasonCode: string
  statusCode: number | null

  constructor(message: string, reasonCode: string, statusCode: number | null = null) {
    super(message)
    this.name = 'GbpSearchKeywordsError'
    this.reasonCode = reasonCode
    this.statusCode = statusCode
  }
}

function parseMetadata(raw: GbpAccountRecord['metadata']): Record<string, unknown> {
  if (!raw) return {}
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

export function summarizeGbpLocation(account: GbpAccountRecord): GbpLocationSummary {
  const metadata = parseMetadata(account.metadata)
  const locationId = googleBusinessLocationId(account)
  const reviewRequired = metadata.connectionReviewRequired === true
  const reviewReason = typeof metadata.connectionReviewReason === 'string' && metadata.connectionReviewReason.trim()
    ? metadata.connectionReviewReason.trim()
    : null
  return {
    socialAccountId: account.id,
    locationId,
    name: account.account_name?.trim() || (locationId ? `Location ${locationId}` : 'Unidentified GBP location'),
    address: typeof metadata.address === 'string' && metadata.address.trim() ? metadata.address.trim() : null,
    accountId: typeof metadata.googleBusinessAccountId === 'string' ? metadata.googleBusinessAccountId : null,
    accountName: typeof metadata.googleBusinessAccountName === 'string' ? metadata.googleBusinessAccountName : null,
    isActive: Boolean(account.is_active),
    healthy: Boolean(account.is_active) && !account.last_error && Boolean(locationId),
    lastError: account.last_error || null,
    reviewRequired,
    reviewReason,
    hasRefreshToken: Boolean(account.refresh_token && account.refresh_token.trim())
  }
}

export function parseMonthRange(startDate: string, endDate: string): {
  startYear: number
  startMonth: number
  endYear: number
  endMonth: number
  startMonthLabel: string
  endMonthLabel: string
} {
  if (!ISO_DATE.test(startDate) || !ISO_DATE.test(endDate) || startDate > endDate) {
    throw new GbpSearchKeywordsError('Invalid reporting date range for monthly search terms', 'invalid_date_range')
  }
  const [sy, sm] = startDate.split('-').map(Number) as [number, number, number]
  const [ey, em] = endDate.split('-').map(Number) as [number, number, number]
  return {
    startYear: sy,
    startMonth: sm,
    endYear: ey,
    endMonth: em,
    startMonthLabel: `${sy}-${String(sm).padStart(2, '0')}`,
    endMonthLabel: `${ey}-${String(em).padStart(2, '0')}`
  }
}

interface ProviderSearchKeywordEntry {
  searchKeyword?: string
  insightsValue?: {
    value?: string | number
    threshold?: string | number
  }
}

interface ProviderSearchKeywordsResponse {
  searchKeywordsCounts?: ProviderSearchKeywordEntry[]
  nextPageToken?: string
}

function parseNonNegativeInt(raw: string | number | undefined): number | null {
  if (raw == null || raw === '') return null
  const num = typeof raw === 'number' ? raw : Number(raw)
  return Number.isSafeInteger(num) && num >= 0 ? num : null
}

export function normalizeGbpSearchKeywords(entries: ProviderSearchKeywordEntry[]): GbpSearchKeywordItem[] {
  const byKeyword = new Map<string, GbpSearchKeywordItem>()
  for (const entry of entries) {
    const keyword = typeof entry.searchKeyword === 'string' ? entry.searchKeyword.trim() : ''
    if (!keyword) continue
    const exact = parseNonNegativeInt(entry.insightsValue?.value)
    const threshold = parseNonNegativeInt(entry.insightsValue?.threshold)
    if (exact === null && threshold === null) continue
    const key = keyword.toLowerCase()
    const existing = byKeyword.get(key)
    if (!existing) {
      byKeyword.set(key, exact !== null
        ? { keyword, impressions: exact, threshold: null, suppressed: false }
        : { keyword, impressions: null, threshold, suppressed: true })
      continue
    }
    if (!existing.suppressed && exact !== null) {
      existing.impressions = (existing.impressions ?? 0) + exact
    } else if (existing.suppressed && exact !== null) {
      // Mixing a suppressed threshold with an exact value cannot produce an exact sum.
      existing.impressions = null
      existing.threshold = existing.threshold != null ? Math.max(existing.threshold, exact) : exact
    } else if (threshold !== null) {
      existing.suppressed = true
      existing.impressions = null
      existing.threshold = existing.threshold != null ? Math.max(existing.threshold, threshold) : threshold
    }
  }
  return [...byKeyword.values()].sort((a, b) => {
    if (a.suppressed !== b.suppressed) return a.suppressed ? 1 : -1
    if (!a.suppressed && !b.suppressed && (b.impressions ?? 0) !== (a.impressions ?? 0)) {
      return (b.impressions ?? 0) - (a.impressions ?? 0)
    }
    if (a.suppressed && b.suppressed && (b.threshold ?? 0) !== (a.threshold ?? 0)) {
      return (b.threshold ?? 0) - (a.threshold ?? 0)
    }
    return a.keyword.localeCompare(b.keyword, 'en-AU')
  })
}

export async function fetchGoogleBusinessMonthlySearchKeywords(input: {
  locationId: string
  accessToken: string
  startDate: string
  endDate: string
  fetchImpl?: typeof fetch
  now?: () => Date
}): Promise<GbpSearchKeywordsResult> {
  if (!LOCATION_ID.test(input.locationId)) {
    throw new GbpSearchKeywordsError('Google Business location ID is invalid', 'invalid_location')
  }
  const range = parseMonthRange(input.startDate, input.endDate)
  const rawEntries: ProviderSearchKeywordEntry[] = []
  let pageToken: string | undefined
  let pages = 0
  let truncated = false

  do {
    if (pages >= GBP_SEARCH_KEYWORDS_MAX_PAGES) {
      truncated = true
      break
    }
    const url = new URL(`/v1/locations/${input.locationId}/searchkeywords/impressions/monthly`, GBP_PERFORMANCE_ORIGIN)
    url.searchParams.set('monthlyRange.start_month.year', String(range.startYear))
    url.searchParams.set('monthlyRange.start_month.month', String(range.startMonth))
    url.searchParams.set('monthlyRange.end_month.year', String(range.endYear))
    url.searchParams.set('monthlyRange.end_month.month', String(range.endMonth))
    url.searchParams.set('pageSize', '100')
    if (pageToken) url.searchParams.set('pageToken', pageToken)

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), GBP_SEARCH_KEYWORDS_TIMEOUT_MS)
    let response: Response
    try {
      response = await (input.fetchImpl ?? fetch)(url.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${input.accessToken}` },
        signal: controller.signal
      })
    } catch {
      const reason = controller.signal.aborted ? 'provider_timeout' : 'provider_unreachable'
      throw new GbpSearchKeywordsError(
        controller.signal.aborted
          ? 'Google Business search terms request timed out'
          : 'Google Business search terms request failed',
        reason
      )
    } finally {
      clearTimeout(timeout)
    }

    if (!response.ok) {
      throw new GbpSearchKeywordsError(
        `Google Business search terms request failed (${response.status})`,
        response.status === 401
          ? 'token_invalid'
          : response.status === 403
            ? 'provider_access_denied'
            : response.status === 429
              ? 'provider_quota_exceeded'
              : 'provider_error',
        response.status
      )
    }

    let body: ProviderSearchKeywordsResponse
    try {
      body = await response.json() as ProviderSearchKeywordsResponse
    } catch {
      throw new GbpSearchKeywordsError('Google Business search terms response was invalid', 'invalid_provider_response')
    }

    pages++
    const batch = Array.isArray(body.searchKeywordsCounts) ? body.searchKeywordsCounts : []
    rawEntries.push(...batch)
    if (rawEntries.length > GBP_SEARCH_KEYWORDS_MAX_ROWS) {
      rawEntries.length = GBP_SEARCH_KEYWORDS_MAX_ROWS
      truncated = true
      break
    }
    pageToken = body.nextPageToken || undefined
  } while (pageToken)

  return {
    items: normalizeGbpSearchKeywords(rawEntries),
    startMonth: range.startMonthLabel,
    endMonth: range.endMonthLabel,
    truncated,
    fetchedAt: (input.now ?? (() => new Date()))().toISOString()
  }
}

export function classifyGbpMessagesStatus(input: {
  selectedObservedDays: number
  selectedMessages: number | null
  previousMessages: number | null
  endDate: string
}): {
  status: 'reported' | 'deprecated_or_unavailable' | 'no_data'
  note: string
} {
  if (input.selectedMessages != null && input.selectedMessages > 0) {
    return {
      status: 'reported',
      note: 'Historical Business Profile messages returned by Google for this period.'
    }
  }
  if (input.endDate >= '2024-08-01') {
    return {
      status: 'deprecated_or_unavailable',
      note: 'Google retired Business Profile Chat/Messaging on 31 July 2024; message counts are unavailable for post-deprecation periods.'
    }
  }
  if (input.selectedObservedDays === 0 && input.previousMessages == null) {
    return {
      status: 'no_data',
      note: 'No synced GBP performance rows exist for this period.'
    }
  }
  return {
    status: 'reported',
    note: 'Zero Business Profile messages recorded in synced Google metrics for this period.'
  }
}
