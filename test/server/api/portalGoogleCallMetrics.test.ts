import { createEvent } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'
import handler, { mergeScopeWindows } from '~~/server/api/portal/analytics/google-call-metrics.get'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryRows } from '~~/server/utils/db'
import { executeGoogleAdsQuery } from '~~/server/utils/googleAds/query'
import { resolveGoogleReportAccountAuth } from '~~/server/utils/googleAiMaxConnections'

vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: vi.fn() }))
vi.mock('~~/server/utils/db', () => ({ queryRows: vi.fn() }))
vi.mock('~~/server/utils/googleAds/query', () => ({ executeGoogleAdsQuery: vi.fn() }))
vi.mock('~~/server/utils/googleAiMaxConnections', () => ({ resolveGoogleReportAccountAuth: vi.fn() }))
vi.mock('~~/server/utils/spendSync', () => ({ resolveGoogleAdsRuntimeConfig: () => ({ googleDeveloperToken: 'dev' }) }))

function event(query: string) {
  return createEvent({ url: '/?' + query, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1])
}
const allowed = { clientId: 'dealer', permissions: { canViewAnalytics: true } } as Awaited<ReturnType<typeof requireClientAuth>>
const source = (windows: unknown[], extra: Record<string, unknown> = {}) => ({ id: 'conn', account_id: '2371847203', status: 'active', windows, ...extra })

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(resolveGoogleReportAccountAuth).mockResolvedValue({ accessToken: 'token' })
})

it('rejects users without analytics access before any read', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue({ permissions: { canViewAnalytics: false } } as Awaited<ReturnType<typeof requireClientAuth>>)
  await expect(handler(event('startDate=2026-11-01&endDate=2026-11-30'))).rejects.toMatchObject({ statusCode: 403 })
  expect(queryRows).not.toHaveBeenCalled()
})

it('sums metrics.phone_calls for the dealer campaigns only, scoped by the authenticated client', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue(allowed)
  vi.mocked(queryRows).mockResolvedValue([source([{ start: '2026-11-01', end: '2026-11-30', ids: ['23885193765'] }])] as never)
  vi.mocked(executeGoogleAdsQuery).mockResolvedValue({ rows: [{ campaign: { id: '23885193765' }, metrics: { phoneCalls: '77' } }], more: false } as never)
  const result = await handler(event('clientId=ignored&startDate=2026-11-01&endDate=2026-11-30'))
  expect(result).toEqual({ calls: 77, campaigns: 1, complete: true })
  expect(vi.mocked(queryRows).mock.calls[0]![1]).toEqual(['2026-11-01', '2026-11-30', 'dealer'])
  const query = vi.mocked(executeGoogleAdsQuery).mock.calls[0]![0].query
  expect(query).toContain('metrics.phone_calls')
  expect(query).toContain('campaign.id IN (23885193765)')
  expect(query).toContain('BETWEEN \'2026-11-01\' AND \'2026-11-30\'')
  expect(query).not.toContain('advertising_channel_type')
})

it('marks the count incomplete when an account cannot be read or campaigns are unmapped', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue(allowed)
  vi.mocked(queryRows).mockResolvedValue([
    source([{ start: '2026-11-01', end: '2026-11-30', ids: ['1'] }]),
    source([{ start: '2026-11-01', end: '2026-11-30', ids: ['2'] }], { id: 'conn2', account_id: '3996763225' })
  ] as never)
  vi.mocked(executeGoogleAdsQuery)
    .mockResolvedValueOnce({ rows: [{ campaign: { id: '1' }, metrics: { phoneCalls: 5 } }], more: false } as never)
    .mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403 }))
  expect(await handler(event('startDate=2026-11-01&endDate=2026-11-30'))).toEqual({ calls: 5, campaigns: 1, complete: false })

  vi.mocked(queryRows).mockResolvedValue([source([{ start: '2026-11-01', end: '2026-11-30', ids: null, missingIds: true }])] as never)
  expect(await handler(event('startDate=2026-11-01&endDate=2026-11-30'))).toMatchObject({ complete: false })
})

it('returns no count when the dealer has no Google Ads campaigns', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue(allowed)
  vi.mocked(queryRows).mockResolvedValue([] as never)
  expect(await handler(event('startDate=2026-11-01&endDate=2026-11-30'))).toEqual({ calls: null, campaigns: 0, complete: true })
  expect(executeGoogleAdsQuery).not.toHaveBeenCalled()
})

it('rejects campaign rows outside the scoped IDs and non-numeric scopes', async () => {
  vi.mocked(requireClientAuth).mockResolvedValue(allowed)
  vi.mocked(queryRows).mockResolvedValue([source([{ start: '2026-11-01', end: '2026-11-30', ids: ['1'] }])] as never)
  vi.mocked(executeGoogleAdsQuery).mockResolvedValue({ rows: [{ campaign: { id: '999' }, metrics: { phoneCalls: 50 } }], more: false } as never)
  expect(await handler(event('startDate=2026-11-01&endDate=2026-11-30'))).toMatchObject({ calls: 0, complete: false })
  expect(() => mergeScopeWindows([{ start: '2026-11-01', end: '2026-11-30', ids: ['1) OR (1=1'] }])).toThrow('Invalid campaign scope')
})

it('merges adjacent months with identical campaigns into one Google query window', () => {
  expect(mergeScopeWindows([
    { start: '2026-11-01', end: '2026-11-30', ids: ['2', '1'] },
    { start: '2026-10-15', end: '2026-10-31', ids: ['1', '2'] }
  ])).toEqual({ windows: [{ start: '2026-10-15', end: '2026-11-30', ids: ['1', '2'] }], incomplete: false })
})
