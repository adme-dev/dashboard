import { createEvent } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import tiktokReport from '~~/server/api/portal/analytics/tiktok-campaign-report.get'
import tiktokDetail from '~~/server/api/portal/analytics/tiktok-campaign-detail.get'
import {
  mergeTikTokScopedWindows,
  parseTikTokInsightMetrics
} from '~~/server/utils/tiktokClientReport'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  queryRows: vi.fn(),
  queryOne: vi.fn(),
  fetchInsights: vi.fn()
}))

vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: mocks.auth }))
vi.mock('~~/server/utils/db', () => ({
  queryRows: mocks.queryRows,
  queryOne: mocks.queryOne
}))
vi.mock('~~/server/utils/tiktokClientReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/server/utils/tiktokClientReport')>()
  return {
    ...actual,
    fetchTikTokReportInsights: mocks.fetchInsights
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
  mocks.queryOne.mockImplementation(async (sql: string) => {
    if (sql.includes('reporting_timezone')) return { reporting_timezone: 'Australia/Melbourne' }
    return {
      tiktokCrmLeadsSelected: 0,
      tiktokCrmLeadsPrevious: 0,
      allCrmLeadsSelected: 12,
      today: '2026-11-29',
      timezone: 'Australia/Melbourne',
      activeTikTokAccounts: 0,
      inactiveTikTokAccounts: 0,
      receipts: []
    }
  })
})

describe('TikTok Ads stored client portal report', () => {
  it('enforces canViewAnalytics permission on both stored and live endpoints', async () => {
    mocks.auth.mockResolvedValue({ clientId: 'dealer-1', permissions: { canViewAnalytics: false } })
    await expect(tiktokReport(makeEvent(range))).rejects.toMatchObject({ statusCode: 403 })
    await expect(tiktokDetail(makeEvent(range + '&detail=campaign'))).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.queryRows).not.toHaveBeenCalled()
  })

  it('returns truthful zero-connected-account context and unavailable stored fields list', async () => {
    mocks.queryRows.mockResolvedValueOnce([
      {
        period: 'Selected',
        start: '2026-10-01',
        end: '2026-10-31',
        level: 'Total',
        accountId: null,
        accountName: null,
        accountStatus: null,
        campaignId: null,
        campaign: null,
        day: null,
        observedDays: 0,
        syncedAt: null,
        spend: null,
        impressions: null,
        clicks: null,
        conversions: null,
        cpc: null,
        ctr: null,
        cpm: null,
        cpa: null
      }
    ])

    const res = await tiktokReport(makeEvent(range))
    expect(typeof res).toBe('object')
    if (typeof res === 'string') return
    expect(res.context.activeTikTokAccounts).toBe(0)
    expect(res.unavailableFields.map(f => f.field)).toContain('Period-unique reach')
    expect(res.unavailableFields.map(f => f.field)).toContain('SubmitForm & Contact actions and CPA')
  })

  it('exports daily CSV with zero-delivery receipts and blank absent metrics', async () => {
    mocks.queryRows.mockResolvedValueOnce([
      {
        period: 'Selected',
        start: '2026-10-01',
        end: '2026-10-03',
        level: 'Day',
        accountId: null,
        accountName: null,
        accountStatus: null,
        campaignId: null,
        campaign: null,
        day: '2026-10-03',
        observedDays: 1,
        syncedAt: '2026-10-04T00:00:00Z',
        spend: 120.5,
        impressions: 12050,
        clicks: 241,
        conversions: 6,
        cpc: 0.5,
        ctr: 2,
        cpm: 10,
        cpa: 20.08
      }
    ])
    mocks.queryOne
      .mockResolvedValueOnce({ reporting_timezone: 'Australia/Melbourne' })
      .mockResolvedValueOnce({
        tiktokCrmLeadsSelected: 2,
        tiktokCrmLeadsPrevious: 1,
        allCrmLeadsSelected: 10,
        today: '2026-11-29',
        timezone: 'Australia/Melbourne',
        activeTikTokAccounts: 1,
        inactiveTikTokAccounts: 0,
        receipts: [{ start: '2026-10-01', end: '2026-10-01' }]
      })

    const csv = String(await tiktokReport(makeEvent('startDate=2026-10-01&endDate=2026-10-03&level=Day&format=csv')))
    const lines = csv.split('\r\n')
    expect(lines).toHaveLength(4)
    expect(lines[1]).toContain('linked account confirmed zero delivery,,,,,2026-10-01,0,')
    expect(lines[1]?.endsWith(',,,,,,,,')).toBe(true)
    expect(lines[2]).toContain('No stored campaign rows,,,,,2026-10-02,0,')
    expect(lines[3]).toContain('Stored campaign rows,,,,,2026-10-03,1,')
  })
})

