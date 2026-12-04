import { computed, createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import FirstPage from '~~/app/components/portal/ClientReportFirstPage.vue'
import {
  buildClientReportFirstPage,
  buildRetailInsight,
  describeChannelDelivery,
  formatRangeLabel,
  type FirstPageInput
} from '~~/app/utils/clientReportFirstPage'

Object.assign(globalThis, { computed })

function days(start: string, end: string) {
  const out: string[] = []
  for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10))
  return out
}

const period = { startDate: '2026-02-01', endDate: '2026-02-28', isFullCalendarMonth: true }
const keywordColumns = ['Start date', 'End date', 'Campaign', 'Ad group', 'Keyword', 'Match type', 'Spend', 'Impressions', 'Clicks', 'Interactions', 'Avg. CPC', 'CTR (%)', 'Conversions', 'Conv. rate (%)', 'Cost / conversion']
function kw(adGroup: string, keyword: string, spend: number, clicks: number, conversions: number) {
  return ['2026-02-01', '2026-02-28', 'Search', adGroup, keyword, 'PHRASE', spend, clicks * 8, clicks, clicks, null, null, conversions, null, null]
}

function dealer(overrides: Partial<FirstPageInput> = {}): FirstPageInput {
  return {
    clientName: 'Example Motors',
    timezone: 'Australia/Melbourne',
    period,
    expectedDays: 28,
    crmEnquiries: 0,
    ga4MappedProperties: 0,
    channels: [
      { key: 'google_search', available: true, observedDays: 28, spend: 2537.35, currency: 'AUD', impressions: 7000, clicks: 631, conversions: 7, deliveryDates: days('2026-02-01', '2026-02-28') },
      { key: 'google_pmax', available: true, observedDays: 11, spend: 380.84, currency: 'AUD', impressions: 2521, clicks: 225, conversions: 10, deliveryDates: days('2026-02-06', '2026-02-16') },
      { key: 'meta', available: true, observedDays: 26, spend: 3951.60, currency: 'AUD', impressions: 98481, clicks: 2694, conversions: 95, deliveryDates: [...days('2026-02-01', '2026-02-20'), ...days('2026-02-23', '2026-02-28')] },
      { key: 'ga4', available: false, observedDays: 0, spend: null, currency: null }
    ],
    conversionDefinitions: {
      liveStatus: 'live',
      actions: [
        { actionName: 'Get directions', conversions: 12 },
        { actionName: 'Service form', conversions: 4 },
        { actionName: 'New-car enquiry form', conversions: 1 },
        { actionName: 'Click to call', conversions: 0 }
      ]
    },
    ownImpressionShare: [
      { campaignName: 'Search', channel: 'Search', spend: 2537.35, searchBudgetLostImpressionShare: 3, searchRankLostImpressionShare: 51 }
    ],
    searchKeywords: {
      columns: keywordColumns,
      rows: [
        kw('Models', 'gwm jolion price', 391.2, 117, 2),
        kw('Hi4 test drive', 'gwm h6 price', 188.13, 40, 3),
        kw('Brand', 'example motors', 120, 60, 1)
      ]
    },
    ...overrides
  }
}

