import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import clientReportHandler from '~~/server/api/portal/analytics/client-report.get'
import {
  buildDatePreservingRoute,
  buildVerifiedWebsites,
  isLocalOrGoogleHostedAction,
  labelConversionCategory,
  labelExternalConversionSource
} from '~~/server/utils/portalClientReport'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  queryRows: vi.fn(),
  queryOne: vi.fn(),
  timezone: vi.fn(),
  googleQuery: vi.fn(),
  googleAuth: vi.fn(),
  googleConfig: vi.fn()
}))

vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: mocks.auth }))
vi.mock('~~/server/utils/db', () => ({
  queryRowsFresh: mocks.queryRows,
  queryOneFresh: (sql: string, params: unknown[]) =>
    sql.includes('FROM paid_campaign_report_grants g') ? Promise.resolve(null) : mocks.queryOne(sql, params),
  queryRows: mocks.queryRows,
  queryOne: mocks.queryOne
}))
vi.mock('~~/server/utils/tracking/analytics-window', () => ({ resolveClientTimezone: mocks.timezone }))
vi.mock('~~/server/utils/googleAds/query', () => ({ executeGoogleAdsQuery: mocks.googleQuery }))
vi.mock('~~/server/utils/googleAiMaxConnections', () => ({ resolveGoogleReportAccountAuth: mocks.googleAuth }))
vi.mock('~~/server/utils/spendSync', () => ({ resolveGoogleAdsRuntimeConfig: mocks.googleConfig }))

function makeEvent(params: string) {
  return createEvent(
    { url: '/?' + params, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1]
  )
}

const octRange = 'startDate=2026-10-01&endDate=2026-10-31'

function mockBaselineDb(opts: {
  identity?: Record<string, unknown>
  spendCoverage?: Array<Record<string, unknown>>
  ga4Coverage?: Record<string, unknown>
  leads?: number
  firstReceiptOn?: string | null
  leadReceiptAt?: string | null
  metaAccountVerified?: boolean
  serverRouting?: Array<Record<string, unknown>>
  googleScopes?: Array<Record<string, unknown>>
} = {}) {
  mocks.queryOne
    .mockResolvedValueOnce(opts.identity ?? {
      id: 'dealer-1',
      name: 'Knox GWM Haval',
      logo_url: null,
      industry: null,
      reporting_timezone: 'Australia/Melbourne',
      tracking_origins: ['https://knoxgwmhaval.com.au', 'https://www.knoxgwmhaval.com.au'],
      search_authority_hosts: ['www.knoxgwmhaval.com.au'],
      measurement_hosts: null,
      xero_websites: null
    })
    .mockResolvedValueOnce(opts.ga4Coverage ?? {
      mappedProperties: 0,
      propertyNames: null,
      observedDays: 0,
      paidSearchObservedDays: 0,
      latestSyncedAt: null,
      gbpActiveLocations: 0,
      gbpObservedDays: 0,
      gbpLatestSyncedAt: null
    })
    .mockResolvedValueOnce({ leads: opts.leads ?? 14, firstReceiptOn: opts.firstReceiptOn === undefined ? '2026-10-01' : opts.firstReceiptOn })
    .mockResolvedValueOnce({ last_receipt_at: opts.leadReceiptAt === undefined ? '2026-10-20T01:00:00Z' : opts.leadReceiptAt })
    .mockResolvedValueOnce({ verified: opts.metaAccountVerified !== false })

  mocks.queryRows
    .mockResolvedValueOnce(opts.spendCoverage ?? [
      { platform: 'google_ads', campaignType: 'PERFORMANCE_MAX', observedDays: 31, spend: 4200, currency: 'AUD', currencies: ['AUD'], hasUnknownCurrency: false, impressions: 95000, clicks: 1850, conversions: 42.5, latestSyncedAt: '2026-11-29T05:30:00Z' },
      { platform: 'google_ads', campaignType: 'SEARCH', observedDays: 31, spend: 2800, currency: 'AUD', currencies: ['AUD'], hasUnknownCurrency: false, impressions: 18000, clicks: 1200, conversions: 28, latestSyncedAt: '2026-11-29T05:30:00Z' },
      { platform: 'meta', campaignType: null, observedDays: 31, spend: 3100, currency: 'AUD', currencies: ['AUD'], hasUnknownCurrency: false, impressions: 120000, clicks: 2400, conversions: 19, latestSyncedAt: '2026-11-29T05:30:00Z' }
    ])
    .mockResolvedValueOnce(opts.serverRouting ?? [])
    .mockResolvedValueOnce(opts.googleScopes ?? [])
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({
    clientId: 'dealer-1',
    clientName: 'Knox GWM Haval',
    clientLogo: null,
    permissions: { canViewAnalytics: true }
  })
  mocks.timezone.mockResolvedValue('Australia/Melbourne')
  mocks.googleAuth.mockResolvedValue({ accessToken: 'g-tok' })
  mocks.googleConfig.mockReturnValue({ googleDeveloperToken: 'dev-tok' })
})

