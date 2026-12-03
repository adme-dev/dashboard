import { describe, expect, it } from 'vitest'
import {
  buildClientReportAudiencePack,
  classifyPixelShowroom,
  parseMetaAccountDetail,
  sixMonthRange,
  sumPixelActions,
  type AudiencePackInput,
  type MetaDetailTable,
  type ResolvedChannelMoney
} from '~/utils/clientReportAudiencePack'
import { applyLandingPageViews, foldModelRows, mapTrajectoryRows, sumBuckets } from '~~/server/utils/reporting/clientReportAudience'

const absent: ResolvedChannelMoney = {
  present: false, spend: null, previousSpend: null, clicks: null, previousClicks: null, currency: null
}

function money(overrides: Partial<ResolvedChannelMoney> = {}): ResolvedChannelMoney {
  return {
    present: true,
    spend: 100,
    previousSpend: 80,
    clicks: 10,
    previousClicks: 8,
    currency: 'AUD',
    ...overrides
  }
}

function input(overrides: Partial<AudiencePackInput> = {}): AudiencePackInput {
  return {
    google: money({ spend: 1150.27, previousSpend: 3334.12, clicks: 820, previousClicks: 1400 }),
    meta: money({ spend: 3068.27, previousSpend: 2421.68, clicks: 3793, previousClicks: 3000 }),
    tiktok: absent,
    metaLive: null,
    metaLivePrevious: null,
    metaActions: null,
    metaActionsPrevious: null,
    sessions: null,
    previousSessions: null,
    demandReady: false,
    demand: null,
    campaigns: [],
    ...overrides
  }
}

const accountColumns = ['Account', 'Currency', 'Spend', 'Period reach', 'Link clicks', 'Landing page views']

function accountTable(rows: MetaDetailTable['rows'], extra: Partial<MetaDetailTable> = {}): MetaDetailTable {
  return { columns: accountColumns, rows, ...extra }
}

