import { beforeEach, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import report from '~~/server/api/portal/analytics/google-campaign-report.get'
import evidence from '~~/server/api/portal/analytics/campaign-evidence.get'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), scope: vi.fn(), rows: vi.fn() }))
vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: mocks.auth }))
vi.mock('~~/server/utils/db', () => ({
  queryOneFresh: mocks.scope, queryRows: mocks.rows, queryRowsFresh: mocks.rows
}))

const clientId = '10000000-0000-4000-8000-000000000001'
const range = 'startDate=2026-11-01&endDate=2026-11-30'

function event(query: string) {
  return createEvent({ url: '/?' + query, headers: {} } as Parameters<typeof createEvent>[0],
    { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1])
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ clientId, agencyAccess: false, permissions: { canViewAnalytics: true } })
  mocks.scope.mockResolvedValue({ admitted: true, ownerName: 'Parent Group' })
  mocks.rows.mockResolvedValue([])
})

it('shares selected days with an ordinary eligible dealer and omits the previous window', async () => {
  await report(event(range + '&channel=PERFORMANCE_MAX&clientId=ignored'))
  const [sql, params] = mocks.rows.mock.lastCall!
  expect(params).toEqual(['2026-11-01', '2026-11-30', clientId, 'PERFORMANCE_MAX'])
  expect(sql).toContain('paid_campaign_report_grants')
  expect(sql).not.toContain('\'Previous period\'')
  expect(sql).toContain('ds.spend_date BETWEEN g.starts_on AND g.ends_on')
})

it.each(['2026-10-31', '2026-12-01'])('rejects an adjacent day before reading report rows', async (day) => {
  mocks.scope.mockResolvedValue({ admitted: false })
  await expect(report(event(`startDate=${day}&endDate=${day}&channel=PERFORMANCE_MAX`))).rejects.toMatchObject({ statusCode: 403 })
  expect(mocks.rows).not.toHaveBeenCalled()
})

it('denies a dealer without analytics permission before consulting grant rows', async () => {
  mocks.auth.mockResolvedValue({ clientId, permissions: { canViewAnalytics: false } })
  await expect(report(event(range + '&channel=PERFORMANCE_MAX'))).rejects.toMatchObject({ statusCode: 403 })
  expect(mocks.scope).not.toHaveBeenCalled()
})

it('withholds campaigns without an exact grant and excludes live account detail', async () => {
  const query = range + '&platform=meta&accountId=10001&campaignId=20001'
  await expect(evidence(event(query))).resolves.toMatchObject({ status: 'withheld' })
  expect(mocks.rows.mock.lastCall![0]).toContain('paid_campaign_report_grants')
  expect(mocks.rows.mock.lastCall![0]).not.toContain('access_token')
  await expect(evidence(event(query + '&campaignSection=creatives'))).resolves.toMatchObject({ status: 'withheld' })
  expect(mocks.rows).toHaveBeenCalledTimes(1)
})