describe('portalClientReport pure helpers', () => {
  it('deduplicates verified dealer websites by canonical host with provenance and never invents URLs', () => {
    expect(buildVerifiedWebsites({
      trackingOrigins: ['https://knoxgwmhaval.com.au', 'https://www.knoxgwmhaval.com.au'],
      searchAuthorityHosts: ['www.knoxgwmhaval.com.au'],
      measurementHosts: ['track.knoxgwmhaval.com.au'],
      xeroWebsites: ['not a url!!!']
    })).toEqual([
      { url: 'https://knoxgwmhaval.com.au', source: 'tracking_site', sourceLabel: 'Active first-party tracking site' },
      { url: 'https://track.knoxgwmhaval.com.au', source: 'measurement_profile', sourceLabel: 'Measurement profile hostname' }
    ])
    expect(buildVerifiedWebsites({})).toEqual([])
  })

  it('builds date-preserving channel links and labels Google local conversion actions', () => {
    expect(buildDatePreservingRoute('/portal/analytics/website', '2026-10-01', '2026-10-31', { scope: 'paid_search' }))
      .toBe('/portal/analytics/website?startDate=2026-10-01&endDate=2026-10-31&scope=paid_search')
    expect(isLocalOrGoogleHostedAction('GET_DIRECTIONS', 'GOOGLE_HOSTED')).toBe(true)
    expect(isLocalOrGoogleHostedAction('SUBMIT_LEAD_FORM', 'WEBPAGE')).toBe(false)
    expect(labelConversionCategory('GET_DIRECTIONS')).toBe('Get directions (local)')
    expect(labelExternalConversionSource('GOOGLE_HOSTED')).toBe('Google hosted / Local actions')
  })
})

