/**
 * Portal GA4 Dimensions & Paid Search Page Paths/Views — dealer-scoped
 * GET /api/portal/analytics/ga4-dimensions?startDate=&endDate=&scope=all|paid_search&dimension=pagePath|sourceMedium|campaign|landingPage|device|country&propertyId=&search=&page=1&pageSize=25&format=json|csv
 *
 * - For a single active mapped property: queries live GA4 Data API so
 *   `pagePath` + `screenPageViews`, Paid Search channel filtering, and
 *   period-unique `totalUsers` are exact.
 * - For `scope=all` on stored dimensions (`sourceMedium`, `campaign`,
 *   `landingPage`, `device`, `country`) when multi-property or live API is
 *   unavailable: falls back to stored `ga4_daily_dimension`, truthfully leaving
 *   `periodUniqueUsers` and `screenPageViews` null.
 * - Never fabricates `pagePath` or Paid Search filtered rows from unfiltered
 *   stored tables.
 */
import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryRows } from '~~/server/utils/db'
import { ensureFreshGa4Token } from '~~/server/utils/ga4Sync'
import { resolveGoogleOAuthRuntimeConfig } from '~~/server/utils/googleOAuthRuntimeConfig'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import {
  GA4_REPORT_DIMENSIONS,
  buildUnmappedPrerequisites,
  fetchGa4LiveDimensionReport,
  loadDealerGa4Properties,
  resolveSelectedGa4Properties,
  sanitizePublicProperty,
  type Ga4ReportDimensionKey
} from '~~/server/utils/portalGa4Report'

const querySchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  scope: z.enum(['all', 'paid_search']).default('all'),
  dimension: z.enum(['pagePath', 'sourceMedium', 'campaign', 'landingPage', 'device', 'country']).default('pagePath'),
  propertyId: z.string().regex(/^\d+$/).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  format: z.enum(['json', 'csv']).default('json')
}).refine(
  q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86_400_000,
  'Choose a valid date range of up to one year'
)

interface StoredDimensionRow {
  dimensionValue: string
  observedDays: number
  sessions: number
  newUsers: number
  engagedSessions: number
  engagementRate: number | null
  avgSessionDuration: number | null
  keyEvents: number
}

