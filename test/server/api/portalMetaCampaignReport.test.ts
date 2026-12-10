import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import { verifiedMetaLeadSplit } from '~~/server/utils/metaLeadSplit'
import summary from '~~/server/api/portal/analytics/meta-campaign-report.get'
import detail from '~~/server/api/portal/analytics/meta-campaign-detail.get'
import {
  extractMetaLeads,
  fetchMetaReportInsights,
  formatMetaActId,
  isMetaTokenExpired,
  isFullCalendarMonth,
  mergeScopedWindows,
  parseMetaInsightMetrics,
  resolveSyncedMetaDetailFallback,
  resolveSyncedMetaLandingPageViews
} from '~~/server/utils/metaClientReport'
import { buildMetaEngagement } from '~/utils/clientReportMetaEngagement'
import { parseMetaAccountDetail, sumPixelActions } from '~/utils/clientReportAudiencePack'
import { loadMonthlyLandingPageViews } from '~~/server/utils/reporting/clientReportAudience'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  queryRows: vi.fn(),
  queryOne: vi.fn(),
  ofetch: vi.fn(),
  timezone: vi.fn()
}))

vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: mocks.auth }))
vi.mock('~~/server/utils/db', () => ({ queryRows: mocks.queryRows, queryOne: mocks.queryOne, queryOneFresh: async () => null }))
vi.mock('~~/server/utils/tracking/analytics-window', () => ({ resolveClientTimezone: mocks.timezone }))
vi.mock('ofetch', () => ({ ofetch: mocks.ofetch }))

function makeEvent(params: string) {
  return createEvent(
    { url: '/?' + params, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1]
  )
}

const range = 'startDate=2026-10-01&endDate=2026-10-31'

function defaultContext(overrides: Record<string, unknown> = {}) {
  return {
    metaCrmLeadsSelected: 12,
    metaCrmLeadsPrevious: 8,
    allCrmLeadsSelected: 30,
    today: '2026-11-29',
    timezone: 'Australia/Melbourne',
    earliestMetaConversionDate: '2026-09-01',
    activeMetaAccounts: 1,
    inactiveMetaAccounts: 0,
    currencies: ['AUD'],
    receipts: [],
    ...overrides
  }
}

function activeScope(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conn-1',
    account_id: '1234567890',
    account_name: 'Knox Meta Account',
    metadata: { actId: 'act_1234567890', currency: 'AUD' },
    status: 'active',
    access_token: 'meta-token-1',
    token_expires_at: '2027-01-01T00:00:00Z',
    windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['111'] }],
    ...overrides
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({
    clientId: 'authenticated-client',
    permissions: { canViewAnalytics: true }
  })
  mocks.timezone.mockResolvedValue('Australia/Melbourne')
  mocks.queryRows.mockResolvedValue([])
  mocks.queryOne.mockResolvedValue(defaultContext())
  mocks.ofetch.mockResolvedValue({ data: [] })
})

describe('Portal Meta campaign report & detail authorization and validation', () => {
  it.each([summary, detail])('requires portal analytics permission before any lookup', async (handler) => {
    mocks.auth.mockResolvedValue({ clientId: 'authenticated-client', permissions: { canViewAnalytics: false } })
    await expect(handler(makeEvent(range + '&detail=campaign'))).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.queryRows).not.toHaveBeenCalled()
    expect(mocks.queryOne).not.toHaveBeenCalled()
    expect(mocks.ofetch).not.toHaveBeenCalled()
  })

  it('rejects invalid dates, over-year ranges, and unsupported levels/details before DB calls', async () => {
    for (const q of [
      'startDate=2026-02-30&endDate=2026-03-02',
      'startDate=2026-11-01&endDate=2026-10-01',
      'startDate=2025-01-01&endDate=2026-06-01',
      range + '&level=AdSet'
    ]) {
      await expect(summary(makeEvent(q))).rejects.toMatchObject({ statusCode: 400 })
    }
    for (const q of [
      range + '&detail=keywords',
      'startDate=2026-02-30&endDate=2026-03-02&detail=campaign',
      'startDate=2026-11-01&endDate=2026-10-01&detail=account'
    ]) {
      await expect(detail(makeEvent(q))).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(mocks.queryRows).not.toHaveBeenCalled()
    expect(mocks.ofetch).not.toHaveBeenCalled()
  })
})