describe('TikTok Ads live detail & scope safety', () => {
  it('merges adjacent months only when dealer campaign membership is identical', () => {
    const res = mergeTikTokScopedWindows([
      { start: '2026-09-01', end: '2026-09-30', ids: ['200', '100'] },
      { start: '2026-10-01', end: '2026-10-31', ids: ['100', '200'] },
      { start: '2026-11-01', end: '2026-11-15', ids: ['100'] }
    ])
    expect(res.incomplete).toBe(false)
    expect(res.merged).toEqual([
      { start: '2026-09-01', end: '2026-10-31', ids: ['100', '200'] },
      { start: '2026-11-01', end: '2026-11-15', ids: ['100'] }
    ])
  })

  it('parses video 2s/6s/completed views, SubmitForm/Contact CPA and omits reach when disallowed', () => {
    const metrics = parseTikTokInsightMetrics({
      spend: '200',
      impressions: '20000',
      reach: '14000',
      clicks: '400',
      video_watched_2s: '9000',
      video_watched_6s: '4500',
      video_views_p100: '1200',
      submit_form: '8',
      contact: '4',
      conversion: '10'
    }, { allowReach: true })
    expect(metrics).toMatchObject({
      spend: 200,
      impressions: 20000,
      reach: 14000,
      clicks: 400,
      ctr: 2,
      cpc: 0.5,
      cpm: 10,
      videoViews2s: 9000,
      videoViews6s: 4500,
      videoViewsCompleted: 1200,
      submitForm: 8,
      submitFormCpa: 25,
      contact: 4,
      contactCpa: 50,
      conversions: 10,
      cpa: 20
    })

    const noReach = parseTikTokInsightMetrics({ spend: '50', reach: '999' }, { allowReach: false })
    expect(noReach.reach).toBeNull()
  })

  it('rejects out-of-scope campaign rows returned by TikTok API', async () => {
    const { fetchTikTokReportInsights: realFetchTikTokReportInsights } = await vi.importActual<typeof import('~~/server/utils/tiktokClientReport')>('~~/server/utils/tiktokClientReport')
    const fetcher = vi.fn().mockResolvedValueOnce({
      code: 0,
      data: {
        list: [{
          dimensions: { campaign_id: '999999' },
          metrics: { campaign_name: 'Other Dealer Campaign', spend: '100' }
        }],
        page_info: { page: 1, total_page: 1 }
      }
    })
    await expect(realFetchTikTokReportInsights({
      advertiserId: '70001',
      accessToken: 'tok',
      detail: 'campaign',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      campaignIds: ['111111'],
      fetcher: fetcher as never
    })).rejects.toThrow('TikTok campaign outside report scope')
  })

  it('omits account reach for shared advertiser accounts and refuses partial CSV with 409', async () => {
    mocks.queryRows.mockResolvedValueOnce([
      {
        id: 'conn-1',
        account_id: '70001',
        account_name: 'Shared Auto Group TikTok',
        status: 'active',
        access_token: 'tok-1',
        exclusive_advertiser: false,
        windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['111111'] }]
      },
      {
        id: 'conn-2',
        account_id: '70002',
        account_name: 'Disconnected TikTok',
        status: 'disconnected',
        access_token: null,
        exclusive_advertiser: true,
        windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['222222'] }]
      }
    ])
    mocks.fetchInsights.mockResolvedValueOnce({
      rows: [{
        dimensions: { campaign_id: '111111' },
        metrics: {
          campaign_name: 'Dealer Campaign',
          spend: '300',
          impressions: '30000',
          clicks: '600',
          video_watched_2s: '12000',
          video_watched_6s: '5000',
          video_views_p100: '1500',
          submit_form: '12',
          contact: '3',
          conversion: '15'
        }
      }],
      reachOmittedForScope: true,
      truncated: false
    })

    const res = await tiktokDetail(makeEvent(range + '&detail=account'))
    expect(typeof res).toBe('object')
    if (typeof res === 'string') return
    expect(res.incomplete).toBe(true)
    expect(res.rows).toHaveLength(1)
    const reachIdx = res.columns.indexOf('Reach')
    expect(res.rows[0]?.[reachIdx]).toBeNull()
    expect(res.notes.some(n => n.includes('shared advertiser'))).toBe(true)

    mocks.queryRows.mockResolvedValueOnce([
      {
        id: 'conn-2',
        account_id: '70002',
        account_name: 'Disconnected TikTok',
        status: 'disconnected',
        access_token: null,
        exclusive_advertiser: true,
        windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['222222'] }]
      }
    ])
    await expect(tiktokDetail(makeEvent(range + '&detail=campaign&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('returns separate SubmitForm and Contact rows with CPA on detail=actions', async () => {
    mocks.queryRows.mockResolvedValueOnce([
      {
        id: 'conn-1',
        account_id: '70001',
        account_name: 'Dealer TikTok',
        status: 'active',
        access_token: 'tok-1',
        exclusive_advertiser: true,
        windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['111111'] }]
      }
    ])
    mocks.fetchInsights.mockResolvedValueOnce({
      rows: [{
        dimensions: { campaign_id: '111111' },
        metrics: {
          campaign_name: 'Spring Demo Leads',
          spend: '400',
          submit_form: '10',
          contact: '5',
          conversion: '15'
        }
      }],
      reachOmittedForScope: false,
      truncated: false
    })

    const res = await tiktokDetail(makeEvent(range + '&detail=actions'))
    expect(typeof res).toBe('object')
    if (typeof res === 'string') return
    expect(res.incomplete).toBe(false)
    expect(res.rows).toEqual([
      ['2026-10-01', '2026-10-31', 'Dealer TikTok', 'Spring Demo Leads', 'Total Conversions', 15, 400, 400 / 15],
      ['2026-10-01', '2026-10-31', 'Dealer TikTok', 'Spring Demo Leads', 'SubmitForm', 10, 400, 40],
      ['2026-10-01', '2026-10-31', 'Dealer TikTok', 'Spring Demo Leads', 'Contact', 5, 400, 80]
    ])
  })
})