describe('client report audience pack', () => {
  it('builds the headline tiles, Google/Meta mix and month-on-month change from resolved figures', () => {
    const model = buildClientReportAudiencePack(input())
    expect(model?.tiles.map(tile => tile.label)).toEqual(['Paid spend', 'Reach and clicks'])
    expect(model?.tiles[0]).toMatchObject({
      value: '$4,218.54',
      change: '-26.7% on the previous month',
      detail: 'Google $1,150.27 · Meta $3,068.27'
    })
    expect(model?.mix?.segments.map(segment => segment.shareLabel)).toEqual(['27.3%', '72.7%'])
    expect(model?.mix?.note).toBeNull()
    expect(model?.tiles[1]?.value).toBe('4,613')
    expect(JSON.stringify(model)).not.toContain('Not available')
    expect(JSON.stringify(model)).not.toContain('Unavailable')
  })

  it('hides paid spend and the mix when any present platform spend is unresolved, and footnotes TikTok when it is separate', () => {
    const blocked = buildClientReportAudiencePack(input({
      google: money({ spend: null, currency: null, clicks: 225 })
    }))
    expect(blocked?.tiles.map(tile => tile.key)).toEqual(['reach'])
    expect(blocked?.mix).toBeNull()
    expect(JSON.stringify(blocked)).not.toContain('380.84')

    const mismatch = buildClientReportAudiencePack(input({
      meta: money({ currency: 'USD', spend: 50 })
    }))
    expect(mismatch?.mix).toBeNull()
    expect(mismatch?.tiles.some(tile => tile.key === 'spend')).toBe(false)

    const withTikTok = buildClientReportAudiencePack(input({
      tiktok: money({ spend: 220, previousSpend: null, clicks: 40, previousClicks: null })
    }))
    expect(withTikTok?.mix?.note).toContain('TikTok spend of $220.00')
    expect(withTikTok?.mix?.segments.map(segment => segment.label)).toEqual(['Google', 'Meta'])
  })

  it('prints Meta reach, link clicks, landing-page views and cost per view only from a resolved account read', () => {
    const live = accountTable([['Knox', 'AUD', 3068.27, 81234, 2100, 640]])
    const model = buildClientReportAudiencePack(input({ metaLive: live }))
    expect(model?.metaEfficiency).toEqual({
      reach: '81,234',
      linkClicks: '2,100',
      landingPageViews: '640',
      costPerLandingPageView: '$4.79'
    })
    expect(model?.tiles.find(tile => tile.key === 'reach')?.detail).toContain('2,100 Meta link clicks')
    expect(model?.tiles.find(tile => tile.key === 'reach')?.value).toBe('2,920')

    const chunked = buildClientReportAudiencePack(input({
      metaLive: accountTable([
        ['Knox', 'AUD', 1000, 40000, 100, 20],
        ['Knox 2', 'AUD', 500, 20000, 50, 10]
      ], { unavailableFields: [{ field: 'Period reach & frequency', reason: 'Cannot sum reach' }] })
    }))
    expect(chunked?.metaEfficiency?.reach).toBeNull()
    expect(chunked?.metaEfficiency?.linkClicks).toBe('150')
    expect(parseMetaAccountDetail(accountTable([], { incomplete: true }))).toBeNull()
  })

  it('does not compare live Meta link clicks with stored all-clicks', () => {
    const current = accountTable([['Knox', 'AUD', 100, 1000, 50, 10]])
    const changed = buildClientReportAudiencePack(input({
      google: absent,
      meta: money({ clicks: 3793, previousClicks: 3000, spend: 100, previousSpend: 80 }),
      metaLive: current,
      metaLivePrevious: accountTable([['Knox', 'AUD', 80, 900, 40, 8]])
    }))
    expect(changed?.tiles.find(tile => tile.key === 'reach')?.change).toBe('+25.0% on the previous month')

    const unmatched = buildClientReportAudiencePack(input({
      google: absent,
      meta: money({ clicks: 3793, previousClicks: 3000 }),
      metaLive: current
    }))
    expect(unmatched?.tiles.find(tile => tile.key === 'reach')?.change).toBeNull()
  })

  it('classifies pixel showroom actions and ignores generic leads and traffic actions', () => {
    expect(classifyPixelShowroom('lead')).toBeNull()
    expect(classifyPixelShowroom('offsite_conversion.fb_pixel_lead')).toBeNull()
    expect(classifyPixelShowroom('link_click')).toBeNull()
    expect(classifyPixelShowroom('onsite_conversion.lead_grouped')).toBeNull()
    expect(classifyPixelShowroom('call_to_action')).toBeNull()
    expect(classifyPixelShowroom('Click to call')).toBe('calls')
    expect(classifyPixelShowroom('offsite_content_view_add_20_s_calls')).toBeNull()
    expect(classifyPixelShowroom('offsite_lead_add_20_s_calls')).toBeNull()
    expect(sumPixelActions({
      columns: ['Action type', 'Default attribution'],
      rows: [
        ['view_content', 137],
        ['omni_view_content', 137],
        ['offsite_conversion.fb_pixel_view_content', 137],
        ['offsite_content_view_add_20_s_calls', 137],
        ['offsite_lead_add_20_s_calls', 1],
        ['landing_page_view', 8205],
        ['omni_landing_page_view', 8205],
        ['link_click', 10040],
        ['Click to call', 4]
      ]
    })).toEqual({ calls: 4, directions: 0, service: 0, sales: 0 })
    expect(classifyPixelShowroom('get_directions')).toBe('directions')
    expect(classifyPixelShowroom('Book service')).toBe('service')
    expect(classifyPixelShowroom('sales_lead')).toBe('sales')

    const table: MetaDetailTable = {
      columns: ['Action type', 'Default attribution'],
      rows: [
        ['lead', 40],
        ['link_click', 200],
        ['Click to call', 12],
        ['Get directions', 4],
        ['Service booking', 3],
        ['Vehicle enquiry', 7]
      ]
    }
    const model = buildClientReportAudiencePack(input({
      google: absent,
      meta: absent,
      metaActions: table,
      metaActionsPrevious: {
        columns: ['Action type', 'Default attribution'],
        rows: [['Click to call', 6], ['Get directions', 4], ['Service booking', 3], ['Vehicle enquiry', 7]]
      }
    }))
    expect(model?.pixel?.rows.map(row => `${row.label} ${row.value}`)).toEqual([
      'Calls 12',
      'Directions 4',
      'Service bookings 3',
      'Sales enquiries 7'
    ])
    expect(model?.tiles.find(tile => tile.key === 'showroom')?.value).toBe('26')
    expect(model?.tiles.find(tile => tile.key === 'showroom')?.change).toBe('+30.0% on the previous month')
    expect(sumPixelActions({ ...table, incomplete: true })).toBeNull()
    expect(model?.tiles.find(tile => tile.key === 'showroom')?.detail).not.toContain('40')
    expect(model?.pixel?.rows.some(row => row.value === '40')).toBe(false)
  })

  it('shows model, stock, attribution and device bars only when first-party coverage resolved', () => {
    const demand = {
      models: [{ label: 'Haval Jolion', views: 120 }, { label: 'Tank 300', views: 40 }],
      units: [{ stockRef: 'U1', label: 'Haval Jolion Lux', views: 18 }],
      attribution: [
        { key: 'paid_utm' as const, sessions: 1544 },
        { key: 'direct' as const, sessions: 2053 },
        { key: 'social' as const, sessions: 0 },
        { key: 'organic' as const, sessions: 950 },
        { key: 'gclid' as const, sessions: 610 },
        { key: 'other' as const, sessions: 173 }
      ],
      devices: [
        { key: 'mobile' as const, sessions: 80 },
        { key: 'desktop' as const, sessions: 10 },
        { key: 'tablet' as const, sessions: 0 },
        { key: 'unknown' as const, sessions: 10 }
      ],
      trajectory: [],
      landingPageViewsResolved: false
    }
    const hidden = buildClientReportAudiencePack(input({ demandReady: false, demand, sessions: { sessions: 5741, visitors: 4494, vehicleViews: 2437 } }))
    expect(hidden?.models).toBeNull()
    expect(hidden?.sessions).toBeUndefined()
    expect(hidden?.tiles.find(tile => tile.key === 'sessions')?.value).toBe('5,741')

    const shown = buildClientReportAudiencePack(input({
      demandReady: true,
      demand,
      sessions: { sessions: 100, visitors: 90, vehicleViews: 40 },
      previousSessions: 80,
      campaigns: [{ name: 'Tiny', platform: 'Google Ads', impressions: 12, clicks: 6, ctr: 50 }]
    }))
    expect(shown?.models?.bars.map(bar => bar.label)).toEqual(['Haval Jolion', 'Tank 300'])
    expect(shown?.units?.[0]?.stockRef).toBe('U1')
    expect(shown?.attribution?.bars.map(bar => bar.key)).toEqual(['paid_utm', 'direct', 'organic', 'gclid', 'other'])
    expect(shown?.devices?.map(bar => bar.key)).toEqual(['mobile', 'desktop', 'unknown'])
    expect(shown?.devices?.find(bar => bar.key === 'mobile')?.shareLabel).toBe('80.0%')
    expect(shown?.actions?.join(' ')).toContain('Haval Jolion (120 vehicle pages)')
    expect(shown?.actions?.join(' ')).toContain('80.0% of website sessions were on mobile')
    expect(shown?.actions?.join(' ')).not.toContain('Tiny')
    expect(shown?.tiles.find(tile => tile.key === 'sessions')?.change).toBe('+25.0% on the previous month')
  })

  it('keeps the six-month click table and drops landing-page views when any month failed', () => {
    const months = [
      { month: '2026-10', googleSpend: 100, metaSpend: 50, googleClicks: 10, metaClicks: 20, metaLandingPageViews: 5 },
      { month: '2026-11', googleSpend: 80, metaSpend: 40, googleClicks: 8, metaClicks: 16, metaLandingPageViews: null }
    ]
    const unresolved = buildClientReportAudiencePack(input({
      google: absent,
      meta: absent,
      demandReady: true,
      demand: {
        models: [], units: [], attribution: [], devices: [],
        trajectory: months,
        landingPageViewsResolved: false
      }
    }))
    expect(unresolved?.trajectory?.showLandingPageViews).toBe(false)
    expect(unresolved?.trajectory?.currency).toBeNull()
    expect(unresolved?.trajectory?.rows[1]?.googleClicks).toBe('8')
    expect(unresolved?.trajectory?.rows[0]?.googleSpend).toBeNull()

    const resolved = buildClientReportAudiencePack(input({
      demandReady: true,
      demand: {
        models: [], units: [], attribution: [], devices: [],
        trajectory: months.map(row => ({ ...row, metaLandingPageViews: row.metaLandingPageViews ?? 4 })),
        landingPageViewsResolved: true
      }
    }))
    expect(resolved?.trajectory?.showLandingPageViews).toBe(true)
    expect(resolved?.trajectory?.rows[0]?.landingPageViews).toBe('5')
    expect(resolved?.trajectory?.rows[0]?.costPerLandingPageView).toBe('$10.00')
    expect(sixMonthRange('2026-11-30')).toEqual({
      startDate: '2026-06-01',
      months: ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']
    })
  })

  it('writes the next-month note only from figures that are present', () => {
    const model = buildClientReportAudiencePack(input({
      google: absent,
      meta: absent,
      campaigns: [
        { name: 'Low volume', platform: 'Meta', impressions: 999, clicks: 400, ctr: 40 },
        { name: 'Brand Search', platform: 'Google Ads', impressions: 5400, clicks: 780, ctr: 14.44 },
        { name: 'Always on', platform: 'Meta', impressions: 195000, clicks: 4200, ctr: 2.15 }
      ]
    }))
    expect(model?.actions).toEqual([
      'Brand Search on Google Ads had the highest click-through rate of the campaigns with at least 1,000 impressions, at 14.4% from 780 clicks.',
      'Next month: keep the strongest click-through campaign in market.'
    ])
    expect(buildClientReportAudiencePack(input({ google: absent, meta: absent }))).toBeNull()
  })
})

