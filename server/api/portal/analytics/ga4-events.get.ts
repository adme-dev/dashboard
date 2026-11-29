/**
 * Portal GA4 Event Definitions & Coverage — dealer-scoped
 * GET /api/portal/analytics/ga4-events?startDate=&endDate=&scope=all|paid_search&propertyId=&format=json|csv
 *
 * Combines:
 * - Configured GA4 Key Event definitions from GA4 Admin API `/properties/{id}/keyEvents`
 * - Period event counts, key-event counts and period-unique users from live GA4 Data API
 * - Stored `ga4_daily_event` observed days (and fallback when live GA4 is unavailable
 *   for `scope=all`)
 * - Transparent 4-category dealer conversion coverage summary (vehicle/stock enquiry,
 *   finance, phone click, form submit) without overriding real GA4 definitions.
 */
import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryRows } from '~~/server/utils/db'
import { ensureFreshGa4Token } from '~~/server/utils/ga4Sync'
import { resolveGoogleOAuthRuntimeConfig } from '~~/server/utils/googleOAuthRuntimeConfig'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import {
  buildEventCoverageSummary,
  buildUnmappedPrerequisites,
  fetchGa4KeyEventDefinitions,
  fetchGa4LiveEvents,
  loadDealerGa4Properties,
  resolveSelectedGa4Properties,
  sanitizePublicProperty,
  type Ga4KeyEventDefinition,
  type Ga4ObservedEvent
} from '~~/server/utils/portalGa4Report'

const querySchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  scope: z.enum(['all', 'paid_search']).default('all'),
  propertyId: z.string().regex(/^\d+$/).optional(),
  format: z.enum(['json', 'csv']).default('json')
}).refine(
  q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86_400_000,
  'Choose a valid date range of up to one year'
)

