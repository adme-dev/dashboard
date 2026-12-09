import { beforeEach, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import handler from '~~/server/api/cron/catalog-feed-sync.post'

const { queryRows, sync, getHeader } = vi.hoisted(() => ({
  queryRows: vi.fn(), sync: vi.fn(), getHeader: vi.fn()
}))
vi.mock('h3', async importOriginal => ({ ...await importOriginal<typeof import('h3')>(), getHeader }))
vi.mock('~~/server/utils/db', () => ({ queryRowsFresh: queryRows, queryOne: vi.fn(), transaction: vi.fn() }))
vi.mock('~~/server/utils/crm/catalogSourceService', () => ({ synchronizeCatalogSource: sync }))

const event = {
  method: 'POST', context: { cloudflare: { env: { CRON_SECRET: 'synthetic-secret' } } }
} as unknown as H3Event

beforeEach(() => {
  vi.resetAllMocks()
  getHeader.mockReturnValue('synthetic-secret')
})

it('fails closed when the cron header is missing', async () => {
  getHeader.mockReturnValue(undefined)
  await expect(handler(event)).rejects.toMatchObject({ statusCode: 401 })
  expect(queryRows).not.toHaveBeenCalled()
  expect(sync).not.toHaveBeenCalled()
})

it('uses bounded stalest-first selection and isolates errors without leaking source data', async () => {
  const oldest = { id: 'oldest', client_id: 'synthetic-client', source_type: 'feed' }
  const newer = { id: 'newer', client_id: 'synthetic-client', source_type: 'dealer_feed' }
  queryRows.mockResolvedValueOnce([oldest, newer]).mockResolvedValueOnce([{ count: 2 }])
  sync.mockRejectedValueOnce(new Error('private upstream URL')).mockResolvedValueOnce({ removed: 1 })
  const result = await handler(event)
  expect(queryRows.mock.calls[0]).toEqual([
    expect.stringMatching(/ORDER BY source\.last_synced_at ASC NULLS FIRST, source\.id[\s\S]+LIMIT \$1/), [20]
  ])
  expect(sync.mock.calls.map(call => call[2])).toEqual(['oldest', 'newer'])
  expect(result).toEqual({ selected: 2, synced: 1, skipped: 0, failed: 1, removed: 1, unprovisionedFeedLinks: 2 })
  expect(JSON.stringify(result)).not.toContain('private upstream URL')
})

it('skips already claimed work and returns stable empty summaries for repeat runs', async () => {
  queryRows.mockResolvedValueOnce([{ id: 'claimed', client_id: 'synthetic-client' }])
    .mockResolvedValueOnce([{ count: 1 }])
  sync.mockResolvedValueOnce(null)
  expect(await handler(event)).toEqual({
    selected: 1, synced: 0, skipped: 1, failed: 0, removed: 0, unprovisionedFeedLinks: 1
  })
  queryRows.mockImplementation(async (sql: string) => sql.includes('COUNT(*)') ? [{ count: 1 }] : [])
  const first = await handler(event)
  expect(first).toEqual({ selected: 0, synced: 0, skipped: 0, failed: 0, removed: 0, unprovisionedFeedLinks: 1 })
  expect(await handler(event)).toEqual(first)
})