describe('buildClientReportFirstPage', () => {
  it('builds dealer KPIs, spend allocation and separately attributed conversions', () => {
    const m = buildClientReportFirstPage(dealer())
    expect(m.title).toBe('Example Motors')
    expect(m.monthLabel).toBe('February 2026')
    expect(m.rangeLabel).toBe('1–28 February 2026')
    expect(m.kpis.map(k => k.value)).toEqual(['$6,869.79', '856', '17', '95'])
    expect(m.kpis[0]!.notes[0]).toBe('Meta $3,951.60 · Google Search $2,537.35 · Google Performance Max $380.84')
    expect(m.kpis[1]!.notes).toEqual(['Search 631 · Performance Max 225', '9,521 Google ad impressions'])
    expect(m.kpis[2]!.notes[1]).toBe('Performance Max 10 · Search 7')
    expect(m.spend.bars.map(b => [b.label, b.shareLabel])).toEqual([
      ['Meta', '57.5%'], ['Google Search', '36.9%'], ['Google Performance Max', '5.5%']
    ])
    expect(m.conversions.byCampaignType.map(b => b.costPerConversionLabel)).toEqual(['$38.08 per conversion', '$362.48 per conversion'])
    expect(m.conversions.byAction.map(a => a.conversionsLabel)).toEqual(['12', '4', '1'])
    expect(m.conversions.byActionTotalLabel).toBe('17')
    expect(m.conversions.byActionNote).toBeNull()
    expect(m.conversions.metaTotalLabel).toBe('95')
    expect(m.sources.join(' ')).toContain('not added together')
    expect(m.sources.join(' ')).toContain('No CRM enquiries were recorded in XeroFlow')
    expect(m.sources.join(' ')).not.toContain('Website analytics (GA4) is not connected')
  })

  it('scopes delivery notes to each channel and never claims account-wide zero delivery', () => {
    const m = buildClientReportFirstPage(dealer())
    const notes = Object.fromEntries(m.spend.bars.map(b => [b.key, b.deliveryNote]))
    expect(notes.google_pmax).toBe('delivered 6–16 Feb only (11 of 28 days)')
    expect(notes.google_search).toBe('delivered on all 28 days')
    expect(notes.meta).toBe('delivered 1–20 Feb and 23–28 Feb only (26 of 28 days)')
    expect(JSON.stringify(m)).not.toMatch(/no Google delivery|zero-delivery/i)
  })

  it('writes an evidence-based price takeaway only from keyword and impression-share data', () => {
    const m = buildClientReportFirstPage(dealer())
    expect(m.insight?.headline).toBe('Retail takeaway: buyers searched on price')
    expect(m.insight?.body).toContain('“gwm jolion price” was the top Search keyword ($391.20, 117 clicks, 2 conversions)')
    expect(m.insight?.body).toContain('“gwm h6 price” in the Hi4 test drive ad group gave 3 conversions at $62.71 each')
    expect(m.insight?.body).toContain('Search missed 51% of eligible impressions on ad rank')
  })

  it('omits the takeaway when keyword evidence is missing', () => {
    expect(buildClientReportFirstPage(dealer({ searchKeywords: null })).insight).toBeNull()
    expect(buildRetailInsight({ columns: keywordColumns, rows: [] }, [], 'AUD')).toBeNull()
    expect(buildRetailInsight({ columns: keywordColumns, rows: [kw('A', 'suv', 10, 2, 0)] }, [], null)).toBeNull()
    const neutral = buildRetailInsight({ columns: keywordColumns, rows: [kw('A', 'used suv', 10, 2, 0)] }, [], 'AUD')
    expect(neutral?.headline).toBe('Retail takeaway: what Search buyers looked for')
    expect(neutral?.body).toBe('“used suv” was the top Search keyword ($10.00, 2 clicks, 0 conversions).')
  })

  it('handles a Meta-only dealer without inventing Google figures', () => {
    const m = buildClientReportFirstPage(dealer({
      clientName: 'Other Dealer',
      channels: [{ key: 'meta', available: true, observedDays: 28, spend: 1200, currency: 'AUD', impressions: 5000, clicks: 300, conversions: 0, deliveryDates: days('2026-02-01', '2026-02-28') }],
      conversionDefinitions: { liveStatus: 'no_mapped_campaigns', actions: [] },
      ownImpressionShare: [],
      searchKeywords: null,
      crmEnquiries: 4
    }))
    expect(m.kpis.map(k => [k.label, k.value])).toEqual([
      ['Paid media spend', '$1,200.00'],
      ['Clicks from Meta ads', '300'],
      ['Google Ads conversions', '—'],
      ['Meta-reported conversions', '0']
    ])
    expect(m.conversions.emptyNote).toContain('No Google Ads delivery')
    expect(m.sources.join(' ')).toContain('XeroFlow recorded 4 CRM enquiries')
    expect(m.sources.join(' ')).not.toContain('not added together')
  })

  it('labels verified Google spend and does not treat an unverified Meta account as zero or a combined total', () => {
    const m = buildClientReportFirstPage(dealer({
      metaAccountUnverified: true,
      channels: [
        { key: 'google_pmax', available: true, observedDays: 11, spend: 1984.90, currency: 'AUD', impressions: 49131, clicks: 1459, conversions: 8, deliveryDates: days('2026-02-06', '2026-02-16') }
      ]
    }))
    expect(m.kpis[0]).toMatchObject({ label: 'Verified Google spend', value: '$1,984.90' })
    expect(m.kpis.find(k => k.key === 'meta_conversions')?.value).toBe('Unavailable')
    expect(m.summary).toContain('Verified Google spend was $1,984.90')
    expect(m.summary).toContain('Meta unavailable (account unverified)')
    expect(m.summary).toContain('not a combined paid total')
    expect(m.summary).toContain('not treated as zero')
    expect(m.summary).not.toContain('Paid media spend was')
    expect(m.summary).not.toMatch(/Meta \$0|Meta reported 0/)
    expect(m.spend.totalLabel).toBeNull()
    expect(m.spend.bars.map(b => b.label)).toEqual(['Google Performance Max'])
    expect(m.spend.bars[0]?.shareLabel).not.toContain('%')
    expect(JSON.stringify(m)).not.toContain('Not available')
  })

  it('shows zero and missing data honestly', () => {
    const m = buildClientReportFirstPage(dealer({ channels: [], conversionDefinitions: null, ownImpressionShare: null, searchKeywords: null, period: { ...period, isFullCalendarMonth: false } }))
    expect(m.monthLabel).toBe('1–28 Feb 2026')
    expect(m.kpis.map(k => k.value)).toEqual(['—', '—', '—', '—'])
    expect(m.spend.withheldNote).toContain('No paid media spend')
    expect(m.insight).toBeNull()
    expect(m.sources[0]).toContain('No ad platform data')
  })

  it('withholds totals and allocation for mixed or unverified currency', () => {
    const base = dealer()
    const m = buildClientReportFirstPage({ ...base, channels: base.channels.map(ch => ch.key === 'meta' ? { ...ch, currency: 'USD' } : ch) })
    expect(m.kpis[0]!.value).toBe('—')
    expect(m.spend.bars).toEqual([])
    expect(m.spend.withheldNote).toContain('one verified currency')
    expect(m.conversions.byCampaignType.every(b => !b.costPerConversionLabel?.includes('$'))).toBe(true)
  })

  it('requires every paid channel to have a post-close sync in dealer time', () => {
    const input = dealer()
    input.channels = input.channels.map(ch => ({ ...ch, oldestSyncedAt: '2026-02-28T13:10:00Z' }))
    expect(buildClientReportFirstPage(input).paidFreshnessNote).toBeNull()
    input.channels[0]!.oldestSyncedAt = '2026-02-28T12:59:59Z'
    expect(buildClientReportFirstPage(input).paidFreshnessNote).toContain('Provisional')
  })

  it('labels a live action split that disagrees with stored totals, and hides it when not live', () => {
    const restated = buildClientReportFirstPage(dealer({ conversionDefinitions: { liveStatus: 'live', actions: [{ actionName: 'Get directions', conversions: 20 }] } }))
    expect(restated.conversions.byActionNote).toContain('read live from mapped Google campaigns (20 in total)')
    const partial = buildClientReportFirstPage(dealer({ conversionDefinitions: { liveStatus: 'partial', actions: [{ actionName: 'Get directions', conversions: 12 }] } }))
    expect(partial.conversions.byAction).toEqual([])
    expect(partial.conversions.byActionNote).toContain('could not be read')
  })
})

