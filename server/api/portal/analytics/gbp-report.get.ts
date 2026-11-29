import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryOne, queryRows } from '~~/server/utils/db'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { previousReportStartSql } from '~~/server/utils/googleCampaignReportCoverage'
import { isGoogleBusinessPerformanceEnabled } from '~~/server/utils/social-providers/google-business-performance'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import {
  classifyGbpMessagesStatus,
  GBP_UNSUPPORTED_AND_SUPPRESSED_METRICS,
  summarizeGbpLocation,
  type GbpAccountRecord
} from '~~/server/utils/googleBusinessClientReport'

const filters = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  locationId: z.string().regex(/^[0-9]{1,40}$/).optional(),
  level: z.enum(['Total', 'Location', 'Day']).default('Total'),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

export interface GbpReportRow {
  period: 'Selected' | 'Previous period'
  start: string
  end: string
  level: 'Total' | 'Location' | 'Day'
  locationId: string | null
  locationName: string | null
  day: string | null
  observedDays: number
  syncedAt: string | null
  searchDesktopImpressions: number | null
  searchMobileImpressions: number | null
  mapsDesktopImpressions: number | null
  mapsMobileImpressions: number | null
  totalImpressions: number | null
  websiteClicks: number | null
  callClicks: number | null
  directionRequests: number | null
  messages: number | null
  bookings: number | null
}

