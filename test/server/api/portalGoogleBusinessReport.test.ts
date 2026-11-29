import { createEvent } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import gbpReport from '~~/server/api/portal/analytics/gbp-report.get'
import gbpSearchTerms from '~~/server/api/portal/analytics/gbp-search-terms.get'
import {
  classifyGbpMessagesStatus,
  fetchGoogleBusinessMonthlySearchKeywords,
  normalizeGbpSearchKeywords
} from '~~/server/utils/googleBusinessClientReport'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  queryRows: vi.fn(),
  queryOne: vi.fn(),
  execute: vi.fn(),
  resolveToken: vi.fn(),
  enabled: vi.fn()
}))

vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: mocks.auth }))
vi.mock('~~/server/utils/db', () => ({
  queryRows: mocks.queryRows,
  queryOne: mocks.queryOne,
  execute: mocks.execute
}))
vi.mock('~~/server/utils/socialInbox/tokenRefresh', () => ({
  resolveSocialAccountAccessToken: mocks.resolveToken
}))
vi.mock('~~/server/utils/social-providers/google-business-performance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/server/utils/social-providers/google-business-performance')>()
  return {
    ...actual,
    isGoogleBusinessPerformanceEnabled: mocks.enabled
  }
})

function makeEvent(query: string) {
  return createEvent(
    { url: '/?' + query, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1]
  )
}

const range = 'startDate=2026-10-01&endDate=2026-10-31'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({
    clientId: 'dealer-1',
    permissions: { canViewAnalytics: true }
  })
  mocks.enabled.mockReturnValue(true)
  mocks.queryOne.mockImplementation(async (sql: string) => {
    if (sql.includes('reporting_timezone')) return { reporting_timezone: 'Australia/Melbourne' }
    if (sql.includes('AT TIME ZONE')) return { today: '2026-11-29' }
    return null
  })
})

