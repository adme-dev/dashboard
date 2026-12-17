import { beforeEach, describe, expect, it, vi } from 'vitest'

interface TestEvent {
  query?: Record<string, string>
  context?: Record<string, unknown>
}

const testGlobal = globalThis as typeof globalThis & {
  defineEventHandler: <T>(fn: T) => T
  getQuery: (event: TestEvent) => Record<string, string>
  setResponseHeader: (...args: unknown[]) => void
  createError: (input: { statusCode: number, statusMessage: string }) => Error & {
    statusCode: number
    statusMessage: string
  }
}

testGlobal.defineEventHandler = fn => fn
testGlobal.getQuery = event => event.query ?? {}
testGlobal.setResponseHeader = vi.fn()
testGlobal.createError = input => Object.assign(new Error(input.statusMessage), input)

const mockRequireAuth = vi.fn()
const mockQueryRows = vi.fn()
const mockQueryOne = vi.fn()
const mockQueryOneFresh = vi.fn()
const mockQueryRowsFresh = vi.fn()
const USER_ID = '11111111-1111-4111-8111-111111111111'
const CLIENT_ID = '22222222-2222-4222-8222-222222222222'
const context = { cloudflare: { env: { GOD_MODE_DISABLED: 'false', MCP_MARKETING_STAFF_GRANTS: '' } } }

vi.mock('~~/server/utils/auth', () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args)
}))

vi.mock('~~/server/utils/db', () => ({
  queryRows: (...args: unknown[]) => mockQueryRows(...args),
  queryOne: (...args: unknown[]) => mockQueryOne(...args),
  queryOneFresh: (...args: unknown[]) => mockQueryOneFresh(...args),
  queryRowsFresh: (...args: unknown[]) => mockQueryRowsFresh(...args)
}))

vi.mock('~~/server/utils/session', () => ({
  getSelectedTenant: vi.fn().mockResolvedValue('tenant-1')
}))

vi.mock('~~/server/utils/analyticsCache', () => ({
  analyticsCacheKey: (...args: unknown[]) => args.map(String).join(':'),
  cachedAnalytics: (_event: unknown, _key: string, _options: unknown, fetcher: () => Promise<unknown>) => fetcher()
}))

vi.mock('~~/server/utils/platformDeepLinks', () => ({
  buildCampaignDeepLink: () => null
}))

const { default: campaignsHandler } = await import(
  '../../../../server/api/agency/analytics/campaigns.get'
)
const { default: overviewHandler } = await import(
  '../../../../server/api/agency/analytics/overview.get'
)
const { default: trendsHandler } = await import(
  '../../../../server/api/agency/analytics/trends.get'
)
const { default: exportHandler } = await import(
  '../../../../server/api/agency/analytics/export.get'
)

