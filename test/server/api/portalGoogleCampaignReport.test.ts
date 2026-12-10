import { beforeEach, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import summary from '~~/server/api/portal/analytics/google-campaign-report.get'
import detail from '~~/server/api/portal/analytics/google-campaign-detail.get'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), db: vi.fn(), google: vi.fn() }))
vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: mocks.auth }))
vi.mock('~~/server/utils/db', () => ({ queryRows: mocks.db, queryOneFresh: async () => null }))
vi.mock('~~/server/utils/googleAds/query', () => ({ executeGoogleAdsQuery: mocks.google }))
vi.mock('~~/server/utils/googleAiMaxConnections', () => ({ resolveGoogleReportAccountAuth: async () => ({}) }))
vi.mock('~~/server/utils/spendSync', () => ({ resolveGoogleAdsRuntimeConfig: () => ({}) }))

function event(params: string) {
  return createEvent({ url: '/?' + params, headers: {} } as Parameters<typeof createEvent>[0], { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1])
}
const range = 'startDate=2026-10-01&endDate=2026-10-31'
beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ clientId: 'authenticated-client', permissions: { canViewAnalytics: true } })
  mocks.db.mockResolvedValue([])
})
it.each([summary, detail])('requires portal analytics permission before any lookup', async (handler) => {
  mocks.auth.mockResolvedValue({ permissions: { canViewAnalytics: false } })
  await expect(handler(event(range))).rejects.toMatchObject({ statusCode: 403 })
  expect(mocks.db).not.toHaveBeenCalled()
})
it('uses identical authenticated scope and dates for CSV and display', async () => {
  const params = range + '&channel=SEARCH&clientId=ignored'
  await summary(event(params))
  const csv = await summary(event(params + '&format=csv'))
  expect(mocks.db.mock.calls[0]).toEqual(mocks.db.mock.calls[1])
  expect(mocks.db.mock.calls[0][1]).toEqual(['2026-10-01', '2026-10-31', 'authenticated-client', 'SEARCH'])
  expect(csv).toContain('Avg. CPC')
})
it('rejects invalid dates and unsupported channels', async () => {
  for (const q of [range + '&channel=ALL', 'startDate=2026-02-30&endDate=2026-03-02&channel=SEARCH']) {
    await expect(summary(event(q))).rejects.toMatchObject({ statusCode: 400 })
  }
  expect(mocks.db).not.toHaveBeenCalled()
})
function scope() {
  return { account_id: '1234567890', status: 'active', windows: [
    { start: '2026-10-01', end: '2026-10-31', ids: ['123'] }
  ] }
}
it('filters live detail to mapped campaigns and preserves fractional conversions', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({ more: 0, rows: [{ campaign: { id: '123', name: 'Campaign' },
    segments: { conversionActionName: 'Enquiry', externalConversionSource: 'WEBPAGE' },
    metrics: { conversions: 2.34 } }] })
  const csv = await detail(event(range + '&detail=actions&format=csv'))
  expect(mocks.google.mock.calls[0][0].query).toContain('campaign.id IN (123)')
  expect(csv).toContain('Campaign,Enquiry,WEBPAGE,2.34')
})
it.each([{ more: 1, rows: [] }, { more: 0, rows: [{ campaign: { id: '999' } }] }])('rejects partial or out-of-scope results', async (response) => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue(response)
  await expect(detail(event(range + '&detail=adGroups'))).rejects.toMatchObject({ statusCode: 502 })
})

it('keeps historical campaign scopes separate when a dealer mapping changes', async () => {
  mocks.db.mockResolvedValue([{ ...scope(), windows: [
    { start: '2026-10-01', end: '2026-10-31', ids: ['123'] },
    { start: '2026-11-01', end: '2026-11-05', ids: ['456'] }
  ] }])
  mocks.google.mockResolvedValue({ more: 0, rows: [] })
  await detail(event('startDate=2026-10-01&endDate=2026-11-05&detail=keywords'))
  const queries = mocks.google.mock.calls.map(([input]) => input.query)
  expect(queries).toHaveLength(2)
  expect(queries[0]).toContain('IN (123)\n            AND segments.date BETWEEN \'2026-10-01\' AND \'2026-10-31\'')
  expect(queries[1]).toContain('IN (456)\n            AND segments.date BETWEEN \'2026-11-01\' AND \'2026-11-05\'')
})

