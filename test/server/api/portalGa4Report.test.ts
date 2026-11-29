import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import reportHandler from '~~/server/api/portal/analytics/ga4-report.get'
import dimensionsHandler from '~~/server/api/portal/analytics/ga4-dimensions.get'
import eventsHandler from '~~/server/api/portal/analytics/ga4-events.get'
import {
  buildEventCoverageSummary,
  classifyDealerEventCategory,
  computeComparisonWindow,
  computeMissingDateRanges
} from '~~/server/utils/portalGa4Report'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  queryRows: vi.fn(),
  queryOne: vi.fn(),
  ensureToken: vi.fn(),
  oauthConfig: vi.fn(),
  timezone: vi.fn(),
  ofetch: vi.fn()
}))

vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: mocks.auth }))
vi.mock('~~/server/utils/db', () => ({
  queryRows: mocks.queryRows,
  queryOne: mocks.queryOne
}))
vi.mock('~~/server/utils/ga4Sync', () => ({ ensureFreshGa4Token: mocks.ensureToken }))
vi.mock('~~/server/utils/googleOAuthRuntimeConfig', () => ({ resolveGoogleOAuthRuntimeConfig: mocks.oauthConfig }))
vi.mock('~~/server/utils/tracking/analytics-window', () => ({ resolveClientTimezone: mocks.timezone }))
vi.mock('ofetch', () => ({ ofetch: mocks.ofetch }))

function makeEvent(params: string) {
  return createEvent(
    { url: '/?' + params, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1]
  )
}

function mappedProp(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    property_id: '307946695',
    client_id: 'dealer-1',
    connection_id: 'conn-1',
    property_display_name: 'Kevin Dennis Volkswagen - GA4',
    dimension_synced_at: '2026-11-29T05:31:45.925Z',
    connection_status: 'active',
    account_name: 'advertising@adme.net.au',
    access_token: 'secret-token',
    refresh_token: 'secret-refresh',
    token_expires_at: '2026-11-29T12:00:00.000Z',
    last_run_at: '2026-11-29T07:00:44.004Z',
    last_success_at: '2026-11-29T07:00:44.004Z',
    last_error: null,
    ...overrides
  }
}

const octRange = 'startDate=2026-10-01&endDate=2026-10-31'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({
    clientId: 'dealer-1',
    clientName: 'Dealer One',
    permissions: { canViewAnalytics: true }
  })
  mocks.queryRows.mockResolvedValue([])
  mocks.queryOne.mockResolvedValue({ minDate: null, maxDate: null, latestSyncedAt: null })
  mocks.ensureToken.mockResolvedValue('fresh-access-token')
  mocks.oauthConfig.mockReturnValue({ googleClientId: 'cid', googleClientSecret: 'csec' })
  mocks.timezone.mockResolvedValue('Australia/Melbourne')
})