describe('helpers', () => {
  it('formats ranges and delivery windows', () => {
    expect(formatRangeLabel('2026-01-15', '2026-02-14')).toBe('15 Jan – 14 Feb 2026')
    expect(describeChannelDelivery([], 0, period, 28)).toBeNull()
    expect(describeChannelDelivery(['2026-02-01', '2026-02-03', '2026-02-05'], 3, period, 28)).toBe('delivered on 3 of 28 days')
  })
})

describe('ClientReportFirstPage component', () => {
  it('renders dealer, period, KPIs, charts and takeaway', async () => {
    const model = buildClientReportFirstPage(dealer())
    const html = await renderToString(createSSRApp({ render: () => h(FirstPage, { model, websites: ['example.com.au'], variant: 'print' }) }))
    for (const text of ['Example Motors', 'February 2026', '$6,869.79', 'Where the budget went', 'What Google Ads counted as conversions', 'Meta’s 95 are counted separately', 'By primary action (17)', 'Retail takeaway', 'example.com.au']) {
      expect(html).toContain(text)
    }
  })

  it('prints only resolved KPIs and charts with something to chart', async () => {
    const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    const metaOnly = buildClientReportFirstPage(dealer({ channels: [{ key: 'meta', available: true, observedDays: 28, spend: 1200, currency: 'AUD', impressions: 5000, clicks: 300, conversions: 0, deliveryDates: [] }] }))
    const print = strip(await renderToString(createSSRApp({ render: () => h(FirstPage, { model: metaOnly, variant: 'print' }) })))
    expect(print).not.toContain('Google Ads conversions')
    expect(print).not.toContain('What Google Ads counted as conversions')
    expect(print).not.toContain('No Google Ads delivery')
    expect(print).toContain('Clicks from Meta ads')
    expect(print).toContain('Where the budget went')

    const empty = buildClientReportFirstPage(dealer({ channels: [], conversionDefinitions: null, ownImpressionShare: null, searchKeywords: null }))
    const emptyPrint = strip(await renderToString(createSSRApp({ render: () => h(FirstPage, { model: empty, variant: 'print' }) })))
    expect(emptyPrint).not.toContain('—')
    expect(emptyPrint).not.toContain('Where the budget went')
    // The live portal keeps the explicit empty states.
    const portal = strip(await renderToString(createSSRApp({ render: () => h(FirstPage, { model: empty, variant: 'portal' }) })))
    expect(portal).toContain('Where the budget went')
  })
})