it('reads Search conversion actions and defaults omitted provider counts on a returned row', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({ more: 0, rows: [{ campaign: { id: '123', name: 'Sample' } }] })
  const csv = await detail(event(range + '&channel=SEARCH&detail=actions&format=csv'))
  expect(mocks.google.mock.calls[0][0].query).toContain('campaign.advertising_channel_type = \'SEARCH\'')
  expect(csv).toContain('Sample,,,0,0')
})

it('marks disconnected scopes as incomplete and refuses a partial CSV', async () => {
  mocks.db.mockResolvedValue([{ ...scope(), status: 'inactive' }])
  expect(await detail(event(range + '&detail=keywords'))).toMatchObject({ incomplete: true, rows: [] })
  await expect(detail(event(range + '&detail=keywords&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
  expect(mocks.google).not.toHaveBeenCalled()
})

it.each(['Total', 'Campaign', 'Day'])('exports only the requested %s grain', async (level) => {
  const fixtures = ['Selected', 'Previous period'].flatMap(period =>
    ['Total', 'Campaign', 'Day'].map(grain => ({ period, level: grain, day: grain === 'Day' ? '2026-10-06' : null, observedDays: 1, campaign: period + '-' + grain })))
  mocks.db.mockResolvedValue(fixtures)
  const csv = await summary(event(range + '&channel=SEARCH&format=csv&level=' + level))
  expect(typeof csv).toBe('string')
  const lines = String(csv).split('\r\n').slice(1)
  expect(lines).toHaveLength(level === 'Total' ? 2 : level === 'Day' ? 31 : 1)
  if (level === 'Day') {
    expect(lines[0]).toContain('No stored campaign rows,,2026-10-01,0,')
    expect(lines[5]).toContain('Stored campaign rows,Selected-Day,2026-10-06,1,')
  }
  expect(lines.every(line => line.includes(',' + level + ','))).toBe(true)
})

it('labels a missing day covered by a receipt without inventing conversion counts', async () => {
  mocks.db.mockResolvedValueOnce([]).mockResolvedValueOnce([{ start: '2026-10-01', end: '2026-10-05' }])
  const csv = String(await summary(event(range + '&channel=SEARCH&format=csv&level=Day')))
  const lines = csv.split('\r\n')
  expect(lines[1]).toContain('linked account confirmed zero delivery,,2026-10-01,0,')
  expect(lines[6]).toContain('No stored campaign rows,,2026-10-06,0,')
  expect(lines[1]?.endsWith(',,,,,,,,')).toBe(true)
})

it('queries Search search_term_view with interaction-based conversion rate and neutralizes untrusted terms in CSV', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({
    more: 0,
    rows: [
      {
        campaign: { id: '123', name: 'Search Brand' },
        adGroup: { name: 'Haval H6' },
        searchTermView: { searchTerm: '=HYPERLINK("https://evil.example","haval h6")', status: 'ADDED' },
        segments: { searchTermMatchType: 'EXACT' },
        metrics: {
          impressions: '200',
          clicks: '25',
          interactions: '25',
          costMicros: '50000000',
          conversions: '2.5',
          conversionsFromInteractionsRate: 0.1
        }
      },
      {
        campaign: { id: '123', name: 'Search Brand' },
        adGroup: { name: 'Haval Jolion' },
        searchTermView: { searchTerm: 'jolion price', status: 'NONE' },
        segments: { searchTermMatchType: 'BROAD' },
        metrics: {
          impressions: '40',
          clicks: '0',
          interactions: '0',
          costMicros: '0',
          conversions: '0'
        }
      }
    ]
  })
  const payload = await detail(event(range + '&channel=SEARCH&detail=searchTerms')) as {
    columns: string[]
    rows: (string | number | null)[][]
    notes: string[]
  }
  const query = mocks.google.mock.calls[0][0].query as string
  expect(query).toContain('FROM search_term_view')
  expect(query).toContain('metrics.interactions')
  expect(query).toContain('metrics.conversions_from_interactions_rate')
  expect(payload.columns).toEqual([
    'Start date', 'End date', 'Campaign', 'Ad group', 'Search term', 'Match type', 'Status',
    'Spend', 'Impressions', 'Clicks', 'Interactions', 'Avg. CPC', 'CTR (%)', 'Conversions', 'Conv. rate (%)', 'Cost / conversion'
  ])
  expect(payload.rows[0]).toEqual([
    '2026-10-01', '2026-10-31', 'Search Brand', 'Haval H6', '=HYPERLINK("https://evil.example","haval h6")', 'EXACT', 'ADDED',
    50, 200, 25, 25, 2, 12.5, 2.5, 10, 20
  ])
  // Zero interactions has no valid conversion-rate denominator, so Conv. rate (%) remains null.
  expect(payload.rows[1]).toEqual([
    '2026-10-01', '2026-10-31', 'Search Brand', 'Haval Jolion', 'jolion price', 'BROAD', 'NONE',
    0, 40, 0, 0, null, 0, 0, null, null
  ])
  expect(payload.notes[0]).toContain('privacy thresholds')

  const csv = String(await detail(event(range + '&channel=SEARCH&detail=searchTerms&format=csv')))
  expect(csv).toContain(`"'=HYPERLINK(""https://evil.example"",""haval h6"")"`)
  expect(csv.split('\r\n')[2]?.endsWith(',0,40,0,0,,0,0,,')).toBe(true)
})

it('queries Performance Max search terms via campaign_search_term_view without keyword segments', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({
    more: 0,
    rows: [{
      campaign: { id: '123', name: 'PMax New Cars' },
      campaignSearchTermView: { searchTerm: 'knox gwm dealer' },
      metrics: {
        impressions: '500',
        clicks: '40',
        interactions: '100',
        costMicros: '80000000',
        conversions: '5',
        conversionsFromInteractionsRate: 0.05
      }
    }]
  })
  const payload = await detail(event(range + '&channel=PERFORMANCE_MAX&detail=searchTerms')) as {
    columns: string[]
    rows: (string | number | null)[][]
    notes: string[]
  }
  const query = mocks.google.mock.calls[0][0].query as string
  expect(query).toContain('FROM campaign_search_term_view')
  expect(query).not.toContain('search_term_match_type')
  expect(query).not.toContain('ad_group.')
  expect(payload.columns).not.toContain('Ad group')
  expect(payload.columns).not.toContain('Match type')
  // Uses interaction denominator (5 / 100 = 5%), NOT clicks (5 / 40 = 12.5%).
  expect(payload.rows[0]).toEqual([
    '2026-10-01', '2026-10-31', 'PMax New Cars', 'knox gwm dealer',
    80, 500, 40, 100, 2, 8, 5, 5, 16
  ])
  expect(payload.notes[0]).toContain('limited campaign-level search-term reporting for Performance Max')
})

it('returns Device breakdown with impression share on Search and truthful interaction conversion rate on Performance Max', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({
    more: 0,
    rows: [
      {
        campaign: { id: '123', name: 'Search Core' },
        segments: { device: 'MOBILE' },
        metrics: {
          impressions: '1000',
          clicks: '100',
          interactions: '100',
          costMicros: '150000000',
          conversions: '4',
          conversionsFromInteractionsRate: 0.04,
          searchImpressionShare: 0.625,
          searchBudgetLostImpressionShare: 0.12,
          searchRankLostImpressionShare: 0.255
        }
      },
      {
        campaign: { id: '123', name: 'Search Core' },
        segments: { device: 'TABLET' },
        metrics: {
          impressions: '20',
          clicks: '2',
          interactions: '2',
          costMicros: '3000000',
          conversions: '0',
          searchImpressionShare: 0.0999,
          searchBudgetLostImpressionShare: 0.9001
        }
      }
    ]
  })
  const searchDevices = await detail(event(range + '&channel=SEARCH&detail=devices')) as {
    columns: string[]
    rows: (string | number | null)[][]
  }
  const searchQuery = mocks.google.mock.calls[0][0].query as string
  expect(searchQuery).toContain('segments.device')
  expect(searchQuery).toContain('metrics.search_impression_share')
  expect(searchDevices.columns.slice(-3)).toEqual(['Search impr. share (%)', 'Budget lost IS (%)', 'Rank lost IS (%)'])
  expect(searchDevices.rows[0]).toEqual([
    '2026-10-01', '2026-10-31', 'Search Core', 'Mobile',
    150, 1000, 100, 100, 1.5, 10, 4, 4, 37.5, 62.5, 12, 25.5
  ])
  // Preserves Google threshold sentinels (< 10%, > 90%) and leaves omitted rank lost IS null (never 0).
  expect(searchDevices.rows[1]).toEqual([
    '2026-10-01', '2026-10-31', 'Search Core', 'Tablet',
    3, 20, 2, 2, 1.5, 10, 0, 0, null, '< 10%', '> 90%', null
  ])

  mocks.google.mockReset()
  mocks.google.mockResolvedValue({
    more: 0,
    rows: [{
      campaign: { id: '123', name: 'PMax' },
      segments: { device: 'CONNECTED_TV' },
      metrics: {
        impressions: '300',
        clicks: '0',
        interactions: '50',
        costMicros: '25000000',
        conversions: '1',
        conversionsFromInteractionsRate: 0.02
      }
    }]
  })
  const pmaxDevices = await detail(event(range + '&channel=PERFORMANCE_MAX&detail=devices')) as {
    columns: string[]
    rows: (string | number | null)[][]
  }
  expect(mocks.google.mock.calls[0][0].query).not.toContain('search_impression_share')
  expect(pmaxDevices.columns).not.toContain('Search impr. share (%)')
  // Connected TV with 0 clicks but 50 interactions still has valid Conv. rate (2%) and null Avg. CPC.
  expect(pmaxDevices.rows[0]).toEqual([
    '2026-10-01', '2026-10-31', 'PMax', 'Connected TV',
    25, 300, 0, 50, null, 0, 1, 2, 25
  ])
})

