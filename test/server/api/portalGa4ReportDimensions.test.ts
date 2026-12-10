import { createEvent } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import reportHandler from '~~/server/api/portal/analytics/ga4-report.get'

const mocks = vi.hoisted(() => ({
  loadProperties: vi.fn(),
  queryRows: vi.fn(),
  queryOne: vi.fn()
}))

vi.mock('~~/server/utils/clientAuth', () => ({
  requireClientAuth: async () => ({
    clientId: 'sample-client',
    permissions: { canViewAnalytics: true }
  })
}))
vi.mock('~~/server/utils/db', () => ({ queryRows: mocks.queryRows, queryOne: mocks.queryOne }))
vi.mock('~~/server/utils/tracking/analytics-window', () => ({ resolveClientTimezone: async () => 'UTC' }))
vi.mock('~~/server/utils/ga4Sync', () => ({ ensureFreshGa4Token: vi.fn() }))
vi.mock('~~/server/utils/portalGa4Report', async importOriginal => ({
  ...await importOriginal<typeof import('~~/server/utils/portalGa4Report')>(),
  loadDealerGa4Properties: mocks.loadProperties
}))

const emptyDimensions = {
  aiAssistants: { totalSessions: 0, engagedSessions: 0, engagementRate: null, keyEvents: 0, assistants: [] },
  devices: [],
  topLandingPages: []
}

function request(query = '') {
  return reportHandler(createEvent(
    { url: '/?startDate=2026-01-01&endDate=2026-01-31' + query, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1]
  ))
}

function dimensionReads() {
  return mocks.queryRows.mock.calls.filter(([sql]) => sql.includes('FROM ga4_daily_dimension'))
}

describe('GA4 report dimension reads', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.loadProperties.mockResolvedValue([
      { property_id: '1000', connection_status: 'inactive' },
      { property_id: '2000', connection_status: 'inactive' }
    ])
    mocks.queryRows.mockResolvedValue([])
    mocks.queryOne.mockResolvedValue(null)
  })

  it('reads dimensions once for the authenticated client, selected property and selected period', async () => {
    mocks.queryRows.mockImplementation(async (sql: string) => sql.includes('FROM ga4_daily_dimension')
      ? [
          { dimension_type: 'sourceMedium', dimension_value: 'chatgpt.com / referral', sessions: 4, engaged_sessions: 2, new_users: 1, key_events: 1, avg_session_duration: 7 },
          { dimension_type: 'device', dimension_value: 'mobile', sessions: 10, engaged_sessions: 9, new_users: 0, key_events: 2, avg_session_duration: null },
          { dimension_type: 'landingPage', dimension_value: '/sample', sessions: 6, engaged_sessions: 2, new_users: 0, key_events: 1, avg_session_duration: 13 }
        ]
      : [])
    const result = await request('&propertyId=2000&clientId=other-client')
    expect(dimensionReads()).toEqual([[
      expect.stringMatching(/WHERE client_id = \$1\s+AND property_id = ANY\(\$2::text\[\]\)\s+AND metric_date BETWEEN \$3::date AND \$4::date\s+AND dimension_type IN \('sourceMedium', 'device', 'landingPage'\)/),
      ['sample-client', ['2000'], '2026-01-01', '2026-01-31']
    ]])
    expect(result).toMatchObject({
      mapped: true,
      selectedPropertyId: '2000',
      totals: expect.any(Array),
      channels: [],
      daily: { selected: [], previous: [] },
      dimensions: {
        aiAssistants: { totalSessions: 4, assistants: [expect.objectContaining({ key: 'chatgpt', engagementRate: 50 })] },
        devices: [expect.objectContaining({ device: 'mobile', sharePct: 100 })],
        topLandingPages: [expect.objectContaining({ path: '/sample', avgSessionDuration: 13 })]
      }
    })
  })

  it('returns empty breakdowns for a rollup without stored dimension rows', async () => {
    expect(await request()).toMatchObject({ mapped: true, isMultiPropertyRollup: true, dimensions: emptyDimensions })
    expect(dimensionReads()[0]?.[1]).toEqual(['sample-client', ['1000', '2000'], '2026-01-01', '2026-01-31'])
  })

  it('isolates dimension read failures from the rest of the report', async () => {
    mocks.queryRows.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM ga4_daily_dimension')) throw new Error('dimension read failed')
      return []
    })
    expect(await request()).toMatchObject({ mapped: true, totals: [{ period: 'Selected' }, { period: 'Previous period' }], dimensions: emptyDimensions })
    expect(dimensionReads()).toHaveLength(1)
  })

  it('returns empty breakdowns for an unmapped all-traffic report without a dimension query', async () => {
    mocks.loadProperties.mockResolvedValue([])
    expect(await request()).toMatchObject({ mapped: false, dimensions: emptyDimensions })
    expect(dimensionReads()).toEqual([])
  })

  it('skips dimension reads for Paid Search JSON and CSV exports', async () => {
    expect(await request('&scope=paid_search')).not.toHaveProperty('dimensions')
    expect(await request('&format=csv')).toEqual(expect.any(String))
    expect(dimensionReads()).toEqual([])
  })
})
