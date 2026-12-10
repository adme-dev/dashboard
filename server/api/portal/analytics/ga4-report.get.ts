/**
 * Portal GA4 & Paid Search GA4 Summary Report — dealer-scoped
 * GET /api/portal/analytics/ga4-report?startDate=&endDate=&scope=all|paid_search&propertyId=&level=Total|Channel|Day&format=json|csv
 *
 * Combines:
 * - Stored daily/channel coverage from `ga4_daily_channel` (for daily trends,
 *   missing-date ranges, history span and fallback when live GA4 is unavailable)
 * - Live GA4 Data API period-unique totals (`totalUsers`, `newUsers`, `sessions`,
 *   `engagedSessions`, `engagementRate`, `averageSessionDuration`, `keyEvents`,
 *   `screenPageViews`) for Selected & Previous periods when a single active
 *   mapped property is selected.
 *
 * Period-unique users are NEVER synthesized by summing daily `total_users`.
 */
import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryOne, queryRows } from '~~/server/utils/db'
import { buildGa4ReportDimensions, type Ga4DimensionRow } from '~~/server/utils/ga4AiAssistants'
import { ensureFreshGa4Token } from '~~/server/utils/ga4Sync'
import { resolveGoogleOAuthRuntimeConfig } from '~~/server/utils/googleOAuthRuntimeConfig'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import {
  GA4_PAID_SEARCH_CHANNEL,
  buildUnmappedPrerequisites,
  computeComparisonWindow,
  computeMissingDateRanges,
  enumerateDates,
  fetchGa4LivePeriodSummary,
  fetchGa4PropertyMetadata,
  loadDealerGa4Properties,
  resolveSelectedGa4Properties,
  sanitizePublicProperty,
  type Ga4ChannelLiveRow,
  type Ga4PeriodMetrics,
  type Ga4PropertyMetadata,
  type Ga4ReportScope
} from '~~/server/utils/portalGa4Report'

const querySchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  scope: z.enum(['all', 'paid_search']).default('all'),
  propertyId: z.string().regex(/^\d+$/).optional(),
  level: z.enum(['Total', 'Channel', 'Day']).default('Total'),
  format: z.enum(['json', 'csv']).default('json')
}).refine(
  q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86_400_000,
  'Choose a valid date range of up to one year'
)

interface StoredDailyRow {
  day: string
  sessions: number
  dailyUsersSum: number
  newUsers: number
  engagedSessions: number
  engagementRate: number | null
  avgSessionDuration: number | null
  keyEvents: number
  syncedAt: string | null
}

interface StoredChannelRow {
  channel: string
  observedDays: number
  sessions: number
  dailyUsersSum: number
  newUsers: number
  engagedSessions: number
  engagementRate: number | null
  avgSessionDuration: number | null
  keyEvents: number
}

interface HistoryBoundsRow {
  minDate: string | null
  maxDate: string | null
  latestSyncedAt: string | null
}

export interface Ga4PeriodSummaryRow {
  period: 'Selected' | 'Previous period'
  start: string
  end: string
  observedDays: number
  expectedDays: number
  missingDateRanges: string[]
  periodUniqueUsers: number | null
  periodUniqueUsersSource: 'live_ga4_period_aggregate' | 'unavailable_multi_property' | 'unavailable_live_api' | 'unavailable_inactive_connection'
  newUsers: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null
  avgSessionDuration: number | null
  screenPageViews: number | null
  keyEvents: number | null
  metricsSource: 'live_ga4' | 'stored_daily_channel' | 'no_data'
  latestChannelSyncAt: string | null
}

export interface Ga4ChannelSummaryRow {
  channel: string
  observedDays: number | null
  periodUniqueUsers: number | null
  newUsers: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null
  avgSessionDuration: number | null
  screenPageViews: number | null
  keyEvents: number | null
  source: 'live_ga4' | 'stored_daily_channel'
}