describe('portalGa4Report pure helpers', () => {
  it('compares full calendar months to the full prior calendar month including February', () => {
    expect(computeComparisonWindow('2026-10-01', '2026-10-31')).toEqual({
      prevStart: '2026-09-01',
      prevEnd: '2026-09-30',
      isFullCalendarMonth: true
    })
    expect(computeComparisonWindow('2026-03-01', '2026-03-31')).toEqual({
      prevStart: '2026-02-01',
      prevEnd: '2026-02-28',
      isFullCalendarMonth: true
    })
    expect(computeComparisonWindow('2024-03-01', '2024-03-31')).toEqual({
      prevStart: '2024-02-01',
      prevEnd: '2024-02-29',
      isFullCalendarMonth: true
    })
    expect(computeComparisonWindow('2026-11-10', '2026-11-16')).toEqual({
      prevStart: '2026-11-03',
      prevEnd: '2026-11-09',
      isFullCalendarMonth: false
    })
  })

  it('groups missing dates into compact ranges', () => {
    expect(computeMissingDateRanges('2026-10-01', '2026-10-07', ['2026-10-01', '2026-10-04', '2026-10-07']))
      .toEqual(['2026-10-02 – 2026-10-03', '2026-10-05 – 2026-10-06'])
  })

  it('classifies automotive event names conservatively and merges definitions with observations', () => {
    expect(classifyDealerEventCategory('Phone Number Click')).toBe('phone_click')
    expect(classifyDealerEventCategory('Finance Calculator')).toBe('finance')
    expect(classifyDealerEventCategory('Stock Quick Enquiry')).toBe('vehicle_enquiry')
    expect(classifyDealerEventCategory('form_submit')).toBe('form_submit')
    expect(classifyDealerEventCategory('form_start')).toBeNull()
    expect(classifyDealerEventCategory('page_view')).toBeNull()

    const merged = buildEventCoverageSummary(
      [
        { eventName: 'New Car Form Enquiry', countingMethod: 'ONCE_PER_EVENT', custom: true, deletable: true, createTime: null },
        { eventName: 'Sales Call', countingMethod: 'ONCE_PER_EVENT', custom: true, deletable: true, createTime: null }
      ],
      [
        { eventName: 'New Car Form Enquiry', eventCount: 12, keyEvents: 12, periodUniqueUsers: 10, eventValue: 0, observedDays: null },
        { eventName: 'Finance Calculator', eventCount: 45, keyEvents: 0, periodUniqueUsers: 40, eventValue: 0, observedDays: null }
      ],
      new Map([['New Car Form Enquiry', 8], ['Finance Calculator', 23]])
    )

    expect(merged.events.find(e => e.eventName === 'New Car Form Enquiry')).toMatchObject({
      isConfiguredKeyEvent: true,
      coverageStatus: 'configured_and_observed',
      observedDays: 8,
      categoryMatch: 'vehicle_enquiry'
    })
    expect(merged.events.find(e => e.eventName === 'Sales Call')).toMatchObject({
      isConfiguredKeyEvent: true,
      coverageStatus: 'configured_zero_observed',
      eventCount: 0,
      categoryMatch: 'phone_click'
    })
    expect(merged.events.find(e => e.eventName === 'Finance Calculator')).toMatchObject({
      isConfiguredKeyEvent: false,
      coverageStatus: 'observed_not_key_event',
      categoryMatch: 'finance'
    })
    expect(merged.categories).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'vehicle_enquiry', status: 'configured_and_observed', observedEventCount: 12 }),
        expect.objectContaining({ key: 'phone_click', status: 'configured_not_observed', observedEventCount: 0 }),
        expect.objectContaining({ key: 'finance', status: 'observed_unconfigured', observedEventCount: 45 }),
        expect.objectContaining({ key: 'form_submit', status: 'none_matched', observedEventCount: 0 })
      ])
    )
  })
})

