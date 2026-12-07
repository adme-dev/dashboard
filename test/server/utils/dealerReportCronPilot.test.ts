import { afterEach, expect, it, vi } from 'vitest'
import worker from '../../../workers/pages-cron/src/index'
import { runEmptyDealerReportPilot } from '../../../workers/pages-cron/src/dealer-report-pilot'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('posts only the empty dealer scope on five-minute ticks and records the trigger time', async () => {
  const fetcher = vi.fn(async () => Response.json({ ok: true, processed: 0, results: [] }))
  vi.stubGlobal('fetch', fetcher)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (work: Promise<unknown>) => pending.push(work) } as ExecutionContext
  const env = { APP_BASE_URL: 'https://example.invalid', CRON_SECRET: 'test-only' }
  for (const cron of ['0 * * * *', '*/5 * * * *']) {
    const controller = { cron, scheduledTime: 1800000 } as ScheduledController
    await worker.scheduled(controller, env, ctx)
  }
  expect(pending).toHaveLength(1)
  await Promise.all(pending)
  const dealerRequests = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('scheduled-reports'))
  expect(dealerRequests).toEqual([[
    'https://2342dfc8.agency-dashboard-6cm.pages.dev/api/cron/scheduled-reports?dealerScheduleId=00000000-0000-0000-0000-000000000000',
    { method: 'POST', headers: { 'x-cron-secret': 'test-only' }, redirect: 'manual' }
  ]])
  expect(log).toHaveBeenCalledWith('dealer-report-pilot', { scheduledTime: 1800000, status: 200, processed: 0 })
})

it('rejects missing credentials and a response from a nonempty schedule', async () => {
  const fetcher = vi.fn(async () => Response.json({ ok: true, processed: 1, results: [{}] }))
  vi.stubGlobal('fetch', fetcher)
  await expect(runEmptyDealerReportPilot(0, '')).rejects.toThrow('credential')
  expect(fetcher).not.toHaveBeenCalled()
  await expect(runEmptyDealerReportPilot(0, 'test-only')).rejects.toThrow('empty scope')
})

it('rejects a redirect without forwarding the cron credential', async () => {
  const fetcher = vi.fn(async () => Response.redirect('https://example.invalid/other', 302))
  vi.stubGlobal('fetch', fetcher)
  await expect(runEmptyDealerReportPilot(0, 'test-only')).rejects.toThrow('HTTP 302')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: 'manual' }))
})