function summarizeStoredDaily(rows: StoredDailyRow[]): {
  observedDays: number
  sessions: number | null
  newUsers: number | null
  engagedSessions: number | null
  engagementRate: number | null
  avgSessionDuration: number | null
  keyEvents: number | null
  latestSyncedAt: string | null
} {
  if (!rows.length) {
    return {
      observedDays: 0,
      sessions: null,
      newUsers: null,
      engagedSessions: null,
      engagementRate: null,
      avgSessionDuration: null,
      keyEvents: null,
      latestSyncedAt: null
    }
  }
  let sessions = 0
  let newUsers = 0
  let engagedSessions = 0
  let engagementWeighted = 0
  let durationWeighted = 0
  let keyEvents = 0
  let latestSyncedAt: string | null = null

  for (const r of rows) {
    sessions += r.sessions
    newUsers += r.newUsers
    engagedSessions += r.engagedSessions
    if (r.engagementRate != null) engagementWeighted += r.engagementRate * r.sessions
    if (r.avgSessionDuration != null) durationWeighted += r.avgSessionDuration * r.sessions
    keyEvents += r.keyEvents
    if (r.syncedAt && (!latestSyncedAt || r.syncedAt > latestSyncedAt)) {
      latestSyncedAt = r.syncedAt
    }
  }

  return {
    observedDays: rows.length,
    sessions,
    newUsers,
    engagedSessions,
    engagementRate: sessions > 0 ? engagementWeighted / sessions : null,
    avgSessionDuration: sessions > 0 ? durationWeighted / sessions : null,
    keyEvents,
    latestSyncedAt
  }
}

function buildPeriodRow(opts: {
  period: 'Selected' | 'Previous period'
  start: string
  end: string
  storedDaily: StoredDailyRow[]
  liveMetrics: Ga4PeriodMetrics | null
  usersSource: Ga4PeriodSummaryRow['periodUniqueUsersSource']
}): Ga4PeriodSummaryRow {
  const expectedDays = enumerateDates(opts.start, opts.end).length
  const stored = summarizeStoredDaily(opts.storedDaily)
  const missingDateRanges = computeMissingDateRanges(
    opts.start,
    opts.end,
    opts.storedDaily.map(d => d.day)
  )

  if (opts.liveMetrics) {
    return {
      period: opts.period,
      start: opts.start,
      end: opts.end,
      observedDays: stored.observedDays,
      expectedDays,
      missingDateRanges,
      periodUniqueUsers: opts.liveMetrics.periodUniqueUsers,
      periodUniqueUsersSource: 'live_ga4_period_aggregate',
      newUsers: opts.liveMetrics.newUsers,
      sessions: opts.liveMetrics.sessions,
      engagedSessions: opts.liveMetrics.engagedSessions,
      engagementRate: opts.liveMetrics.engagementRate,
      avgSessionDuration: opts.liveMetrics.avgSessionDuration,
      screenPageViews: opts.liveMetrics.screenPageViews,
      keyEvents: opts.liveMetrics.keyEvents,
      metricsSource: 'live_ga4',
      latestChannelSyncAt: stored.latestSyncedAt
    }
  }

  const hasStored = stored.observedDays > 0
  return {
    period: opts.period,
    start: opts.start,
    end: opts.end,
    observedDays: stored.observedDays,
    expectedDays,
    missingDateRanges,
    periodUniqueUsers: null,
    periodUniqueUsersSource: opts.usersSource,
    newUsers: hasStored ? stored.newUsers : null,
    sessions: hasStored ? stored.sessions : null,
    engagedSessions: hasStored ? stored.engagedSessions : null,
    engagementRate: hasStored ? stored.engagementRate : null,
    avgSessionDuration: hasStored ? stored.avgSessionDuration : null,
    screenPageViews: null,
    keyEvents: hasStored ? stored.keyEvents : null,
    metricsSource: hasStored ? 'stored_daily_channel' : 'no_data',
    latestChannelSyncAt: stored.latestSyncedAt
  }
}