export interface Ga4RankedDimensionRow {
  rank: number
  dimensionValue: string
  screenPageViews: number | null
  periodUniqueUsers: number | null
  newUsers: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null
  avgSessionDuration: number | null
  keyEvents: number | null
  observedDays: number | null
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
      statusMessage: 'Invalid GA4 dimension filter, pagination or date range'
    })
  }

  const { startDate, endDate, scope, dimension, propertyId, search, page, pageSize, format } = parsed.data
  const dimMeta = GA4_REPORT_DIMENSIONS[dimension as Ga4ReportDimensionKey]
  const requiresLiveGa4 = dimension === 'pagePath' || scope === 'paid_search'

  const mappedProperties = await loadDealerGa4Properties(client.clientId)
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
      dimension,
      dimensionLabel: dimMeta.label,
      scope,
      startDate,
      endDate,
      source: 'unmapped' as const,
      requiresSingleProperty: false,
      incomplete: true,
      truncated: false,
      totalRows: 0,
      matchedRows: 0,
      page,
      pageSize,
      totalPages: 0,
      notice: 'No GA4 property is mapped to this dealer.',
      prerequisites: buildUnmappedPrerequisites(),
      properties: [],
      rows: []
    }
  }

  const selection = resolveSelectedGa4Properties(mappedProperties, propertyId)
  const publicProperties = mappedProperties.map(p => sanitizePublicProperty(p))

  // Paid Search breakdown and pagePath views require a single property in live GA4 Data API.
  if (requiresLiveGa4 && selection.isMultiPropertyRollup) {
    if (format === 'csv') {
      throw createError({
        statusCode: 409,
        statusMessage: 'Select a single mapped GA4 property before exporting Paid Search or page-path views CSV'
      })
    }
    return {
      mapped: true,
      dimension,
      dimensionLabel: dimMeta.label,
      scope,
      startDate,
      endDate,
      source: 'select_single_property' as const,
      requiresSingleProperty: true,
      incomplete: true,
      truncated: false,
      totalRows: 0,
      matchedRows: 0,
      page,
      pageSize,
      totalPages: 0,
      notice: `Select a single GA4 property to view ${scope === 'paid_search' ? 'Paid Search ' : ''}${dimMeta.label.toLowerCase()} breakdowns with period-unique users and page views. Combining page paths across separate dealership websites would mix distinct sites.`,
      prerequisites: [],
      properties: publicProperties,
      rows: []
    }
  }

  let rankedRows: Ga4RankedDimensionRow[] = []
  let source: 'live_ga4' | 'stored_ga4_daily_dimension' | 'unavailable' = 'unavailable'
  let apiRowCount = 0
  let truncated = false
  let incomplete = false
  let notice: string | null = null

  if (selection.singleProperty && selection.singleProperty.connection_status === 'active') {
    try {
      const oauthConfig = resolveGoogleOAuthRuntimeConfig(event)
      const accessToken = await ensureFreshGa4Token(selection.singleProperty, oauthConfig)
      const live = await fetchGa4LiveDimensionReport(selection.singleProperty.property_id, accessToken, {
        dimension,
        scope,
        startDate,
        endDate
      })
      rankedRows = live.rows.map((r, index) => ({
        rank: index + 1,
        dimensionValue: r.dimensionValue,
        screenPageViews: r.screenPageViews,
        periodUniqueUsers: r.periodUniqueUsers,
        newUsers: r.newUsers,
        sessions: r.sessions,
        engagedSessions: r.engagedSessions,
        engagementRate: r.engagementRate,
        avgSessionDuration: r.avgSessionDuration,
        keyEvents: r.keyEvents,
        observedDays: null
      }))
      apiRowCount = live.apiRowCount
      truncated = live.truncated
      source = 'live_ga4'
      if (truncated) {
        notice = `Showing the top ${rankedRows.length} of ${apiRowCount} ranked ${dimMeta.label.toLowerCase()} rows returned by GA4.`
      }
    } catch {
      if (requiresLiveGa4) {
        if (format === 'csv') {
          throw createError({
            statusCode: 502,
            statusMessage: 'Live GA4 dimension export unavailable. Try a shorter period or check the GA4 connection.'
          })
        }
        return {
          mapped: true,
          dimension,
          dimensionLabel: dimMeta.label,
          scope,
          startDate,
          endDate,
          source: 'unavailable' as const,
          requiresSingleProperty: false,
          incomplete: true,
          truncated: false,
          totalRows: 0,
          matchedRows: 0,
          page,
          pageSize,
          totalPages: 0,
          notice: `Live GA4 Data API could not be reached for ${scope === 'paid_search' ? 'Paid Search ' : ''}${dimMeta.label.toLowerCase()}. Stored daily dimension tables do not contain Paid Search filters or page-path views.`,
          prerequisites: [],
          properties: publicProperties,
          rows: []
        }
      }
      incomplete = true
      notice = 'Live GA4 API was temporarily unavailable; showing stored daily GA4 dimension rows. Period-unique users and page views stay blank rather than summing daily counts.'
    }
  } else if (requiresLiveGa4) {
    if (format === 'csv') {
      throw createError({
        statusCode: 409,
        statusMessage: 'GA4 connection is inactive; reconnect GA4 before exporting live Paid Search or page-path views'
      })
    }
    return {
      mapped: true,
      dimension,
      dimensionLabel: dimMeta.label,
      scope,
      startDate,
      endDate,
      source: 'unavailable' as const,
      requiresSingleProperty: false,
      incomplete: true,
      truncated: false,
      totalRows: 0,
      matchedRows: 0,
      page,
      pageSize,
      totalPages: 0,
      notice: 'The GA4 OAuth connection for this property is inactive. Reconnect GA4 to load Paid Search filters and page-path views.',
      prerequisites: [],
      properties: publicProperties,
      rows: []
    }
  }

  // Fallback to stored `ga4_daily_dimension` ONLY for `scope === 'all'` and stored dimension types.
  if (source !== 'live_ga4' && dimMeta.storedType) {
    const activePropertyIds = selection.activeProperties.map(p => p.property_id)
    const storedRows = await queryRows<StoredDimensionRow>(
      `SELECT dimension_value AS "dimensionValue",
              COUNT(DISTINCT metric_date)::int AS "observedDays",
              COALESCE(SUM(sessions), 0)::float8 AS sessions,
              COALESCE(SUM(new_users), 0)::float8 AS "newUsers",
              COALESCE(SUM(engaged_sessions), 0)::float8 AS "engagedSessions",
              (100.0 * SUM(engagement_rate * sessions) / NULLIF(SUM(sessions), 0))::float8 AS "engagementRate",
              (SUM(avg_session_duration * sessions) / NULLIF(SUM(sessions), 0))::float8 AS "avgSessionDuration",
              COALESCE(SUM(key_events), 0)::float8 AS "keyEvents"
       FROM ga4_daily_dimension
       WHERE client_id = $1
         AND property_id = ANY($2::text[])
         AND dimension_type = $3
         AND metric_date BETWEEN $4::date AND $5::date
       GROUP BY dimension_value
       ORDER BY SUM(sessions) DESC, dimension_value ASC
       LIMIT 1000`,
      [client.clientId, activePropertyIds, dimMeta.storedType, startDate, endDate]
    )

    rankedRows = storedRows.map((r, index) => ({
      rank: index + 1,
      dimensionValue: r.dimensionValue,
      screenPageViews: null,
      periodUniqueUsers: null,
      newUsers: r.newUsers,
      sessions: r.sessions,
      engagedSessions: r.engagedSessions,
      engagementRate: r.engagementRate,
      avgSessionDuration: r.avgSessionDuration,
      keyEvents: r.keyEvents,
      observedDays: r.observedDays
    }))
    apiRowCount = rankedRows.length
    source = 'stored_ga4_daily_dimension'
    if (!notice) {
      notice = selection.isMultiPropertyRollup
        ? 'Showing stored daily GA4 dimension totals across all mapped properties. Period-unique users and page views stay blank — select a single property for live GA4 period-unique users and views.'
        : 'Showing stored daily GA4 dimension totals. Period-unique users and page views stay blank when live GA4 is unavailable.'
    }
  }

  const normalizedSearch = search?.toLowerCase() || ''
  const filteredRows = normalizedSearch
    ? rankedRows.filter(r => r.dimensionValue.toLowerCase().includes(normalizedSearch))
    : rankedRows

  if (format === 'csv') {
    if (incomplete && requiresLiveGa4) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Complete export unavailable for disconnected or partial GA4 data'
      })
    }
    const propertyLabel = selection.singleProperty
      ? `${selection.singleProperty.property_display_name || selection.singleProperty.property_id} (${selection.singleProperty.property_id})`
      : `All ${mappedProperties.length} mapped GA4 properties`
    const scopeLabel = scope === 'paid_search' ? 'Paid Search' : 'All traffic'

    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(
      event,
      'Content-Disposition',
      `attachment; filename="ga4-${scope}-${dimension}-${startDate}-${endDate}.csv"`
    )

    return serializeSafeCsv(
      [
        'Rank', 'Scope', 'Property', 'Start date', 'End date', dimMeta.label,
        'Views', 'Period-unique users', 'New users', 'Sessions', 'Engaged sessions',
        'Engagement rate (%)', 'Avg. session duration (s)', 'Key events', 'Source'
      ],
      filteredRows.map(r => [
        r.rank,
        scopeLabel,
        propertyLabel,
        startDate,
        endDate,
        r.dimensionValue,
        r.screenPageViews,
        r.periodUniqueUsers,
        r.newUsers,
        r.sessions,
        r.engagedSessions,
        r.engagementRate != null ? Number(r.engagementRate.toFixed(2)) : null,
        r.avgSessionDuration != null ? Number(r.avgSessionDuration.toFixed(2)) : null,
        r.keyEvents,
        source
      ])
    )
  }

  const matchedRows = filteredRows.length
  const totalPages = matchedRows > 0 ? Math.ceil(matchedRows / pageSize) : 0
  const safePage = totalPages > 0 ? Math.min(page, totalPages) : 1
  const startIdx = (safePage - 1) * pageSize
  const pageRows = filteredRows.slice(startIdx, startIdx + pageSize)

  return {
    mapped: true,
    dimension,
    dimensionLabel: dimMeta.label,
    scope,
    startDate,
    endDate,
    source,
    requiresSingleProperty: false,
    incomplete,
    truncated,
    totalRows: apiRowCount,
    matchedRows,
    page: safePage,
    pageSize,
    totalPages,
    notice,
    prerequisites: [],
    properties: publicProperties,
    rows: pageRows
  }
})
