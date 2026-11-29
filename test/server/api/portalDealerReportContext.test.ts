import { createEvent } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'
import context from '~~/server/api/portal/analytics/dealer-report-context.get'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryOne } from '~~/server/utils/db'

vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: vi.fn() }))
vi.mock('~~/server/utils/db', () => ({ queryOne: vi.fn() }))
function event(query: string) {
  return createEvent({ url: '/?' + query, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1])
}
beforeEach(() => vi.resetAllMocks())
it('rejects unauthorised access before reading aggregates', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ permissions: { canViewAnalytics: false } } as Awaited<ReturnType<typeof requireClientAuth>>)
  await expect(context(event(''))).rejects.toMatchObject({ statusCode: 403 })
  expect(queryOne).not.toHaveBeenCalled()
})
it('uses the authenticated dealer and reporting timezone for every outcome', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ clientId: 'authenticated', permissions: { canViewAnalytics: true } } as Awaited<ReturnType<typeof requireClientAuth>>)
  vi.mocked(queryOne).mockResolvedValueOnce({ reporting_timezone: 'Australia/Melbourne' }).mockResolvedValueOnce({ calls: null, leads: 0, journeys: 2 })
  const result = await context(event('clientId=ignored&startDate=2026-10-01&endDate=2026-10-31'))
  expect(result).toEqual({ calls: null, leads: 0, journeys: 2 })
  expect(vi.mocked(queryOne).mock.calls.at(-1)?.[1]).toEqual(['authenticated', '2026-10-01', '2026-10-31', 'Australia/Melbourne'])
})
