import type { H3Event } from 'h3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { synchronizeCatalogSource } from '../../../../server/utils/crm/catalogSourceService'

const { queryOne, query, transaction } = vi.hoisted(() => ({
  queryOne: vi.fn(),
  query: vi.fn(),
  transaction: vi.fn()
}))

vi.mock('~~/server/utils/db', () => ({
  queryOne,
  queryOneFresh: queryOne,
  queryRows: vi.fn(),
  transaction
}))

const source = { id: 'source-fixture', client_id: 'client-fixture', source_type: 'dealer_feed', status: 'active' }
const event = {
  context: {
    cloudflare: {
      env: { DEALER_FEEDS_ENABLED: 'true', SOCIAL_DASHBOARD_SERVICE_SECRET: 'fixture-secret' }
    }
  }
} as unknown as H3Event
const vehicles = Array.from({ length: 100 }, (_, index) => ({ id: `fixture-vehicle-${index}` }))

function servePages(...responses: Array<Response | { total: unknown, items: readonly unknown[], ok?: boolean }>) {
  queryOne.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT actor.email')) return { email: 'operator@example.test' }
    if (sql.includes('FROM client_feed_links')) {
      return {
        client_id: source.client_id,
        provider_id: 'social-dashboard',
        external_org_id: 'org-fixture',
        seller_refs: ['seller-fixture']
      }
    }
    if (sql.includes('integration_configs')) return { settings: { baseUrl: 'https://inventory.example.test' } }
    if (sql.includes('crm_catalog_sources')) return source
    throw new Error('Unexpected lookup')
  })
  transaction.mockImplementation(callback => callback({ query }))
  query.mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('SELECT 1 FROM crm_catalog_sources source') && !sql.includes('FOR UPDATE')) return { rows: [] }
    if (sql.includes('INSERT INTO crm_products')) {
      const items = JSON.parse(String(params[2])) as Array<{ source_product_id: string }>
      return { rows: items.map(item => ({ id: item.source_product_id, ...item })) }
    }
    return { rows: [{ id: 'fixture-row' }] }
  })
  const fetchFixture = vi.fn<typeof fetch>(async () => {
    const response = responses.shift()
    if (!response) throw new Error('Unexpected page request')
    return response instanceof Response ? response : Response.json(response)
  })
  vi.stubGlobal('fetch', fetchFixture)
  return fetchFixture
}

function sync() {
  return synchronizeCatalogSource(event, source.client_id, source.id, null, { daily: true })
}

function upsertedItems() {
  const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO crm_products'))
  return JSON.parse(String(insert?.[1][2]))
}

function expectNoRemovals() {
  expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE crm_products'))).toBe(false)
}

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

