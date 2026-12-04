import { describe, expect, it } from 'vitest'
import { buildMetaEngagement, metaReportWindows, type MetaDetailPayload } from '~/utils/clientReportMetaEngagement'
import { loadClientReportPrintSources } from '~/utils/clientReportPrintLoader'

const COLUMNS_ACCOUNT = ['Start date', 'End date', 'Account', 'Currency', 'Spend', 'Impressions', 'Period reach', 'Frequency', 'All clicks', 'Link clicks', 'All-click CTR (%)', 'Link CTR (%)', 'CPC (all clicks)', 'CPC (link clicks)', 'CPM', 'Landing page views', '3s video views', 'ThruPlay', 'Meta leads', 'Meta CPL']
const COLUMNS_CAMPAIGN = [...COLUMNS_ACCOUNT.slice(0, 4), 'Campaign', ...COLUMNS_ACCOUNT.slice(4)]

function accountRow(spend: number, reach: number | null, linkClicks: number, lpv: number) {
  return ['2026-11-01', '2026-11-30', 'Knox GWM', 'AUD', spend, 100000, reach, null, 2000, linkClicks, null, null, null, null, null, lpv, 0, 0, 0, null]
}
function campaignRow(name: string, spend: number, reach: number | null, linkClicks: number, lpv: number) {
  const r = accountRow(spend, reach, linkClicks, lpv)
  return [...r.slice(0, 4), name, ...r.slice(4)]
}
const payload = (columns: string[], rows: MetaDetailPayload['rows'], extra: Partial<MetaDetailPayload> = {}): MetaDetailPayload =>
  ({ columns, rows, incomplete: false, liveDetailUnavailable: false, currency: 'AUD', ...extra })

describe('Meta reach & landing-page views for the printed report', () => {
  it('builds totals and per-campaign figures with cost per landing-page view', () => {
    const e = buildMetaEngagement({
      selectedAccount: payload(COLUMNS_ACCOUNT, [accountRow(4000, 52000, 1800, 1000)]),
      previousAccount: payload(COLUMNS_ACCOUNT, [accountRow(3000, 40000, 1500, 600)]),
      selectedCampaign: payload(COLUMNS_CAMPAIGN, [
        campaignRow('Tank Lead Gen', 2500, 30000, 900, 500),
        campaignRow('Haval Traffic', 1500, 25000, 900, 500)
      ])
    })!
    expect(e.selected).toEqual({ reach: 52000, linkClicks: 1800, landingPageViews: 1000, costPerLandingPageView: 4, currency: 'AUD' })
    expect(e.previous?.costPerLandingPageView).toBe(5)
    expect(e.campaigns['Haval Traffic']).toEqual({ reach: 25000, linkClicks: 900, landingPageViews: 500, costPerLandingPageView: 3, currency: 'AUD' })
  })

  it('never sums period-unique reach across accounts or scope windows, but sums additive counts', () => {
    const e = buildMetaEngagement({
      selectedAccount: payload(COLUMNS_ACCOUNT, [accountRow(1000, 10000, 100, 50), accountRow(1000, 20000, 100, 50)]),
      previousAccount: null,
      selectedCampaign: payload(COLUMNS_CAMPAIGN, [campaignRow('Split', 500, 5000, 10, 5), campaignRow('Split', 500, 6000, 10, 5)])
    })!
    expect(e.selected?.reach).toBeNull()
    expect(e.accounts.map(account => account.figures.reach)).toEqual([10000, 20000])
    expect(e.selected?.linkClicks).toBe(200)
    expect(e.campaigns.Split?.reach).toBeNull()
    expect(e.campaigns.Split?.landingPageViews).toBe(10)
  })

  it('omits figures when the live read is incomplete, unavailable, has no LPVs or no verified currency', () => {
    expect(buildMetaEngagement({ selectedAccount: payload(COLUMNS_ACCOUNT, [accountRow(1, 1, 1, 1)], { incomplete: true }), previousAccount: null, selectedCampaign: null })).toBeNull()
    expect(buildMetaEngagement({ selectedAccount: payload(COLUMNS_ACCOUNT, [], { liveDetailUnavailable: true }), previousAccount: null, selectedCampaign: null })).toBeNull()
    const noLpv = buildMetaEngagement({ selectedAccount: payload(COLUMNS_ACCOUNT, [accountRow(100, 10, 5, 0)]), previousAccount: null, selectedCampaign: null })!
    expect(noLpv.selected?.costPerLandingPageView).toBeNull()
    const mixed = buildMetaEngagement({ selectedAccount: payload(COLUMNS_ACCOUNT, [accountRow(100, 10, 5, 4)], { currency: null }), previousAccount: null, selectedCampaign: null })!
    expect(mixed.selected?.costPerLandingPageView).toBeNull()
    expect(mixed.selected?.landingPageViews).toBe(4)
  })

  it('reads selected and previous windows from the stored Meta report totals', () => {
    expect(metaReportWindows({
      rows: [
        { level: 'Total', period: 'Selected', start: '2026-11-01', end: '2026-11-30', observedDays: 30 },
        { level: 'Total', period: 'Previous period', start: '2026-10-01', end: '2026-10-31', observedDays: 31 }
      ]
    })).toEqual({ selected: { startDate: '2026-11-01', endDate: '2026-11-30' }, previous: { startDate: '2026-10-01', endDate: '2026-10-31' } })
    expect(metaReportWindows(null)).toEqual({ selected: null, previous: null })
  })

  it('loader fetches account and campaign detail for both periods via the portal Meta loader, tolerating failures', async () => {
    const calls: Array<Record<string, unknown>> = []
    const fetcher = async (url: string, q: Record<string, unknown>) => {
      if (url.endsWith('client-report')) return { channelSummaries: [{ key: 'meta', observedDays: 30 }] }
      if (url.endsWith('meta-campaign-report')) {
        return { rows: [
          { level: 'Total', period: 'Selected', start: '2026-11-01', end: '2026-11-30', observedDays: 30 },
          { level: 'Total', period: 'Previous period', start: '2026-10-01', end: '2026-10-31', observedDays: 31 }
        ] }
      }
      if (url.endsWith('meta-campaign-detail')) {
        calls.push(q)
        if (q.detail === 'account' && q.startDate === '2026-11-01') return payload(COLUMNS_ACCOUNT, [accountRow(400, 5000, 200, 100)])
        if (q.detail === 'account') throw new Error('Meta down')
        if (q.detail === 'campaign') return payload(COLUMNS_CAMPAIGN, [campaignRow('A', 400, 5000, 200, 100)])
        return { leadSplit: null }
      }
      return {}
    }
    const sources = await loadClientReportPrintSources(fetcher, { startDate: '2026-11-01', endDate: '2026-11-30' }, {})
    expect(calls.map(c => `${c.detail}:${c.startDate}`).sort()).toEqual(['account:2026-10-01', 'account:2026-11-01', 'actions:2026-11-01', 'campaign:2026-11-01'])
    expect(sources?.metaEngagement?.selected?.costPerLandingPageView).toBe(4)
    expect(sources?.metaEngagement?.previous).toBeNull()
    expect(sources?.metaEngagement?.campaigns.A?.reach).toBe(5000)
    expect(sources?.metaActions).toEqual({ status: 'fulfilled', value: { leadSplit: null } })
  })
})
