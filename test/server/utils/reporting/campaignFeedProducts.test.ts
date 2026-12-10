import { beforeEach, expect, it, vi } from 'vitest'
import handler from '~~/server/api/portal/analytics/campaign-evidence.get'
import { campaignKeys, type CampaignRequest } from '~~/server/utils/reporting/campaignEvidence'
import {
  googleProductBreakdown, matchVdpViews, mergeCampaignFeedProducts, metaCampaignProducts,
  type FeedProduct, type ProductFeed
} from '~~/server/utils/reporting/campaignFeedProducts'

const { readGrant, queryRows, queryOne } = vi.hoisted(() => ({ readGrant: vi.fn(), queryRows: vi.fn(), queryOne: vi.fn() }))
vi.mock('~~/server/utils/clientAuth', () => ({
  requireClientAuth: async () => ({ clientId: 'synthetic-client', permissions: { canViewAnalytics: true } })
}))
vi.mock('~~/server/utils/reporting/paidCampaignGrant', () => ({
  readPaidCampaignGrant: readGrant, paidCampaignGrantSql: () => 'TRUE'
}))
vi.mock('~~/server/utils/db', () => ({ queryRowsFresh: queryRows, queryOneFresh: queryOne }))
vi.mock('h3', async importOriginal => ({
  ...await importOriginal<typeof import('h3')>(),
  getQuery: () => request, setResponseHeader: vi.fn()
}))

const request: CampaignRequest = {
  platform: 'google', accountId: '11', campaignId: '22',
  startDate: '2026-11-01', endDate: '2026-11-30', campaignSection: 'products'
}
const product: FeedProduct = {
  productId: 'product-a', stockId: 'STK123', offerId: 'OFFER-A', offerIds: ['LEGACY-A'],
  sourceProductId: 'source-a', sku: 'sku-a', name: 'Synthetic Vehicle A', price: 12000, currency: 'AUD',
  imageUrl: null, productUrl: 'https://inventory.example.test/vehicle/a', availability: 'available',
  firstSeenAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', deletedAt: null
}
const feed: ProductFeed = { status: 'synced', rows: [product], syncedAt: '2026-12-01T00:00:00.000Z' }
const googleRow = (itemId: string, clicks: string) => ({
  customer: { id: '11', currencyCode: 'AUD' }, campaign: { id: '22' },
  segments: { productItemId: itemId, productTitle: 'Synthetic ad title' },
  metrics: { clicks, impressions: '30', costMicros: '1200000', conversions: 0.5 }
})

beforeEach(() => vi.clearAllMocks())

it('keeps restricted campaign grants from reading client inventory or product ads', async () => {
  expect(campaignKeys.safeParse(request).success).toBe(true)
  readGrant.mockResolvedValue({ id: 'synthetic-grant' })
  const result = await handler({} as Parameters<typeof handler>[0])
  expect(result).toMatchObject({
    clientId: 'synthetic-client', campaignSection: 'products', status: 'withheld', currency: null,
    products: { status: 'unavailable', items: [], summary: { totalProductClicks: null } }
  })
  expect(queryRows).not.toHaveBeenCalled()
})

it('never loads products before resolving campaign ownership', async () => {
  readGrant.mockResolvedValueOnce(null)
  queryRows.mockResolvedValueOnce([])
  const result = await handler({} as Parameters<typeof handler>[0])
  expect(result).toMatchObject({ status: 'withheld', products: { items: [] } })
  expect(queryRows).toHaveBeenCalledTimes(1)
  expect(queryOne).not.toHaveBeenCalled()
})

it('reports a linked but unsynced feed for an authorised campaign with no product rows', async () => {
  readGrant.mockResolvedValueOnce(null)
  queryRows.mockResolvedValueOnce([{ period: '2026-11', connection: 'test', status: 'active', currency: 'AUD' }])
    .mockResolvedValueOnce([{ syncedAt: null, linked: true, hasProducts: false, product: null }])
  queryOne.mockResolvedValueOnce(null)
  const result = await handler({} as Parameters<typeof handler>[0])
  expect(result).toMatchObject({
    currency: 'AUD', status: 'unavailable', products: {
      status: 'partial', feedStatus: 'linked_unsynced', clickStatus: 'unavailable',
      summary: { totalProductClicks: null, totalInFeedDuringPeriod: null }
    }
  })
})

it('includes both date boundaries and keeps products removed later active at period end', () => {
  const rows: FeedProduct[] = [
    { ...product, availability: 'removed', deletedAt: '2026-11-01T00:00:00Z' },
    { ...product, productId: 'b', availability: 'sold', updatedAt: '2026-11-30T23:59:59Z' },
    { ...product, productId: 'c', availability: 'removed', deletedAt: '2026-12-01T00:00:00Z' },
    { ...product, productId: 'd', availability: 'removed', updatedAt: '2026-10-31T23:59:59Z' },
    { ...product, productId: 'e', firstSeenAt: '2026-12-01T00:00:00Z' }
  ]
  const result = mergeCampaignFeedProducts(request, { ...feed, rows }, null)
  expect(result.summary).toMatchObject({ droppedOffCount: 2, totalInFeedDuringPeriod: 3, activeAtPeriodEnd: 1 })
  expect(result.items.map(item => [item.productId, item.droppedOffAt])).toEqual([
    ['b', '2026-11-30T23:59:59.000Z'], ['product-a', '2026-11-01T00:00:00.000Z'], ['c', null]
  ])
  expect(result.disclaimer).toContain('not confirmed DMS sales')
})