function mergeChannels(
  liveChannels: Ga4ChannelLiveRow[] | null,
  storedChannels: StoredChannelRow[]
): Ga4ChannelSummaryRow[] {
  const storedByChannel = new Map(storedChannels.map(r => [r.channel, r]))

  if (liveChannels) {
    return liveChannels.map(row => ({
      channel: row.channel,
      observedDays: storedByChannel.get(row.channel)?.observedDays ?? null,
      periodUniqueUsers: row.periodUniqueUsers,
      newUsers: row.newUsers,
      sessions: row.sessions,
      engagedSessions: row.engagedSessions,
      engagementRate: row.engagementRate,
      avgSessionDuration: row.avgSessionDuration,
      screenPageViews: row.screenPageViews,
      keyEvents: row.keyEvents,
      source: 'live_ga4' as const
    }))
  }

  return storedChannels.map(row => ({
    channel: row.channel,
    observedDays: row.observedDays,
    periodUniqueUsers: null,
    newUsers: row.newUsers,
    sessions: row.sessions,
    engagedSessions: row.engagedSessions,
    engagementRate: row.engagementRate,
    avgSessionDuration: row.avgSessionDuration,
    screenPageViews: null,
    keyEvents: row.keyEvents,
    source: 'stored_daily_channel' as const
  }))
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

async function readReportDimensions(clientId: string, propertyIds: string[], startDate: string, endDate: string) {
  try {
    const rows = await queryRows<Ga4DimensionRow>(
      `WITH dimension_totals AS (
         SELECT dimension_type, dimension_value,
                COALESCE(SUM(sessions), 0)::float8 AS sessions,
                COALESCE(SUM(engaged_sessions), 0)::float8 AS engaged_sessions,
                COALESCE(SUM(new_users), 0)::float8 AS new_users,
                COALESCE(SUM(key_events), 0)::float8 AS key_events,
                SUM(sessions) FILTER (WHERE avg_session_duration IS NOT NULL AND sessions > 0) AS duration_sessions,
                SUM(avg_session_duration * sessions) FILTER (WHERE sessions > 0) AS duration_total
         FROM ga4_daily_dimension
         WHERE client_id = $1
           AND property_id = ANY($2::text[])
           AND metric_date BETWEEN $3::date AND $4::date
           AND dimension_type IN ('sourceMedium', 'device', 'landingPage')
         GROUP BY dimension_type, dimension_value
       ), selected_dimensions AS (
         SELECT * FROM dimension_totals WHERE dimension_type <> 'landingPage'
         UNION ALL
         (SELECT * FROM dimension_totals WHERE dimension_type = 'landingPage'
          ORDER BY sessions DESC, dimension_value ASC LIMIT 8)
       )
       SELECT dimension_type, dimension_value, sessions, engaged_sessions, new_users, key_events,
              COALESCE(duration_sessions, 0)::float8 AS duration_sessions,
              (duration_total / NULLIF(duration_sessions, 0))::float8 AS avg_session_duration
       FROM selected_dimensions`,
      [clientId, propertyIds, startDate, endDate]
    )
    return buildGa4ReportDimensions(rows)
  } catch {
    return buildGa4ReportDimensions([])
  }
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }

  const parsed = querySchema.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Choose a valid GA4 scope, property ID, and date range of up to one year'
    })
  }

  const { startDate, endDate, scope, propertyId, level, format } = parsed.data
  const includeDimensions = scope === 'all' && format === 'json'
  const { prevStart, prevEnd, isFullCalendarMonth } = computeComparisonWindow(startDate, endDate)

  const mappedProperties = await loadDealerGa4Properties(client.clientId)
  const timezone = await resolveClientTimezone(client.clientId)
  const today = formatTodayInTimezone(timezone)

  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  if (!mappedProperties.length) {
    if (format === 'csv') {
      throw createError({
        statusCode: 409,
        statusMessage: 'CSV export unavailable: no GA4 property is mapped to this dealer'
      })
    }
    return {
      mapped: false,
      scope,
      startDate,
      endDate,
      prevStart,
      prevEnd,
      isFullCalendarMonth,
      timezone,
      today,
      provisional: endDate >= today && startDate <= today,
      selectedPropertyId: null,
      isMultiPropertyRollup: false,
      properties: [],
      liveMetricsStatus: 'unmapped' as const,
      liveMetricsNotice: 'No GA4 property is mapped to this dealer.',
      prerequisites: buildUnmappedPrerequisites(),
      historyBounds: { minDate: null, maxDate: null, latestSyncedAt: null },
      totals: [],
      channels: [],
      daily: { selected: [], previous: [] },
      ...(includeDimensions ? { dimensions: buildGa4ReportDimensions([]) } : {})
    }
  }

  const selection = resolveSelectedGa4Properties(mappedProperties, propertyId)
  const activePropertyIds = selection.activeProperties.map(p => p.property_id)
  const channelFilterSql = scope === 'paid_search' ? 'AND channel_group = $5' : ''
  const dailyParams: unknown[] = scope === 'paid_search'
    ? [client.clientId, activePropertyIds, prevStart, endDate, GA4_PAID_SEARCH_CHANNEL]
    : [client.clientId, activePropertyIds, prevStart, endDate]
  const selectedChannelParams: unknown[] = scope === 'paid_search'
    ? [client.clientId, activePropertyIds, startDate, endDate, GA4_PAID_SEARCH_CHANNEL]
    : [client.clientId, activePropertyIds, startDate, endDate]

  const [allDailyRows, storedChannelRows, historyBounds, dimensions] = await Promise.all([
    queryRows<StoredDailyRow>(
      `SELECT metric_date::text AS day,
              COALESCE(SUM(sessions), 0)::float8 AS sessions,
              COALESCE(SUM(total_users), 0)::float8 AS "dailyUsersSum",
              COALESCE(SUM(new_users), 0)::float8 AS "newUsers",
              COALESCE(SUM(engaged_sessions), 0)::float8 AS "engagedSessions",
              (100.0 * SUM(engagement_rate * sessions) / NULLIF(SUM(sessions), 0))::float8 AS "engagementRate",
              (SUM(avg_session_duration * sessions) / NULLIF(SUM(sessions), 0))::float8 AS "avgSessionDuration",
              COALESCE(SUM(key_events), 0)::float8 AS "keyEvents",
              MAX(synced_at)::text AS "syncedAt"
       FROM ga4_daily_channel
       WHERE client_id = $1
         AND property_id = ANY($2::text[])
         AND metric_date BETWEEN $3::date AND $4::date
         ${channelFilterSql}
       GROUP BY metric_date
       ORDER BY metric_date ASC`,
      dailyParams
    ),
    queryRows<StoredChannelRow>(
      `SELECT channel_group AS channel,
              COUNT(DISTINCT metric_date)::int AS "observedDays",
              COALESCE(SUM(sessions), 0)::float8 AS sessions,
              COALESCE(SUM(total_users), 0)::float8 AS "dailyUsersSum",
              COALESCE(SUM(new_users), 0)::float8 AS "newUsers",
              COALESCE(SUM(engaged_sessions), 0)::float8 AS "engagedSessions",
              (100.0 * SUM(engagement_rate * sessions) / NULLIF(SUM(sessions), 0))::float8 AS "engagementRate",
              (SUM(avg_session_duration * sessions) / NULLIF(SUM(sessions), 0))::float8 AS "avgSessionDuration",
              COALESCE(SUM(key_events), 0)::float8 AS "keyEvents"
       FROM ga4_daily_channel
       WHERE client_id = $1
         AND property_id = ANY($2::text[])
         AND metric_date BETWEEN $3::date AND $4::date
         ${channelFilterSql}
       GROUP BY channel_group
       ORDER BY SUM(sessions) DESC, channel_group ASC`,
      selectedChannelParams
    ),
    queryOne<HistoryBoundsRow>(
      `SELECT MIN(metric_date)::text AS "minDate",
              MAX(metric_date)::text AS "maxDate",
              MAX(synced_at)::text AS "latestSyncedAt"
       FROM ga4_daily_channel
       WHERE client_id = $1 AND property_id = ANY($2::text[])`,
      [client.clientId, activePropertyIds]
    ),
    includeDimensions ? readReportDimensions(client.clientId, activePropertyIds, startDate, endDate) : undefined
  ])

  const selectedDaily = allDailyRows.filter(r => r.day >= startDate && r.day <= endDate)
  const previousDaily = allDailyRows.filter(r => r.day >= prevStart && r.day <= prevEnd)

  let liveSelected: Ga4PeriodMetrics | null = null
  let livePrevious: Ga4PeriodMetrics | null = null
  let liveChannels: Ga4ChannelLiveRow[] | null = null
  let propertyMeta: Ga4PropertyMetadata | null = null
  let liveMetricsStatus: 'live' | 'multi_property_rollup' | 'inactive_connection' | 'unavailable' = 'unavailable'
  let liveMetricsNotice: string | null = null
  let usersSource: Ga4PeriodSummaryRow['periodUniqueUsersSource'] = 'unavailable_live_api'

  if (selection.isMultiPropertyRollup) {
    liveMetricsStatus = 'multi_property_rollup'
    usersSource = 'unavailable_multi_property'
    liveMetricsNotice = `This dealer has ${mappedProperties.length} mapped GA4 properties. Period-unique users and page views cannot be deduplicated across separate properties — select a single GA4 property for period-unique users and Paid Search page paths.`
  } else if (selection.singleProperty && selection.singleProperty.connection_status !== 'active') {
    liveMetricsStatus = 'inactive_connection'
    usersSource = 'unavailable_inactive_connection'
    liveMetricsNotice = 'The GA4 OAuth connection for this property is inactive. Stored daily metrics remain visible; reconnect GA4 to restore live period-unique users and page-path views.'
  } else if (selection.singleProperty) {
    try {
      const oauthConfig = resolveGoogleOAuthRuntimeConfig(event)
      const accessToken = await ensureFreshGa4Token(selection.singleProperty, oauthConfig)
      const [liveSummary, meta] = await Promise.all([
        fetchGa4LivePeriodSummary(selection.singleProperty.property_id, accessToken, {
          startDate,
          endDate,
          prevStart,
          prevEnd,
          scope
        }),
        fetchGa4PropertyMetadata(selection.singleProperty.property_id, accessToken)
      ])
      liveSelected = liveSummary.selected
      livePrevious = liveSummary.previous
      liveChannels = liveSummary.channels
      propertyMeta = meta
      liveMetricsStatus = 'live'
      usersSource = 'live_ga4_period_aggregate'
    } catch {
      liveMetricsStatus = 'unavailable'
      usersSource = 'unavailable_live_api'
      liveMetricsNotice = 'Live GA4 Data API metrics could not be loaded right now. Showing stored daily GA4 channel metrics; period-unique users and page views stay blank rather than summing daily user counts.'
    }
  }

  const totals: Ga4PeriodSummaryRow[] = [
    buildPeriodRow({
      period: 'Selected',
      start: startDate,
      end: endDate,
      storedDaily: selectedDaily,
      liveMetrics: liveSelected,
      usersSource
    }),
    buildPeriodRow({
      period: 'Previous period',
      start: prevStart,
      end: prevEnd,
      storedDaily: previousDaily,
      liveMetrics: livePrevious,
      usersSource
    })
  ]

  const channels = mergeChannels(liveChannels, storedChannelRows)
  const publicProperties = mappedProperties.map(p =>
    sanitizePublicProperty(p, selection.singleProperty?.property_id === p.property_id ? propertyMeta : null)
  )
  const propertyLabel = selection.singleProperty
    ? `${propertyMeta?.displayName || selection.singleProperty.property_display_name || selection.singleProperty.property_id} (${selection.singleProperty.property_id})`
    : `All ${mappedProperties.length} mapped GA4 properties`
  const scopeLabel: Record<Ga4ReportScope, string> = {
    all: 'All traffic',
    paid_search: 'Paid Search'
  }

  if (format === 'csv') {
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(
      event,
      'Content-Disposition',
      `attachment; filename="ga4-${scope}-${level.toLowerCase()}-${startDate}-${endDate}.csv"`
    )

    if (level === 'Total') {
      return serializeSafeCsv(
        [
          'Scope', 'Property', 'Period', 'Start date', 'End date', 'Observed days', 'Expected days',
          'Missing dates', 'Period-unique users', 'Period-unique users source', 'New users',
          'Sessions', 'Engaged sessions', 'Engagement rate (%)', 'Avg. session duration (s)',
          'Page views', 'Key events', 'Metrics source', 'Latest channel sync'
        ],
        totals.map(r => [
          scopeLabel[scope],
          propertyLabel,
          r.period,
          r.start,
          r.end,
          r.observedDays,
          r.expectedDays,
          r.missingDateRanges.join('; ') || null,
          r.periodUniqueUsers,
          r.periodUniqueUsersSource,
          r.newUsers,
          r.sessions,
          r.engagedSessions,
          r.engagementRate != null ? Number(r.engagementRate.toFixed(2)) : null,
          r.avgSessionDuration != null ? Number(r.avgSessionDuration.toFixed(2)) : null,
          r.screenPageViews,
          r.keyEvents,
          r.metricsSource,
          r.latestChannelSyncAt ? new Date(r.latestChannelSyncAt).toISOString() : null
        ])
      )
    }

    if (level === 'Channel') {
      return serializeSafeCsv(
        [
          'Scope', 'Property', 'Start date', 'End date', 'Channel', 'Observed days',
          'Period-unique users', 'New users', 'Sessions', 'Engaged sessions',
          'Engagement rate (%)', 'Avg. session duration (s)', 'Page views', 'Key events', 'Source'
        ],
        channels.map(c => [
          scopeLabel[scope],
          propertyLabel,
          startDate,
          endDate,
          c.channel,
          c.observedDays,
          c.periodUniqueUsers,
          c.newUsers,
          c.sessions,
          c.engagedSessions,
          c.engagementRate != null ? Number(c.engagementRate.toFixed(2)) : null,
          c.avgSessionDuration != null ? Number(c.avgSessionDuration.toFixed(2)) : null,
          c.screenPageViews,
          c.keyEvents,
          c.source
        ])
      )
    }

    // Daily CSV: emit every calendar date in [startDate, endDate] with explicit coverage.
    // Missing dates keep metric columns blank (never 0).
    const byDay = new Map(selectedDaily.map(r => [r.day, r]))
    const dayRows = enumerateDates(startDate, endDate).map((day) => {
      const r = byDay.get(day)
      return [
        scopeLabel[scope],
        propertyLabel,
        day,
        r ? 'Stored GA4 rows' : 'No stored GA4 rows',
        r ? r.sessions : null,
        r ? r.dailyUsersSum : null,
        r ? r.newUsers : null,
        r ? r.engagedSessions : null,
        r?.engagementRate != null ? Number(r.engagementRate.toFixed(2)) : null,
        r?.avgSessionDuration != null ? Number(r.avgSessionDuration.toFixed(2)) : null,
        r ? r.keyEvents : null,
        r?.syncedAt ? new Date(r.syncedAt).toISOString() : null
      ]
    })

    return serializeSafeCsv(
      [
        'Scope', 'Property', 'Day', 'Coverage', 'Sessions',
        'Daily users (not period-unique)', 'New users', 'Engaged sessions',
        'Engagement rate (%)', 'Avg. session duration (s)', 'Key events', 'Latest channel sync'
      ],
      dayRows
    )
  }

  return {
    mapped: true,
    scope,
    startDate,
    endDate,
    prevStart,
    prevEnd,
    isFullCalendarMonth,
    timezone,
    today,
    provisional: endDate >= today && startDate <= today,
    selectedPropertyId: selection.selectedPropertyId,
    isMultiPropertyRollup: selection.isMultiPropertyRollup,
    properties: publicProperties,
    liveMetricsStatus,
    liveMetricsNotice,
    prerequisites: [],
    historyBounds: {
      minDate: historyBounds?.minDate ?? null,
      maxDate: historyBounds?.maxDate ?? null,
      latestSyncedAt: historyBounds?.latestSyncedAt ?? null
    },
    totals,
    channels,
    daily: {
      selected: selectedDaily,
      previous: previousDaily
    },
    ...(dimensions ? { dimensions } : {})
  }
})