describe('Stored Meta report endpoint (meta-campaign-report.get)', () => {
  it('uses identical authenticated dealer scope and dates for JSON and CSV and ignores clientId param', async () => {
    const params = range + '&clientId=other-dealer'
    const json = await summary(makeEvent(params))
    const csv = await summary(makeEvent(params + '&format=csv'))

    expect(mocks.queryRows.mock.calls[0]).toEqual(mocks.queryRows.mock.calls[1])
    expect(mocks.queryRows.mock.calls[0]![1]).toEqual(['2026-10-01', '2026-10-31', 'authenticated-client'])
    expect(mocks.queryOne.mock.calls[0]![1]).toEqual(['authenticated-client', '2026-10-01', '2026-10-31', 'Australia/Melbourne'])
    expect(typeof csv).toBe('string')
    expect(csv).toContain('All clicks')
    expect(csv).toContain('Meta-reported conversions')
    expect(csv).toContain('XeroFlow Meta CRM leads')
    expect(csv).toContain('XeroFlow Meta CPL')
    expect((json as { unavailableFields: unknown[] }).unavailableFields.length).toBeGreaterThanOrEqual(4)
  })

  it.each(['Total', 'Account', 'Campaign', 'Day'] as const)('exports only the requested %s grain and separates Meta conversions from CRM leads', async (level) => {
    const fixtures = ['Selected', 'Previous period'].flatMap(period =>
      (['Total', 'Account', 'Campaign', 'Day'] as const).map(grain => ({
        period,
        start: period === 'Selected' ? '2026-10-01' : '2026-09-01',
        end: period === 'Selected' ? '2026-10-31' : '2026-09-30',
        level: grain,
        accountId: grain === 'Account' || grain === 'Campaign' ? '1234567890' : null,
        accountName: grain === 'Account' || grain === 'Campaign' ? 'Knox Meta Account' : null,
        accountStatus: 'active',
        campaignId: grain === 'Campaign' ? '111' : null,
        campaign: grain === 'Campaign' ? '=InjectedCampaign' : null,
        day: grain === 'Day' ? '2026-10-06' : null,
        observedDays: 1,
        syncedAt: '2026-10-31T20:00:00Z',
        spend: 240,
        impressions: 12000,
        allClicks: 300,
        metaConversions: 5,
        allCpc: 0.8,
        allCtr: 2.5,
        cpm: 20,
        costPerMetaConversion: 48
      }))
    )
    mocks.queryRows.mockResolvedValue(fixtures)

    const csv = String(await summary(makeEvent(range + '&format=csv&level=' + level)))
    const lines = csv.split('\r\n')
    const dataLines = lines.slice(1)
    expect(dataLines).toHaveLength(level === 'Total' ? 2 : level === 'Day' ? 31 : 1)
    expect(dataLines.every(line => line.includes(',' + level + ','))).toBe(true)

    if (level === 'Total') {
      // Selected row: spend=240, metaConversions=5, metaCrmLeadsSelected=12, metaCrmCpl=20
      expect(dataLines[0]).toContain(',5,48,12,20')
      // Previous row: spend=240, metaConversions=5, metaCrmLeadsPrevious=8, metaCrmCpl=30
      expect(dataLines[1]).toContain(',5,48,8,30')
    }
    if (level === 'Campaign') {
      // Formula injection neutralization on campaign name
      expect(dataLines[0]).toContain('\'=InjectedCampaign')
    }
    if (level === 'Day') {
      expect(dataLines[0]).toContain('No stored campaign rows,,AUD,,2026-10-01,0,')
      expect(dataLines[5]).toContain('Stored campaign rows,,AUD,,2026-10-06,1,')
      // Missing day has blank metric cells, never 0
      expect(dataLines[0]?.endsWith(',,,,,,,,,')).toBe(true)
    }
  })

  it('labels missing days covered by a Meta zero-delivery receipt without inventing metrics', async () => {
    mocks.queryRows.mockResolvedValue([])
    mocks.queryOne.mockResolvedValue(defaultContext({
      receipts: [{ start: '2026-10-01', end: '2026-10-03' }]
    }))

    const csv = String(await summary(makeEvent(range + '&format=csv&level=Day')))
    const lines = csv.split('\r\n')
    expect(lines[1]).toContain('No stored rows; linked Meta account confirmed zero delivery,,AUD,,2026-10-01,0,')
    expect(lines[4]).toContain('No stored campaign rows,,AUD,,2026-10-04,0,')
    expect(lines[1]?.endsWith(',,,,,,,,,')).toBe(true)
  })

  it('flags mixed account currencies and surfaces non-AUD currency truthfully', async () => {
    mocks.queryOne.mockResolvedValue(defaultContext({ currencies: ['AUD', 'USD'], hasUnknownCurrency: false }))
    const mixed = await summary(makeEvent(range)) as {
      currency: string | null
      currencies: string[]
      hasUnknownCurrency: boolean
      unavailableFields: Array<{ field: string, reason: string }>
    }
    const groupedSql = String(mocks.queryRows.mock.calls[0]?.[0] ?? '')
    expect(groupedSql).toContain('COUNT(f.id) FILTER (WHERE f.account_currency IS NULL) = 0')
    expect(groupedSql).toContain('COUNT(DISTINCT f.account_currency) = 1')
    expect(mixed.currency).toBeNull()
    expect(mixed.currencies).toEqual(['AUD', 'USD'])
    expect(mixed.hasUnknownCurrency).toBe(false)
    expect(mixed.unavailableFields[0]?.field).toContain('multi-currency')

    mocks.queryOne.mockResolvedValue(defaultContext({ currencies: ['USD'], hasUnknownCurrency: false }))
    mocks.queryRows.mockResolvedValue([{
      period: 'Selected',
      start: '2026-10-01',
      end: '2026-10-31',
      level: 'Total',
      accountId: null,
      accountName: null,
      accountStatus: null,
      accountCurrency: 'USD',
      campaignId: null,
      campaign: null,
      day: null,
      observedDays: 31,
      syncedAt: '2026-10-31T20:00:00Z',
      spend: 600,
      impressions: 20000,
      allClicks: 400,
      metaConversions: 10,
      allCpc: 1.5,
      allCtr: 2,
      cpm: 30,
      costPerMetaConversion: 60
    }])
    const usd = await summary(makeEvent(range)) as { currency: string | null, currencies: string[], hasUnknownCurrency: boolean }
    expect(usd.currency).toBe('USD')
    expect(usd.currencies).toEqual(['USD'])
    expect(usd.hasUnknownCurrency).toBe(false)
    const usdCsv = String(await summary(makeEvent(range + '&format=csv&level=Total')))
    expect(usdCsv).toContain(',USD,,,31,')
    expect(usdCsv).toContain(',600,20000,400,1.5,2,30,10,60,12,50')
    expect(usdCsv).not.toContain(',AUD,')
  })

  it('withholds monetary totals and CSV spend/CPL when unknown (NULL) currency is mixed with AUD', async () => {
    mocks.queryOne.mockResolvedValue(defaultContext({ currencies: ['AUD'], hasUnknownCurrency: true }))
    mocks.queryRows.mockResolvedValue([
      {
        period: 'Selected',
        start: '2026-10-01',
        end: '2026-10-31',
        level: 'Total',
        accountId: null,
        accountName: null,
        accountStatus: null,
        accountCurrency: null,
        campaignId: null,
        campaign: null,
        day: null,
        observedDays: 31,
        syncedAt: '2026-10-31T20:00:00Z',
        spend: null,
        impressions: 20000,
        allClicks: 400,
        metaConversions: 10,
        allCpc: null,
        allCtr: 2,
        cpm: null,
        costPerMetaConversion: null
      }
    ])

    const json = await summary(makeEvent(range)) as {
      currency: string | null
      currencies: string[]
      hasUnknownCurrency: boolean
      unavailableFields: Array<{ field: string, reason: string }>
    }
    expect(json.currency).toBeNull()
    expect(json.currencies).toEqual(['AUD'])
    expect(json.hasUnknownCurrency).toBe(true)
    expect(json.unavailableFields[0]?.field).toContain('Unverified account currency')
    expect(json.unavailableFields[0]?.reason).toContain('AUD')

    const csv = String(await summary(makeEvent(range + '&format=csv&level=Total')))
    const dataLine = csv.split('\r\n')[1] ?? ''
    expect(dataLine).not.toContain(',AUD,')
    // Spend, CPC, CPM, Cost/conv, and XeroFlow Meta CPL must be blank when currency is unverified; non-monetary metrics remain
    expect(dataLine).toContain(',,20000,400,,2,,10,,12,')
  })

  it('keeps single-currency Account rows in CSV while withholding mixed Total monetary rollups', async () => {
    mocks.queryOne.mockResolvedValue(defaultContext({ currencies: ['AUD', 'USD'], hasUnknownCurrency: false }))
    mocks.queryRows.mockResolvedValue([
      {
        period: 'Selected',
        start: '2026-10-01',
        end: '2026-10-31',
        level: 'Total',
        accountId: null,
        accountName: null,
        accountStatus: null,
        accountCurrency: null,
        campaignId: null,
        campaign: null,
        day: null,
        observedDays: 31,
        syncedAt: '2026-10-31T20:00:00Z',
        spend: null,
        impressions: 30000,
        allClicks: 500,
        metaConversions: 15,
        allCpc: null,
        allCtr: 1.67,
        cpm: null,
        costPerMetaConversion: null
      },
      {
        period: 'Selected',
        start: '2026-10-01',
        end: '2026-10-31',
        level: 'Account',
        accountId: '111',
        accountName: 'AU Account',
        accountStatus: 'active',
        accountCurrency: 'AUD',
        campaignId: null,
        campaign: null,
        day: null,
        observedDays: 31,
        syncedAt: '2026-10-31T20:00:00Z',
        spend: 300,
        impressions: 15000,
        allClicks: 250,
        metaConversions: 8,
        allCpc: 1.2,
        allCtr: 1.67,
        cpm: 20,
        costPerMetaConversion: 37.5
      },
      {
        period: 'Selected',
        start: '2026-10-01',
        end: '2026-10-31',
        level: 'Account',
        accountId: '222',
        accountName: 'US Account',
        accountStatus: 'active',
        accountCurrency: 'USD',
        campaignId: null,
        campaign: null,
        day: null,
        observedDays: 31,
        syncedAt: '2026-10-31T20:00:00Z',
        spend: 400,
        impressions: 15000,
        allClicks: 250,
        metaConversions: 7,
        allCpc: 1.6,
        allCtr: 1.67,
        cpm: 26.67,
        costPerMetaConversion: 57.14
      }
    ])

    const totalCsv = String(await summary(makeEvent(range + '&format=csv&level=Total')))
    const totalLine = totalCsv.split('\r\n')[1] ?? ''
    expect(totalLine).toContain(',,30000,500,,1.67,,15,,12,')

    const accountCsv = String(await summary(makeEvent(range + '&format=csv&level=Account')))
    expect(accountCsv).toContain('AU Account,AUD,,,31,')
    expect(accountCsv).toContain('US Account,USD,,,31,')
  })
})

