import { beforeEach, expect, it, vi } from 'vitest'
import { readPlatformSource } from '~~/server/utils/reporting/platformSources'

const query = vi.hoisted(() => vi.fn())
vi.mock('~~/server/utils/db', () => ({ queryOneFresh: query }))
const dates = ['dealer', '2026-11-01', '2026-11-30', 'Australia/Brisbane'] as const
beforeEach(() => query.mockReset())

it('withholds unlinked and before-link periods', async () => {
  for (const row of [null, { linkedOn: '2026-12-02' }]) {
    query.mockResolvedValueOnce(row)
    expect(await readPlatformSource('platformSignals', ...dates)).toMatchObject({ coverage: 'unavailable', data: null })
  }
})

it('preserves receiver date scope, retry basis and partial link coverage', async () => {
  query.mockResolvedValue({ linkedOn: '2026-11-15', duplicateAttemptsOnOriginals: 3, permittedEvents: 11 })
  expect(await readPlatformSource('platformSignals', ...dates)).toMatchObject({
    coverage: 'partial', data: { duplicateAttemptsOnOriginals: 3, permittedEvents: 11 },
    duplicateTimeBasis: 'lifetime_retries_on_originals_received_in_period'
  })
  expect(query.mock.calls[0][1]).toEqual(dates)
})

it('keeps disconnected paid data separate from UET, Bing Webmaster and Clarity', async () => {
  query.mockResolvedValue({ observedDays: 0, spend: null, currency: null, clicks: null })
  expect(await readPlatformSource('microsoft', ...dates)).toMatchObject({
    paid: { status: 'unavailable', spend: null }, clarity: { status: 'unavailable' },
    uet: { status: 'unavailable' }, bingWebmaster: { status: 'unavailable' }
  })
})