interface SyncSummaryRow {
  status: 'succeeded' | 'partial' | 'failed'
  reason_code: string | null
  rows_upserted: number
  requested_start_date: string
  requested_end_date: string
  provider_fetched_at: string | null
  completed_at: string
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }

  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Choose a valid date range of up to one year and a supported level' })
  }

  const { startDate, endDate, locationId, level, format } = parsed.data

  const accounts = await queryRows<GbpAccountRecord>(`
    SELECT id, platform_account_id, account_name, is_active, last_error,
           refresh_token, metadata
    FROM social_accounts
    WHERE client_id = $1
      AND platform = 'google-business'
    ORDER BY is_active DESC, account_name ASC NULLS LAST, id ASC
  `, [client.clientId])

  const locations = accounts.map(summarizeGbpLocation)
  const activeLocations = locations.filter(l => l.isActive)

  if (locationId && !locations.some(l => l.locationId === locationId)) {
    throw createError({ statusCode: 404, statusMessage: 'Google Business Profile location not found for this dealer' })
  }

  const timezone = await resolveClientTimezone(client.clientId)
  const [rows, latestSync, todayRow] = await Promise.all([
    queryRows<GbpReportRow>(`
      WITH windows(period, first_day, last_day) AS (
        VALUES ('Selected', $1::date, $2::date),
          ('Previous period',
            ${previousReportStartSql('$1', '$2')}, $1::date - 1)
      ), facts AS (
        SELECT m.metric_date, m.location_id, m.metric_name, m.metric_value,
               m.synced_at, sa.account_name AS location_name
        FROM search_authority_google_business_metrics m
        JOIN social_accounts sa ON sa.id = m.social_account_id AND sa.client_id = m.client_id
        WHERE m.client_id = $3
          AND m.metric_date BETWEEN (SELECT MIN(first_day) FROM windows) AND $2::date
          AND ($4::text IS NULL OR m.location_id = $4::text)
      ), grouped AS (
        SELECT w.period, w.first_day::text AS start, w.last_day::text AS "end",
          CASE WHEN GROUPING(f.metric_date) = 0 THEN 'Day'
               WHEN GROUPING(f.location_id) = 0 THEN 'Location'
               ELSE 'Total' END AS level,
          CASE WHEN GROUPING(f.location_id) = 0 THEN f.location_id END AS "locationId",
          CASE WHEN GROUPING(f.location_id) = 0 THEN COALESCE(MAX(f.location_name), 'Location ' || f.location_id) END AS "locationName",
          f.metric_date::text AS day,
          COUNT(DISTINCT f.metric_date)::int AS "observedDays",
          MAX(f.synced_at)::text AS "syncedAt",
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH') AS "searchDesktopImpressions",
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'BUSINESS_IMPRESSIONS_MOBILE_SEARCH') AS "searchMobileImpressions",
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'BUSINESS_IMPRESSIONS_DESKTOP_MAPS') AS "mapsDesktopImpressions",
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'BUSINESS_IMPRESSIONS_MOBILE_MAPS') AS "mapsMobileImpressions",
          SUM(f.metric_value) FILTER (WHERE f.metric_name IN (
            'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH',
            'BUSINESS_IMPRESSIONS_MOBILE_SEARCH',
            'BUSINESS_IMPRESSIONS_DESKTOP_MAPS',
            'BUSINESS_IMPRESSIONS_MOBILE_MAPS'
          )) AS "totalImpressions",
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'WEBSITE_CLICKS') AS "websiteClicks",
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'CALL_CLICKS') AS "callClicks",
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'BUSINESS_DIRECTION_REQUESTS') AS "directionRequests",
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'BUSINESS_CONVERSATIONS') AS messages,
          SUM(f.metric_value) FILTER (WHERE f.metric_name = 'BUSINESS_BOOKINGS') AS bookings
        FROM windows w
        LEFT JOIN facts f ON f.metric_date BETWEEN w.first_day AND w.last_day
        GROUP BY w.period, w.first_day, w.last_day,
          GROUPING SETS ((), (f.metric_date), (f.location_id))
        HAVING COUNT(f.metric_date) > 0
          OR (GROUPING(f.location_id) = 1 AND GROUPING(f.metric_date) = 1)
      )
      SELECT period, start, "end", level, "locationId", "locationName", day,
        "observedDays", "syncedAt",
        "searchDesktopImpressions"::float8,
        "searchMobileImpressions"::float8,
        "mapsDesktopImpressions"::float8,
        "mapsMobileImpressions"::float8,
        "totalImpressions"::float8,
        "websiteClicks"::float8,
        "callClicks"::float8,
        "directionRequests"::float8,
        messages::float8,
        bookings::float8
      FROM grouped
      ORDER BY period DESC, level DESC, day ASC NULLS LAST, "totalImpressions" DESC NULLS LAST, "locationName" ASC NULLS LAST
    `, [startDate, endDate, client.clientId, locationId ?? null]),
    queryOne<SyncSummaryRow>(`
      SELECT status, reason_code, rows_upserted,
             requested_start_date::text, requested_end_date::text,
             provider_fetched_at::text, completed_at::text
      FROM search_authority_google_business_sync_runs
      WHERE client_id = $1
      ORDER BY completed_at DESC
      LIMIT 1
    `, [client.clientId]),
    queryOne<{ today: string }>(`SELECT (NOW() AT TIME ZONE $1)::date::text AS today`, [timezone])
  ])

  const selectedTotal = rows.find(r => r.period === 'Selected' && r.level === 'Total')
  const previousTotal = rows.find(r => r.period === 'Previous period' && r.level === 'Total')
  const performanceEnabled = isGoogleBusinessPerformanceEnabled(event)

  const context = {
    performanceEnabled,
    activeLocations: activeLocations.length,
    healthyLocations: activeLocations.filter(l => l.healthy).length,
    reviewRequiredLocations: activeLocations.filter(l => l.reviewRequired).length,
    selectedLocationId: locationId ?? null,
    today: todayRow?.today ?? new Date().toISOString().slice(0, 10),
    timezone,
    latestSync: latestSync
      ? {
          status: latestSync.status,
          reasonCode: latestSync.reason_code,
          rowsUpserted: Number(latestSync.rows_upserted || 0),
          requestedStartDate: latestSync.requested_start_date,
          requestedEndDate: latestSync.requested_end_date,
          providerFetchedAt: latestSync.provider_fetched_at,
          completedAt: latestSync.completed_at
        }
      : null,
    messagesAvailability: classifyGbpMessagesStatus({
      selectedObservedDays: selectedTotal?.observedDays ?? 0,
      selectedMessages: selectedTotal?.messages ?? null,
      previousMessages: previousTotal?.messages ?? null,
      endDate
    })
  }

  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  if (format === 'csv') {
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(
      event,
      'Content-Disposition',
      `attachment; filename="google-business-${level.toLowerCase()}-${startDate}-${endDate}.csv"`
    )
    let exported: Partial<GbpReportRow>[] = rows.filter(r =>
      r.level === level && (r.period === 'Selected' || r.level === 'Total')
    )
    if (level === 'Day') {
      const observed = new Map(exported.map(r => [r.day, r]))
      exported = []
      for (let t = Date.parse(startDate); t <= Date.parse(endDate); t += 86400000) {
        const day = new Date(t).toISOString().slice(0, 10)
        exported.push(observed.get(day) ?? {
          period: 'Selected',
          level: 'Day',
          start: startDate,
          end: endDate,
          day,
          observedDays: 0
        })
      }
    }
    return serializeSafeCsv(
      [
        'Period',
        'Start date',
        'End date',
        'Level',
        'Coverage',
        'Location ID',
        'Location',
        'Day',
        'Observed days',
        'Latest sync',
        'Desktop Search impressions',
        'Mobile Search impressions',
        'Desktop Maps impressions',
        'Mobile Maps impressions',
        'Total impressions',
        'Website clicks',
        'Call clicks',
        'Direction requests',
        'Messages',
        'Bookings'
      ],
      exported.map(r => [
        r.period,
        r.start,
        r.end,
        r.level,
        r.observedDays ? 'Stored GBP daily rows' : 'No stored GBP daily rows',
        r.locationId ?? null,
        r.locationName ?? null,
        r.day ?? null,
        r.observedDays ?? 0,
        r.syncedAt ? new Date(r.syncedAt).toISOString() : null,
        r.searchDesktopImpressions ?? null,
        r.searchMobileImpressions ?? null,
        r.mapsDesktopImpressions ?? null,
        r.mapsMobileImpressions ?? null,
        r.totalImpressions ?? null,
        r.websiteClicks ?? null,
        r.callClicks ?? null,
        r.directionRequests ?? null,
        r.messages ?? null,
        r.bookings ?? null
      ])
    )
  }

  return {
    rows,
    locations,
    context,
    unavailableMetrics: GBP_UNSUPPORTED_AND_SUPPRESSED_METRICS
  }
})