describe('Live Meta detail endpoint (meta-campaign-detail.get)', () => {
  it('returns account-level period reach, link vs all clicks, video views, ThruPlay and Meta leads without double counting', async () => {
    mocks.queryRows.mockResolvedValue([activeScope()])
    mocks.ofetch.mockResolvedValue({
      data: [{
        account_id: '1234567890',
        account_name: 'Knox Meta Account',
        spend: '500.00',
        impressions: '20000',
        reach: '10000',
        frequency: '2.0',
        clicks: '400',
        inline_link_clicks: '250',
        actions: [
          { action_type: 'link_click', value: '250' },
          { action_type: 'landing_page_view', value: '180' },
          { action_type: 'video_view', value: '3200' },
          { action_type: 'lead', value: '10' },
          { action_type: 'onsite_conversion.lead_grouped', value: '8' },
          { action_type: 'offsite_conversion.fb_pixel_lead', value: '6' }
        ],
        video_thruplay_watched_actions: [
          { action_type: 'video_view', value: '950' }
        ]
      }]
    })

    const res = await detail(makeEvent(range + '&detail=account')) as {
      columns: string[]
      rows: (string | number | null)[][]
      incomplete: boolean
    }

    expect(res.incomplete).toBe(false)
    expect(mocks.ofetch).toHaveBeenCalledTimes(1)
    const callQuery = mocks.ofetch.mock.calls[0]![1].query
    expect(callQuery.level).toBe('account')
    expect(callQuery.filtering).toBe(JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: ['111'] }]))
    expect(callQuery.fields).toContain('inline_link_clicks')
    expect(callQuery.fields).toContain('video_thruplay_watched_actions')

    const row = res.rows[0]!
    const byCol = Object.fromEntries(res.columns.map((c, i) => [c, row[i]]))
    expect(byCol['Account']).toBe('Knox Meta Account')
    expect(byCol['Spend']).toBe(500)
    expect(byCol['Impressions']).toBe(20000)
    expect(byCol['Period reach']).toBe(10000)
    expect(byCol['Frequency']).toBe(2)
    expect(byCol['All clicks']).toBe(400)
    expect(byCol['Link clicks']).toBe(250)
    expect(byCol['All-click CTR (%)']).toBeCloseTo(2.0, 5)
    expect(byCol['Link CTR (%)']).toBeCloseTo(1.25, 5)
    expect(byCol['CPC (all clicks)']).toBeCloseTo(1.25, 5)
    expect(byCol['CPC (link clicks)']).toBeCloseTo(2.0, 5)
    expect(byCol['CPM']).toBeCloseTo(25.0, 5)
    expect(byCol['Landing page views']).toBe(180)
    expect(byCol['3s video views']).toBe(3200)
    expect(byCol['ThruPlay']).toBe(950)
    // Max of lead family (10), NOT sum (10+8+6=24)
    expect(byCol['Meta leads']).toBe(10)
    expect(byCol['Meta CPL']).toBeCloseTo(50.0, 5)
  })

  it('supports campaign, ad set, ad, and placement granularity with human-readable placement labels', async () => {
    mocks.queryRows.mockResolvedValue([activeScope()])
    mocks.ofetch.mockResolvedValue({
      data: [{
        campaign_id: '111',
        campaign_name: 'Oct Offer',
        adset_id: '222',
        adset_name: 'Melbourne Buyers',
        ad_id: '333',
        ad_name: 'SUV Video 15s',
        publisher_platform: 'instagram',
        platform_position: 'instagram_reels',
        spend: '120',
        impressions: '6000',
        reach: '4000',
        frequency: '1.5',
        clicks: '150',
        inline_link_clicks: '90',
        actions: [{ action_type: 'landing_page_view', value: '60' }]
      }]
    })

    for (const d of ['campaign', 'adset', 'ad', 'placement'] as const) {
      const res = await detail(makeEvent(range + '&detail=' + d)) as { columns: string[], rows: (string | number | null)[][] }
      const row = Object.fromEntries(res.columns.map((c, i) => [c, res.rows[0]![i]]))
      expect(row['Campaign']).toBe('Oct Offer')
      expect(row['All clicks']).toBe(150)
      expect(row['Link clicks']).toBe(90)
      if (d === 'adset') expect(row['Ad set']).toBe('Melbourne Buyers')
      if (d === 'ad') {
        expect(row['Ad set']).toBe('Melbourne Buyers')
        expect(row['Ad']).toBe('SUV Video 15s')
      }
      if (d === 'placement') {
        expect(row['Platform']).toBe('Instagram')
        expect(row['Placement']).toBe('Reels')
      }
    }
  })

  it('returns actions with default, 7d_click and 1d_view attribution windows and CSV export', async () => {
    mocks.queryRows.mockResolvedValue([activeScope()])
    mocks.ofetch.mockResolvedValue({
      data: [{
        campaign_id: '111',
        campaign_name: 'Lead Gen Oct',
        actions: [
          { 'action_type': 'onsite_conversion.lead_grouped', 'value': '14', '7d_click': '11', '1d_view': '3' },
          { action_type: 'link_click', value: '120' }
        ],
        action_values: [
          { action_type: 'onsite_conversion.lead_grouped', value: '700' }
        ],
        video_thruplay_watched_actions: [
          { 'action_type': 'video_view', 'value': '410', '7d_click': '410' }
        ]
      }]
    })

    const csv = String(await detail(makeEvent(range + '&detail=actions&format=csv')))
    expect(mocks.ofetch.mock.calls[0]![1].query.action_attribution_windows).toBe(JSON.stringify(['default', '7d_click', '1d_view']))
    expect(csv).toContain('Knox Meta Account,AUD,Lead Gen Oct,On-Facebook lead,onsite_conversion.lead_grouped,14,11,3,700')
    expect(csv).toContain('Knox Meta Account,AUD,Lead Gen Oct,Link click,link_click,120,,,')
    expect(csv).toContain('Knox Meta Account,AUD,Lead Gen Oct,ThruPlay (15s / complete),video_thruplay_watched_actions,410,410,,')
  })

  it('keeps historical campaign scopes separate when dealer campaign mapping changes across months', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [
        { start: '2026-10-01', end: '2026-10-31', ids: ['111'] },
        { start: '2026-11-01', end: '2026-11-15', ids: ['222'] }
      ]
    })])
    mocks.ofetch
      .mockResolvedValueOnce({ data: [{ campaign_id: '111', campaign_name: 'Oct Campaign', spend: '100', impressions: '1000', clicks: '20' }] })
      .mockResolvedValueOnce({ data: [{ campaign_id: '222', campaign_name: 'Nov Campaign', spend: '80', impressions: '800', clicks: '15' }] })

    const res = await detail(makeEvent('startDate=2026-10-01&endDate=2026-11-15&detail=campaign')) as {
      rows: (string | number | null)[][]
      coverageNotes: string[]
    }
    expect(mocks.ofetch).toHaveBeenCalledTimes(2)
    expect(mocks.ofetch.mock.calls[0]![1].query.filtering).toBe(JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: ['111'] }]))
    expect(mocks.ofetch.mock.calls[0]![1].query.time_range).toBe(JSON.stringify({ since: '2026-10-01', until: '2026-10-31' }))
    expect(mocks.ofetch.mock.calls[1]![1].query.filtering).toBe(JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: ['222'] }]))
    expect(mocks.ofetch.mock.calls[1]![1].query.time_range).toBe(JSON.stringify({ since: '2026-11-01', until: '2026-11-15' }))
    expect(res.rows).toHaveLength(2)
    expect(res.coverageNotes.some(n => n.includes('split by historical scope window'))).toBe(true)
  })

  it('overlaps two independent windows, preserves their scopes and stops on a failed pair', async () => {
    const windows = ['07', '08', '09'].map((month, i) => ({
      start: `2026-${month}-01`, end: `2026-${month}-28`, ids: [String(i + 1)]
    }))
    mocks.queryRows.mockResolvedValue([activeScope({ windows })])
    const first = Promise.withResolvers<{ data: unknown[] }>()
    const second = Promise.withResolvers<{ data: unknown[] }>()
    mocks.ofetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const pending = detail(makeEvent('startDate=2026-07-01&endDate=2026-09-28&detail=campaign'))
    const failed = expect(pending).rejects.toMatchObject({ statusCode: 502 })
    await vi.waitFor(() => expect(mocks.ofetch).toHaveBeenCalledTimes(2))
    for (const [i, call] of mocks.ofetch.mock.calls.entries()) {
      expect(JSON.parse(call[1].query.filtering)[0].value).toEqual(windows[i]!.ids)
      expect(JSON.parse(call[1].query.time_range)).toEqual({ since: windows[i]!.start, until: windows[i]!.end })
    }
    second.resolve({ data: [{ campaign_id: '2', spend: '10' }] })
    first.reject(new Error('provider unavailable'))
    await failed
    expect(mocks.ofetch).toHaveBeenCalledTimes(2)
  })

  it('flags an empty live read as unavailable (not zero) when stored Meta delivery exists for the window', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['111', '222'], storedSpend: 3951.6, storedImpressions: 98481 }]
    })])
    // Restricted Meta tier from datacenter egress: 200 + empty data on account and campaign nodes.
    mocks.ofetch.mockResolvedValue({ data: [] })

    const res = await detail(makeEvent(range + '&detail=campaign')) as {
      rows: unknown[]
      incomplete: boolean
      liveDetailUnavailable: boolean
      coverageNotes: string[]
    }
    expect(res.rows).toEqual([])
    expect(res.incomplete).toBe(true)
    expect(res.liveDetailUnavailable).toBe(true)
    expect(res.coverageNotes.join(' ')).toMatch(/did not return live detail.*recorded Meta delivery exists/)
    // 1 filtered account read + 1 rich campaign-node read per campaign + 1 unfiltered
    // sync-shaped read + 1 lean campaign-node read per campaign.
    expect(mocks.ofetch).toHaveBeenCalledTimes(6)
    const syncCall = mocks.ofetch.mock.calls[3]!
    expect(syncCall[1].query.filtering).toBeUndefined()
    expect(syncCall[1].query.level).toBe('campaign')
    expect(syncCall[1].query.fields).not.toContain('inline_link_clicks')
    await expect(detail(makeEvent(range + '&detail=campaign&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('uses complete synced campaign-month counts when live delivery is empty, and withholds them for a partial month', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      stored_split: { onsite: 84, website: 3 },
      windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['111'], storedSpend: 100 }]
    })])
    mocks.ofetch.mockResolvedValue({ data: [] })
    expect(await detail(makeEvent(range + '&detail=actions'))).toMatchObject({
      incomplete: true, rows: [], leadSplit: { onsite: 84, website: 3 }, leadSplitSource: 'synced_campaign_month'
    })
    expect(await detail(makeEvent('startDate=2026-10-02&endDate=2026-10-31&detail=actions'))).toMatchObject({ leadSplit: null })
  })

  it('types every date parameter explicitly so Postgres never infers $1/$2 as date for left()', async () => {
    // Production 500: "function left(date, integer) does not exist" once $1::date appeared first.
    mocks.queryRows.mockResolvedValue([])
    await detail(makeEvent(range + '&detail=campaign'))
    const sql = String(mocks.queryRows.mock.calls[0]![0])
    expect(sql).toContain('left($1::text, 7)')
    expect(sql).toContain('left($2::text, 7)')
    expect(sql).not.toMatch(/left\(\$[12],/)
  })

  it('keeps a genuine zero as complete when no stored delivery exists for the window', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['111'], storedSpend: 0, storedImpressions: 0 }]
    })])
    mocks.ofetch.mockResolvedValue({ data: [] })

    const res = await detail(makeEvent(range + '&detail=campaign')) as {
      rows: unknown[]
      incomplete: boolean
      liveDetailUnavailable: boolean
    }
    expect(res.rows).toEqual([])
    expect(res.incomplete).toBe(false)
    expect(res.liveDetailUnavailable).toBe(false)
  })

  it('reads campaign-node fallbacks concurrently but returns rows in campaign-ID order', async () => {
    const ids = ['101', '102', '103', '104', '105', '106', '107']
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [{ start: '2026-10-01', end: '2026-10-31', ids, storedSpend: 70, storedImpressions: 700 }]
    })])
    let inFlight = 0
    let peak = 0
    mocks.ofetch.mockImplementation(async (url: string) => {
      const id = /\/(\d+)\/insights$/.exec(url)?.[1]
      if (!id || id.startsWith('act_') || url.includes('act_')) return { data: [] }
      inFlight++
      peak = Math.max(peak, inFlight)
      // Later campaigns resolve first to prove ordering does not depend on timing.
      await new Promise(resolve => setTimeout(resolve, 20 - Number(id.slice(-1))))
      inFlight--
      return { data: [{ campaign_id: id, campaign_name: 'C' + id, spend: '10', impressions: '100' }] }
    })

    const res = await detail(makeEvent(range + '&detail=campaign')) as {
      columns: string[]
      rows: (string | number | null)[][]
      incomplete: boolean
    }
    expect(res.incomplete).toBe(false)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(3)
    const campaignCol = res.columns.indexOf('Campaign')
    expect(res.rows.map(r => r[campaignCol])).toEqual(ids.map(id => 'C' + id))
  })

  it('marks scopes with missing campaign IDs or capped fallback as incomplete and blocks CSV with 409', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['111'], missingIds: true }]
    })])
    mocks.ofetch.mockResolvedValueOnce({ data: [{ campaign_id: '111', campaign_name: 'Mapped', spend: '40' }] })
    const partial = await detail(makeEvent(range + '&detail=campaign')) as { incomplete: boolean, coverageNotes: string[] }
    expect(partial.incomplete).toBe(true)
    expect(partial.coverageNotes.some(n => n.includes('lack campaign IDs'))).toBe(true)

    mocks.ofetch.mockResolvedValueOnce({ data: [{ campaign_id: '111', campaign_name: 'Mapped', spend: '40' }] })
    await expect(detail(makeEvent(range + '&detail=campaign&format=csv'))).rejects.toMatchObject({ statusCode: 409 })

    // >25 campaigns triggering capped campaign-node fallback
    const thirtyIds = Array.from({ length: 30 }, (_, i) => String(1000 + i))
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [{ start: '2026-10-01', end: '2026-10-31', ids: thirtyIds }]
    })])
    mocks.ofetch.mockResolvedValue({ data: [] })
    const capped = await detail(makeEvent(range + '&detail=campaign')) as { incomplete: boolean, coverageNotes: string[] }
    expect(capped.incomplete).toBe(true)
    expect(capped.coverageNotes.some(n => n.includes('capped at 25 campaigns'))).toBe(true)
    await expect(detail(makeEvent(range + '&detail=campaign&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('keeps multi-account period reach separated per account and adds a non-summable reach note', async () => {
    mocks.queryRows.mockResolvedValue([
      activeScope({ id: 'conn-1', account_id: '1111', account_name: 'Dealer Primary', metadata: { actId: 'act_1111', currency: 'AUD' }, windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['101'] }] }),
      activeScope({ id: 'conn-2', account_id: '2222', account_name: 'Dealer Secondary', metadata: { actId: 'act_2222', currency: 'USD' }, windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['202'] }] })
    ])
    mocks.ofetch
      .mockResolvedValueOnce({ data: [{ account_id: '1111', account_name: 'Dealer Primary', account_currency: 'AUD', spend: '300', impressions: '6000', reach: '4000', frequency: '1.5', clicks: '90', inline_link_clicks: '60' }] })
      .mockResolvedValueOnce({ data: [{ account_id: '2222', account_name: 'Dealer Secondary', account_currency: 'USD', spend: '200', impressions: '4000', reach: '3000', frequency: '1.33', clicks: '50', inline_link_clicks: '35' }] })

    const res = await detail(makeEvent(range + '&detail=account')) as {
      columns: string[]
      rows: (string | number | null)[][]
      currency: string | null
      currencies: string[]
      coverageNotes: string[]
    }
    expect(res.rows).toHaveLength(2)
    expect(res.currency).toBeNull()
    expect(res.currencies).toEqual(['AUD', 'USD'])
    expect(res.coverageNotes.some(n => n.includes('cannot be summed across accounts'))).toBe(true)
    expect(res.coverageNotes.some(n => n.includes('Multiple Meta account currencies'))).toBe(true)
  })

  it('rejects out-of-scope campaigns or accounts returned by Meta API with 502', async () => {
    mocks.queryRows.mockResolvedValue([activeScope()])
    mocks.ofetch.mockResolvedValueOnce({ data: [{ campaign_id: '999', campaign_name: 'Other Dealer Campaign', spend: '100' }] })
    await expect(detail(makeEvent(range + '&detail=campaign'))).rejects.toMatchObject({ statusCode: 502 })

    mocks.ofetch.mockResolvedValueOnce({ data: [{ account_id: '9999999999', account_name: 'Other Account', spend: '100' }] })
    await expect(detail(makeEvent(range + '&detail=account'))).rejects.toMatchObject({ statusCode: 502 })
  })

  it('omits reach cleanly on placement breakdowns older than 13 months and reports unavailableFields', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [{ start: '2024-01-01', end: '2024-01-31', ids: ['111'] }]
    })])
    mocks.ofetch.mockResolvedValue({
      data: [{
        campaign_id: '111',
        campaign_name: 'Old Campaign',
        publisher_platform: 'facebook',
        platform_position: 'feed',
        spend: '50',
        impressions: '1000',
        clicks: '25',
        inline_link_clicks: '20'
      }]
    })

    const res = await detail(makeEvent('startDate=2024-01-01&endDate=2024-01-31&detail=placement')) as {
      columns: string[]
      rows: (string | number | null)[][]
      unavailableFields: Array<{ field: string, reason: string }>
    }

    expect(mocks.ofetch.mock.calls[0]![1].query.fields).not.toContain('reach')
    const row = Object.fromEntries(res.columns.map((c, i) => [c, res.rows[0]![i]]))
    expect(row['Period reach']).toBeNull()
    expect(row['Frequency']).toBeNull()
    expect(res.unavailableFields.some(f => f.field.includes('Period reach'))).toBe(true)
  })

  it('falls back to bounded campaign-node reads when account insights return empty and keeps account reach null', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['111', '222'] }]
    })])
    mocks.ofetch
      .mockResolvedValueOnce({ data: [] }) // empty account-level collection
      .mockResolvedValueOnce({ data: [{ campaign_id: '111', spend: '100', impressions: '2000', clicks: '40', inline_link_clicks: '30' }] })
      .mockResolvedValueOnce({ data: [{ campaign_id: '222', spend: '50', impressions: '1000', clicks: '20', inline_link_clicks: '10' }] })

    const res = await detail(makeEvent(range + '&detail=account')) as {
      columns: string[]
      rows: (string | number | null)[][]
      unavailableFields: Array<{ field: string, reason: string }>
      incomplete: boolean
    }

    expect(res.incomplete).toBe(false)
    expect(res.rows).toHaveLength(1)
    const row = Object.fromEntries(res.columns.map((c, i) => [c, res.rows[0]![i]]))
    expect(row['Spend']).toBe(150)
    expect(row['Impressions']).toBe(3000)
    expect(row['All clicks']).toBe(60)
    expect(row['Link clicks']).toBe(40)
    // Reach cannot be summed from campaign reads — must stay null
    expect(row['Period reach']).toBeNull()
    expect(row['Frequency']).toBeNull()
    expect(res.unavailableFields.some(f => f.reason.includes('cannot be summed from campaign reads'))).toBe(true)
  })

  it('marks disconnected, expired-token, or unmapped scopes as incomplete and refuses partial CSV with 409', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({ status: 'disconnected' })])
    expect(await detail(makeEvent(range + '&detail=adset'))).toMatchObject({ incomplete: true, rows: [] })
    await expect(detail(makeEvent(range + '&detail=adset&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
    expect(mocks.ofetch).not.toHaveBeenCalled()

    mocks.queryRows.mockResolvedValue([activeScope({ token_expires_at: '2020-01-01T00:00:00Z' })])
    expect(await detail(makeEvent(range + '&detail=ad'))).toMatchObject({ incomplete: true, rows: [] })
    await expect(detail(makeEvent(range + '&detail=ad&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
    expect(mocks.ofetch).not.toHaveBeenCalled()
  })

  it('rejects truncated pagination beyond META_DETAIL_MAX_PAGES and untrusted pagination hosts with 502', async () => {
    mocks.queryRows.mockResolvedValue([activeScope()])
    mocks.ofetch.mockResolvedValue({
      data: [{ campaign_id: '111', campaign_name: 'Paged', spend: '10', impressions: '100', clicks: '2' }],
      paging: { next: 'https://graph.facebook.com/v25.0/next-page' }
    })

    await expect(detail(makeEvent(range + '&detail=campaign'))).rejects.toMatchObject({ statusCode: 502 })

    mocks.ofetch.mockResolvedValueOnce({
      data: [{ campaign_id: '111', campaign_name: 'BadNext', spend: '10' }],
      paging: { next: 'https://evil.example.com/steal-token' }
    })
    await expect(detail(makeEvent(range + '&detail=campaign'))).rejects.toMatchObject({ statusCode: 502 })
  })
})

describe('metaClientReport pure helpers', () => {
  it('reconciles exclusive provider leaves and rejects missing, duplicated or contradictory evidence', () => {
    const actions = [{ action_type: 'lead', value: '3' }, { action_type: 'onsite_conversion.lead_grouped', value: '1' }, { action_type: 'offsite_conversion.fb_pixel_lead', value: '2' }]
    expect(verifiedMetaLeadSplit(actions)).toEqual({ onsite: 1, website: 2 })
    expect(verifiedMetaLeadSplit([])).toBeNull()
    expect(verifiedMetaLeadSplit(actions.slice(1))).toBeNull()
    expect(verifiedMetaLeadSplit([...actions, actions[1]!])).toBeNull()
  })

  it('merges adjacent months only when campaign membership is identical', () => {
    const merged = mergeScopedWindows([
      { start: '2026-09-01', end: '2026-09-30', ids: ['222', '111'] },
      { start: '2026-10-01', end: '2026-10-31', ids: ['111', '222'] },
      { start: '2026-11-01', end: '2026-11-15', ids: ['111', '333'] }
    ])
    expect(merged.incomplete).toBe(false)
    expect(merged.merged).toEqual([
      { start: '2026-09-01', end: '2026-10-31', ids: ['111', '222'] },
      { start: '2026-11-01', end: '2026-11-15', ids: ['111', '333'] }
    ])
  })

  it('sums stored delivery when merging adjacent windows', () => {
    const merged = mergeScopedWindows([
      { start: '2026-09-01', end: '2026-09-30', ids: ['111'], storedSpend: 10, storedImpressions: 100 },
      { start: '2026-10-01', end: '2026-10-31', ids: ['111'], storedSpend: 0, storedImpressions: 5 }
    ])
    expect(merged.merged).toEqual([
      { start: '2026-09-01', end: '2026-10-31', ids: ['111'], storedSpend: 10, storedImpressions: 105 }
    ])
  })

  it('validates act_ account IDs, token expiry, lead extraction, and link_click fallback', () => {
    expect(formatMetaActId('12345')).toBe('act_12345')
    expect(formatMetaActId('act_12345')).toBe('act_12345')
    expect(() => formatMetaActId('not-numeric')).toThrow()
    expect(isMetaTokenExpired('2020-01-01T00:00:00Z', Date.parse('2026-11-29T00:00:00Z'))).toBe(true)
    expect(isMetaTokenExpired('2027-01-01T00:00:00Z', Date.parse('2026-11-29T00:00:00Z'))).toBe(false)
    expect(extractMetaLeads([
      { action_type: 'lead', value: '5' },
      { action_type: 'onsite_conversion.lead_grouped', value: '7' },
      { action_type: 'offsite_conversion.fb_pixel_lead', value: '2' }
    ])).toBe(7)
    const fallbackLink = parseMetaInsightMetrics({
      spend: '100',
      impressions: '2000',
      clicks: '80',
      actions: [{ action_type: 'link_click', value: '50' }]
    })
    expect(fallbackLink.allClicks).toBe(80)
    expect(fallbackLink.linkClicks).toBe(50)
    expect(fallbackLink.reach).toBeNull()
    expect(fallbackLink.frequency).toBeNull()

    // Attribution-only placement row with zero delivery denominators (real Knox Meta edge case)
    const zeroDelivery = parseMetaInsightMetrics({
      spend: '0',
      impressions: '0',
      reach: '0',
      frequency: '0',
      clicks: '0',
      inline_link_clicks: '0',
      actions: [{ action_type: 'landing_page_view', value: '3' }]
    })
    expect(zeroDelivery.reach).toBe(0)
    expect(zeroDelivery.frequency).toBeNull()
    expect(zeroDelivery.allCtr).toBeNull()
    expect(zeroDelivery.linkCtr).toBeNull()
    expect(zeroDelivery.allCpc).toBeNull()
    expect(zeroDelivery.linkCpc).toBeNull()
    expect(zeroDelivery.cpm).toBeNull()
    expect(zeroDelivery.metaCpl).toBeNull()
    expect(zeroDelivery.landingPageViews).toBe(3)
  })

  it('retries placement breakdown without reach when Meta returns a 13-month breakdown reach error', async () => {
    const mockFetcher = vi.fn()
      .mockRejectedValueOnce({ data: { error: { message: 'Cannot request reach with breakdowns for date range beyond 13 months' } } })
      .mockResolvedValueOnce({ data: [{ campaign_id: '111', publisher_platform: 'facebook', platform_position: 'feed', spend: '20' }] })

    const res = await fetchMetaReportInsights({
      actId: 'act_12345',
      accessToken: 'tok',
      detail: 'placement',
      since: '2026-01-01',
      until: '2026-01-31',
      campaignIds: ['111'],
      nowMs: Date.parse('2026-11-29T00:00:00Z'),
      fetcher: mockFetcher as unknown as typeof import('ofetch').ofetch
    })
    expect(res.reachOmittedForHistoryLimit).toBe(true)
    expect(res.rows).toHaveLength(1)
    expect(mockFetcher).toHaveBeenCalledTimes(2)
    expect(mockFetcher.mock.calls[1]![1].query.fields).not.toContain('reach')
  })

  it('keeps only dealer campaigns when the filtered read is empty and the sync-shaped read is not', async () => {
    const mockFetcher = vi.fn(async (url: string, init?: { query?: Record<string, string> }) => {
      const query = init?.query ?? {}
      if (String(url).includes('/111/insights') || query.filtering) return { data: [] }
      if (query.level === 'campaign' && !query.filtering) {
        return {
          data: [
            {
              campaign_id: '111',
              campaign_name: 'Dealer',
              spend: '10.00',
              impressions: '100',
              clicks: '4',
              actions: [
                { action_type: 'link_click', value: '3' },
                { action_type: 'landing_page_view', value: '2' }
              ]
            },
            { campaign_id: '999', campaign_name: 'Other dealer', spend: '50.00', impressions: '500', clicks: '9' }
          ]
        }
      }
      return { data: [] }
    })

    const res = await fetchMetaReportInsights({
      actId: 'act_12345',
      accessToken: 'tok',
      detail: 'campaign',
      since: '2026-11-01',
      until: '2026-11-30',
      campaignIds: ['111'],
      fetcher: mockFetcher as unknown as typeof import('ofetch').ofetch
    })

    expect(res.usedCampaignFallback).toBe(true)
    expect(res.rows.map(row => row.campaign_id)).toEqual(['111'])
    const syncCall = mockFetcher.mock.calls.find(call => String(call[0]).endsWith('/act_12345/insights') && call[1]?.query?.level === 'campaign' && !call[1]?.query?.filtering)
    expect(syncCall?.[1].query.fields).toBe('campaign_id,campaign_name,spend,impressions,clicks,actions,action_values')
  })

  it('uses one account row for period reach only when the campaign set is exactly the dealer set', async () => {
    const accountRow = {
      account_id: '12345',
      account_name: 'Dedicated',
      spend: '10.00',
      impressions: '100',
      reach: '80',
      frequency: '1.25',
      clicks: '4',
      actions: [
        { action_type: 'link_click', value: '3' },
        { action_type: 'landing_page_view', value: '2' }
      ]
    }
    const mockFetcher = vi.fn(async (url: string, init?: { query?: Record<string, string> }) => {
      const query = init?.query ?? {}
      if (String(url).includes('/111/insights') || query.filtering) return { data: [] }
      if (query.level === 'campaign') {
        return { data: [{ campaign_id: '111', spend: '10.00', impressions: '100', clicks: '4', actions: accountRow.actions }] }
      }
      if (query.level === 'account') return { data: [accountRow] }
      return { data: [] }
    })

    const matched = await fetchMetaReportInsights({
      actId: 'act_12345',
      accessToken: 'tok',
      detail: 'account',
      since: '2026-11-01',
      until: '2026-11-30',
      campaignIds: ['111'],
      fetcher: mockFetcher as unknown as typeof import('ofetch').ofetch
    })
    expect(matched.usedCampaignFallback).toBe(false)
    expect(matched.rows).toEqual([accountRow])

    const sharedFetcher = vi.fn(async (url: string, init?: { query?: Record<string, string> }) => {
      const query = init?.query ?? {}
      if (String(url).includes('/111/insights') || query.filtering) return { data: [] }
      if (query.level === 'campaign') {
        return { data: [{ campaign_id: '111', spend: '10.00', impressions: '100', clicks: '4', actions: [] }] }
      }
      if (query.level === 'account') {
        return { data: [{ ...accountRow, spend: '60.00', reach: '400' }] }
      }
      return { data: [] }
    })
    const shared = await fetchMetaReportInsights({
      actId: 'act_12345',
      accessToken: 'tok',
      detail: 'account',
      since: '2026-11-01',
      until: '2026-11-30',
      campaignIds: ['111'],
      fetcher: sharedFetcher as unknown as typeof import('ofetch').ofetch
    })
    expect(shared.usedCampaignFallback).toBe(true)
    expect(shared.rows.map(row => row.campaign_id)).toEqual(['111'])
    expect(shared.rows[0]?.reach).toBeUndefined()

    const coveredSpendFetcher = vi.fn(async (url: string, init?: { query?: Record<string, string> }) => {
      const query = init?.query ?? {}
      if (String(url).includes('/111/insights') || query.filtering) return { data: [] }
      if (query.level === 'campaign') {
        return {
          data: [
            { campaign_id: '111', spend: '10.00', impressions: '100', clicks: '4', actions: accountRow.actions },
            { campaign_id: '999', spend: '0.00', impressions: '0', clicks: '0', actions: [] }
          ]
        }
      }
      if (query.level === 'account') return { data: [accountRow] }
      return { data: [] }
    })
    const coveredSpend = await fetchMetaReportInsights({
      actId: 'act_12345',
      accessToken: 'tok',
      detail: 'account',
      since: '2026-11-01',
      until: '2026-11-30',
      campaignIds: ['111'],
      fetcher: coveredSpendFetcher as unknown as typeof import('ofetch').ofetch
    })
    expect(coveredSpend.usedCampaignFallback).toBe(true)
    expect(coveredSpend.rows.map(row => row.campaign_id)).toEqual(['111'])
    expect(coveredSpend.rows[0]?.reach).toBeUndefined()
    expect(coveredSpendFetcher.mock.calls.some(call => call[1]?.query?.level === 'account' && !call[1]?.query?.filtering)).toBe(false)
  })

  it('reads known campaigns with the spend-sync field set when account insights stay empty', async () => {
    const mockFetcher = vi.fn(async (url: string, init?: { query?: Record<string, string> }) => {
      const query = init?.query ?? {}
      const fields = String(query.fields ?? '')
      if (query.filtering || !String(url).includes('/111/insights')) return { data: [] }
      if (fields.includes('inline_link_clicks')) return { data: [] }
      return {
        data: [{
          campaign_id: '111',
          campaign_name: 'Dealer',
          spend: '10.00',
          impressions: '100',
          clicks: '4',
          actions: [
            { action_type: 'link_click', value: '3' },
            { action_type: 'landing_page_view', value: '2' }
          ]
        }]
      }
    })

    const res = await fetchMetaReportInsights({
      actId: 'act_12345',
      accessToken: 'tok',
      detail: 'campaign',
      since: '2026-11-01',
      until: '2026-11-30',
      campaignIds: ['111'],
      fetcher: mockFetcher as unknown as typeof import('ofetch').ofetch
    })

    expect(res.usedCampaignFallback).toBe(true)
    expect(res.rows.map(row => row.campaign_id)).toEqual(['111'])
    const leanCall = mockFetcher.mock.calls.find(call => String(call[0]).includes('/111/insights') && !String(call[1]?.query?.fields).includes('inline_link_clicks'))
    expect(leanCall?.[1].query.fields).toBe('campaign_id,campaign_name,date_start,date_stop,spend,impressions,clicks,actions,action_values')
    expect(mockFetcher.mock.calls.some(call => call[1]?.query?.level === 'account')).toBe(false)
  })

  it('stays empty when the sync-shaped retry fails', async () => {
    const mockFetcher = vi.fn(async (url: string, init?: { query?: Record<string, string> }) => {
      const query = init?.query ?? {}
      if (!query.filtering && query.level === 'campaign' && !String(url).includes('/111/insights')) {
        throw new Error('Meta detail exceeds pagination limit')
      }
      return { data: [] }
    })

    const res = await fetchMetaReportInsights({
      actId: 'act_12345',
      accessToken: 'tok',
      detail: 'account',
      since: '2026-11-01',
      until: '2026-11-30',
      campaignIds: ['111'],
      fetcher: mockFetcher as unknown as typeof import('ofetch').ofetch
    })
    expect(res.rows).toEqual([])
    expect(res.usedCampaignFallback).toBe(false)
  })
})

describe('Synced monthly Meta snapshot fallback (datacenter egress recovery)', () => {
  const novRange = 'startDate=2026-11-01&endDate=2026-11-30'

  it('recovers full-month account reach, link clicks, LPV and cost when live egress returns empty', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      account_id: '216483139178346',
      account_name: 'Courtney & Patterson Ford',
      metadata: { actId: 'act_216483139178346', currency: 'AUD' },
      windows: [{
        start: '2026-11-01',
        end: '2026-11-30',
        ids: ['111', '222'],
        storedSpend: 4718.33,
        storedMonthlySpend: 4718.33,
        storedImpressions: 528571,
        syncedAccount: {
          account_name: 'Courtney & Patterson Ford',
          account_currency: 'AUD',
          campaign_ids_key: '111,222',
          spend: 4718.33,
          impressions: 528571,
          reach: 146040,
          frequency: 3.619358,
          clicks: 8848,
          inline_link_clicks: 7986,
          landing_page_views: 5589,
          video_views: 41000,
          video_thruplay: 15164,
          actions: [
            { action_type: 'link_click', value: '7986' },
            { action_type: 'landing_page_view', value: '5589' },
            { action_type: 'video_view', value: '41000' },
            { action_type: 'lead', value: '45' },
            { action_type: 'onsite_conversion.lead_grouped', value: '44' },
            { action_type: 'offsite_conversion.fb_pixel_lead', value: '1' }
          ],
          video_thruplay_watched_actions: [{ action_type: 'video_view', value: '15164' }]
        }
      }]
    })])
    mocks.ofetch.mockResolvedValue({ data: [] })

    const res = await detail(makeEvent(novRange + '&detail=account')) as {
      columns: string[]
      rows: (string | number | null)[][]
      incomplete: boolean
      liveDetailUnavailable: boolean
      source: string
      currency: string | null
    }

    expect(res.incomplete).toBe(false)
    expect(res.liveDetailUnavailable).toBe(false)
    expect(res.source).toBe('synced_monthly_snapshot')
    expect(res.currency).toBe('AUD')
    expect(res.rows).toHaveLength(1)

    const byCol = Object.fromEntries(res.columns.map((c, i) => [c, res.rows[0]![i]]))
    expect(byCol['Account']).toBe('Courtney & Patterson Ford')
    expect(byCol['Spend']).toBe(4718.33)
    expect(byCol['Period reach']).toBe(146040)
    expect(byCol['Link clicks']).toBe(7986)
    expect(byCol['Landing page views']).toBe(5589)
    expect(byCol['ThruPlay']).toBe(15164)
    expect(byCol['Meta leads']).toBe(45)

    // CSV export succeeds once verified synced snapshot resolves.
    const csv = String(await detail(makeEvent(novRange + '&detail=account&format=csv')))
    expect(csv).toContain('Courtney & Patterson Ford,AUD,4718.33,528571,146040')
  })

  it('keeps multi-account period reach separate and never sums unique reach across accounts', async () => {
    mocks.queryRows.mockResolvedValue([
      activeScope({
        id: 'conn-peninsula',
        account_id: '640745089596557',
        account_name: 'GWS Peninsula Honda',
        metadata: { actId: 'act_640745089596557', currency: 'AUD' },
        windows: [{
          start: '2026-11-01',
          end: '2026-11-30',
          ids: ['120253155535130130'],
          storedSpend: 952.73,
          storedMonthlySpend: 952.73,
          storedImpressions: 95170,
          syncedAccount: {
            account_name: 'GWS Peninsula Honda',
            account_currency: 'AUD',
            campaign_ids_key: '120253155535130130',
            spend: 952.73,
            impressions: 95170,
            reach: 37859,
            frequency: 2.513801,
            clicks: 1880,
            inline_link_clicks: 1740,
            landing_page_views: 1497,
            actions: [
              { action_type: 'link_click', value: '1740' },
              { action_type: 'landing_page_view', value: '1497' }
            ]
          }
        }]
      }),
      activeScope({
        id: 'conn-gws-honda',
        account_id: '280692377820408',
        account_name: 'Garry and Warren Smith Honda',
        metadata: { actId: 'act_280692377820408', currency: 'AUD' },
        windows: [{
          start: '2026-11-01',
          end: '2026-11-30',
          ids: ['101', '102', '103'],
          storedSpend: 1293.60,
          storedMonthlySpend: 1293.60,
          storedImpressions: 142885,
          syncedAccount: {
            account_name: 'Garry and Warren Smith Honda',
            account_currency: 'AUD',
            campaign_ids_key: '101,102,103',
            spend: 1293.60,
            impressions: 142885,
            reach: 58859,
            frequency: 2.427581,
            clicks: 2883,
            inline_link_clicks: 2123,
            landing_page_views: 1771,
            actions: [
              { action_type: 'link_click', value: '2123' },
              { action_type: 'landing_page_view', value: '1771' }
            ]
          }
        }]
      })
    ])
    mocks.ofetch.mockResolvedValue({ data: [] })

    const res = await detail(makeEvent(novRange + '&detail=account')) as {
      columns: string[]
      rows: (string | number | null)[][]
      incomplete: boolean
      liveDetailUnavailable: boolean
      currency: string | null
      coverageNotes: string[]
    }

    expect(res.incomplete).toBe(false)
    expect(res.liveDetailUnavailable).toBe(false)
    expect(res.rows).toHaveLength(2)
    expect(res.coverageNotes.some(n => n.includes('cannot be summed across accounts'))).toBe(true)

    const reachCol = res.columns.indexOf('Period reach')
    const acctCol = res.columns.indexOf('Account')
    expect(res.rows.map(r => [r[acctCol], r[reachCol]])).toEqual([
      ['Garry and Warren Smith Honda', 58859],
      ['GWS Peninsula Honda', 37859]
    ])

    // Print engagement & audience pack must never sum unique reach across accounts,
    // while reconciling additive link clicks, landing-page views and cost per LPV.
    const engagement = buildMetaEngagement({ selectedAccount: res, previousAccount: null, selectedCampaign: null })
    expect(engagement?.selected?.reach).toBeNull()
    expect(engagement?.selected?.linkClicks).toBe(3863)
    expect(engagement?.selected?.landingPageViews).toBe(3268)
    expect(engagement?.selected?.costPerLandingPageView).toBeCloseTo(2246.33 / 3268, 5)

    const audienceLive = parseMetaAccountDetail(res)
    expect(audienceLive?.reach).toBeNull()
    expect(audienceLive?.linkClicks).toBe(3863)
    expect(audienceLive?.landingPageViews).toBe(3268)
  })

  it('omits account period reach when only synced campaign rows exist (never sums campaign reach)', async () => {
    mocks.queryRows.mockResolvedValue([activeScope({
      windows: [{
        start: '2026-11-01',
        end: '2026-11-30',
        ids: ['111', '222'],
        storedSpend: 300,
        storedMonthlySpend: 300,
        storedImpressions: 30000,
        syncedAccount: null,
        syncedCampaigns: [
          {
            campaign_id: '111',
            campaign_name: 'Camp A',
            account_currency: 'AUD',
            spend: 100,
            impressions: 10000,
            reach: 8000,
            clicks: 200,
            inline_link_clicks: 150,
            actions: [{ action_type: 'link_click', value: '150' }, { action_type: 'landing_page_view', value: '120' }]
          },
          {
            campaign_id: '222',
            campaign_name: 'Camp B',
            account_currency: 'AUD',
            spend: 200,
            impressions: 20000,
            reach: 15000,
            clicks: 400,
            inline_link_clicks: 300,
            actions: [{ action_type: 'link_click', value: '300' }, { action_type: 'landing_page_view', value: '240' }]
          }
        ]
      }]
    })])
    mocks.ofetch.mockResolvedValue({ data: [] })

    const res = await detail(makeEvent(novRange + '&detail=account')) as {
      columns: string[]
      rows: (string | number | null)[][]
      incomplete: boolean
      unavailableFields: Array<{ field: string, reason: string }>
    }

    expect(res.incomplete).toBe(false)
    const byCol = Object.fromEntries(res.columns.map((c, i) => [c, res.rows[0]![i]]))
    expect(byCol['Period reach']).toBeNull()
    expect(byCol['Frequency']).toBeNull()
    expect(byCol['Link clicks']).toBe(450)
    expect(byCol['Landing page views']).toBe(360)
    expect(res.unavailableFields.some(f => /reach/i.test(f.field))).toBe(true)
  })

  it('recovers campaign and actions detail from synced monthly snapshots and preserves overlap counting', async () => {
    const scopeWithCampaigns = activeScope({
      windows: [{
        start: '2026-11-01',
        end: '2026-11-30',
        ids: ['111'],
        storedSpend: 1892.92,
        storedMonthlySpend: 1892.92,
        storedImpressions: 274263,
        syncedCampaigns: [{
          campaign_id: '111',
          campaign_name: 'Knox Ford Offer',
          account_currency: 'AUD',
          spend: 1892.92,
          impressions: 274263,
          reach: 75880,
          frequency: 3.61,
          clicks: 19619,
          inline_link_clicks: 19523,
          landing_page_views: 16556,
          actions: [
            { 'action_type': 'link_click', 'value': '19523', '7d_click': '19500', '1d_view': '23' },
            { 'action_type': 'landing_page_view', 'value': '16556', '7d_click': '16550', '1d_view': '6' },
            { action_type: 'lead', value: '6' },
            { action_type: 'offsite_conversion.fb_pixel_lead', value: '6' },
            { action_type: 'offsite_content_view_add_20_s_calls', value: '595' },
            { action_type: 'offsite_lead_add_20_s_calls', value: '6' },
            { action_type: 'offsite_conversion.custom.click_to_call', value: '9' }
          ],
          action_values: [],
          video_thruplay_watched_actions: [{ action_type: 'video_view', value: '1200' }]
        }]
      }]
    })
    mocks.queryRows.mockResolvedValue([scopeWithCampaigns])
    mocks.ofetch.mockResolvedValue({ data: [] })

    const campRes = await detail(makeEvent(novRange + '&detail=campaign')) as {
      columns: string[]
      rows: (string | number | null)[][]
      incomplete: boolean
      liveDetailUnavailable: boolean
    }
    expect(campRes.incomplete).toBe(false)
    expect(campRes.liveDetailUnavailable).toBe(false)
    const campByCol = Object.fromEntries(campRes.columns.map((c, i) => [c, campRes.rows[0]![i]]))
    expect(campByCol['Campaign']).toBe('Knox Ford Offer')
    expect(campByCol['Period reach']).toBe(75880)
    expect(campByCol['Link clicks']).toBe(19523)
    expect(campByCol['Landing page views']).toBe(16556)
    expect(campByCol['Meta leads']).toBe(6)

    const actionsRes = await detail(makeEvent(novRange + '&detail=actions')) as {
      columns: string[]
      rows: (string | number | null)[][]
      incomplete: boolean
      liveDetailUnavailable: boolean
      leadSplit: { onsite: number, website: number } | null
      leadSplitSource: string | null
    }
    expect(actionsRes.incomplete).toBe(false)
    expect(actionsRes.liveDetailUnavailable).toBe(false)
    expect(actionsRes.leadSplit).toEqual({ onsite: 0, website: 6 })
    expect(actionsRes.leadSplitSource).toBe('synced_campaign_month')
    // Overlapping *_add_* call actions are excluded; only the real click_to_call counts.
    expect(sumPixelActions(actionsRes)).toEqual({ calls: 9, directions: 0, service: 0, sales: 0 })
  })

  it('fails closed on mismatched campaign ownership, spend mismatch, partial months, merged multi-months, and non-monthly detail levels', () => {
    expect(isFullCalendarMonth('2026-11-01', '2026-11-30')).toBe(true)
    expect(isFullCalendarMonth('2026-11-02', '2026-11-30')).toBe(false)
    expect(isFullCalendarMonth('2026-10-01', '2026-11-30')).toBe(false)

    // Mismatched campaign_ids_key (campaign reassigned after snapshot)
    expect(resolveSyncedMetaDetailFallback('account', {
      start: '2026-11-01',
      end: '2026-11-30',
      ids: ['111', '222'],
      storedSpend: 500,
      storedMonthlySpend: 500,
      syncedAccount: {
        campaign_ids_key: '111,999',
        spend: 500,
        impressions: 1000,
        clicks: 50,
        reach: 800
      }
    })).toBeNull()

    // Spend reconciliation mismatch
    expect(resolveSyncedMetaDetailFallback('account', {
      start: '2026-11-01',
      end: '2026-11-30',
      ids: ['111'],
      storedSpend: 500,
      storedMonthlySpend: 500,
      syncedAccount: {
        campaign_ids_key: '111',
        spend: 450,
        impressions: 1000,
        clicks: 50,
        reach: 800
      }
    })).toBeNull()

    // Partial month must never use a monthly snapshot
    expect(resolveSyncedMetaDetailFallback('account', {
      start: '2026-11-01',
      end: '2026-11-15',
      ids: ['111'],
      storedSpend: 500,
      storedMonthlySpend: 500,
      syncedAccount: {
        campaign_ids_key: '111',
        spend: 500,
        impressions: 1000,
        clicks: 50,
        reach: 800
      }
    })).toBeNull()

    // Non-monthly breakdown detail (placement/adset/ad) never uses monthly snapshot
    expect(resolveSyncedMetaDetailFallback('placement', {
      start: '2026-11-01',
      end: '2026-11-30',
      ids: ['111'],
      storedSpend: 500,
      storedMonthlySpend: 500,
      syncedCampaigns: [{ campaign_id: '111', spend: 500, impressions: 1000, clicks: 50 }]
    })).toBeNull()

    // mergeScopedWindows clears monthly snapshots when merging two months
    const { merged } = mergeScopedWindows([
      {
        start: '2026-10-01',
        end: '2026-10-31',
        ids: ['111'],
        storedSpend: 100,
        syncedAccount: { campaign_ids_key: '111', spend: 100, impressions: 1000, clicks: 10, reach: 500 }
      },
      {
        start: '2026-11-01',
        end: '2026-11-30',
        ids: ['111'],
        storedSpend: 120,
        syncedAccount: { campaign_ids_key: '111', spend: 120, impressions: 1200, clicks: 12, reach: 600 }
      }
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.syncedAccount).toBeUndefined()
    expect(merged[0]!.syncedCampaigns).toBeUndefined()
  })

  it('resolves 6-month trajectory landing-page views from verified synced snapshots when live egress returns empty', async () => {
    mocks.ofetch.mockResolvedValue({ data: [] })
    const resolved = await loadMonthlyLandingPageViews([{
      id: 'conn-1',
      account_id: '1228759157941600',
      metadata: { actId: 'act_1228759157941600', currency: 'AUD' },
      status: 'active',
      access_token: 'tok',
      token_expires_at: null,
      windows: [
        {
          start: '2026-10-01',
          end: '2026-10-31',
          ids: ['120253883320780264'],
          storedSpend: 1421.74,
          storedMonthlySpend: 1421.74,
          storedImpressions: 114827,
          syncedAccount: {
            campaign_ids_key: '120253883320780264',
            spend: 1421.74,
            landing_page_views: 1684
          }
        },
        {
          start: '2026-11-01',
          end: '2026-11-30',
          ids: ['120254361115860264'],
          storedSpend: 1892.92,
          storedMonthlySpend: 1892.92,
          storedImpressions: 274263,
          syncedAccount: {
            campaign_ids_key: '120254361115860264',
            spend: 1892.92,
            landing_page_views: 16556
          }
        }
      ]
    }])
    expect(resolved?.get('2026-10')).toBe(1684)
    expect(resolved?.get('2026-11')).toBe(16556)

    // Still returns null (fails closed) if a month with delivery has no verified synced snapshot.
    expect(resolveSyncedMetaLandingPageViews({
      start: '2026-11-01',
      end: '2026-11-30',
      ids: ['111'],
      storedSpend: 100,
      storedMonthlySpend: 100
    })).toBeNull()
  })
})