it('returns Network breakdown without incompatible impression share fields and formats network labels', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({
    more: 0,
    rows: [
      {
        campaign: { id: '123', name: 'PMax Showroom' },
        segments: { adNetworkType: 'MIXED' },
        metrics: {
          impressions: '4000',
          clicks: '200',
          interactions: '250',
          costMicros: '200000000',
          conversions: '10',
          conversionsFromInteractionsRate: 0.04
        }
      },
      {
        campaign: { id: '123', name: 'PMax Showroom' },
        segments: { adNetworkType: 'SEARCH_PARTNERS' },
        metrics: {
          impressions: '200',
          clicks: '10',
          interactions: '10',
          costMicros: '15000000',
          conversions: '0'
        }
      }
    ]
  })
  const payload = await detail(event(range + '&channel=PERFORMANCE_MAX&detail=networks')) as {
    columns: string[]
    rows: (string | number | null)[][]
    notes: string[]
  }
  const query = mocks.google.mock.calls[0][0].query as string
  expect(query).toContain('segments.ad_network_type')
  expect(query).not.toContain('search_impression_share')
  expect(payload.rows[0]?.[3]).toBe('Cross-network')
  expect(payload.rows[0]?.[11]).toBe(4)
  expect(payload.rows[1]?.[3]).toBe('Search partners')
  expect(payload.rows[1]?.[11]).toBe(0)
  expect(payload.notes[0]).toContain('does not support search impression share segmented by network')
})