it('reads and aggregates scoped Google metrics across case variants and feed identifiers', async () => {
  const query = vi.fn(async () => ({
    rows: [googleRow(' offer-a ', '2'), googleRow('OFFER-A', '3'), googleRow('legacy-a', '1'),
      googleRow(' sku-a ', '1'), googleRow('source-a', '1'), googleRow('STK123', '1')],
    more: 0
  }))
  const ads = await googleProductBreakdown(request, query)
  expect(query.mock.calls[0]).toEqual([expect.stringContaining('FROM shopping_performance_view')])
  const result = mergeCampaignFeedProducts(request, feed, ads)
  expect(result).toMatchObject({
    clickSource: 'google_shopping_performance', status: 'ready',
    items: [{ productId: 'product-a', matchedFeed: true, matchedAds: true, clicks: 9,
      impressions: 180, conversions: 3, ctr: 5 }],
    summary: { totalProductSpend: 7.2 }
  })
})

it('rejects incomplete, foreign-account and empty Google results', async () => {
  for (const result of [
    { more: 1, rows: [googleRow('a', '1')] },
    { more: 0, rows: [{ ...googleRow('a', '1'), customer: { id: '99' } }] },
    { more: 0, rows: [] }
  ]) {
    expect(await googleProductBreakdown(request, async () => result)).toBeNull()
  }
})

it('parses Meta IDs with or without a title and keeps ads visible before the first sync', async () => {
  const metadata = { account_id: '11', campaign_id: '22', account_currency: 'AUD',
    date_start: request.startDate, date_stop: request.endDate, clicks: '4', impressions: '50', spend: '2.01' }
  const read = vi.fn().mockResolvedValue([
    { ...metadata, product_id: 'STK123, 2026 Sportage, demo trim', actions: [
      { action_type: 'lead', value: '2' }, { action_type: 'offsite_conversion.fb_pixel_lead', value: '2' },
      { action_type: 'link_click', value: '9' }
    ] },
    { ...metadata, product_id: 'STK456', clicks: '0', actions: [] }
  ])
  const ads = await metaCampaignProducts(request, read)
  expect(read).toHaveBeenCalledWith('insights', expect.objectContaining({ breakdowns: 'product_id', limit: '500' }))
  const result = mergeCampaignFeedProducts(request, { status: 'linked_unsynced', rows: [], syncedAt: null }, ads)
  expect(result).toMatchObject({
    status: 'partial', clickStatus: 'ready', feedStatus: 'linked_unsynced',
    summary: { totalInFeedDuringPeriod: null, activeAtPeriodEnd: null, droppedOffCount: null, totalProductClicks: 4 },
    items: [
      { productId: 'STK123', name: '2026 Sportage, demo trim', matchedFeed: false, conversions: 2 },
      { productId: 'STK456', name: 'STK456', clicks: 0 }
    ]
  })
  const unsupported = vi.fn().mockRejectedValue(new Error('unsupported'))
  expect(await metaCampaignProducts(request, unsupported)).toBeNull()
})

it('keeps unobserved evidence null and attaches matched VDP views and enquiries', () => {
  const views = matchVdpViews([product], [
    { pageUrl: 'https://inventory.example.test/vehicle/a?ref=demo', stockId: null },
    { pageUrl: null, stockId: ' stk123 ' },
    { pageUrl: 'https://other.example.test/vehicle/a', stockId: null }
  ])
  const result = mergeCampaignFeedProducts(request, feed, null, views, new Map([['product-a', 3]]))
  expect(result).toMatchObject({
    status: 'partial', clickStatus: 'unavailable', vdpViewsAvailable: true,
    items: [{ clicks: null, vdpViews: 2, enquiries: 3 }],
    summary: { totalVdpViews: 2, totalEnquiries: 3, totalProductClicks: null,
      totalProductImpressions: null, totalProductSpend: null, droppedOffWithClicksCount: null }
  })
  expect(matchVdpViews([product], [])).toBeNull()
})

it('keeps ambiguous ad IDs separate and computes totals before ranking and capping items', async () => {
  const rows = Array.from({ length: 250 }, (_, index) => ({
    ...product, productId: `product-${index}`, availability: 'removed' as const, deletedAt: request.endDate
  }))
  const ads = await googleProductBreakdown(request, async () => ({ more: 0, rows: [googleRow('offer-a', '7')] }))
  const result = mergeCampaignFeedProducts(request, { ...feed, rows }, ads)
  expect(result.items).toHaveLength(250)
  expect(result.items.every(item => item.droppedOffDuringPeriod && !item.matchedAds)).toBe(true)
  expect(result.summary).toMatchObject({ droppedOffCount: 250, totalProductClicks: 7 })
})