describe('agency analytics lead metrics', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockRequireAuth.mockResolvedValue({ id: USER_ID })
    mockQueryRows.mockResolvedValue([])
    mockQueryOne.mockResolvedValue({ count: '0' })
    // Keep real fresh authority and assigned-client scoping without consuming analytics fixtures.
    mockQueryOneFresh.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes('user_role = \'owner\'')) return Promise.resolve(null)
      if (sql.includes('FROM team_members')) return Promise.resolve({ role: 'media_buyer', custom_role_id: null })
      if (sql.includes('FROM custom_roles')) return Promise.resolve({ permission_groups: ['MEDIA_BUYING'], is_read_only: false })
      if (sql.includes('SELECT c.id FROM agency_clients')) return Promise.resolve(params[0] === CLIENT_ID ? { id: CLIENT_ID } : null)
      if (sql.includes('FROM xero_org_connection')) return Promise.resolve({ tenant_id: 'tenant-1' })
      return mockQueryOne(sql, params)
    })
    mockQueryRowsFresh.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes('FROM client_team_assignments')) return Promise.resolve([{ client_id: CLIENT_ID }])
      return mockQueryRows(sql, params)
    })
  })

  it('adds all matching lead metrics to campaign rows without portal visibility filtering', async () => {
    mockQueryOne.mockResolvedValueOnce({ count: '1' })
    mockQueryRows.mockResolvedValueOnce([
      {
        campaign_id: 'camp-1',
        campaign_name: 'Search Leads',
        platform: 'google_ads',
        campaign_type: 'SEARCH',
        campaign_status: 'ENABLED',
        client_id: CLIENT_ID,
        client_name: 'Client One',
        spend: '200',
        budget: '500',
        budget_rolling: false,
        impressions: '1000',
        clicks: '100',
        conversions: '5',
        revenue: '0',
        media_spend_id: 'ms-1',
        lead_count: '8',
        lead_new_count: '3',
        lead_contacted_count: '2',
        lead_qualified_count: '1',
        lead_won_count: '1',
        lead_lost_count: '1',
        cost_per_lead: '25'
      }
    ])

    const result = await campaignsHandler({
      context: { cloudflare: { env: { GOD_MODE_DISABLED: 'false', MCP_MARKETING_STAFF_GRANTS: '' } } },
      query: {
        startDate: '2026-05-01',
        endDate: '2026-05-27',
        sortBy: 'cost_per_lead'
      }
    })

    expect(result.campaigns[0]).toMatchObject({
      leadCount: 8,
      leadNewCount: 3,
      leadContactedCount: 2,
      leadWonCount: 1,
      costPerLead: 25
    })
    const sql = String(mockQueryRows.mock.calls[0]?.[0])
    expect(sql).toContain('FROM leads l')
    expect(sql).toContain('l.is_test = false')
    expect(sql).not.toContain('destination_type = \'portal\'')
    expect(sql).toContain('ORDER BY cost_per_lead DESC')
    expect(sql).toContain('ms.client_id = ANY(')
    expect(sql).toContain('l.client_id = c.client_id')
    expect(mockQueryRows.mock.calls[0]?.[1]).toContainEqual([CLIENT_ID])
  })

  it('adds all matching lead totals to agency overview', async () => {
    mockQueryRows
      .mockResolvedValueOnce([{ platform: 'meta', spend: '100', budget: '200', impressions: '1000', clicks: '50', conversions: '2', revenue: '0', campaign_count: '1', rolling_count: '0' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ spend: '80', budget: '150', impressions: '800', clicks: '40', conversions: '1', revenue: '0' }])
      .mockResolvedValueOnce([{ lead_count: '10', lead_new_count: '4', lead_contacted_count: '3', lead_qualified_count: '1', lead_won_count: '1', lead_lost_count: '1', avg_response_minutes: '30' }])
      .mockResolvedValueOnce([{ lead_count: '5', lead_new_count: '2', lead_contacted_count: '1', lead_qualified_count: '1', lead_won_count: '1', lead_lost_count: '0' }])

    const result = await overviewHandler({
      query: { startDate: '2026-05-01', endDate: '2026-05-27' }
    })

    expect(result.totals).toMatchObject({
      leads: 10,
      leadNew: 4,
      leadContacted: 3,
      costPerLead: 10,
      avgResponseMinutes: 30
    })
    expect(result.previousPeriod).toMatchObject({ leads: 5, costPerLead: 16 })
    expect(String(mockQueryRows.mock.calls[0]?.[0])).toContain('COUNT(DISTINCT id) as campaign_count')
    expect(String(mockQueryRows.mock.calls[1]?.[0])).toContain('COUNT(DISTINCT cam.id) as campaign_count')
    const leadSql = String(mockQueryRows.mock.calls[3]?.[0])
    expect(leadSql).toContain('FROM leads l')
    expect(leadSql).not.toContain('destination_type = \'portal\'')
  })

  it('supports agency lead trends', async () => {
    mockQueryRows
      .mockResolvedValueOnce([{ date: '2026-05-01', platform: 'meta', spend: '60', impressions: '100', clicks: '10', conversions: '1', revenue: '0' }])
      .mockResolvedValueOnce([{ date: '2026-05-01', platform: 'meta', leads: '6' }])

    const result = await trendsHandler({
      query: {
        startDate: '2026-05-01',
        endDate: '2026-05-27',
        metric: 'costPerLead',
        groupBy: 'day'
      }
    })

    expect(result).toMatchObject({
      metric: 'costPerLead',
      dataPoints: [{ date: '2026-05-01', value: 10, byPlatform: { meta: 10 } }]
    })
  })

  it('exports agency lead metrics in analytics CSV', async () => {
    mockQueryRows.mockResolvedValueOnce([
      {
        campaign_name: 'Search Leads',
        platform: 'google_ads',
        campaign_id: 'camp-1',
        client_id: 'client-1',
        client_name: 'Client One',
        spend: '200',
        budget: '500',
        impressions: '1000',
        clicks: '100',
        conversions: '5',
        revenue: '0',
        media_spend_id: 'ms-1',
        lead_count: '8',
        lead_new_count: '3',
        lead_contacted_count: '2',
        lead_qualified_count: '1',
        lead_won_count: '1',
        lead_lost_count: '1',
        cost_per_lead: '25'
      }
    ])

    const csv = await exportHandler({
      context,
      query: { startDate: '2026-05-01', endDate: '2026-05-27' }
    })

    expect(csv).toContain('Leads,New Leads,Contacted Leads,Qualified Leads,Won Leads,Lost Leads,Cost Per Lead')
    expect(csv).toContain('Google Ads,Search Leads,Client One,200.00,500.00,1000,100,8,3,2,1,1,1,25.00,5')
    const sql = String(mockQueryRows.mock.calls[0]?.[0])
    expect(sql).toContain('FROM leads l')
    expect(sql).toContain('l.is_test = false')
    expect(sql).not.toContain('destination_type = \'portal\'')
  })
  it('shares date, filter, scoped media and masking logic between campaign rows and CSV', async () => {
    const query = {
      startDate: '2026-12-01', endDate: '2026-12-07', clientId: CLIENT_ID, platform: 'google',
      search: 'Stock%', showInactive: 'true', sortBy: 'cost_per_lead', sortDir: 'asc'
    }
    const ambiguousRow = {
      campaign_name: 'Fixture', campaign_id: '100', platform: 'google_ads', client_id: CLIENT_ID,
      client_name: 'Client One', account_ambiguous: true, spend: '80', budget: '140',
      impressions: '600', clicks: '99', conversions: '4', revenue: '0',
      lead_count: '17', lead_qualified_count: '5', cost_per_lead: '4.705',
      export_breakdowns: [{ dimension_type: 'age', dimension_value: '25–34', spend: 15, clicks: 5 }]
    }
    mockQueryRows.mockImplementation(async (sql: string) => sql.includes('WITH scoped_media AS') ? [ambiguousRow] : [])
    const table = await campaignsHandler({ context, query })
    const csv = await exportHandler({ context, query: { ...query, includeBreakdowns: 'true' } })
    expect(table.campaigns[0]).toMatchObject({ leadCount: null, leadQualifiedCount: null, costPerLead: null, conversions: 4 })
    expect(csv.split('\r\n')[1]?.split(',').slice(6, 15)).toEqual(['99', '', '', '', '', '', '', '', '4'])
    expect(csv).toContain('Google Ads,Fixture,age,25–34,15.00')
    const [tableQuery, exportQuery] = mockQueryRows.mock.calls.filter(([sql]) => sql.includes('WITH scoped_media AS'))
    expect(exportQuery[1].slice(0, -2)).toEqual(tableQuery[1].slice(0, -2))
    expect(exportQuery[1]).toContainEqual(['google_ads'])
    expect(exportQuery[1]).toContain('%Stock\\%%')
    expect(exportQuery[1].at(-2)).toBeNull()
    for (const [sql] of [tableQuery, exportQuery]) {
      expect(sql).toContain('FROM authorized_media am')
      expect(sql).toContain('NOT account_scope.account_ambiguous')
      expect(sql).toContain('l.submitted_at >= $1::date')
      expect(sql).toContain('l.submitted_at < ($2::date + INTERVAL')
    }
    expect(exportQuery[0]).toContain('media_spend_id = ANY(c.breakdown_spend_ids)')
  })

  it('denies staff without reporting permission and refuses clients outside assignments', async () => {
    const window = { startDate: '2026-12-01', endDate: '2026-12-07' }
    const deniedClient = '33333333-3333-4333-8333-333333333333'
    for (const handler of [campaignsHandler, exportHandler]) {
      await expect(handler({ context, query: { ...window, clientId: deniedClient } })).rejects.toMatchObject({ statusCode: 404 })
      await expect(handler({ context, query: { ...window, startDate: '2026-02-30' } })).rejects.toMatchObject({ statusCode: 400 })
    }
    mockQueryOneFresh.mockImplementation(async (sql: string) => {
      if (sql.includes('user_role = \'owner\'')) return null
      if (sql.includes('FROM team_members')) return { role: 'producer', custom_role_id: null }
      if (sql.includes('FROM custom_roles')) return { permission_groups: ['CREATIVE'], is_read_only: false }
      return null
    })
    for (const handler of [campaignsHandler, exportHandler]) {
      await expect(handler({ context, query: window })).rejects.toMatchObject({ statusCode: 403 })
    }
    expect(mockQueryRows).not.toHaveBeenCalled()
  })

  it('returns no campaign details or breakdowns for permitted staff with no assignments', async () => {
    mockQueryRowsFresh.mockResolvedValue([])
    const query = { startDate: '2026-12-01', endDate: '2026-12-07', includeBreakdowns: 'true' }
    expect(await campaignsHandler({ context, query })).toMatchObject({ campaigns: [], total: 0 })
    const csv = await exportHandler({ context, query })
    expect(csv.split('\r\n')).toHaveLength(1)
    expect(csv).not.toContain('Breakdowns')
    expect(mockQueryRowsFresh.mock.calls.every(([sql]) => sql.includes('client_team_assignments'))).toBe(true)
    expect(mockQueryRows).not.toHaveBeenCalled()
  })
})