describe('GET /api/portal/analytics/client-report', () => {
  it('requires CRM access and pins weekly evidence to the authenticated dealer', async () => {
    const query = `${octRange}&section=weeklyQualifiedEnquiries&clientId=other-dealer`
    await expect(clientReportHandler(makeEvent(query))).resolves.toMatchObject({
      clientId: 'dealer-1', current: { crm: { status: 'inaccessible' }, googleAds: null },
      previous: { attribution: { status: 'inaccessible' } }
    })
    expect(mocks.queryRows).not.toHaveBeenCalled()

    mocks.auth.mockResolvedValue({
      clientId: 'dealer-1', leadCaptureMode: 'full_crm', permissions: { canViewAnalytics: true, canViewCrm: true }
    })
    mocks.queryRows.mockResolvedValue([])
    await expect(clientReportHandler(makeEvent(query))).resolves.toBeNull()
    expect(mocks.queryRows).toHaveBeenCalledWith(expect.stringContaining('lead_status_events'),
      ['dealer-1', '2026-10-19', 'Australia/Melbourne'])
  })

  it('rejects portal users without analytics permission before any DB or Google Ads lookup', async () => {
    mocks.auth.mockResolvedValue({ clientId: 'dealer-1', permissions: { canViewAnalytics: false } })
    await expect(clientReportHandler(makeEvent(octRange))).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.queryOne).not.toHaveBeenCalled()
    expect(mocks.queryRows).not.toHaveBeenCalled()
    expect(mocks.googleQuery).not.toHaveBeenCalled()
  })

  it('rejects invalid dates and ranges over one year', async () => {
    for (const q of [
      'startDate=2026-02-30&endDate=2026-03-02',
      'startDate=2026-10-31&endDate=2026-10-01',
      'startDate=2025-01-01&endDate=2026-06-01',
      `${octRange}&section=unknown`
    ]) {
      await expect(clientReportHandler(makeEvent(q))).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(mocks.queryOne).not.toHaveBeenCalled()
  })

  it('reports CRM enquiries as unavailable (null), not zero, when no lead source has ever delivered', async () => {
    mockBaselineDb({ leads: 0, leadReceiptAt: null })
    const res = await clientReportHandler(makeEvent('startDate=2026-10-01&endDate=2026-10-31')) as {
      cover: { crmLeadsSelected: number | null, crmLeadSource: { connected: boolean, reason: string | null } }
    }
    expect(res.cover.crmLeadsSelected).toBeNull()
    expect(res.cover.crmLeadSource.connected).toBe(false)
    expect(res.cover.crmLeadSource.reason).toMatch(/unavailable rather than zero/)
  })

  it('marks Meta unverified when the dealer has no verified Meta account', async () => {
    mockBaselineDb({ metaAccountVerified: false, spendCoverage: [
      { platform: 'google_ads', campaignType: 'PERFORMANCE_MAX', observedDays: 11, spend: 1984.90, currency: 'AUD', currencies: ['AUD'], hasUnknownCurrency: false, impressions: 49131, clicks: 1459, conversions: 8, latestSyncedAt: '2026-11-29T05:30:00Z' }
    ] })
    const res = await clientReportHandler(makeEvent('startDate=2026-11-01&endDate=2026-11-30')) as {
      cover: { metaAccountUnverified?: boolean }
      channelSummaries: Array<{ key: string, statusNote?: string }>
    }
    expect(res.cover.metaAccountUnverified).toBe(true)
    expect(res.channelSummaries.find(ch => ch.key === 'meta')?.statusNote).toBe('Meta unavailable (account unverified)')
  })

  it.each(['2026-11-01', null])('withholds pre-intake or unknown period counts despite a later receipt', async (firstReceiptOn) => {
    mockBaselineDb({ leads: 0, firstReceiptOn, leadReceiptAt: '2026-11-03T12:00:00Z' })
    expect(await clientReportHandler(makeEvent(octRange))).toMatchObject({
      cover: { crmLeadsSelected: null, crmLeadSource: { connected: true, firstReceiptOn } }
    })
  })

  it('keeps a genuine zero once a lead source has delivered', async () => {
    mockBaselineDb({ leads: 0 })
    const res = await clientReportHandler(makeEvent('startDate=2026-10-01&endDate=2026-10-31')) as {
      cover: { crmLeadsSelected: number | null, crmLeadSource: { connected: boolean } }
    }
    expect(res.cover.crmLeadsSelected).toBe(0)
    expect(res.cover.crmLeadSource.connected).toBe(true)
  })

  it('ignores spoofed clientId, preserves inclusive dates on all dedicated routes, and never fabricates benchmarks or competitor auction shares', async () => {
    mockBaselineDb()
    const res = await clientReportHandler(makeEvent(`${octRange}&clientId=other-dealer`)) as {
      cover: Record<string, unknown>
      links: Record<string, string>
      benchmarks: Record<string, unknown>
      auctionInsights: Record<string, unknown>
      templatePages: Array<Record<string, unknown>>
      glossary: Array<Record<string, unknown>>
    }

    // Verify all DB queries used the authenticated dealer ID, never the spoofed query param
    expect(mocks.queryOne.mock.calls[0]?.[1]).toEqual(['dealer-1'])
    expect(mocks.queryRows.mock.calls[0]?.[1]).toEqual(['2026-10-01', '2026-10-31', 'dealer-1'])

    expect(res.cover).toMatchObject({
      clientId: 'dealer-1',
      clientName: 'Knox GWM Haval',
      reportingTimezone: 'Australia/Melbourne',
      crmLeadsSelected: 14,
      expectedDays: 31,
      period: {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        prevStart: '2026-09-01',
        prevEnd: '2026-09-30',
        isFullCalendarMonth: true
      }
    })

    // Exact coordinator-confirmed routes with inclusive startDate & endDate
    expect(res.links).toMatchObject({
      report: '/portal/analytics/report?startDate=2026-10-01&endDate=2026-10-31',
      googleAds: '/portal/analytics/google?startDate=2026-10-01&endDate=2026-10-31',
      metaAds: '/portal/analytics/meta?startDate=2026-10-01&endDate=2026-10-31',
      ga4: '/portal/analytics/website?startDate=2026-10-01&endDate=2026-10-31',
      paidSearchGa4: '/portal/analytics/website?startDate=2026-10-01&endDate=2026-10-31&scope=paid_search',
      googleBusinessProfile: '/portal/analytics/google-business-profile?startDate=2026-10-01&endDate=2026-10-31',
      tiktok: '/portal/analytics/tiktok?startDate=2026-10-01&endDate=2026-10-31'
    })

    // Benchmarks & Auction Insights stay truthful (no fabricated shares or unverified benchmarks)
    expect(res.benchmarks).toMatchObject({
      published: false,
      vintage: null,
      owner: null,
      sourceCitation: null
    })
    expect(res.auctionInsights).toMatchObject({
      competitorMetricsAvailable: false
    })
    expect(res.templatePages).toHaveLength(9)
    expect(res.glossary.length).toBeGreaterThanOrEqual(10)
  })

  it.each(['USD', null])('scopes live Google Ads actions and impression shares with account currency %s', async (currency) => {
    mockBaselineDb({
      googleScopes: [{
        id: 'conn-1',
        account_id: '1234567890',
        metadata: { currencyCode: currency },
        status: 'active',
        windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['101', '202'] }]
      }]
    })

    mocks.googleQuery
      .mockResolvedValueOnce({
        more: 0,
        rows: [
          {
            campaign: { id: '101', name: 'PMax', advertisingChannelType: 'PERFORMANCE_MAX' },
            segments: { conversionActionName: 'Local actions - Directions', conversionActionCategory: 'GET_DIRECTIONS', externalConversionSource: 'GOOGLE_HOSTED' },
            metrics: { conversions: 0, allConversions: 18.5 }
          },
          {
            campaign: { id: '202', name: 'Search Brand', advertisingChannelType: 'SEARCH' },
            segments: { conversionActionName: 'Enquiry Form', conversionActionCategory: 'SUBMIT_LEAD_FORM', externalConversionSource: 'WEBPAGE' },
            metrics: { conversions: 12.25, allConversions: 12.25 }
          }
        ]
      })
      .mockResolvedValueOnce({
        more: 0,
        rows: [
          {
            campaign: { id: '202', name: 'Search Brand', advertisingChannelType: 'SEARCH' },
            metrics: {
              impressions: 5000,
              clicks: 420,
              costMicros: 950_000_000,
              searchImpressionShare: 0.642,
              searchBudgetLostImpressionShare: 0.08,
              searchRankLostImpressionShare: 0.278
            }
          }
        ]
      })

    const res = await clientReportHandler(makeEvent(octRange)) as {
      conversionDefinitions: {
        liveStatus: string
        actions: Array<Record<string, unknown>>
      }
      auctionInsights: {
        ownImpressionShareStatus: string
        ownImpressionShare: Array<Record<string, unknown>>
      }
    }

    // Verify GAQL queries explicitly constrained to dealer's mapped campaign IDs
    expect(mocks.googleQuery.mock.calls[0]?.[0]?.query).toContain('campaign.id IN (101,202)')
    expect(mocks.googleQuery.mock.calls[1]?.[0]?.query).toContain('campaign.id IN (101,202)')

    expect(res.conversionDefinitions.liveStatus).toBe('live')
    expect(res.conversionDefinitions.actions).toEqual([
      expect.objectContaining({
        actionName: 'Local actions - Directions',
        isLocalOrGoogleHosted: true,
        conversions: 0,
        allConversions: 18.5,
        nonPrimaryDelta: 18.5
      }),
      expect.objectContaining({
        actionName: 'Enquiry Form',
        isLocalOrGoogleHosted: false,
        conversions: 12.25,
        allConversions: 12.25,
        nonPrimaryDelta: 0
      })
    ])

    expect(res.auctionInsights.ownImpressionShareStatus).toBe('live')
    expect(res.auctionInsights.ownImpressionShare[0]).toMatchObject({
      campaignId: '202',
      currency, spend: currency ? 950 : null,
      searchImpressionShare: 64.2,
      searchBudgetLostImpressionShare: 8,
      searchRankLostImpressionShare: 27.8
    })
  })

  it('enriches conversion actions with configured primary_for_goal role and labels UNKNOWN GA4 imports cleanly', async () => {
    mockBaselineDb({
      googleScopes: [{
        id: 'conn-1',
        account_id: '8978410270',
        metadata: { currencyCode: 'AUD' },
        status: 'active',
        windows: [{ start: '2026-12-01', end: '2026-12-06', ids: ['23363941649'] }]
      }]
    })

    mocks.googleQuery
      .mockResolvedValueOnce({
        more: 0,
        rows: [
          {
            campaign: { id: '23363941649', name: 'PMax Inventory', advertisingChannelType: 'PERFORMANCE_MAX' },
            segments: {
              conversionAction: 'customers/8978410270/conversionActions/7471518931',
              conversionActionName: 'Contact Us Form Submit',
              conversionActionCategory: 'SUBMIT_LEAD_FORM',
              externalConversionSource: 'WEBPAGE'
            },
            metrics: { conversions: 0, allConversions: 1 }
          },
          {
            campaign: { id: '23363941649', name: 'PMax Inventory', advertisingChannelType: 'PERFORMANCE_MAX' },
            segments: {
              conversionAction: 'customers/8978410270/conversionActions/7924840499',
              conversionActionName: 'Northern KIA - GA4 (web) generate_lead',
              conversionActionCategory: 'SUBMIT_LEAD_FORM',
              externalConversionSource: 'UNKNOWN'
            },
            metrics: { conversions: 0, allConversions: 1 }
          }
        ]
      })
      .mockResolvedValueOnce({ more: 0, rows: [] })
      .mockResolvedValueOnce({
        more: 0,
        rows: [
          {
            conversionAction: {
              resourceName: 'customers/8978410270/conversionActions/7471518931',
              name: 'Contact Us Form Submit',
              type: 'WEBPAGE',
              origin: 'WEBSITE',
              primaryForGoal: true,
              includeInConversionsMetric: true
            }
          },
          {
            conversionAction: {
              resourceName: 'customers/8978410270/conversionActions/7924840499',
              name: 'Northern KIA - GA4 (web) generate_lead',
              type: 'GOOGLE_ANALYTICS_4_CUSTOM',
              origin: 'GOOGLE_ANALYTICS',
              primaryForGoal: false,
              includeInConversionsMetric: false
            }
          }
        ]
      })

    const res = await clientReportHandler(makeEvent('startDate=2026-12-01&endDate=2026-12-06')) as {
      conversionDefinitions: {
        liveStatus: string
        actions: Array<Record<string, unknown>>
      }
    }

    expect(res.conversionDefinitions.liveStatus).toBe('live')
    expect(res.conversionDefinitions.actions).toEqual([
      expect.objectContaining({
        actionName: 'Contact Us Form Submit',
        externalSourceLabel: 'Website tag',
        primaryForGoal: true,
        includeInConversionsMetric: true,
        configuredRoleLabel: 'Primary (All conv. only)',
        conversions: 0,
        allConversions: 1,
        nonPrimaryDelta: 1
      }),
      expect.objectContaining({
        actionName: 'Northern KIA - GA4 (web) generate_lead',
        externalSource: 'UNKNOWN',
        externalSourceLabel: 'Google Analytics (GA4)',
        primaryForGoal: false,
        includeInConversionsMetric: false,
        configuredRoleLabel: 'Secondary',
        conversions: 0,
        allConversions: 1,
        nonPrimaryDelta: 1
      })
    ])
  })

  it('rejects out-of-scope Google Ads campaigns and refuses incomplete conversion-actions CSV with 409', async () => {
    mockBaselineDb({
      googleScopes: [{
        id: 'conn-1',
        account_id: '1234567890',
        status: 'active',
        windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['101'] }]
      }]
    })
    mocks.googleQuery
      .mockResolvedValueOnce({
        more: 0,
        rows: [{ campaign: { id: '999', name: 'Other Dealer Campaign' }, segments: {}, metrics: {} }]
      })
      .mockResolvedValueOnce({ more: 0, rows: [] })

    const degraded = await clientReportHandler(makeEvent(octRange)) as {
      conversionDefinitions: { liveStatus: string, incomplete: boolean, actions: unknown[] }
    }
    expect(degraded.conversionDefinitions).toMatchObject({
      liveStatus: 'unavailable',
      incomplete: true,
      actions: []
    })

    // Disconnected Google account must refuse conversionActions CSV with 409
    mockBaselineDb({
      googleScopes: [{
        id: 'conn-1',
        account_id: '1234567890',
        status: 'inactive',
        windows: [{ start: '2026-10-01', end: '2026-10-31', ids: ['101'] }]
      }]
    })
    await expect(clientReportHandler(makeEvent(`${octRange}&section=conversionActions&format=csv`)))
      .rejects.toMatchObject({ statusCode: 409 })
  })

  it('exports formula-safe Summary and Glossary CSVs', async () => {
    mockBaselineDb({
      identity: {
        id: 'dealer-1',
        name: '=CMD() Dealer',
        logo_url: null,
        industry: null,
        reporting_timezone: 'Australia/Melbourne',
        tracking_origins: null,
        search_authority_hosts: null,
        measurement_hosts: null,
        xero_websites: null
      }
    })
    const summaryCsv = String(await clientReportHandler(makeEvent(`${octRange}&section=summary&format=csv`)))
    expect(summaryCsv).toContain('\'=CMD() Dealer')
    expect(summaryCsv).not.toContain('Spend (AUD)')
    expect(summaryCsv).toContain(',Currency,Spend,')
    expect(summaryCsv).toContain('Google Ads — Performance Max,31,31,AUD,4200,')
    expect(summaryCsv).toContain('Google Business Profile')

    mockBaselineDb()
    const glossaryCsv = String(await clientReportHandler(makeEvent(`${octRange}&section=glossary&format=csv`)))
    expect(glossaryCsv).toContain('All Conversions (incl. Local Conversions)')
    expect(glossaryCsv).toContain('Period-Unique Users (GA4)')
  })

  it('handles normal AUD, single USD, unknown+AUD withholding, multi-currency AUD+USD withholding, and verified GBP coverage', async () => {
    // 1. Normal AUD path (Knox GWM Haval) + SQL currency withholding invariant
    mockBaselineDb()
    const audRes = await clientReportHandler(makeEvent(octRange)) as {
      cover: Record<string, unknown>
      channelSummaries: Array<Record<string, unknown>>
    }
    const spendSql = String(mocks.queryRows.mock.calls[0]?.[0] ?? '')
    expect(spendSql).toContain('LEFT JOIN social_connections sc ON sc.id = ms.connection_id')
    expect(spendSql).toContain('COUNT(*) FILTER (WHERE account_currency IS NULL) = 0')
    expect(spendSql).toContain('COUNT(DISTINCT account_currency) = 1')
    expect(audRes.cover).toMatchObject({
      currency: 'AUD',
      currencies: ['AUD'],
      currencyStatus: 'single',
      currencyNote: null
    })
    expect(audRes.channelSummaries.find(c => c.key === 'google_pmax')).toMatchObject({
      spend: 4200,
      currency: 'AUD',
      currencies: ['AUD'],
      spendWithheldReason: null
    })

    // 2. Single non-AUD currency (USD) — never labelled AUD in JSON or CSV
    const usdRows = [
      { platform: 'google_ads', campaignType: 'PERFORMANCE_MAX', observedDays: 31, spend: 4200, currency: 'USD', currencies: ['USD'], hasUnknownCurrency: false, impressions: 95000, clicks: 1850, conversions: 42.5, latestSyncedAt: '2026-11-29T05:30:00Z' },
      { platform: 'meta', campaignType: null, observedDays: 31, spend: 1950, currency: 'USD', currencies: ['USD'], hasUnknownCurrency: false, impressions: 60000, clicks: 900, conversions: 12, latestSyncedAt: '2026-11-29T05:30:00Z' }
    ]
    mockBaselineDb({ spendCoverage: usdRows })
    const usdRes = await clientReportHandler(makeEvent(octRange)) as {
      cover: Record<string, unknown>
      channelSummaries: Array<Record<string, unknown>>
    }
    expect(usdRes.cover).toMatchObject({
      currency: 'USD',
      currencies: ['USD'],
      currencyStatus: 'single',
      currencyNote: null
    })
    expect(usdRes.channelSummaries.find(c => c.key === 'google_pmax')).toMatchObject({
      spend: 4200,
      currency: 'USD',
      spendWithheldReason: null
    })
    mockBaselineDb({ spendCoverage: usdRows })
    const usdCsv = String(await clientReportHandler(makeEvent(`${octRange}&section=summary&format=csv`)))
    expect(usdCsv).not.toContain('AUD')
    expect(usdCsv).toContain('Google Ads — Performance Max,31,31,USD,4200,')
    expect(usdCsv).toContain('Meta Ads,31,31,USD,1950,')

    // 3. Unknown (NULL) + AUD mixed in a channel — withholds spend and currency in JSON and CSV
    const unknownPlusAudRows = [
      { platform: 'google_ads', campaignType: 'PERFORMANCE_MAX', observedDays: 31, spend: 4200, currency: null, currencies: ['AUD'], hasUnknownCurrency: true, impressions: 95000, clicks: 1850, conversions: 42.5, latestSyncedAt: '2026-11-29T05:30:00Z' }
    ]
    mockBaselineDb({ spendCoverage: unknownPlusAudRows })
    const unknownRes = await clientReportHandler(makeEvent(octRange)) as {
      cover: Record<string, unknown>
      channelSummaries: Array<Record<string, unknown>>
    }
    expect(unknownRes.cover).toMatchObject({
      currency: null,
      currencies: ['AUD'],
      currencyStatus: 'unknown'
    })
    expect(String(unknownRes.cover.currencyNote)).toContain('AUD')
    expect(unknownRes.channelSummaries.find(c => c.key === 'google_pmax')).toMatchObject({
      spend: null,
      currency: null,
      currencies: ['AUD'],
      impressions: 95000,
      clicks: 1850
    })
    expect(String(unknownRes.channelSummaries.find(c => c.key === 'google_pmax')?.spendWithheldReason)).toContain('AUD')

    mockBaselineDb({ spendCoverage: unknownPlusAudRows })
    const unknownCsv = String(await clientReportHandler(makeEvent(`${octRange}&section=summary&format=csv`)))
    expect(unknownCsv).toContain('Google Ads — Performance Max,31,31,,,95000,1850,42.5,')
    expect(unknownCsv).toContain('Spend withheld')

    // 4. Multiple currencies (AUD + USD) — withholds mixed channel spend & clears cover currency
    const mixedRows = [
      { platform: 'google_ads', campaignType: 'PERFORMANCE_MAX', observedDays: 31, spend: 4200, currency: 'AUD', currencies: ['AUD'], hasUnknownCurrency: false, impressions: 95000, clicks: 1850, conversions: 42.5, latestSyncedAt: '2026-11-29T05:30:00Z' },
      { platform: 'meta', campaignType: null, observedDays: 31, spend: 3100, currency: null, currencies: ['AUD', 'USD'], hasUnknownCurrency: false, impressions: 120000, clicks: 2400, conversions: 19, latestSyncedAt: '2026-11-29T05:30:00Z' }
    ]
    mockBaselineDb({ spendCoverage: mixedRows })
    const mixedRes = await clientReportHandler(makeEvent(octRange)) as {
      cover: Record<string, unknown>
      channelSummaries: Array<Record<string, unknown>>
    }
    expect(mixedRes.cover).toMatchObject({
      currency: null,
      currencies: ['AUD', 'USD'],
      currencyStatus: 'mixed'
    })
    expect(String(mixedRes.cover.currencyNote)).toContain('AUD, USD')
    expect(mixedRes.channelSummaries.find(c => c.key === 'google_pmax')).toMatchObject({
      spend: 4200,
      currency: 'AUD',
      spendWithheldReason: null
    })
    expect(mixedRes.channelSummaries.find(c => c.key === 'meta')).toMatchObject({
      spend: null,
      currency: null,
      currencies: ['AUD', 'USD'],
      impressions: 120000
    })
    expect(String(mixedRes.channelSummaries.find(c => c.key === 'meta')?.spendWithheldReason)).toContain('AUD, USD')

    // 5. Verified GBP metric rows flip GBP available to true with truthful coverage
    mockBaselineDb({
      ga4Coverage: {
        mappedProperties: 1,
        propertyNames: ['Knox GWM Haval GA4'],
        observedDays: 31,
        paidSearchObservedDays: 31,
        latestSyncedAt: '2026-11-29T05:30:00Z',
        gbpActiveLocations: 2,
        gbpObservedDays: 29,
        gbpLatestSyncedAt: '2026-11-29T04:00:00Z'
      }
    })
    const gbpRes = await clientReportHandler(makeEvent(octRange)) as {
      channelSummaries: Array<Record<string, unknown>>
    }
    expect(gbpRes.channelSummaries.find(c => c.key === 'gbp')).toMatchObject({
      available: true,
      observedDays: 29,
      latestSyncedAt: '2026-11-29T04:00:00Z',
      statusNote: '2 active locations · 29/31 stored days'
    })

    // 6. TikTok channel summary distinguishes unconnected dealers from connected accounts with 0 stored rows
    expect(gbpRes.channelSummaries.find(c => c.key === 'tiktok')).toMatchObject({
      available: false,
      observedDays: 0,
      statusNote: 'No TikTok Ads account connected for this dealer'
    })

    mockBaselineDb({
      ga4Coverage: {
        mappedProperties: 0,
        propertyNames: null,
        observedDays: 0,
        paidSearchObservedDays: 0,
        latestSyncedAt: null,
        gbpActiveLocations: 0,
        gbpObservedDays: 0,
        gbpLatestSyncedAt: null,
        tiktokConnectedAccounts: 1
      }
    })
    const tiktokConnectedRes = await clientReportHandler(makeEvent(octRange)) as {
      channelSummaries: Array<Record<string, unknown>>
    }
    expect(tiktokConnectedRes.channelSummaries.find(c => c.key === 'tiktok')).toMatchObject({
      available: false,
      observedDays: 0,
      statusNote: 'No stored TikTok rows in period — open TikTok report to verify coverage'
    })
  })
})

