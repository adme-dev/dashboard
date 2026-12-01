import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import type { ToolContext } from '~~/server/utils/ai/toolContext'
import { readRooftopPreview } from '~~/server/utils/ai/marketing/rooftopPreview'

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }))
vi.mock('~~/server/utils/db', () => ({ queryOneFresh: lookup }))
const clientId = '11111111-1111-4111-8111-111111111111'
const grant = { routeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', key: '9'.repeat(64),
  orgId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', location: '123', make: 'MG', seller: 'group',
  website: 'dealer.example', storeCode: '14203350364011786248' }
const env = { XEROFLOW_ROOFTOP_PREVIEW_GRANTS: JSON.stringify({ [clientId]: grant }), DEALER_FEEDS_ENABLED: 'true',
  SOCIAL_DASHBOARD_BASE_URL: 'https://socials.driveagent.io', SOCIAL_DASHBOARD_SERVICE_SECRET: 'service-fixture' }
const ctx = { userEmail: 'qa@example.test', event: { context: { cloudflare: { env } } } } as unknown as ToolContext
const result = { ok: true, matchedTotal: 2, validatedTotal: 1, invalidTotal: 1,
  invalidSummaries: [{ id: 'X2', privateData: 'do-not-return' }], invalidIssueCounts: [{ field: 'g:price', count: 1 }],
  items: [{ stock_number: 'X1', condition: 'new', price: 100, kms: 22, make: 'MG', privateData: 'do-not-return' }] }
const send = vi.fn()
beforeEach(() => {
  lookup.mockReset().mockImplementation(async (sql: string) => sql.includes('integration_configs')
    ? { settings: { baseUrl: 'https://socials.driveagent.io' } }
    : { external_org_id: grant.orgId, seller_refs: [grant.seller], default_feed_ids: [] })
  send.mockReset().mockResolvedValue(Response.json(result))
  vi.stubGlobal('fetch', send)
})
afterEach(() => vi.unstubAllGlobals())
it('uses only the approved client and route and returns a credential-free native Google preview', async () => {
  const reply = await readRooftopPreview(ctx, clientId)
  expect(reply).toMatchObject({ ok: true, data: { routeId: grant.routeId, locationId: '123', eligible: 1, excluded: 1,
    samples: [{ stockNumber: 'X1', km: 22 }], excludedSample: ['X2'] } })
  expect(JSON.stringify(reply)).not.toMatch(/do-not-return|service-fixture|999999999/)
  const [url, init] = send.mock.calls[0]!
  expect(url).toBe('https://socials.driveagent.io/api/feeds/preview')
  const body = JSON.parse(init.body)
  expect(body.filters).toEqual({ sellerIds: ['group'], makes: ['MG'], condition: ['new','demo'] })
  expect(body.validateForFeed.platformSettings.store_code).toBe('14203350364011786248')
  const source = body.validateForFeed.source
  expect(source.url).toBe('https://automatch.me/api/internal/rooftop-preview/'+grant.routeId)
  const [expiry,mac] = source.authCredentials.split('.')
  expect(mac).toBe(createHmac('sha256',grant.key).update(['rooftop-preview-v1',clientId,grant.routeId,expiry].join('\n')).digest('hex'))
})
it('denies an unbound client or missing organisation without calling the provider', async () => {
  expect(await readRooftopPreview(ctx, 'another')).toMatchObject({ok:false,code:'not_ready'})
  lookup.mockResolvedValue(null)
  expect(await readRooftopPreview(ctx, clientId)).toMatchObject({ok:false,code:'not_ready'})
  expect(send).not.toHaveBeenCalled()
})
it('denies an unexpected make or mismatching totals', async () => {
  send.mockResolvedValueOnce(Response.json({...result, items:[{...result.items[0],make:'IM'}]}))
  expect(await readRooftopPreview(ctx, clientId)).toMatchObject({ok:false,code:'unavailable'})
  send.mockResolvedValueOnce(Response.json({...result, matchedTotal:3}))
  expect(await readRooftopPreview(ctx, clientId)).toMatchObject({ok:false,code:'unavailable'})
})
