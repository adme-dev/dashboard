import { readFileSync } from 'node:fs'
import { computed, createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import ClientReportPrintPack, { type ClientReportPrintPackData } from '~~/app/components/portal/ClientReportPrintPack.vue'
import {
  CLIENT_REPORT_PRINT_LIMITS,
  boundPrintRows,
  buildClientReportBackUrl,
  buildClientReportPrintUrl,
  buildCompleteCsvLinks,
  isClientReportVisualView,
  clipReceiptRanges,
  computeGoogleDayCoverage,
  computeMissingDateRanges,
  formatRelativeChange,
  normalizeClientReportPrintQuery
} from '~~/app/utils/clientReportPrint'

Object.assign(globalThis, { computed })

async function renderPackHtml(pack: ClientReportPrintPackData, visual = false): Promise<string> {
  const app = createSSRApp({
    render: () => h(ClientReportPrintPack, { pack, visual })
  })
  return renderToString(app)
}

const reportPage = readFileSync('app/pages/portal/analytics/report.vue', 'utf8')
const reportPrintPage = readFileSync('app/pages/portal/analytics/report-print.vue', 'utf8')
const reportPrintLoader = readFileSync('app/utils/clientReportPrintLoader.ts', 'utf8')

function buildSamplePack(overrides: Partial<ClientReportPrintPackData> = {}): ClientReportPrintPackData {
  const startDate = '2026-02-01'
  const endDate = '2026-02-28'
  const pmaxCampaigns = Array.from({ length: 18 }, (_, i) => ({
    period: 'Selected',
    start: startDate,
    end: endDate,
    level: 'Campaign',
    campaign: `PMax Campaign ${i + 1}`,
    day: null,
    syncedAt: '2026-11-29T05:30:00Z',
    observedDays: 11,
    spend: 500 - i * 10,
    clicks: 200 - i * 5,
    impressions: 10000 - i * 200,
    cpc: 2.5,
    ctr: 2.0,
    conversions: 5,
    cpa: 100
  }))

  return {
    generatedAt: '2026-11-29T07:50:00Z',
    startDate,
    endDate,
    csvLinks: buildCompleteCsvLinks(startDate, endDate),
    core: {
      cover: {
        clientId: 'dealer-knox',
        clientName: 'Knox GWM Haval',
        clientLogo: null,
        reportingTimezone: 'Australia/Melbourne',
        today: '2026-11-29',
        provisional: false,
        currency: 'AUD',
        currencies: ['AUD'],
        currencyStatus: 'single',
        currencyNote: null,
        websites: [{ url: 'https://knoxgwmhaval.com.au', sourceLabel: 'Active first-party tracking site' }],
        period: {
          startDate,
          endDate,
          prevStart: '2026-01-01',
          prevEnd: '2026-01-31',
          isFullCalendarMonth: true
        },
        expectedDays: 28,
        crmLeadsSelected: 48,
        ga4MappedProperties: 0,
        ga4PropertyNames: []
      },
      auctionInsights: {
        competitorMetricsAvailable: false,
        apiLimitation: 'Google Ads API does not expose competitor Auction Insights metrics.',
        currentImportStatus: 'Competitor shares are omitted.',
        ownImpressionShareStatus: 'live',
        ownImpressionShareNotice: null,
        ownImpressionShare: [
          {
            campaignId: '201',
            campaignName: 'Brand Search',
            channel: 'Search',
            impressions: 5400,
            clicks: 780,
            spend: 1200,
            currency: 'AUD',
            searchImpressionShare: 74.5,
            searchBudgetLostImpressionShare: 4.2,
            searchRankLostImpressionShare: 21.3
          }
        ]
      },
      benchmarks: {
        published: false,
        statusMessage: 'Industry benchmarks are not published for this reporting period.'
      },
      glossary: [
        {
          term: 'All Conversions (incl. Local Conversions)',
          category: 'Google Ads',
          definition: 'Primary plus Secondary and Google-hosted Local Actions.',
          formulaOrSource: 'Google Ads metrics.all_conversions',
          notes: 'Higher than primary Conversions.'
        }
      ],
      conversionDefinitions: {
        liveStatus: 'live',
        incomplete: false,
        notice: null,
        actions: [
          {
            actionName: 'Local actions - Directions',
            categoryLabel: 'Get directions (local)',
            externalSourceLabel: 'Google hosted / Local actions',
            channels: ['Performance Max'],
            campaignCount: 2,
            conversions: 0,
            allConversions: 19.5,
            nonPrimaryDelta: 19.5,
            isLocalOrGoogleHosted: true
          }
        ],
        serverRouting: []
      }
    },
    dealerContext: {
      leads: 48,
      calls: 22,
      journeys: 15,
      today: '2026-11-29',
      timezone: 'Australia/Melbourne',
      receipts: []
    },
    googlePmax: {
      currency: 'AUD',
      rows: [
        {
          period: 'Selected', start: startDate, end: endDate, level: 'Total',
          campaign: null, day: null, syncedAt: '2026-11-29T05:30:00Z', observedDays: 11,
          spend: 6400, clicks: 2800, impressions: 145000, cpc: 2.29, ctr: 1.93, conversions: 64.5, cpa: 99.22
        },
        {
          period: 'Previous period', start: '2026-01-01', end: '2026-01-31', level: 'Total',
          campaign: null, day: null, syncedAt: '2026-11-29T05:30:00Z', observedDays: 31,
          spend: 5900, clicks: 2500, impressions: 130000, cpc: 2.36, ctr: 1.92, conversions: 58, cpa: 101.72
        },
        ...pmaxCampaigns
      ]
    },
    googleSearch: {
      currency: 'AUD',
      rows: [
        {
          period: 'Selected', start: startDate, end: endDate, level: 'Total',
          campaign: null, day: null, syncedAt: '2026-11-29T05:30:00Z', observedDays: 23,
          spend: 3200, clicks: 1450, impressions: 24000, cpc: 2.21, ctr: 6.04, conversions: 41, cpa: 78.05
        },
        {
          period: 'Selected', start: startDate, end: endDate, level: 'Campaign',
          campaign: 'Brand Search', day: null, syncedAt: '2026-11-29T05:30:00Z', observedDays: 23,
          spend: 1200, clicks: 780, impressions: 5400, cpc: 1.54, ctr: 14.44, conversions: 24, cpa: 50
        }
      ]
    },
    googleSearchAdGroups: {
      currency: 'AUD',
      columns: ['Start date', 'End date', 'Campaign', 'Ad group', 'Spend', 'Clicks', 'Phone calls'],
      rows: [['2026-02-01', '2026-02-28', 'Brand Search', 'Knox GWM Brand', 1200, 780, 14]]
    },
    googleSearchKeywords: {
      currency: 'AUD',
      columns: ['Start date', 'End date', 'Campaign', 'Ad group', 'Keyword', 'Clicks'],
      rows: [['2026-02-01', '2026-02-28', 'Brand Search', 'Knox GWM Brand', 'knox gwm', 310]]
    },
    meta: {
      rows: [
        {
          period: 'Selected', start: startDate, end: endDate, level: 'Total',
          accountId: null, accountName: null, campaign: null, day: null, syncedAt: '2026-11-29T05:30:00Z',
          observedDays: 26, spend: 4100, impressions: 195000, allClicks: 4200,
          metaConversions: 32, allCpc: 0.98, allCtr: 2.15, cpm: 21.03, costPerMetaConversion: 128.13
        },
        {
          period: 'Selected', start: startDate, end: endDate, level: 'Campaign',
          accountId: 'act_1', accountName: 'Knox GWM', accountCurrency: 'AUD', campaign: 'GWM Tank 300 Lead Gen', day: null,
          syncedAt: '2026-11-29T05:30:00Z', observedDays: 26, spend: 4100, impressions: 195000,
          allClicks: 4200, metaConversions: 32, allCpc: 0.98, allCtr: 2.15, cpm: 21.03, costPerMetaConversion: 128.13
        }
      ],
      context: {
        metaCrmLeadsSelected: 26,
        metaCrmLeadsPrevious: 20,
        allCrmLeadsSelected: 48,
        today: '2026-11-29',
        timezone: 'Australia/Melbourne',
        earliestMetaConversionDate: '2026-08-01',
        activeMetaAccounts: 1,
        inactiveMetaAccounts: 0,
        receipts: []
      },
      currency: 'AUD'
    },
    ga4All: {
      mapped: false,
      scope: 'all',
      selectedPropertyId: null,
      isMultiPropertyRollup: false,
      properties: [],
      liveMetricsStatus: 'unmapped',
      liveMetricsNotice: 'No GA4 property linked.',
      prerequisites: [],
      historyBounds: { minDate: null, maxDate: null, latestSyncedAt: null },
      totals: [],
      channels: []
    },
    ga4PaidSearch: null,
    ga4PaidSearchPages: null,
    ga4Events: null,
    gbp: null,
    tiktok: null,
    sectionErrors: {},
    ...overrides
  }
}

describe('clientReportPrint pure utilities', () => {
  it('normalizes inclusive dates, clamps inverted ranges, and preserves valid ga4PropertyId', () => {
    expect(normalizeClientReportPrintQuery({
      startDate: '2026-02-28',
      endDate: '2026-02-01',
      ga4PropertyId: '307946695'
    })).toEqual({
      startDate: '2026-02-01',
      endDate: '2026-02-28',
      ga4PropertyId: '307946695'
    })
    expect(normalizeClientReportPrintQuery({
      startDate: '2026-02-01',
      endDate: '2026-02-28',
      ga4PropertyId: 'not-numeric'
    }).ga4PropertyId).toBeUndefined()
  })

  it('bounds print tables deterministically with explicit omission caption and supports totalOverride', () => {
    const items = Array.from({ length: 20 }, (_, i) => i + 1)
    const exact = boundPrintRows(items.slice(0, 5), 15, 'campaigns', 'Campaign CSV')
    expect(exact).toMatchObject({ shownCount: 5, totalCount: 5, truncated: false, caption: null })

    const bounded = boundPrintRows(items, 15, 'campaigns', 'Campaign CSV')
    expect(bounded).toMatchObject({ shownCount: 15, totalCount: 20, truncated: true, omittedCount: 5 })
    expect(bounded.caption).toContain('Showing top 15 of 20 campaigns in print')
    expect(bounded.caption).toContain('Campaign CSV')

    const ga4Bounded = boundPrintRows(items, 20, 'Paid Search page paths', 'Paid Search Page Paths CSV', 227)
    expect(ga4Bounded).toMatchObject({ shownCount: 20, totalCount: 227, truncated: true, omittedCount: 207 })
    expect(ga4Bounded.caption).toContain('Showing top 20 of 227 Paid Search page paths')
  })

  it('builds complete date-preserving CSV URLs including Search Terms CSV and print navigation URLs', () => {
    expect(buildClientReportPrintUrl({ startDate: '2026-02-01', endDate: '2026-02-28', ga4PropertyId: '307946695' }))
      .toBe('/portal/analytics/report-print?startDate=2026-02-01&endDate=2026-02-28&ga4PropertyId=307946695')
    expect(buildClientReportPrintUrl({ startDate: '2026-02-01', endDate: '2026-02-28', view: 'visual' }))
      .toBe('/portal/analytics/report-print?startDate=2026-02-01&endDate=2026-02-28&view=visual')
    expect(isClientReportVisualView({ view: 'visual' })).toBe(true)
    expect(isClientReportVisualView({ view: 'standard' })).toBe(false)
    expect(normalizeClientReportPrintQuery({
      startDate: '2026-02-01',
      endDate: '2026-02-28',
      view: 'visual'
    }).view).toBe('visual')
    expect(buildClientReportBackUrl({ startDate: '2026-02-01', endDate: '2026-02-28' }))
      .toBe('/portal/analytics/report?startDate=2026-02-01&endDate=2026-02-28')

    const csv = buildCompleteCsvLinks('2026-02-01', '2026-02-28', '307946695')
    expect(csv.googleSearchTerms).toBe('/api/portal/analytics/google-campaign-detail?startDate=2026-02-01&endDate=2026-02-28&channel=SEARCH&detail=searchTerms&format=csv')
    expect(csv.paidSearchPages).toContain('propertyId=307946695')
    expect(csv.gbpLocations).toContain('/api/portal/analytics/gbp-report?')
    expect(csv.tiktokCampaigns).toContain('/api/portal/analytics/tiktok-campaign-report?')
  })

  it('computes missing date ranges and relative changes accurately', () => {
    expect(computeMissingDateRanges('2026-02-01', '2026-02-05', ['2026-02-01', '2026-02-04']))
      .toEqual(['2026-02-02 – 2026-02-03', '2026-02-05'])
    expect(formatRelativeChange(110, 100)).toBe('+10.0%')
    expect(formatRelativeChange(90, 100)).toBe('-10.0%')
    expect(formatRelativeChange(10, 0)).toBe('—')
  })

  it('clips receipts strictly to the selected period and distinguishes confirmed zero days from unexplained missing days', () => {
    // Previous-period receipt (Jan) must be excluded; cross-month receipt must be clipped to Feb 1..5.
    const clipped = clipReceiptRanges('2026-02-01', '2026-02-28', [
      { start: '2026-01-10', end: '2026-01-14' },
      { start: '2026-01-29', end: '2026-02-05' }
    ])
    expect(clipped).toEqual([{ start: '2026-02-01', end: '2026-02-05' }])

    // Feb Search case: 23 stored delivery days (Feb 6..28) + 5 receipted zero days (Feb 1..5) = 28/28 accounted, 0 unexplained.
    const febSearchDays = Array.from({ length: 23 }, (_, i) => `2026-02-${String(i + 6).padStart(2, '0')}`)
    const searchCov = computeGoogleDayCoverage('2026-02-01', '2026-02-28', febSearchDays, 23, [
      { start: '2026-01-10', end: '2026-01-14' },
      { start: '2026-02-01', end: '2026-02-05' }
    ])
    expect(searchCov).toMatchObject({
      expectedDays: 28,
      observedDaysCount: 23,
      receiptedZeroDaysCount: 5,
      unexplainedMissingDaysCount: 0,
      accountedDaysCount: 28,
      hasDailyBreakdown: true,
      clippedReceiptLabels: ['2026-02-01 – 2026-02-05'],
      receiptedZeroRanges: ['2026-02-01 – 2026-02-05'],
      unexplainedMissingRanges: []
    })

    // Mixed case with BOTH an unobserved receipted day (Feb 2) AND an unexplained missing day (Feb 4).
    const mixedCov = computeGoogleDayCoverage('2026-02-01', '2026-02-05', ['2026-02-01', '2026-02-03', '2026-02-05'], 3, [
      { start: '2026-02-02', end: '2026-02-02' }
    ])
    expect(mixedCov).toMatchObject({
      expectedDays: 5,
      observedDaysCount: 3,
      receiptedZeroDaysCount: 1,
      unexplainedMissingDaysCount: 1,
      accountedDaysCount: 4,
      receiptedZeroRanges: ['2026-02-02'],
      unexplainedMissingRanges: ['2026-02-04']
    })
  })
})

describe('ClientReportPrintPack rendering, dealer copy hygiene, currency safety and print CSS contracts', () => {
  it('captions a repeated Search campaign while preserving campaign identity in mixed keyword tables', async () => {
    const pack = buildSamplePack()
    const keywords = pack.googleSearchKeywords!
    const single = await renderPackHtml(pack)
    expect(single).toContain('Campaign: Brand Search')
    keywords.rows.push(['2026-02-01', '2026-02-28', 'Regional Search', 'Models', 'hybrid suv', 27])
    const mixed = (await renderPackHtml(pack)).split('Top Search keywords')[1]!.split('</table>')[0]!
    expect(mixed).toContain('Regional Search')
    expect(mixed).toContain('Brand Search')
    expect(mixed).toContain('hybrid suv')
    expect(mixed).not.toContain('Campaign: Brand Search')
  })

  it('renders dealer-facing monthly report with detailed channels, bounded tables, no internal names/Looker jargon, and clean excluded sections', async () => {
    const html = await renderPackHtml(buildSamplePack())
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')

    // The standard pack is the report as printed today. Charts stay on the visual view.
    expect(text).not.toContain('Paid investment mix')
    const visualText = (await renderPackHtml(buildSamplePack(), true)).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
    expect(visualText).toContain('Knox GWM Haval')
    expect(visualText).toContain('Paid investment mix')

    // Cover & outcomes
    expect(text).toContain('Knox GWM Haval')
    expect(text).toContain('https://knoxgwmhaval.com.au')
    expect(text).toContain('2026-02-01 – 2026-02-28')
    expect(text).toContain('48')
    expect(text).toContain('22')

    // Detailed channel results included
    expect(text).toContain('Google Ads — Performance Max')
    expect(text).toContain('PMax Campaign 1')
    expect(text).toContain(`Showing top ${CLIENT_REPORT_PRINT_LIMITS.campaigns} of 18 Performance Max campaigns in print`)
    expect(text).toContain('Google Ads — Search, Ad Groups & Keywords')
    expect(text).toContain('Knox GWM Brand')
    expect(text).toContain('knox gwm')
    expect(text).toContain('Search terms omitted from PDF print')
    expect(text).toContain('Meta Ads')
    expect(text).toContain('GWM Tank 300 Lead Gen')

    // Unmapped sources excluded cleanly with dealer-friendly reasons
    expect(text).not.toContain('Sections without data in this period')
    expect(text).not.toContain('No Google Analytics 4 property is linked for this dealership.')

    // Truthful material uncertainty with zero internal/staff rollout jargon
    expect(text).toContain('Competitor Auction Insights not available via API')
    expect(text).toContain('Local actions - Directions')
    expect(text).toContain('Dated Australian automotive benchmark comparisons are not published for this reporting period')

    for (const forbidden of [
      'Garrix',
      'Looker',
      'legacy seed',
      'internal migration',
      'sign-off',
      'template inventory',
      'daily_spend',
      'google_ads_calls',
      'tracking_events',
      'metrics.all_conversions'
    ]) {
      expect(text).not.toContain(forbidden)
    }
  })

  it('keeps internal diagnostics out of the client report: no coverage register, no journeys card, no empty call card', async () => {
    const base = buildSamplePack()
    const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')

    const withCalls = strip(await renderPackHtml(base))
    expect(withCalls).toContain('Dealership outcomes')
    expect(withCalls).toContain('Recorded phone calls (Google Ads) 22')
    expect(withCalls).not.toContain('Report contents & data coverage')
    expect(withCalls).not.toContain('Vehicle view followed by form submit')
    expect(withCalls).not.toContain('should not be added together into a single deduplicated count')

    for (const calls of [null, 0]) {
      const text = strip(await renderPackHtml(buildSamplePack({ dealerContext: { ...base.dealerContext!, calls } })))
      expect(text).not.toContain('Dealership outcomes')
      expect(text).not.toContain('Recorded phone calls')
      expect(text).not.toContain('Report contents & data coverage')
      expect(text).toContain('Executive summary')
    }

    const noContext = strip(await renderPackHtml(buildSamplePack({ dealerContext: null })))
    expect(noContext).not.toContain('Dealership outcomes')
    expect(noContext).not.toContain('Not available Google Ads call reporting')
  })

  it('prints Meta reach, link clicks, landing-page views and cost per LPV only when Meta reported them', async () => {
    const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
    const base = buildSamplePack()
    const withPrevious = buildSamplePack({
      meta: { ...base.meta!, rows: [...base.meta!.rows, { ...base.meta!.rows[0]!, period: 'Previous period', start: '2026-01-01', end: '2026-01-31' }] },
      metaEngagement: {
        selected: { reach: 52000, linkClicks: 1800, landingPageViews: 1000, costPerLandingPageView: 4.1, currency: 'AUD' },
        previous: { reach: 40000, linkClicks: 1500, landingPageViews: 800, costPerLandingPageView: 5, currency: 'AUD' },
        campaigns: { 'GWM Tank 300 Lead Gen': { reach: 52000, linkClicks: 1800, landingPageViews: 1000, costPerLandingPageView: 4.1, currency: 'AUD' } }
      }
    })
    const text = strip(await renderPackHtml(withPrevious))
    expect(text).toContain('Reach & landing-page views Reporting period Reach Link clicks Landing-page views Cost / landing-page view')
    expect(text).toContain('52,000 1,800 1,000 $4.10')
    expect(text).toContain('40,000 1,500 800 $5.00')
    expect(text).toContain('Meta campaign reach & landing-page views')
    expect(text).toContain('GWM Tank 300 Lead Gen 52,000 1,800 1,000 $4.10')
    expect(text).not.toContain('Not available')
    expect(text).not.toContain('Period-unique reach, frequency, link clicks, landing-page views')

    // Reach missing (multi-account) → column omitted, others kept; no engagement → original note, no section.
    const noReach = strip(await renderPackHtml(buildSamplePack({
      metaEngagement: { selected: { reach: null, linkClicks: 10, landingPageViews: 5, costPerLandingPageView: 2, currency: 'AUD' }, previous: null, campaigns: {} }
    })))
    expect(noReach).toContain('Reporting period Link clicks Landing-page views Cost / landing-page view')
    expect(noReach).not.toContain('Meta campaign reach & landing-page views')
    const none = strip(await renderPackHtml(base))
    expect(none).not.toContain('Reach & landing-page views')
    expect(none).toContain('Period-unique reach, frequency, link clicks, landing-page views')
  })

  it('shows the call card from live Google Ads phone calls only when every mapped account was read', async () => {
    const base = buildSamplePack({ dealerContext: { ...buildSamplePack().dealerContext!, calls: null } })
    const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')

    const live = strip(await renderPackHtml({ ...base, googleCalls: { calls: 77, campaigns: 1, complete: true } }))
    expect(live).toContain('Recorded phone calls (Google Ads) 77')

    const partial = strip(await renderPackHtml({ ...base, googleCalls: { calls: 40, campaigns: 1, complete: false } }))
    expect(partial).not.toContain('Recorded phone calls')

    const zero = strip(await renderPackHtml({ ...base, googleCalls: { calls: 0, campaigns: 0, complete: true } }))
    expect(zero).not.toContain('Recorded phone calls')

    // Stored call_view records still count when the live read is unavailable.
    const stored = strip(await renderPackHtml({ ...base, dealerContext: { ...base.dealerContext!, calls: 9 }, googleCalls: null }))
    expect(stored).toContain('Recorded phone calls (Google Ads) 9')
  })

  it('omits unresolved values: no website or currency placeholders, blank GA4 columns, empty conversion or website sections', async () => {
    const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
    const base = buildSamplePack()
    const multiProperty = {
      ...base.ga4All!,
      mapped: true,
      isMultiPropertyRollup: true,
      properties: [{ propertyId: '1', displayName: 'Site A' }, { propertyId: '2', displayName: 'Site B' }],
      liveMetricsStatus: 'multi_property',
      liveMetricsNotice: 'This dealer has 2 mapped GA4 properties. Period-unique users and page views cannot be deduplicated across separate properties — select a single GA4 property for period-unique users and Paid Search page paths.',
      totals: [{
        period: 'Selected', start: '2026-02-01', end: '2026-02-28', observedDays: 28, expectedDays: 28, missingDateRanges: [],
        periodUniqueUsers: null, newUsers: 2308, sessions: 3358, engagedSessions: 1613,
        engagementRate: 48, avgSessionDuration: 151, screenPageViews: null, keyEvents: 0
      }],
      channels: [{ channel: 'Direct', periodUniqueUsers: null, newUsers: 900, sessions: 1612, engagedSessions: 547, engagementRate: 33.9, screenPageViews: null, keyEvents: 0 }]
    }
    const pack = buildSamplePack({
      core: {
        ...base.core,
        cover: { ...base.core.cover, websites: [], currency: null, currencies: [], currencyStatus: 'unverified' },
        conversionDefinitions: { ...base.core.conversionDefinitions, actions: [] }
      },
      ga4All: multiProperty as typeof base.ga4All,
      ga4PaidSearch: {
        ...multiProperty,
        scope: 'paid_search',
        totals: [{ ...multiProperty.totals[0]!, periodUniqueUsers: null, newUsers: null, sessions: null, engagedSessions: null, engagementRate: null, avgSessionDuration: null, screenPageViews: null, keyEvents: null }],
        channels: []
      } as typeof base.ga4PaidSearch,
      firstPartyActivity: JSON.parse(readFileSync('test/fixtures/first-party-activity/knox-2026-02.json', 'utf8'))
    })
    const text = strip(await renderPackHtml(pack))
    expect(text).not.toContain('Website: Not recorded')
    expect(text).not.toContain('Currency unverified')
    expect(text).not.toContain('select a single GA4 property')
    expect(text).not.toContain('Period-unique users')
    expect(text).toContain('Website traffic summary (all channels)')
    expect(text).not.toContain('Paid Search Google Analytics 4')
    expect(text).not.toContain('Google Ads Conversions & Local Actions')
    expect(text).not.toContain('No individual Google Ads conversion actions')
    expect(text).not.toContain('Website shoppers & campaign attribution')
    expect(text).not.toContain('Not available')
  })

  it('returns the unavailable glyph for unknown/mixed money without hiding impressions/clicks, uses per-row Google/Meta/IS currencies without cover fallback, and omits cross-currency monetary change', async () => {
    const base = buildSamplePack()
    const currencyPack = buildSamplePack({
      core: {
        ...base.core,
        cover: {
          ...base.core.cover,
          currency: 'AUD',
          currencies: ['AUD'],
          currencyStatus: 'single',
          currencyNote: null
        },
        channelSummaries: [
          {
            key: 'google_pmax',
            currency: null,
            currencies: ['AUD', 'USD'],
            spendWithheldReason: 'Spend withheld: mixed account currencies (AUD, USD) cannot be combined.'
          },
          {
            key: 'google_search',
            currency: 'AUD',
            currencies: ['AUD'],
            spendWithheldReason: null
          },
          {
            key: 'meta',
            currency: 'AUD',
            currencies: ['AUD'],
            spendWithheldReason: null
          }
        ],
        auctionInsights: {
          ...base.core.auctionInsights,
          ownImpressionShare: [
            {
              campaignId: '201',
              campaignName: 'Brand Search USD',
              channel: 'Search',
              impressions: 5400,
              clicks: 780,
              spend: 1200,
              currency: 'USD',
              searchImpressionShare: 74.5,
              searchBudgetLostImpressionShare: 4.2,
              searchRankLostImpressionShare: 21.3
            },
            {
              campaignId: '202',
              campaignName: 'Unverified Currency Campaign',
              channel: 'Search',
              impressions: 900,
              clicks: 110,
              spend: 456.78,
              currency: null,
              searchImpressionShare: 41.0,
              searchBudgetLostImpressionShare: 10.0,
              searchRankLostImpressionShare: 49.0
            }
          ]
        }
      },
      googlePmax: {
        rows: [
          {
            period: 'Selected', start: '2026-02-01', end: '2026-02-28', level: 'Total',
            campaign: null, day: null, currency: null, syncedAt: '2026-11-29T05:30:00Z', observedDays: 11,
            spend: 380.84, clicks: 225, impressions: 4929, cpc: 1.69, ctr: 4.56, conversions: 12, cpa: 31.74
          },
          {
            // Previous row lacks verified currency -> must NOT infer cover.currency ('AUD')!
            period: 'Previous period', start: '2026-01-01', end: '2026-01-31', level: 'Total',
            campaign: null, day: null, currency: null, syncedAt: '2026-11-29T05:30:00Z', observedDays: 10,
            spend: 299.11, clicks: 200, impressions: 4000, cpc: 1.5, ctr: 5.0, conversions: 10, cpa: 29.91
          }
        ]
      },
      googleSearch: {
        rows: [
          {
            period: 'Selected', start: '2026-02-01', end: '2026-02-28', level: 'Total',
            campaign: null, day: null, currency: 'AUD', syncedAt: '2026-11-29T05:30:00Z', observedDays: 23,
            spend: 2537.35, clicks: 631, impressions: 4592, cpc: 4.02, ctr: 13.74, conversions: 33, cpa: 76.89
          },
          {
            // Previous period has a DIFFERENT verified currency (USD) -> formats as USD, omits relative monetary change!
            period: 'Previous period', start: '2026-01-01', end: '2026-01-31', level: 'Total',
            campaign: null, day: null, currency: 'USD', syncedAt: '2026-11-29T05:30:00Z', observedDays: 31,
            spend: 1268.68, clicks: 500, impressions: 4000, cpc: 2.54, ctr: 12.5, conversions: 20, cpa: 63.43
          },
          {
            period: 'Selected', start: '2026-02-01', end: '2026-02-28', level: 'Campaign',
            campaign: 'Brand Search AUD', day: null, currency: 'AUD', syncedAt: '2026-11-29T05:30:00Z', observedDays: 23,
            spend: 2537.35, clicks: 631, impressions: 4592, cpc: 4.02, ctr: 13.74, conversions: 33, cpa: 76.89
          }
        ]
      },
      googleSearchAdGroups: null,
      googleSearchKeywords: null,
      meta: {
        ...base.meta!,
        currency: 'AUD',
        rows: [
          {
            period: 'Selected', start: '2026-02-01', end: '2026-02-28', level: 'Total',
            accountId: null, accountName: null, accountCurrency: 'AUD', campaign: null, day: null, syncedAt: '2026-11-29T05:30:00Z',
            observedDays: 26, spend: 3951.6, impressions: 98481, allClicks: 2694,
            metaConversions: 18, allCpc: 1.47, allCtr: 2.74, cpm: 40.13, costPerMetaConversion: 219.53
          },
          {
            // Meta previous row in NZD -> uses row.accountCurrency, omits relative monetary change across AUD vs NZD
            period: 'Previous period', start: '2026-01-01', end: '2026-01-31', level: 'Total',
            accountId: null, accountName: null, accountCurrency: 'NZD', campaign: null, day: null, syncedAt: '2026-11-29T05:30:00Z',
            observedDays: 20, spend: 1975.8, impressions: 50000, allClicks: 1347,
            metaConversions: 9, allCpc: 1.47, allCtr: 2.69, cpm: 39.52, costPerMetaConversion: 219.53
          }
        ]
      }
    })

    const html = await renderPackHtml(currencyPack, true)
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')

    // PMax has withheld/null currency -> money returns '—' (NEVER 380.84, $380.84, 299.11, or $299.11),
    // WITHOUT hiding impressions (4,929) or clicks (225).
    expect(text).toContain('Spend withheld: mixed account currencies (AUD, USD) cannot be combined.')
    expect(text).not.toContain('380.84')
    expect(text).not.toContain('$380.84')
    expect(text).not.toContain('299.11')
    expect(text).toContain('4,929')
    expect(text).toContain('225')

    // Search Selected uses row.currency ('AUD'), Previous uses row.currency ('USD'),
    // and cross-currency monetary changes (Spend, Avg. CPC, Cost/conv) are omitted ('—') while non-monetary changes remain!
    expect(text).toContain('$2,537.35')
    expect(text).toContain('USD')
    expect(text).toContain('1,268.68')
    expect(text).toContain('Relative change — +14.8% +26.2% — +9.9% +65.0% —')
    expect(text).not.toContain('Unavailable')

    // Meta uses row.accountCurrency: Selected AUD ($3,951.60), Previous NZD (1,975.80),
    // and cross-currency monetary changes (Spend, Avg. CPC, CPM) are omitted ('—') while impressions/clicks/conv remain!
    expect(text).toContain('$3,951.60')
    expect(text).toContain('NZD')
    expect(text).toContain('1,975.80')
    expect(text).toContain('Relative change — +97.0% +100.0% — +1.9% — +100.0% +30.0%')

    // ownImpressionShare consumes per-row currency: row 1 USD formatted, row 2 currency:null -> '—' (not 456.78), keeping impressions (900)
    expect(text).toContain('Brand Search USD')
    expect(text).toContain('1,200.00')
    expect(text).toContain('Unverified Currency Campaign')
    expect(text).not.toContain('456.78')
    expect(text).toContain('900')
    // A withheld Google channel blocks the combined paid-spend tile. Search and Meta keep their own chapters.
    expect(text).not.toContain('Paid investment mix')
    expect(text).not.toContain('6,488.95')
    expect(text).toContain('Spend is withheld (“—”) for campaigns whose linked Google Ads account currency metadata is missing or unverified.')
  })

  it('prints Google source receipt ranges, distinguishes confirmed zero days from unexplained missing days, keeps linked-account/selected-period scope explicit, and labels daily-sum spend rounding', async () => {
    const base = buildSamplePack()
    const febSearchDays = Array.from({ length: 23 }, (_, i) => ({
      period: 'Selected',
      start: '2026-02-01',
      end: '2026-02-28',
      level: 'Day',
      campaign: null,
      day: `2026-02-${String(i + 6).padStart(2, '0')}`,
      syncedAt: '2026-11-29T05:30:00Z',
      observedDays: 1,
      spend: 110.32,
      clicks: 27,
      impressions: 200,
      cpc: 4.09,
      ctr: 13.5,
      conversions: 1,
      cpa: 110.32
    }))
    // PMax has 11 observed days (Feb 18..28), 5 receipted zero days (Feb 1..5), and 12 unexplained missing days (Feb 6..17).
    const febPmaxDays = Array.from({ length: 11 }, (_, i) => ({
      period: 'Selected',
      start: '2026-02-01',
      end: '2026-02-28',
      level: 'Day',
      campaign: null,
      day: `2026-02-${String(i + 18).padStart(2, '0')}`,
      syncedAt: '2026-11-29T05:30:00Z',
      observedDays: 1,
      spend: 34.62,
      clicks: 20,
      impressions: 448,
      cpc: 1.73,
      ctr: 4.46,
      conversions: 1,
      cpa: 34.62
    }))

    const receiptPack = buildSamplePack({
      dealerContext: {
        ...base.dealerContext!,
        receipts: [
          { start: '2026-01-10', end: '2026-01-12' }, // Previous-period receipt: MUST NOT leak into Feb coverage
          { start: '2026-02-01', end: '2026-02-05' } // Selected-period receipt
        ]
      },
      googlePmax: {
        ...base.googlePmax!,
        rows: [...base.googlePmax!.rows, ...febPmaxDays]
      },
      googleSearch: {
        ...base.googleSearch!,
        rows: [...base.googleSearch!.rows, ...febSearchDays]
      }
    })

    const html = await renderPackHtml(receiptPack)
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')

    // Selected-period source receipt range printed; previous-period Jan receipt NOT applied to Feb
    expect(text).toContain('Source zero-delivery receipt ranges (linked Google Ads account, selected period 2026-02-01 – 2026-02-28 only): 2026-02-01 – 2026-02-05')
    expect(text).not.toContain('2026-01-10')
    expect(text).not.toContain('2026-01-12')

    // Explicit linked-account / multi-account / previous-period scope disclosure
    expect(text).toContain('does not prove zero across every account for a multi-account dealer, and does not apply to the previous period')

    // Feb Search: 23 stored delivery + 5 linked-account confirmed zero = 28/28 accounted, 0 unexplained missing
    expect(text).toContain('23 stored delivery + 5 linked-account confirmed zero = 28/28 accounted (0 without report coverage)')
    expect(text).toContain('Days without report coverage: 0')

    // Feb PMax: 11 stored delivery + 5 linked-account confirmed zero = 16/28 accounted, 12 unexplained missing (Feb 6..17)
    expect(text).toContain('11 stored delivery + 5 linked-account confirmed zero = 16/28 accounted (12 without report coverage)')
    expect(text).toContain('Linked-account confirmed zero-delivery days (no stored Performance Max rows; covered by a linked Google Ads account receipt): 5 day(s) (2026-02-01 – 2026-02-05)')
    expect(text).toContain('Days without report coverage (no stored Performance Max rows and no linked-account zero-delivery receipt): 12 day(s) (2026-02-06 – 2026-02-17)')

    // Spend rounding disclosure
    expect(text).toContain('Spend (daily sum)')
    expect(text).toContain('Spend is calculated as the sum of rounded daily rows and may differ from the provider monthly aggregate by cents.')
  })

  it('renders mapped GA4 period-unique users and bounded Paid Search page paths & views', async () => {
    const pack = buildSamplePack({
      ga4All: {
        mapped: true,
        scope: 'all',
        selectedPropertyId: '307946695',
        isMultiPropertyRollup: false,
        properties: [{ propertyId: '307946695', displayName: 'Kevin Dennis Volkswagen - GA4' }],
        liveMetricsStatus: 'live',
        liveMetricsNotice: null,
        prerequisites: [],
        historyBounds: { minDate: '2026-05-17', maxDate: '2026-11-29', latestSyncedAt: '2026-11-29T07:00:43Z' },
        totals: [{
          period: 'Selected', start: '2026-10-01', end: '2026-10-31',
          observedDays: 31, expectedDays: 31, missingDateRanges: [],
          periodUniqueUsers: 5504, newUsers: 5538, sessions: 6323, engagedSessions: 3476,
          engagementRate: 55.0, avgSessionDuration: 142, screenPageViews: 19850, keyEvents: 176
        }],
        channels: [{
          channel: 'Paid Search', periodUniqueUsers: 1203, newUsers: 1206, sessions: 1295,
          engagedSessions: 820, engagementRate: 63.3, screenPageViews: 3662, keyEvents: 102
        }]
      },
      ga4PaidSearch: {
        mapped: true,
        scope: 'paid_search',
        selectedPropertyId: '307946695',
        isMultiPropertyRollup: false,
        properties: [{ propertyId: '307946695', displayName: 'Kevin Dennis Volkswagen - GA4' }],
        liveMetricsStatus: 'live',
        liveMetricsNotice: null,
        prerequisites: [],
        historyBounds: { minDate: '2026-05-17', maxDate: '2026-11-29', latestSyncedAt: '2026-11-29T07:00:43Z' },
        totals: [{
          period: 'Selected', start: '2026-10-01', end: '2026-10-31',
          observedDays: 31, expectedDays: 31, missingDateRanges: [],
          periodUniqueUsers: 1203, newUsers: 1206, sessions: 1295, engagedSessions: 820,
          engagementRate: 63.3, avgSessionDuration: 137, screenPageViews: 3662, keyEvents: 102
        }],
        channels: []
      },
      ga4PaidSearchPages: {
        mapped: true,
        source: 'live_ga4',
        requiresSingleProperty: false,
        totalRows: 227,
        matchedRows: 227,
        notice: null,
        rows: [
          { rank: 1, dimensionValue: '/new-vehicles/id-buzz/', screenPageViews: 397, periodUniqueUsers: 331, sessions: 346, engagedSessions: 185, engagementRate: 53.5, keyEvents: 0 }
        ]
      }
    })
    const html = await renderPackHtml(pack)
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
    expect(text).toContain('Kevin Dennis Volkswagen - GA4 (307946695)')
    expect(text).toContain('5,504')
    expect(text).toContain('/new-vehicles/id-buzz/')
    expect(text).toContain('Showing top 1 of 227 Paid Search page paths in print')
  })

  it('wires report.vue to report-print.vue, explicitly hides print toolbar in @media print, and keeps searchTerms CSV-only', () => {
    expect(reportPage).toContain('buildClientReportPrintUrl')
    expect(reportPage).toContain(':to="fullPrintUrl"')
    expect(reportPage).toContain(':to="visualPrintUrl"')
    expect(reportPage).toContain('Visual report')
    expect(reportPrintPage).toContain('Standard report')
    expect(reportPrintPage).toContain('label="Visual report"')
    expect(reportPrintPage).toContain('visual: visual.value')
    expect(reportPrintPage).toContain('definePageMeta({ layout: false, middleware: \'portal-auth\' })')
    expect(reportPrintPage).toContain('.client-report-print-toolbar,\n  .client-report-print-state {\n    display: none !important;\n  }')
    expect(reportPrintLoader).toContain('/api/portal/analytics/client-report')
    expect(reportPrintLoader).toContain('/api/portal/analytics/client-report-audience')
    expect(reportPrintPage).toContain('metaAccount')
    expect(reportPrintPage).toContain('audience')
    expect(reportPrintLoader).toContain('/api/portal/analytics/dealer-report-context')
    expect(reportPrintLoader).toContain('/api/portal/analytics/google-campaign-report')
    expect(reportPrintLoader).toContain('/api/portal/analytics/meta-campaign-report')
    expect(reportPrintLoader).toContain('/api/portal/analytics/ga4-report')
    expect(reportPrintLoader).toContain('/api/portal/analytics/gbp-report')
    expect(reportPrintLoader).toContain('/api/portal/analytics/tiktok-campaign-report')
    expect(reportPrintPage).toContain('ALL_GA4_SENTINEL = \'__all__\'')
    expect(reportPrintPage).toContain('loadClientReportPrintSources')
    expect(reportPrintPage).not.toContain('detail: \'searchTerms\'')
    expect(reportPrintLoader).not.toContain('searchTerms')
    expect(reportPrintPage).toContain('googleSearchTerms')
  })
})