describe('client report audience sql shaping', () => {
  it('folds models, sums attribution buckets and applies landing-page views without inventing a failed month', () => {
    const folded = foldModelRows([
      { label: 'B', views: 2 },
      { label: 'A', views: 5 },
      { label: ' ', views: 9 },
      ...Array.from({ length: 8 }, (_, i) => ({ label: `M${i}`, views: 1 }))
    ])
    expect(folded[0]).toEqual({ label: 'A', views: 5 })
    expect(folded.at(-1)).toEqual({ label: 'Other models', views: 2 })
    expect(folded).toHaveLength(9)

    expect(sumBuckets([{ key: 'direct', sessions: 2 }, { key: 'direct', sessions: 3 }, { key: 'nope', sessions: 9 }], ['direct', 'other'] as const))
      .toEqual([{ key: 'direct', sessions: 5 }, { key: 'other', sessions: 0 }])

    const rows = mapTrajectoryRows([
      { month: '2026-10', google_spend: '10.5', meta_spend: 0, google_clicks: 3, meta_clicks: 0 },
      { month: '2026-11', google_spend: 4, meta_spend: '8.25', google_clicks: 1, meta_clicks: 2 }
    ])
    const applied = applyLandingPageViews(rows, new Map([['2026-11', 6]]))
    expect(applied.resolved).toBe(true)
    expect(applied.rows[0]?.metaLandingPageViews).toBe(0)
    expect(applied.rows[1]?.metaLandingPageViews).toBe(6)

    const gap = applyLandingPageViews(rows, new Map())
    expect(gap.resolved).toBe(false)
    expect(gap.rows[1]?.metaLandingPageViews).toBeNull()
    expect(applyLandingPageViews(rows, null).resolved).toBe(false)
  })
})