it('returns campaign Impression share with null-preserved missing coverage and valid CSV export', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({
    more: 0,
    rows: [{
      campaign: { id: '123', name: 'PMax Inventory' },
      metrics: {
        impressions: '1200',
        clicks: '60',
        interactions: '80',
        costMicros: '120000000',
        conversions: '3.5',
        conversionsFromInteractionsRate: 0.04375,
        searchImpressionShare: 0.312,
        searchBudgetLostImpressionShare: 0
      }
    }]
  })
  const payload = await detail(event(range + '&channel=PERFORMANCE_MAX&detail=impressionShare')) as {
    columns: string[]
    rows: (string | number | null)[][]
  }
  expect(payload.columns).toEqual([
    'Start date', 'End date', 'Campaign',
    'Spend', 'Impressions', 'Clicks', 'Interactions', 'Avg. CPC', 'CTR (%)', 'Conversions', 'Conv. rate (%)', 'Cost / conversion',
    'Search impr. share (%)', 'Budget lost IS (%)', 'Rank lost IS (%)'
  ])
  // Explicit 0 budget lost IS stays 0; omitted rank lost IS stays null (never 0).
  expect(payload.rows[0]).toEqual([
    '2026-10-01', '2026-10-31', 'PMax Inventory',
    120, 1200, 60, 80, 2, 5, 3.5, 4.375, 120 / 3.5, 31.2, 0, null
  ])
  const csv = String(await detail(event(range + '&channel=PERFORMANCE_MAX&detail=impressionShare&format=csv')))
  expect(csv).toContain('Search impr. share (%),Budget lost IS (%),Rank lost IS (%)')
  expect(csv.split('\r\n')[1]?.endsWith(',31.2,0,')).toBe(true)
})