describe('first figures from stored daily delivery', () => {
  const url = octRange + '&section=firstFigures&clientId=ignored'
  const row = { platform: 'google_ads', campaignType: 'PERFORMANCE_MAX', observedDays: 11,
    spend: 1984.9, currency: 'AUD', currencies: ['AUD'], oldestSyncedAt: '2026-12-03T04:00:00Z',
    latestSyncedAt: '2026-12-03T04:00:00Z', lastMonthOldestSync: '2026-12-03T04:00:00Z', allMonthsClosed: true, observedMonths: 1 }
  it('uses current portal scope, original source time, partial days and ownership on each read', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-05T03:00:00Z'))
    try {
      mocks.queryRows.mockResolvedValue([row, { ...row, platform: 'meta', campaignType: null, spend: 22 }])
      mocks.queryOne.mockResolvedValueOnce({ verified: true }).mockResolvedValueOnce({ verified: false })
      const hit = await clientReportHandler(makeEvent(url))
      expect(hit).toMatchObject({ state: 'hit', clientId: 'dealer-1', asOf: '2026-12-03T04:00:00.000Z',
        channelSummaries: expect.arrayContaining([expect.objectContaining({ key: 'google_pmax', spend: 1984.9, observedDays: 11, expectedDays: 31 }), expect.objectContaining({ key: 'meta', spend: 22 })]) })
      expect(await clientReportHandler(makeEvent(url))).toMatchObject({ channelSummaries: expect.arrayContaining([
        expect.objectContaining({ key: 'meta', available: false, spend: null, observedDays: null })]) })
      expect(mocks.queryRows).toHaveBeenCalledWith(expect.stringContaining('attribution_hold'), ['2026-10-01', '2026-10-31', 'dealer-1'])
      mocks.auth.mockResolvedValue({ clientId: 'dealer-1', permissions: { canViewAnalytics: false } })
      await expect(clientReportHandler(makeEvent(url))).rejects.toMatchObject({ statusCode: 403 })
      expect(mocks.queryRows).toHaveBeenCalledTimes(2)
    } finally { vi.restoreAllMocks() }
  })
  it('withholds disputed Knox Meta rows even when a connection is marked verified', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-05T03:00:00Z'))
    try {
      mocks.auth.mockResolvedValue({ clientId: '4ec4a3ba-c670-4e84-8ff5-7afa8415874d', permissions: { canViewAnalytics: true } })
      mocks.queryOne.mockResolvedValue({ verified: true })
      mocks.queryRows.mockResolvedValue([row, { ...row, platform: 'meta', campaignType: null, spend: 999, oldestSyncedAt: '2026-12-02T03:00:00Z' }])
      const hit = await clientReportHandler(makeEvent(url))
      expect(hit).toMatchObject({ state: 'hit', asOf: row.oldestSyncedAt.replace('Z', '.000Z'),
        channelSummaries: expect.arrayContaining([expect.objectContaining({ key: 'meta', available: false, spend: null, oldestSyncedAt: null })]) })
      expect(JSON.stringify(hit)).not.toContain('999')
    } finally { vi.restoreAllMocks() }
  })
  it('accepts separately verified closed months and preserves the oldest contributing source time', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-05T03:00:00Z'))
    const historical = { ...row, observedMonths: 6, oldestSyncedAt: '2026-07-02T00:00:00Z' }
    const range = 'startDate=2026-06-01&endDate=2026-11-30&section=firstFigures'
    try {
      mocks.queryOne.mockResolvedValue({ verified: true })
      mocks.queryRows.mockResolvedValueOnce([historical])
      expect(await clientReportHandler(makeEvent(range))).toMatchObject({ state: 'hit', asOf: '2026-07-02T00:00:00.000Z',
        freshnessAsOf: '2026-12-03T04:00:00.000Z', channelSummaries: expect.arrayContaining([expect.objectContaining({
          key: 'google_pmax', freshnessAsOf: '2026-12-03T04:00:00.000Z', finalMonthOldestSyncedAt: '2026-12-03T04:00:00.000Z' })]) })
      for (const override of [{ observedMonths: 5 }, { allMonthsClosed: false }, { lastMonthOldestSync: null },
        { latestSyncedAt: '2026-12-12T00:00:00Z' }]) {
        mocks.queryRows.mockResolvedValueOnce([{ ...historical, ...override }])
        expect(await clientReportHandler(makeEvent(range))).toEqual({ state: 'miss' })
      }
    } finally { vi.restoreAllMocks() }
  })
  it('preserves globally refreshed sparse coverage but misses when a contributor is stale', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-05T03:00:00Z'))
    const range = 'startDate=2026-06-01&endDate=2026-11-30&section=firstFigures'
    try {
      mocks.queryOne.mockResolvedValue({ verified: false })
      mocks.queryRows.mockResolvedValueOnce([row])
      expect(await clientReportHandler(makeEvent(range))).toMatchObject({ state: 'hit', asOf: '2026-12-03T04:00:00.000Z',
        channelSummaries: expect.arrayContaining([expect.objectContaining({ observedDays: 11, expectedDays: 183 })]) })
      mocks.queryRows.mockResolvedValueOnce([{ ...row, oldestSyncedAt: '2026-11-28T00:00:00Z' }])
      expect(await clientReportHandler(makeEvent(range))).toEqual({ state: 'miss' })
    } finally { vi.restoreAllMocks() }
  })
  it('misses for absent, expired or unknown source time and propagates a failed query', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-05T03:00:00Z'))
    try {
      mocks.queryOne.mockResolvedValue({ verified: true })
      for (const rows of [[], [{ ...row, oldestSyncedAt: null }], [{ ...row, oldestSyncedAt: '2026-11-09T03:00:00Z', lastMonthOldestSync: '2026-11-09T03:00:00Z' }]]) {
        mocks.queryRows.mockResolvedValueOnce(rows)
        expect(await clientReportHandler(makeEvent(url))).toEqual({ state: 'miss' })
      }
      mocks.queryRows.mockRejectedValueOnce(new Error('timeout'))
      await expect(clientReportHandler(makeEvent(url))).rejects.toThrow('timeout')
    } finally { vi.restoreAllMocks() }
  })
})

it.each([
  ['dealer-1', true, 'eligible'],
  ['dealer-1', false, 'withheld'],
  ['4ec4a3ba-c670-4e84-8ff5-7afa8415874d', true, 'withheld']
])('limits six-month SEO eligibility to a verified scoped dealer', async (clientId, verified, eligibility) => {
  mocks.auth.mockResolvedValue({ clientId, permissions: { canViewAnalytics: true } })
  mocks.queryOne.mockResolvedValueOnce({ verified })
  expect(await clientReportHandler(makeEvent(octRange + '&section=seoEditionEligibility'))).toMatchObject({
    clientId, startDate: '2026-10-01', endDate: '2026-10-31', template: 'six-month-seo', eligibility
  })
  expect(mocks.queryRows).not.toHaveBeenCalled()
  expect(mocks.googleQuery).not.toHaveBeenCalled()
})