interface StoredEventRow {
  eventName: string
  observedDays: number
  eventCount: number
  eventValue: number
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
      statusMessage: 'Invalid GA4 event query parameters or date range'
    })
  }

  const { startDate, endDate, scope, propertyId, format } = parsed.data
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
      scope,
      startDate,
      endDate,
      definitionsStatus: 'unmapped' as const,
      observedSource: 'unmapped' as const,
      requiresSingleProperty: false,
      truncated: false,
      notice: 'No GA4 property is mapped to this dealer.',
      prerequisites: buildUnmappedPrerequisites(),
      properties: [],
      summary: {
        configuredKeyEventsCount: 0,
        configuredAndObservedCount: 0,
        configuredZeroObservedCount: 0,
        observedEventsCount: 0
      },
      categories: [],
      events: []
    }
  }

  const selection = resolveSelectedGa4Properties(mappedProperties, propertyId)
  const publicProperties = mappedProperties.map(p => sanitizePublicProperty(p))

  if (scope === 'paid_search' && selection.isMultiPropertyRollup) {
    if (format === 'csv') {
      throw createError({
        statusCode: 409,
        statusMessage: 'Select a single mapped GA4 property before exporting Paid Search events CSV'
      })
    }
    return {
      mapped: true,
      scope,
      startDate,
      endDate,
      definitionsStatus: 'select_single_property' as const,
      observedSource: 'select_single_property' as const,
      requiresSingleProperty: true,
      truncated: false,
      notice: 'Select a single mapped GA4 property to inspect Paid Search event counts and property-level GA4 key-event definitions.',
      prerequisites: [],
      properties: publicProperties,
      summary: {
        configuredKeyEventsCount: 0,
        configuredAndObservedCount: 0,
        configuredZeroObservedCount: 0,
        observedEventsCount: 0
      },
      categories: [],
      events: []
    }
  }

  // Load stored `ga4_daily_event` rows for `observedDays` (and fallback for `all` scope).
  const activePropertyIds = selection.activeProperties.map(p => p.property_id)
  const storedEvents = scope === 'all'
    ? await queryRows<StoredEventRow>(
        `SELECT event_name AS "eventName",
                COUNT(DISTINCT metric_date)::int AS "observedDays",
                COALESCE(SUM(event_count), 0)::float8 AS "eventCount",
                COALESCE(SUM(event_value), 0)::float8 AS "eventValue"
         FROM ga4_daily_event
         WHERE client_id = $1
           AND property_id = ANY($2::text[])
           AND metric_date BETWEEN $3::date AND $4::date
         GROUP BY event_name
         ORDER BY SUM(event_count) DESC, event_name ASC`,
        [client.clientId, activePropertyIds, startDate, endDate]
      )
    : []

  const observedDaysByEvent = new Map(storedEvents.map(r => [r.eventName, r.observedDays]))

  let definitions: Ga4KeyEventDefinition[] | null = null
  let definitionsStatus: 'live_admin_api' | 'select_single_property' | 'inactive_connection' | 'unavailable' = 'unavailable'
  let observedEvents: Ga4ObservedEvent[] = []
  let observedSource: 'live_ga4' | 'stored_ga4_daily_event' | 'unavailable' = 'unavailable'
  let truncated = false
  const notices: string[] = []

  if (selection.isMultiPropertyRollup) {
    definitionsStatus = 'select_single_property'
    notices.push('GA4 key-event definitions are property-specific. Select a single mapped property to verify configured key events alongside observed event counts.')
    observedEvents = storedEvents.map(r => ({
      eventName: r.eventName,
      eventCount: r.eventCount,
      keyEvents: null,
      periodUniqueUsers: null,
      eventValue: r.eventValue,
      observedDays: r.observedDays
    }))
    observedSource = 'stored_ga4_daily_event'
  } else if (selection.singleProperty && selection.singleProperty.connection_status !== 'active') {
    definitionsStatus = 'inactive_connection'
    notices.push('The GA4 OAuth connection for this property is inactive. Key-event definitions and live event counts require an active connection.')
    if (scope === 'all') {
      observedEvents = storedEvents.map(r => ({
        eventName: r.eventName,
        eventCount: r.eventCount,
        keyEvents: null,
        periodUniqueUsers: null,
        eventValue: r.eventValue,
        observedDays: r.observedDays
      }))
      observedSource = 'stored_ga4_daily_event'
    } else if (format === 'csv') {
      throw createError({
        statusCode: 409,
        statusMessage: 'GA4 connection is inactive; reconnect GA4 before exporting Paid Search events'
      })
    }
  } else if (selection.singleProperty) {
    try {
      const oauthConfig = resolveGoogleOAuthRuntimeConfig(event)
      const accessToken = await ensureFreshGa4Token(selection.singleProperty, oauthConfig)

      const [defsResult, liveEventsResult] = await Promise.allSettled([
        fetchGa4KeyEventDefinitions(selection.singleProperty.property_id, accessToken),
        fetchGa4LiveEvents(selection.singleProperty.property_id, accessToken, { startDate, endDate, scope })
      ])

      if (defsResult.status === 'fulfilled') {
        definitions = defsResult.value
        definitionsStatus = 'live_admin_api'
      } else {
        definitionsStatus = 'unavailable'
        notices.push('Configured GA4 key-event definitions could not be loaded from the GA4 Admin API.')
      }

      if (liveEventsResult.status === 'fulfilled') {
        observedEvents = liveEventsResult.value.rows
        truncated = liveEventsResult.value.truncated
        observedSource = 'live_ga4'
      } else if (scope === 'all') {
        observedEvents = storedEvents.map(r => ({
          eventName: r.eventName,
          eventCount: r.eventCount,
          keyEvents: null,
          periodUniqueUsers: null,
          eventValue: r.eventValue,
          observedDays: r.observedDays
        }))
        observedSource = 'stored_ga4_daily_event'
        notices.push('Live GA4 event totals could not be loaded; showing stored daily GA4 events without period-unique user counts.')
      } else {
        observedSource = 'unavailable'
        notices.push('Live Paid Search GA4 events could not be loaded. Stored daily event rows are not channel-filtered.')
        if (format === 'csv') {
          throw createError({
            statusCode: 502,
            statusMessage: 'Paid Search GA4 events export unavailable'
          })
        }
      }
    } catch (err) {
      if ((err as { statusCode?: number })?.statusCode) throw err
      definitionsStatus = 'unavailable'
      if (scope === 'all') {
        observedEvents = storedEvents.map(r => ({
          eventName: r.eventName,
          eventCount: r.eventCount,
          keyEvents: null,
          periodUniqueUsers: null,
          eventValue: r.eventValue,
          observedDays: r.observedDays
        }))
        observedSource = 'stored_ga4_daily_event'
        notices.push('Live GA4 API token or request failed; showing stored daily GA4 events only.')
      } else {
        if (format === 'csv') {
          throw createError({
            statusCode: 502,
            statusMessage: 'Paid Search GA4 events export unavailable'
          })
        }
        notices.push('Live Paid Search GA4 events could not be loaded.')
      }
    }
  }

  const { events, categories } = buildEventCoverageSummary(definitions, observedEvents, observedDaysByEvent)

  if (format === 'csv') {
    const propertyLabel = selection.singleProperty
      ? `${selection.singleProperty.property_display_name || selection.singleProperty.property_id} (${selection.singleProperty.property_id})`
      : `All ${mappedProperties.length} mapped GA4 properties`
    const scopeLabel = scope === 'paid_search' ? 'Paid Search' : 'All traffic'

    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(
      event,
      'Content-Disposition',
      `attachment; filename="ga4-${scope}-events-${startDate}-${endDate}.csv"`
    )

    return serializeSafeCsv(
      [
        'Scope', 'Property', 'Start date', 'End date', 'Event name',
        'Configured key event', 'Counting method', 'Coverage status',
        'Category match (name heuristic)', 'Observed days', 'Event count',
        'Key events', 'Period-unique users', 'Event value', 'Definitions source', 'Observed source'
      ],
      events.map(e => [
        scopeLabel,
        propertyLabel,
        startDate,
        endDate,
        e.eventName,
        e.isConfiguredKeyEvent == null ? 'Unknown' : e.isConfiguredKeyEvent ? 'Yes' : 'No',
        e.countingMethod,
        e.coverageStatus,
        e.categoryMatch,
        e.observedDays,
        e.eventCount,
        e.keyEvents,
        e.periodUniqueUsers,
        e.eventValue,
        definitionsStatus,
        observedSource
      ])
    )
  }

  return {
    mapped: true,
    scope,
    startDate,
    endDate,
    definitionsStatus,
    observedSource,
    requiresSingleProperty: false,
    truncated,
    notice: notices.length ? notices.join(' ') : null,
    prerequisites: [],
    properties: publicProperties,
    summary: {
      configuredKeyEventsCount: events.filter(e => e.isConfiguredKeyEvent === true).length,
      configuredAndObservedCount: events.filter(e => e.coverageStatus === 'configured_and_observed').length,
      configuredZeroObservedCount: events.filter(e => e.coverageStatus === 'configured_zero_observed').length,
      observedEventsCount: events.filter(e => e.eventCount > 0).length
    },
    categories,
    events
  }
})
