import { readFileSync } from 'node:fs'
import { parse } from 'smol-toml'
import { afterEach, expect, it, vi } from 'vitest'
import worker, { ROUTES } from '../../workers/pages-cron/src/index'

afterEach(() => vi.unstubAllGlobals())
it('dispatches checkpoint staging once on the existing five-minute schedule', async () => {
  const endpoint = '/api/cron/page-studio-checkpoint-staging'
  const config = parse(readFileSync('workers/pages-cron/wrangler.toml', 'utf8')) as { triggers: { crons: string[] } }
  expect(config.triggers.crons).toContain('*/5 * * * *')
  expect(ROUTES['*/5 * * * *']?.filter(route => route === endpoint)).toEqual([endpoint])
  expect(Object.values(ROUTES).flat().filter(route => route === endpoint)).toHaveLength(1)
  const fetch = vi.fn<typeof globalThis.fetch>(async url => (
    new URL(String(url)).pathname === '/api/cron/scheduled-reports'
      ? Response.json({ ok: true, processed: 0, results: [] })
      : Response.json({ ok: true, claimed: 0 })
  ))
  vi.stubGlobal('fetch', fetch)
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (work: Promise<unknown>) => pending.push(work) } as ExecutionContext
  await worker.scheduled({ cron: '*/5 * * * *', scheduledTime: 1800000 } as ScheduledController,
    { APP_BASE_URL: 'https://app.example.com', CRON_SECRET: 'cron-secret' }, ctx)
  await Promise.all(pending)
  expect(fetch.mock.calls.filter(([url]) => url === `https://app.example.com${endpoint}`)).toEqual([
    [`https://app.example.com${endpoint}`, { method: 'POST', headers: { 'x-cron-secret': 'cron-secret' } }]
  ])
})