describe('dealer authorization and validation across GA4 reporting endpoints', () => {
  it.each([reportHandler, dimensionsHandler, eventsHandler])(
    'rejects portal users without analytics permission before any DB or GA4 lookup',
    async (handler) => {
      mocks.auth.mockResolvedValue({ clientId: 'dealer-1', permissions: { canViewAnalytics: false } })
      await expect(handler(makeEvent(octRange))).rejects.toMatchObject({ statusCode: 403 })
      expect(mocks.queryRows).not.toHaveBeenCalled()
      expect(mocks.ofetch).not.toHaveBeenCalled()
    }
  )

  it('rejects invalid dates, ranges over 1 year, and invalid property IDs', async () => {
    for (const q of [
      'startDate=2026-02-30&endDate=2026-03-02',
      'startDate=2026-10-31&endDate=2026-10-01',
      'startDate=2025-01-01&endDate=2026-06-01',
      `${octRange}&propertyId=abc`,
      `${octRange}&scope=organic`
    ]) {
      await expect(reportHandler(makeEvent(q))).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(mocks.queryRows).not.toHaveBeenCalled()
  })

  it.each([reportHandler, dimensionsHandler, eventsHandler])(
    'ignores spoofed clientId and rejects requesting a propertyId not mapped to the authenticated dealer',
    async (handler) => {
      mocks.queryRows.mockResolvedValueOnce([mappedProp({ property_id: '307946695' })])
      await expect(handler(makeEvent(`${octRange}&clientId=other-dealer&propertyId=999999999`)))
        .rejects.toMatchObject({ statusCode: 403 })
      expect(mocks.queryRows).toHaveBeenCalledTimes(1)
      expect(mocks.queryRows.mock.calls[0]?.[1]).toEqual(['dealer-1'])
      expect(mocks.ofetch).not.toHaveBeenCalled()
    }
  )

  it('returns truthful unmapped prerequisites and refuses CSV when dealer has no GA4 property', async () => {
    mocks.queryRows.mockResolvedValueOnce([])
    const res = await reportHandler(makeEvent(octRange))
    expect(res).toMatchObject({
      mapped: false,
      liveMetricsStatus: 'unmapped',
      totals: [],
      properties: []
    })
    expect((res as { prerequisites: string[] }).prerequisites.length).toBeGreaterThanOrEqual(3)

    mocks.queryRows.mockResolvedValueOnce([])
    await expect(reportHandler(makeEvent(`${octRange}&format=csv`))).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('GET /api/portal/analytics/ga4-report', () => {
  it('uses live GA4 period-unique users (order-independent date_range_0/1) rather than summing daily users', async () => {
    mocks.queryRows
      .mockResolvedValueOnce([mappedProp()])
      .mockResolvedValueOnce([
        // Stored daily rows whose summed total_users (6380) intentionally differs from live period-unique (5504)
        { day: '2026-10-01', sessions: 300, dailyUsersSum: 3200, newUsers: 250, engagedSessions: 170, engagementRate: 56.6, avgSessionDuration: 140, keyEvents: 10, syncedAt: '2026-11-29T07:00:00Z' },
        { day: '2026-10-02', sessions: 310, dailyUsersSum: 3180, newUsers: 260, engagedSessions: 180, engagementRate: 58.0, avgSessionDuration: 145, keyEvents: 12, syncedAt: '2026-11-29T07:00:00Z' }
      ])
      .mockResolvedValueOnce([
        { channel: 'Paid Search', observedDays: 2, sessions: 200, dailyUsersSum: 190, newUsers: 180, engagedSessions: 120, engagementRate: 60, avgSessionDuration: 130, keyEvents: 8 }
      ])
    mocks.queryOne.mockResolvedValueOnce({ minDate: '2026-05-17', maxDate: '2026-11-29', latestSyncedAt: '2026-11-29T07:00:00Z' })

    // GA4 returns date_range_1 BEFORE date_range_0!
    mocks.ofetch
      .mockResolvedValueOnce({
        reports: [
          {
            rows: [
              { dimensionValues: [{ value: 'date_range_1' }], metricValues: [{ value: '6218' }, { value: '6243' }, { value: '7174' }, { value: '3794' }, { value: '0.5289' }, { value: '172.9' }, { value: '182' }, { value: '22893' }] },
              { dimensionValues: [{ value: 'date_range_0' }], metricValues: [{ value: '5504' }, { value: '5538' }, { value: '6323' }, { value: '3476' }, { value: '0.5497' }, { value: '141.7' }, { value: '176' }, { value: '19850' }] }
            ]
          },
          {
            rows: [
              { dimensionValues: [{ value: 'Paid Search' }], metricValues: [{ value: '1203' }, { value: '1206' }, { value: '1295' }, { value: '820' }, { value: '0.6332' }, { value: '137.1' }, { value: '102' }, { value: '3662' }] }
            ]
          }
        ]
      })
      .mockResolvedValueOnce({ displayName: 'Kevin Dennis Volkswagen - GA4', timeZone: 'Australia/Sydney', currencyCode: 'AUD' })

    const res = await reportHandler(makeEvent(octRange)) as {
      mapped: boolean
      liveMetricsStatus: string
      properties: Array<Record<string, unknown>>
      totals: Array<Record<string, unknown>>
      channels: Array<Record<string, unknown>>
    }

    expect(res.mapped).toBe(true)
    expect(res.liveMetricsStatus).toBe('live')
    // Never leaks OAuth tokens into public response
    expect(res.properties[0]).not.toHaveProperty('access_token')
    expect(res.properties[0]).not.toHaveProperty('refresh_token')
    expect(res.properties[0]).toMatchObject({ timeZone: 'Australia/Sydney', currencyCode: 'AUD' })
    expect(res.totals[0]).toMatchObject({
      period: 'Selected',
      periodUniqueUsers: 5504,
      periodUniqueUsersSource: 'live_ga4_period_aggregate',
      sessions: 6323,
      screenPageViews: 19850,
      observedDays: 2,
      expectedDays: 31
    })
    expect(res.totals[1]).toMatchObject({
      period: 'Previous period',
      start: '2026-09-01',
      end: '2026-09-30',
      periodUniqueUsers: 6218,
      sessions: 7174
    })
    expect(res.channels[0]).toMatchObject({
      channel: 'Paid Search',
      periodUniqueUsers: 1203,
      screenPageViews: 3662,
      source: 'live_ga4'
    })
  })

  it('never sums daily users when live GA4 fails and marks missing days blank in Daily CSV', async () => {
    mocks.queryRows
      .mockResolvedValueOnce([mappedProp()])
      .mockResolvedValueOnce([
        { day: '2026-10-02', sessions: 100, dailyUsersSum: 90, newUsers: 80, engagedSessions: 60, engagementRate: 60, avgSessionDuration: 120, keyEvents: 4, syncedAt: '2026-11-29T07:00:00Z' }
      ])
      .mockResolvedValueOnce([])
    mocks.ofetch.mockRejectedValueOnce(new Error('GA4 503'))

    const json = await reportHandler(makeEvent('startDate=2026-10-01&endDate=2026-10-03&scope=paid_search')) as {
      liveMetricsStatus: string
      totals: Array<Record<string, unknown>>
    }
    expect(json.liveMetricsStatus).toBe('unavailable')
    expect(json.totals[0]).toMatchObject({
      periodUniqueUsers: null,
      periodUniqueUsersSource: 'unavailable_live_api',
      screenPageViews: null,
      sessions: 100,
      metricsSource: 'stored_daily_channel',
      missingDateRanges: ['2026-10-01', '2026-10-03']
    })

    // Verify Daily CSV emits all 3 dates with blank cells on uncovered dates
    mocks.queryRows
      .mockResolvedValueOnce([mappedProp()])
      .mockResolvedValueOnce([
        { day: '2026-10-02', sessions: 100, dailyUsersSum: 90, newUsers: 80, engagedSessions: 60, engagementRate: 60, avgSessionDuration: 120, keyEvents: 4, syncedAt: '2026-11-29T07:00:00Z' }
      ])
      .mockResolvedValueOnce([])
    mocks.ofetch.mockRejectedValueOnce(new Error('GA4 503'))

    const csv = String(await reportHandler(makeEvent('startDate=2026-10-01&endDate=2026-10-03&scope=paid_search&level=Day&format=csv')))
    const lines = csv.split('\r\n')
    expect(lines[0]).toContain('Daily users (not period-unique)')
    expect(lines).toHaveLength(4) // header + 3 dates
    expect(lines[1]).toContain(',2026-10-01,No stored GA4 rows,,,,,,,,')
    expect(lines[2]).toContain(',2026-10-02,Stored GA4 rows,100,90,80,60,60,120,4,')
    expect(lines[3]).toContain(',2026-10-03,No stored GA4 rows,,,,,,,,')
  })

  it('refuses to fabricate cross-property period-unique users when multiple properties are rolled up', async () => {
    mocks.queryRows
      .mockResolvedValueOnce([
        mappedProp({ property_id: '307946695', property_display_name: 'VW' }),
        mappedProp({ property_id: '395546695', property_display_name: 'Holden' })
      ])
      .mockResolvedValueOnce([
        { day: '2026-10-01', sessions: 500, dailyUsersSum: 450, newUsers: 400, engagedSessions: 300, engagementRate: 60, avgSessionDuration: 110, keyEvents: 20, syncedAt: '2026-11-29T07:00:00Z' }
      ])
      .mockResolvedValueOnce([])

    const res = await reportHandler(makeEvent('startDate=2026-10-01&endDate=2026-10-01')) as {
      isMultiPropertyRollup: boolean
      liveMetricsStatus: string
      totals: Array<Record<string, unknown>>
    }
    expect(res.isMultiPropertyRollup).toBe(true)
    expect(res.liveMetricsStatus).toBe('multi_property_rollup')
    expect(res.totals[0]).toMatchObject({
      periodUniqueUsers: null,
      periodUniqueUsersSource: 'unavailable_multi_property',
      sessions: 500
    })
    expect(mocks.ofetch).not.toHaveBeenCalled()
  })
})

describe('GET /api/portal/analytics/ga4-dimensions', () => {
  it('returns ranked, paginated Paid Search page paths & views and formula-safe CSV', async () => {
    mocks.queryRows.mockResolvedValueOnce([mappedProp()])
    mocks.ofetch.mockResolvedValueOnce({
      rowCount: 227,
      rows: [
        { dimensionValues: [{ value: '/new-vehicles/id-buzz/' }], metricValues: [{ value: '397' }, { value: '331' }, { value: '346' }, { value: '185' }, { value: '0.5347' }, { value: '75.5' }, { value: '0' }] },
        { dimensionValues: [{ value: '/' }], metricValues: [{ value: '396' }, { value: '270' }, { value: '283' }, { value: '221' }, { value: '0.7809' }, { value: '129.9' }, { value: '26' }] },
        { dimensionValues: [{ value: '=HYPERLINK("/service/")' }], metricValues: [{ value: '311' }, { value: '276' }, { value: '298' }, { value: '178' }, { value: '0.5973' }, { value: '110.2' }, { value: '51' }] }
      ]
    })

    const page2 = await dimensionsHandler(makeEvent(`${octRange}&scope=paid_search&dimension=pagePath&page=2&pageSize=2`)) as {
      source: string
      totalRows: number
      matchedRows: number
      totalPages: number
      truncated: boolean
      rows: Array<Record<string, unknown>>
    }

    // Verify GA4 Data API request applied Paid Search channel filter
    const apiBody = mocks.ofetch.mock.calls[0]?.[1]?.body
    expect(apiBody.dimensions).toEqual([{ name: 'pagePath' }])
    expect(apiBody.dimensionFilter).toEqual({
      filter: {
        fieldName: 'sessionDefaultChannelGroup',
        stringFilter: { matchType: 'EXACT', value: 'Paid Search' }
      }
    })

    expect(page2).toMatchObject({
      source: 'live_ga4',
      totalRows: 227,
      matchedRows: 3,
      totalPages: 2,
      truncated: true
    })
    expect(page2.rows).toHaveLength(1)
    expect(page2.rows[0]).toMatchObject({
      rank: 3,
      dimensionValue: '=HYPERLINK("/service/")',
      screenPageViews: 311,
      periodUniqueUsers: 276,
      keyEvents: 51
    })

    // CSV export neutralizes leading '=' formula injection
    mocks.queryRows.mockResolvedValueOnce([mappedProp()])
    mocks.ofetch.mockResolvedValueOnce({
      rowCount: 1,
      rows: [
        { dimensionValues: [{ value: '=HYPERLINK("/service/")' }], metricValues: [{ value: '311' }, { value: '276' }, { value: '298' }, { value: '178' }, { value: '0.5973' }, { value: '110.2' }, { value: '51' }] }
      ]
    })
    const csv = String(await dimensionsHandler(makeEvent(`${octRange}&scope=paid_search&dimension=pagePath&format=csv`)))
    expect(csv).toContain('\'=HYPERLINK(""/service/"")')
  })

  it('requires selecting a single property for multi-property Paid Search page paths, and uses stored fallback for All traffic sourceMedium', async () => {
    const twoProps = [
      mappedProp({ property_id: '307946695', property_display_name: 'VW' }),
      mappedProp({ property_id: '395546695', property_display_name: 'Holden' })
    ]

    mocks.queryRows.mockResolvedValueOnce(twoProps)
    const blocked = await dimensionsHandler(makeEvent(`${octRange}&scope=paid_search&dimension=pagePath`))
    expect(blocked).toMatchObject({
      requiresSingleProperty: true,
      source: 'select_single_property',
      rows: []
    })

    mocks.queryRows.mockResolvedValueOnce(twoProps)
    await expect(dimensionsHandler(makeEvent(`${octRange}&scope=paid_search&dimension=pagePath&format=csv`)))
      .rejects.toMatchObject({ statusCode: 409 })

    // All-traffic stored fallback for sourceMedium leaves periodUniqueUsers and screenPageViews null
    mocks.queryRows
      .mockResolvedValueOnce(twoProps)
      .mockResolvedValueOnce([
        { dimensionValue: 'google / cpc', observedDays: 31, sessions: 1297, newUsers: 1206, engagedSessions: 822, engagementRate: 63.3, avgSessionDuration: 137, keyEvents: 102 }
      ])
    const fallback = await dimensionsHandler(makeEvent(`${octRange}&scope=all&dimension=sourceMedium`)) as {
      source: string
      rows: Array<Record<string, unknown>>
    }
    expect(fallback.source).toBe('stored_ga4_daily_dimension')
    expect(fallback.rows[0]).toMatchObject({
      dimensionValue: 'google / cpc',
      sessions: 1297,
      periodUniqueUsers: null,
      screenPageViews: null
    })
  })
})

describe('GET /api/portal/analytics/ga4-events', () => {
  it('merges live Admin keyEvents definitions with live Data API events and exports CSV', async () => {
    mocks.queryRows
      .mockResolvedValueOnce([mappedProp()])
      .mockResolvedValueOnce([
        { eventName: 'Phone Number Click', observedDays: 26, eventCount: 158, eventValue: 0 },
        { eventName: 'Stock Quick Enquiry', observedDays: 4, eventCount: 5, eventValue: 0 }
      ])

    mocks.ofetch
      .mockResolvedValueOnce({
        keyEvents: [
          { eventName: 'Stock Quick Enquiry', countingMethod: 'ONCE_PER_EVENT', custom: true },
          { eventName: 'Parts Call', countingMethod: 'ONCE_PER_SESSION', custom: true }
        ]
      })
      .mockResolvedValueOnce({
        rowCount: 2,
        rows: [
          { dimensionValues: [{ value: 'Phone Number Click' }], metricValues: [{ value: '158' }, { value: '130' }, { value: '0' }, { value: '0' }] },
          { dimensionValues: [{ value: 'Stock Quick Enquiry' }], metricValues: [{ value: '5' }, { value: '5' }, { value: '5' }, { value: '0' }] }
        ]
      })

    const res = await eventsHandler(makeEvent(octRange)) as {
      definitionsStatus: string
      observedSource: string
      summary: Record<string, number>
      events: Array<Record<string, unknown>>
    }
    expect(res.definitionsStatus).toBe('live_admin_api')
    expect(res.observedSource).toBe('live_ga4')
    expect(res.summary).toEqual({
      configuredKeyEventsCount: 2,
      configuredAndObservedCount: 1,
      configuredZeroObservedCount: 1,
      observedEventsCount: 2
    })
    expect(res.events.find(e => e.eventName === 'Parts Call')).toMatchObject({
      isConfiguredKeyEvent: true,
      countingMethod: 'ONCE_PER_SESSION',
      coverageStatus: 'configured_zero_observed',
      eventCount: 0
    })

    // CSV export includes both configured-zero and observed rows
    mocks.queryRows
      .mockResolvedValueOnce([mappedProp()])
      .mockResolvedValueOnce([])
    mocks.ofetch
      .mockResolvedValueOnce({
        keyEvents: [{ eventName: 'Parts Call', countingMethod: 'ONCE_PER_SESSION', custom: true }]
      })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ dimensionValues: [{ value: 'Phone Number Click' }], metricValues: [{ value: '158' }, { value: '130' }, { value: '0' }, { value: '0' }] }]
      })

    const csv = String(await eventsHandler(makeEvent(`${octRange}&format=csv`)))
    expect(csv).toContain('Configured key event,Counting method,Coverage status')
    expect(csv).toContain('Parts Call,Yes,ONCE_PER_SESSION,configured_zero_observed,phone_click,,0,0,,0')
    expect(csv).toContain('Phone Number Click,No,,observed_not_key_event,phone_click,,158,0,130,0')
  })
})
