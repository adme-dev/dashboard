import { createEvent } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'
import handler from '~~/server/api/portal/analytics/first-party-activity.get'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { getFirstPartyActivityReport } from '~~/server/utils/reporting/firstPartyActivity'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { kvGet, kvPut } from '~~/server/utils/kv'

vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: vi.fn() }))
vi.mock('~~/server/utils/reporting/firstPartyActivity', () => ({ getFirstPartyActivityReport: vi.fn() }))
vi.mock('~~/server/utils/tracking/analytics-window', () => ({ resolveClientTimezone: vi.fn() }))
vi.mock('~~/server/utils/kv', () => ({ kvGet: vi.fn(async () => null), kvPut: vi.fn(async () => undefined) }))

function event(query: string) {
  return createEvent({ url: '/?' + query, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1])
}
type Client = Awaited<ReturnType<typeof requireClientAuth>>

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(kvGet).mockResolvedValue(null)
})

it('refuses dealers without analytics access before reading anything', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ clientId: 'a', permissions: { canViewAnalytics: false } } as Client)
  await expect(handler(event('startDate=2026-11-01&endDate=2026-11-30'))).rejects.toMatchObject({ statusCode: 403 })
  expect(getFirstPartyActivityReport).not.toHaveBeenCalled()
})

it('rejects invalid or over-long ranges', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ clientId: 'a', permissions: { canViewAnalytics: true } } as Client)
  await expect(handler(event('startDate=2026-11-30&endDate=2026-11-01'))).rejects.toMatchObject({ statusCode: 400 })
  await expect(handler(event('startDate=2024-01-01&endDate=2026-11-01'))).rejects.toMatchObject({ statusCode: 400 })
  expect(getFirstPartyActivityReport).not.toHaveBeenCalled()
})

it('scopes to the signed-in dealer and its reporting timezone, ignoring a clientId in the query', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ clientId: 'authenticated', permissions: { canViewAnalytics: true } } as Client)
  vi.mocked(resolveClientTimezone).mockResolvedValue('Australia/Melbourne')
  vi.mocked(getFirstPartyActivityReport).mockResolvedValue({ ok: true } as never)
  await expect(handler(event('clientId=other&startDate=2026-11-01&endDate=2026-11-30'))).resolves.toEqual({ ok: true })
  expect(resolveClientTimezone).toHaveBeenCalledWith('authenticated')
  expect(getFirstPartyActivityReport).toHaveBeenCalledWith({ clientId: 'authenticated', startDate: '2026-11-01', endDate: '2026-11-30', timezone: 'Australia/Melbourne', customer360Access: false })
})

it('allows Customer 360 figures only for full CRM dealers, matching the portal Personas views', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ clientId: 'crm', leadCaptureMode: 'full_crm', permissions: { canViewAnalytics: true } } as Client)
  vi.mocked(resolveClientTimezone).mockResolvedValue('Australia/Sydney')
  vi.mocked(getFirstPartyActivityReport).mockResolvedValue({} as never)
  await handler(event('startDate=2026-11-01&endDate=2026-11-30'))
  expect(vi.mocked(getFirstPartyActivityReport).mock.calls[0]?.[0]).toMatchObject({ customer360Access: true })
})

it('caches per signed-in dealer and period, and serves a hit without re-reading', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ clientId: 'dealer-x', permissions: { canViewAnalytics: true } } as Client)
  vi.mocked(resolveClientTimezone).mockResolvedValue('Australia/Melbourne')
  vi.mocked(getFirstPartyActivityReport).mockResolvedValue({ fresh: true } as never)
  await handler(event('startDate=2026-02-01&endDate=2026-02-28'))
  const [, key, , ttl] = vi.mocked(kvPut).mock.calls[0]!
  expect(key).toBe('report:first-party:v2:dealer-x:Australia/Melbourne:2026-02-01:2026-02-28:none')
  expect(ttl).toBe(3600)

  expect(vi.mocked(kvPut).mock.calls[0]![2]).toMatchObject({ report: { fresh: true } })

  vi.mocked(kvGet).mockResolvedValueOnce({ expiresAt: Date.now() + 60_000, report: { cached: true } })
  await expect(handler(event('startDate=2026-02-01&endDate=2026-02-28'))).resolves.toEqual({ cached: true })
  expect(getFirstPartyActivityReport).toHaveBeenCalledTimes(1)
})

it('ignores a cached entry past its own expiry even when the store still returns it', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ clientId: 'dealer-x', permissions: { canViewAnalytics: true } } as Client)
  vi.mocked(resolveClientTimezone).mockResolvedValue('Australia/Melbourne')
  vi.mocked(getFirstPartyActivityReport).mockResolvedValue({ fresh: true } as never)
  vi.mocked(kvGet).mockResolvedValueOnce({ expiresAt: Date.now() - 1, report: { stale: true } })
  await expect(handler(event('startDate=2026-11-01&endDate=2026-11-30'))).resolves.toEqual({ fresh: true })
  vi.mocked(kvGet).mockResolvedValueOnce({ stale: 'legacy v1 shape' })
  await expect(handler(event('startDate=2026-11-01&endDate=2026-11-30'))).resolves.toEqual({ fresh: true })
  expect(getFirstPartyActivityReport).toHaveBeenCalledTimes(2)
})