describe('Google Business Profile client portal report', () => {
  it('rejects requests without canViewAnalytics permission', async () => {
    mocks.auth.mockResolvedValue({ clientId: 'dealer-1', permissions: { canViewAnalytics: false } })
    await expect(gbpReport(makeEvent(range))).rejects.toMatchObject({ statusCode: 403 })
    await expect(gbpSearchTerms(makeEvent(range))).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.queryRows).not.toHaveBeenCalled()
  })

  it('rejects invalid dates or ranges exceeding one year', async () => {
    await expect(gbpReport(makeEvent('startDate=2026-11-01&endDate=2026-10-01'))).rejects.toMatchObject({ statusCode: 400 })
    await expect(gbpReport(makeEvent('startDate=2025-01-01&endDate=2026-10-01'))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('rejects querying a locationId not owned by the authenticated dealer', async () => {
    mocks.queryRows.mockResolvedValueOnce([
      {
        id: 'sa-1',
        platform_account_id: 'acc-1:111222333',
        account_name: 'Dealer One Showroom',
        is_active: true,
        last_error: null,
        refresh_token: 'ref-1',
        metadata: { googleBusinessLocationId: '111222333', address: '1 Main Rd' }
      }
    ])
    await expect(gbpReport(makeEvent(range + '&locationId=999999999'))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('returns verified locations, device-split metrics, deprecated messages note and unsupported list', async () => {
    mocks.queryRows
      .mockResolvedValueOnce([
        {
          id: 'sa-1',
          platform_account_id: 'acc-1:111222333',
          account_name: 'Dealer One Showroom',
          is_active: true,
          last_error: null,
          refresh_token: 'ref-1',
          metadata: { googleBusinessLocationId: '111222333', address: '1 Main Rd, Melbourne' }
        }
      ])
      .mockResolvedValueOnce([
        {
          period: 'Selected',
          start: '2026-10-01',
          end: '2026-10-31',
          level: 'Total',
          locationId: null,
          locationName: null,
          day: null,
          observedDays: 31,
          syncedAt: '2026-11-01T00:00:00Z',
          searchDesktopImpressions: 1200,
          searchMobileImpressions: 3400,
          mapsDesktopImpressions: 800,
          mapsMobileImpressions: 2900,
          totalImpressions: 8300,
          websiteClicks: 420,
          callClicks: 195,
          directionRequests: 310,
          messages: null,
          bookings: null
        }
      ])

    const res = await gbpReport(makeEvent(range))
    expect(typeof res).toBe('object')
    if (typeof res === 'string') return
    expect(res.locations).toHaveLength(1)
    expect(res.locations[0]).toMatchObject({
      locationId: '111222333',
      name: 'Dealer One Showroom',
      healthy: true,
      hasRefreshToken: true
    })
    expect(res.context.messagesAvailability.status).toBe('deprecated_or_unavailable')
    expect(res.unavailableMetrics.length).toBeGreaterThanOrEqual(4)
  })

  it('exports full daily calendar CSV leaving missing days blank instead of fabricating zeros', async () => {
    mocks.queryRows
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          period: 'Selected',
          start: '2026-10-01',
          end: '2026-10-03',
          level: 'Day',
          locationId: null,
          locationName: null,
          day: '2026-10-02',
          observedDays: 1,
          syncedAt: '2026-10-04T00:00:00Z',
          searchDesktopImpressions: 50,
          searchMobileImpressions: 120,
          mapsDesktopImpressions: 30,
          mapsMobileImpressions: 90,
          totalImpressions: 290,
          websiteClicks: 14,
          callClicks: 6,
          directionRequests: 11,
          messages: null,
          bookings: null
        }
      ])

    const csv = String(await gbpReport(makeEvent('startDate=2026-10-01&endDate=2026-10-03&level=Day&format=csv')))
    const lines = csv.split('\r\n')
    expect(lines).toHaveLength(4)
    expect(lines[1]).toContain('No stored GBP daily rows,,,2026-10-01,0,')
    expect(lines[1]?.endsWith(',,,,,,,,,,')).toBe(true)
    expect(lines[2]).toContain('Stored GBP daily rows,,,2026-10-02,1,')
    expect(lines[2]).toContain(',50,120,30,90,290,14,6,11,,')
    expect(lines[3]).toContain('No stored GBP daily rows,,,2026-10-03,0,')
  })
})

describe('Google Business Profile monthly search terms', () => {
  it('returns clean unavailable state on JSON and 409 on CSV when performance flag is disabled', async () => {
    mocks.enabled.mockReturnValue(false)
    mocks.queryRows.mockResolvedValue([])

    const res = await gbpSearchTerms(makeEvent(range))
    expect(res).toMatchObject({
      available: false,
      reasonCode: 'provider_access_not_enabled',
      rows: []
    })

    await expect(gbpSearchTerms(makeEvent(range + '&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('keeps suppressed low-volume search terms separate from exact counts without fabricating impressions', () => {
    const normalized = normalizeGbpSearchKeywords([
      { searchKeyword: 'knox gwm', insightsValue: { value: '410' } },
      { searchKeyword: 'haval dealer near me', insightsValue: { threshold: '15' } },
      { searchKeyword: 'Knox GWM', insightsValue: { value: '90' } }
    ])
    expect(normalized).toEqual([
      { keyword: 'knox gwm', impressions: 500, threshold: null, suppressed: false },
      { keyword: 'haval dealer near me', impressions: null, threshold: 15, suppressed: true }
    ])
  })

  it('paginates monthly search keywords and preserves suppressed threshold rows', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        searchKeywordsCounts: [{ searchKeyword: 'gwm tank 300', insightsValue: { value: '120' } }],
        nextPageToken: 'page-2'
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        searchKeywordsCounts: [{ searchKeyword: 'gwm finance', insightsValue: { threshold: '15' } }]
      }), { status: 200 }))

    const result = await fetchGoogleBusinessMonthlySearchKeywords({
      locationId: '111222333',
      accessToken: 'token-1',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.truncated).toBe(false)
    expect(result.items).toEqual([
      { keyword: 'gwm tank 300', impressions: 120, threshold: null, suppressed: false },
      { keyword: 'gwm finance', impressions: null, threshold: 15, suppressed: true }
    ])
  })

  it('refuses search terms CSV export with 409 when any connected location is unhealthy/incomplete', async () => {
    mocks.queryRows.mockResolvedValueOnce([
      {
        id: 'sa-1',
        platform_account_id: 'acc-1:111222333',
        account_name: 'Healthy Location',
        is_active: true,
        last_error: null,
        access_token: 'tok-1',
        refresh_token: 'ref-1',
        metadata: { googleBusinessLocationId: '111222333' }
      },
      {
        id: 'sa-2',
        platform_account_id: 'acc-1:444555666',
        account_name: 'Broken Location',
        is_active: true,
        last_error: 'token_invalid',
        access_token: 'tok-2',
        refresh_token: 'ref-2',
        metadata: { googleBusinessLocationId: '444555666' }
      }
    ])
    mocks.resolveToken.mockResolvedValue('tok-1')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      searchKeywordsCounts: [{ searchKeyword: 'gwm', insightsValue: { value: '88' } }]
    }), { status: 200 }))

    try {
      await expect(gbpSearchTerms(makeEvent(range + '&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('classifies pre-deprecation vs post-deprecation GBP messages truthfully', () => {
    expect(classifyGbpMessagesStatus({
      selectedObservedDays: 31,
      selectedMessages: null,
      previousMessages: null,
      endDate: '2026-10-31'
    }).status).toBe('deprecated_or_unavailable')

    expect(classifyGbpMessagesStatus({
      selectedObservedDays: 30,
      selectedMessages: 12,
      previousMessages: 9,
      endDate: '2024-06-30'
    }).status).toBe('reported')
  })
})
