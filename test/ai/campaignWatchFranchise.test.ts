import { createHmac } from 'node:crypto'
import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readReportFranchise } from '~~/server/utils/driveagent/reportFranchise'
import { listReportClients } from '~~/server/utils/ai/tools/clientReportDirectory'
import type { ToolContext } from '~~/server/utils/ai/toolContext'

const provider = vi.hoisted(() => ({ link: vi.fn(), fetch: vi.fn() }))
vi.mock('~~/server/utils/db', () => ({ queryOneFresh: provider.link }))
vi.mock('~~/server/utils/ai/marketing/readScope', () => ({}))

const clientId = 'aaaa0000-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const dealerId = 'bbbb0000-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const link = { dealerId, dealerCode: 'dealer_Code-9' }
const origin = 'https://franchise.driveagent.example'
const secret = 'é'.repeat(16)
const linkEnv = {
  DRIVEAGENT_FRANCHISE_API_ORIGIN: origin + '/',
  DRIVEAGENT_FRANCHISE_READ_SECRET: secret
}
const unavailable = { status: 'unavailable', oemCodes: [] }
const unmapped = { status: 'unmapped', oemCodes: [] }

function eventFor(env: Record<string, unknown>): H3Event {
  return { context: { cloudflare: { env } } } as unknown as H3Event
}

