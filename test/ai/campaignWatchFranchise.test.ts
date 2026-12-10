import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readReportFranchise } from '~~/server/utils/driveagent/reportFranchise'
import { listReportClients } from '~~/server/utils/ai/tools/clientReportDirectory'
import type { ToolContext } from '~~/server/utils/ai/toolContext'

const provider = vi.hoisted(() => ({
  link: vi.fn(), connect: vi.fn(), query: vi.fn(), end: vi.fn()
}))
vi.mock('~~/server/utils/db', () => ({ queryOneFresh: provider.link }))
vi.mock('~~/server/utils/ai/marketing/readScope', () => ({}))
vi.mock('pg', () => ({
  default: { Client: class {
    connect = provider.connect
    query = provider.query
    end = provider.end
  } }
}))

const clientId = 'aaaa0000-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const dealerId = 'bbbb0000-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const link = { dealerId, dealerCode: 'example' }
const event = { context: { cloudflare: { env: {
  DRIVEAGENT_REPORTS_READ_HYPERDRIVE: { connectionString: 'postgres://fixture.example/db' }
} } } } as unknown as H3Event
const ctx = { event, userId: 'actor' } as ToolContext
const args = { clientId, query: '', limit: 1, campaignWatchBrands: true }

beforeEach(() => {
  vi.resetAllMocks()
  provider.link.mockResolvedValue(link)
  provider.query.mockResolvedValue({ rows: [{ primaryCode: 'ford', extraCodes: ['ford', 'kia'] }] })
})

describe('Campaign Watch franchise', () => {
  it('reads the exact eligible bridge dealer and returns only deduplicated OEM codes', async () => {
    await expect(readReportFranchise(event, clientId)).resolves.toEqual({
      status: 'mapped', oemCodes: ['ford', 'kia']
    })
    expect(provider.link).toHaveBeenCalledWith(expect.stringContaining('driveagent_bridge_links'), [clientId])
    expect(provider.query).toHaveBeenCalledWith(expect.stringContaining('dealer_oem_brands'), [dealerId, 'example'])
    expect(provider.end).toHaveBeenCalledOnce()
  })

  it('distinguishes a verified missing link from missing binding and failed OEM reads', async () => {
    provider.link.mockResolvedValueOnce(null)
    await expect(readReportFranchise(event, clientId)).resolves.toEqual({ status: 'unmapped' })
    await expect(readReportFranchise({ context: {} } as H3Event, clientId)).resolves.toEqual({ status: 'unavailable' })
    const emptyBinding = { context: { cloudflare: { env: {
      DRIVEAGENT_REPORTS_READ_HYPERDRIVE: { connectionString: ' ' }
    } } } } as unknown as H3Event
    await expect(readReportFranchise(emptyBinding, clientId)).resolves.toEqual({ status: 'unavailable' })
    expect(provider.connect).not.toHaveBeenCalled()
    provider.query.mockRejectedValueOnce(new Error('provider down'))
    await expect(readReportFranchise(event, clientId)).resolves.toEqual({ status: 'unavailable' })
    expect(provider.end).toHaveBeenCalledOnce()
  })

  it('runs from the staff directory only after an exact match and explicit request', async () => {
    const listClients = vi.fn().mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: dealerId, name: 'Other' }])
      .mockResolvedValue([{ id: clientId, name: 'Scoped Ford' }])
    await listReportClients(args, ctx, { listClients })
    await listReportClients(args, ctx, { listClients })
    await listReportClients({ ...args, campaignWatchBrands: false }, ctx, { listClients })
    expect(provider.link).not.toHaveBeenCalled()
    await expect(listReportClients(args, ctx, { listClients })).resolves.toMatchObject({
      ok: true,
      data: { actorId: 'actor', clients: [{ clientId, name: 'Scoped Ford', campaignWatchFranchise: {
        status: 'mapped', oemCodes: ['ford', 'kia']
      } }] }
    })
    expect(provider.link).toHaveBeenCalledTimes(1)
  })
})
