import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { execute, queryOne, queryRows } from '~~/server/utils/db'
import { resolveSocialAccountAccessToken } from '~~/server/utils/socialInbox/tokenRefresh'
import { isGoogleBusinessPerformanceEnabled } from '~~/server/utils/social-providers/google-business-performance'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import {
  fetchGoogleBusinessMonthlySearchKeywords,
  parseMonthRange,
  summarizeGbpLocation,
  type GbpAccountRecord
} from '~~/server/utils/googleBusinessClientReport'

const filters = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  locationId: z.string().regex(/^[0-9]{1,40}$/).optional(),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

export interface GbpSearchTermRow {
  locationId: string
  locationName: string
  startMonth: string
  endMonth: string
  keyword: string
  status: 'exact' | 'suppressed_below_threshold'
  impressions: number | null
  threshold: number | null
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }

  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Choose a valid date range of up to one year' })
  }

  const { startDate, endDate, locationId, format } = parsed.data
  const monthRange = parseMonthRange(startDate, endDate)

  const accounts = await queryRows<GbpAccountRecord>(`
    SELECT id, platform_account_id, account_name, is_active, last_error,
           access_token, refresh_token, token_expires_at::text, metadata
    FROM social_accounts
    WHERE client_id = $1
      AND platform = 'google-business'
      AND is_active = TRUE
    ORDER BY account_name ASC NULLS LAST, id ASC
  `, [client.clientId])

  const summarized = accounts.map(account => ({
    account,
    summary: summarizeGbpLocation(account)
  }))

  const targeted = locationId
    ? summarized.filter(item => item.summary.locationId === locationId)
    : summarized

  if (locationId && targeted.length === 0) {
    throw createError({ statusCode: 404, statusMessage: 'Google Business Profile location not found for this dealer' })
  }

  const enabled = isGoogleBusinessPerformanceEnabled(event)
  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  if (!enabled) {
    if (format === 'csv') {
      throw createError({ statusCode: 409, statusMessage: 'Google Business Profile Performance API access is not enabled in this environment' })
    }
    return {
      available: false,
      reasonCode: 'provider_access_not_enabled',
      startMonth: monthRange.startMonthLabel,
      endMonth: monthRange.endMonthLabel,
      incomplete: false,
      rows: [] as GbpSearchTermRow[],
      notes: [
        'Monthly GBP search terms require GOOGLE_BUSINESS_PERFORMANCE_ENABLED=true and verified Business Profile Performance API access.'
      ]
    }
  }

  if (targeted.length === 0) {
    if (format === 'csv') {
      throw createError({ statusCode: 409, statusMessage: 'No active Google Business Profile locations are connected for this dealer' })
    }
    return {
      available: false,
      reasonCode: 'google_business_not_connected',
      startMonth: monthRange.startMonthLabel,
      endMonth: monthRange.endMonthLabel,
      incomplete: false,
      rows: [] as GbpSearchTermRow[],
      notes: [
        'No active Google Business Profile location is mapped to this dealer.'
      ]
    }
  }

  const rows: GbpSearchTermRow[] = []
  let incomplete = false
  let succeededLocations = 0
  let attemptedLocations = 0
  const notes: string[] = []

  for (const { account, summary } of targeted) {
    if (!summary.locationId || !account.access_token || summary.lastError) {
      incomplete = true
      continue
    }
    attemptedLocations++
    try {
      const accessToken = await resolveSocialAccountAccessToken({
        event,
        db: { execute, queryOne },
        account: {
          id: account.id,
          platform: 'google-business',
          access_token: account.access_token,
          refresh_token: account.refresh_token ?? null,
          token_expires_at: account.token_expires_at ?? null
        }
      })
      const result = await fetchGoogleBusinessMonthlySearchKeywords({
        locationId: summary.locationId,
        accessToken,
        startDate,
        endDate
      })
      succeededLocations++
      if (result.truncated) {
        incomplete = true
        notes.push(`Search terms for ${summary.name} exceeded the response limit and were truncated.`)
      }
      for (const item of result.items) {
        rows.push({
          locationId: summary.locationId,
          locationName: summary.name,
          startMonth: result.startMonth,
          endMonth: result.endMonth,
          keyword: item.keyword,
          status: item.suppressed ? 'suppressed_below_threshold' : 'exact',
          impressions: item.impressions,
          threshold: item.threshold
        })
      }
    } catch {
      incomplete = true
    }
  }

  if (attemptedLocations > 0 && succeededLocations === 0) {
    throw createError({
      statusCode: 502,
      statusMessage: 'Google Business Profile monthly search terms are temporarily unavailable. Verify location API access and try again.'
    })
  }

  rows.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'exact' ? -1 : 1
    if (a.status === 'exact' && (b.impressions ?? 0) !== (a.impressions ?? 0)) {
      return (b.impressions ?? 0) - (a.impressions ?? 0)
    }
    return a.keyword.localeCompare(b.keyword, 'en-AU') || a.locationName.localeCompare(b.locationName, 'en-AU')
  })

  if (rows.some(r => r.status === 'suppressed_below_threshold')) {
    notes.push('Terms below Google privacy thresholds are returned with a threshold bound only; exact impressions remain blank.')
  }

  if (format === 'csv') {
    if (incomplete) {
      throw createError({ statusCode: 409, statusMessage: 'Complete search terms export unavailable when one or more locations failed or were truncated' })
    }
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(
      event,
      'Content-Disposition',
      `attachment; filename="google-business-search-terms-${monthRange.startMonthLabel}-${monthRange.endMonthLabel}.csv"`
    )
    return serializeSafeCsv(
      ['Location ID', 'Location', 'Start month', 'End month', 'Search term', 'Status', 'Impressions', 'Threshold bound'],
      rows.map(r => [
        r.locationId,
        r.locationName,
        r.startMonth,
        r.endMonth,
        r.keyword,
        r.status === 'exact' ? 'Exact count' : 'Suppressed below Google threshold',
        r.impressions,
        r.threshold
      ])
    )
  }

  return {
    available: true,
    reasonCode: null,
    startMonth: monthRange.startMonthLabel,
    endMonth: monthRange.endMonthLabel,
    incomplete,
    rows,
    notes
  }
})
