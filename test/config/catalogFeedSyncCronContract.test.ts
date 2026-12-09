import { readFileSync } from 'node:fs'
import { parse } from 'smol-toml'
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { ROUTES } from '../../workers/pages-cron/src/index'

const schedule = '15 * * * *'
const endpoint = '/api/cron/catalog-feed-sync'

afterEach(() => vi.unstubAllGlobals())

describe('Catalog feed sync schedule', () => {
  it('declares the hourly trigger in Wrangler', () => {
    const config = parse(readFileSync('workers/pages-cron/wrangler.toml', 'utf8')) as { triggers: { crons: string[] } }
    expect(config.triggers.crons).toContain(schedule)
  })

  it('dispatches the hourly trigger to the catalog feed sync endpoint with cron authentication', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    await worker.scheduled(
      { cron: schedule } as ScheduledController,
      { APP_BASE_URL: 'https://app.example.com', CRON_SECRET: 'test-cron-secret' },
      {} as ExecutionContext
    )

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`https://app.example.com${endpoint}`, {
      method: 'POST',
      headers: { 'x-cron-secret': 'test-cron-secret' }
    })
    expect(ROUTES[schedule]).toContain(endpoint)
  })
})