it('includes ad-group search impression share without campaign-only budget lost IS and rejects Performance Max adGroups/keywords', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({
    more: 0,
    rows: [{
      campaign: { id: '123', name: 'Search' },
      adGroup: { name: 'Service' },
      metrics: {
        impressions: '500',
        clicks: '50',
        interactions: '50',
        costMicros: '100000000',
        conversions: '5',
        conversionsFromInteractionsRate: 0.1,
        allConversions: '6',
        phoneCalls: '2',
        searchImpressionShare: 0.54,
        searchRankLostImpressionShare: 0.21
      }
    }]
  })
  const payload = await detail(event(range + '&channel=SEARCH&detail=adGroups')) as {
    columns: string[]
    rows: (string | number | null)[][]
  }
  const query = mocks.google.mock.calls[0][0].query as string
  expect(query).toContain('FROM ad_group')
  expect(query).toContain('metrics.search_impression_share')
  expect(query).toContain('metrics.search_rank_lost_impression_share')
  expect(query).not.toContain('search_budget_lost_impression_share')
  expect(payload.columns.slice(-4)).toEqual(['All conversions', 'Phone calls', 'Search impr. share (%)', 'Rank lost IS (%)'])
  expect(payload.rows[0]?.slice(-4)).toEqual([6, 2, 54, 21])

  await expect(detail(event(range + '&channel=PERFORMANCE_MAX&detail=adGroups'))).rejects.toMatchObject({ statusCode: 400 })
  await expect(detail(event(range + '&channel=PERFORMANCE_MAX&detail=keywords'))).rejects.toMatchObject({ statusCode: 400 })
})

it('does not include conversion rate or interactions on conversion action rows', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({
    more: 0,
    rows: [{
      campaign: { id: '123', name: 'PMax' },
      segments: { conversionActionName: 'Test Drive', externalConversionSource: 'WEBPAGE' },
      metrics: { conversions: '4.5', allConversions: '5' }
    }]
  })
  const payload = await detail(event(range + '&channel=PERFORMANCE_MAX&detail=actions')) as {
    columns: string[]
    notes: string[]
  }
  const query = mocks.google.mock.calls[0][0].query as string
  expect(query).not.toContain('metrics.interactions')
  expect(query).not.toContain('conversions_from_interactions_rate')
  expect(payload.columns).not.toContain('Conv. rate (%)')
  expect(payload.notes[0]).toContain('conversion rate is omitted')
})