const event = eventFor(linkEnv)
const ctx = { event, userId: 'actor' } as ToolContext
const args = { clientId, query: '', limit: 1, campaignWatchBrands: true }

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', provider.fetch)
  provider.link.mockResolvedValue(link)
  provider.fetch.mockImplementation(async () => Response.json({ status: 'matched', oemCodes: ['ford'] }))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Campaign Watch franchise', () => {
  it('signs the exact dealer id, code and timestamp with the UTF-8 HMAC secret', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1796896800999)
    const timestamp = '1796896800'
    const signature = createHmac('sha256', secret)
      .update(['xeroflow-franchise-read.v1', timestamp, dealerId, link.dealerCode].join('.'), 'utf8')
      .digest('hex')

    await expect(readReportFranchise(event, clientId)).resolves.toEqual({ status: 'mapped', oemCodes: ['ford'] })
    expect(provider.link).toHaveBeenCalledWith(expect.stringContaining('driveagent_bridge_links'), [clientId])
    expect(provider.fetch).toHaveBeenCalledExactlyOnceWith(
      origin + '/api/internal/xeroflow/dealer-franchise?dealerId=' + dealerId + '&dealerCode=' + link.dealerCode,
      {
        method: 'GET',
        headers: {
          'X-XeroFlow-Timestamp': timestamp,
          'X-XeroFlow-Signature': 'v1=' + signature,
          'Accept': 'application/json'
        },
        redirect: 'manual',
        cache: 'no-store',
        signal: expect.any(AbortSignal)
      }
    )
  })

  it('keeps the provider order, discards invalid codes and caps output at 32 unique codes', async () => {
    const additional = Array.from({ length: 35 }, (_, index) => 'make_' + index)
    provider.fetch.mockResolvedValueOnce(Response.json({
      status: 'matched', oemCodes: ['ford', 'kia', 'ford', '', 'a.b', 71, 'a'.repeat(81), ...additional]
    }))
    await expect(readReportFranchise(event, clientId)).resolves.toEqual({
      status: 'mapped', oemCodes: ['ford', 'kia', ...additional.slice(0, 30)]
    })
  })

  it('reads the local process environment when the Cloudflare context is absent', async () => {
    vi.stubEnv('DRIVEAGENT_FRANCHISE_API_ORIGIN', origin)
    vi.stubEnv('DRIVEAGENT_FRANCHISE_READ_SECRET', secret)
    await expect(readReportFranchise({ context: {} } as H3Event, clientId))
      .resolves.toEqual({ status: 'mapped', oemCodes: ['ford'] })
  })

  it('does not call DriveAgent for a confirmed unlinked client or a failed bridge read', async () => {
    provider.link.mockResolvedValueOnce(null)
    await expect(readReportFranchise(eventFor({}), clientId)).resolves.toEqual(unmapped)
    provider.link.mockRejectedValueOnce(new Error('bridge unavailable'))
    await expect(readReportFranchise(event, clientId)).resolves.toEqual(unavailable)
    expect(provider.fetch).not.toHaveBeenCalled()
  })

  it.each([undefined, 'a'.repeat(31), ' '.repeat(32), 42])('rejects an invalid secret (%j) without fetching', async (value) => {
    await expect(readReportFranchise(eventFor({ ...linkEnv, DRIVEAGENT_FRANCHISE_READ_SECRET: value }), clientId))
      .resolves.toEqual(unavailable)
    expect(provider.fetch).not.toHaveBeenCalled()
  })

  it.each([
    undefined, 'http://driveagent.example', 'https://user:pass@driveagent.example',
    'https://driveagent.example/path', 'https://driveagent.example?', 'https://driveagent.example#',
    'https://127.0.0.1', 'https://127.1', 'https://0x7f000001', 'https://[::1]',
    'https://169.254.169.254', 'https://192.168.1.5', 'https://8.8.8.8',
    'https://localhost', 'https://dealer.localhost', 'https://dealer.internal', 'https://router.home.arpa'
  ])('rejects an invalid origin (%j) without fetching', async (value) => {
    await expect(readReportFranchise(eventFor({ ...linkEnv, DRIVEAGENT_FRANCHISE_API_ORIGIN: value }), clientId))
      .resolves.toEqual(unavailable)
    expect(provider.fetch).not.toHaveBeenCalled()
  })

  it.each([
    { ...link, dealerId: 'invalid-id' },
    { ...link, dealerCode: 'a&b' },
    { ...link, dealerCode: 'x'.repeat(101) },
    { ...link, dealerCode: null }
  ])('rejects invalid bridge identifiers without fetching', async (row) => {
    provider.link.mockResolvedValueOnce(row)
    await expect(readReportFranchise(event, clientId)).resolves.toEqual(unavailable)
    expect(provider.fetch).not.toHaveBeenCalled()
  })

  it.each([302, 401, 403, 404, 503])('fails closed when DriveAgent returns %i', async (status) => {
    provider.fetch.mockResolvedValueOnce(new Response('failure', { status, headers: { Location: 'https://elsewhere.example' } }))
    await expect(readReportFranchise(event, clientId)).resolves.toEqual(unavailable)
    expect(provider.fetch).toHaveBeenCalledOnce()
  })

  it('fails closed on timeout and configures a four-second signal', async () => {
    const controller = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal)
    provider.fetch.mockImplementationOnce(async (_url: string, { signal }: RequestInit) => {
      controller.abort(new DOMException('Timeout', 'TimeoutError'))
      signal?.throwIfAborted()
      return Response.json({ status: 'matched', oemCodes: ['ford'] })
    })
    await expect(readReportFranchise(event, clientId)).resolves.toEqual(unavailable)
    expect(timeout).toHaveBeenCalledExactlyOnceWith(4000)
  })

  it('cancels a response that exceeds 8 KB even without a content length', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4096))
        controller.enqueue(new Uint8Array(4097))
      },
      cancel
    })
    provider.fetch.mockResolvedValueOnce(new Response(body))
    await expect(readReportFranchise(event, clientId)).resolves.toEqual(unavailable)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each([
    '{invalid',
    '{"status":"matched","oemCodes":[]}',
    '{"status":"matched","oemCodes":[null,false,"?"]}',
    '{"status":"not_found","oemCodes":["ford"]}',
    '{"status":"matched","oemCodes":"ford"}'
  ])('fails closed for an invalid or unmatched response (%s)', async (body) => {
    provider.fetch.mockResolvedValueOnce(new Response(body))
    await expect(readReportFranchise(event, clientId)).resolves.toEqual(unavailable)
  })

  it('runs from the staff directory only after an exact match and explicit request', async () => {
    const listClients = vi.fn().mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: dealerId, name: 'Other' }])
      .mockResolvedValue([{ id: clientId, name: 'Scoped Ford' }])
    await listReportClients(args, ctx, { listClients })
    await listReportClients(args, ctx, { listClients })
    await listReportClients({ ...args, campaignWatchBrands: false }, ctx, { listClients })
    expect(provider.link).not.toHaveBeenCalled()
    expect(provider.fetch).not.toHaveBeenCalled()
    await expect(listReportClients(args, ctx, { listClients })).resolves.toMatchObject({
      ok: true,
      data: { actorId: 'actor', clients: [{ clientId, name: 'Scoped Ford', campaignWatchFranchise: {
        status: 'mapped', oemCodes: ['ford']
      } }] }
    })
    expect(provider.link).toHaveBeenCalledOnce()
    expect(provider.fetch).toHaveBeenCalledOnce()
  })
})