describe('Dealer Feed catalog synchronization', () => {
  it('deduplicates a boundary overlap, uses the later fields and suppresses removals', async () => {
    const fetchFixture = servePages(
      { total: 102, items: vehicles },
      { total: 102, items: [{ ...vehicles[99], price: 123 }, { id: 'fixture-new' }] }
    )

    await expect(sync()).resolves.toMatchObject({ fetched: 101, upserted: 101, removed: 0 })
    expect(upsertedItems()).toHaveLength(101)
    expect(upsertedItems().filter((item: { source_product_id: string }) => item.source_product_id === vehicles[99]!.id))
      .toMatchObject([{ price: 123 }])
    expect(fetchFixture.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).offset)).toEqual([0, 100])
    expect(fetchFixture.mock.calls.every(([, init]) => init?.redirect === 'manual')).toBe(true)
    expectNoRemovals()
    expect(query.mock.calls).toContainEqual([
      expect.stringContaining('SET status = \'succeeded\''),
      ['client-fixture', 'fixture-row', 101, 101, 0, expect.stringContaining('overlapping pages')]
    ])
  })

  it('uses raw seller-scoped offsets beyond the upstream validation window', async () => {
    const total = 501
    const pages = Array.from({ length: 6 }, (_, page) => ({
      total,
      items: Array.from({ length: page === 5 ? 1 : 100 }, (_, index) => ({ id: `later-fixture-${page}-${index}` }))
    }))
    const fetchFixture = servePages(...pages)

    await expect(sync()).resolves.toMatchObject({ fetched: total, upserted: total, removed: 1 })
    expect(fetchFixture.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual(
      pages.map((_, page) => ({
        filters: { onlyActive: true, sellerIds: ['seller-fixture'] },
        limit: 100,
        offset: page * 100
      }))
    )
  })

  it('accepts numeric and fallback identities on a later page and retires only absent identities', async () => {
    servePages(
      { total: 104, items: vehicles },
      {
        total: 104,
        items: [
          { id: 42 },
          { id: '   ', vehicleId: ' alternate-fixture ' },
          { id: null, vin: ' VIN-FIXTURE ' },
          { id: false, stockNumber: ' STOCK-FIXTURE ' }
        ]
      }
    )

    await expect(sync()).resolves.toMatchObject({ fetched: 104, upserted: 104, removed: 1 })
    expect(upsertedItems().slice(-4)).toMatchObject([
      { source_product_id: '42' },
      { source_product_id: 'alternate-fixture' },
      { source_product_id: 'VIN-FIXTURE', vin: 'VIN-FIXTURE' },
      { source_product_id: 'STOCK-FIXTURE', stock_id: 'STOCK-FIXTURE' }
    ])
    expect(query.mock.calls).toContainEqual([
      expect.stringContaining('source_product_id <> ALL'),
      [source.client_id, source.id, [...vehicles.map(item => item.id), '42', 'alternate-fixture', 'VIN-FIXTURE', 'STOCK-FIXTURE']]
    ])
  })

  it.each([
    ['missing or malformed product identity', 101, { total: 101, items: [{ id: ' ', vin: '', stock_number: null }] }],
    ['missing or malformed product identity', 101, { total: 101, items: [{ id: { unexpected: true } }] }],
    ['missing or malformed product identity', 101, { total: 101, items: [{ id: 'x'.repeat(513) }] }],
    ['duplicate product identity on page', 102, { total: 102, items: [{ id: 7 }, { id: ' 7 ' }] }],
    ['pagination stalled', 200, { total: 200, items: [...vehicles].reverse() }],
    ['pagination stalled', 101, { total: 101, items: [vehicles[99]] }],
    ['incomplete inventory snapshot', 103, { total: 103, items: [{ id: 'short-page-fixture' }] }],
    ['incomplete inventory snapshot', 101, { total: 104, items: [{ id: 'changed-total-fixture' }] }],
    ['incomplete inventory snapshot', 101, { total: '101', items: [{ id: 'malformed-total-fixture' }] }],
    ['provider read failed', 101, { total: 101, items: [{ id: 'error-fixture' }], ok: false }],
    ['provider read failed', 101, new Response('sensitive upstream error', { status: 503 })],
    ['provider read failed', 101, Response.redirect('https://different.example.test')]
  ] as const)('fails closed at the second page for %s', async (message, total, response) => {
    const fetchFixture = servePages({ total, items: vehicles }, response)

    await expect(sync()).rejects.toMatchObject({ statusCode: 502, statusMessage: expect.stringContaining(message) })
    expect(fetchFixture).toHaveBeenCalledTimes(2)
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO crm_products'))).toBe(false)
    expectNoRemovals()
    expect(query.mock.calls).toContainEqual([
      expect.stringContaining('SET status = \'failed\', error_message'),
      [source.client_id, 'fixture-row', expect.stringContaining(message)]
    ])
  })

  it('rejects inventory above the page cap before fetching another page', async () => {
    const fetchFixture = servePages({ total: 10_001, items: vehicles })

    await expect(sync()).rejects.toMatchObject({ statusCode: 502, statusMessage: expect.stringContaining('incomplete inventory snapshot') })
    expect(fetchFixture).toHaveBeenCalledTimes(1)
    expectNoRemovals()
  })
})
