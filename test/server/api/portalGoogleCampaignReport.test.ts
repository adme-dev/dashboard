import { beforeEach, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import summary from '~~/server/api/portal/analytics/google-campaign-report.get'
import detail from '~~/server/api/portal/analytics/google-campaign-detail.get'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), db: vi.fn(), google: vi.fn() }))
vi.mock('~~/server/utils/clientAuth', () => ({ requireClientAuth: mocks.auth }))
vi.mock('~~/server/utils/db', () => ({ queryRows: mocks.db }))
vi.mock('~~/server/utils/googleAds/query', () => ({ executeGoogleAdsQuery: mocks.google }))
vi.mock('~~/server/utils/googleAiMaxConnections', () => ({ resolveGoogleReportAccountAuth: async () => ({}) }))
vi.mock('~~/server/utils/spendSync', () => ({ resolveGoogleAdsRuntimeConfig: () => ({}) }))

function event(params: string) {
  return createEvent({ url: '/?' + params, headers: {} } as Parameters<typeof createEvent>[0], { setHeader: vi.fn() } as unknown as Parameters<typeof createEvent>[1])
}
const range = 'startDate=2026-10-01&endDate=2026-10-31'
beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ clientId: 'authenticated-client', permissions: { canViewAnalytics: true } })
  mocks.db.mockResolvedValue([])
})
it.each([summary, detail])('requires portal analytics permission before any lookup', async (handler) => {
  mocks.auth.mockResolvedValue({ permissions: { canViewAnalytics: false } })
  await expect(handler(event(range))).rejects.toMatchObject({ statusCode: 403 })
  expect(mocks.db).not.toHaveBeenCalled()
})
it('uses identical authenticated scope and dates for CSV and display', async () => {
  const params = range + '&channel=SEARCH&clientId=ignored'
  await summary(event(params))
  const csv = await summary(event(params + '&format=csv'))
  expect(mocks.db.mock.calls[0]).toEqual(mocks.db.mock.calls[1])
  expect(mocks.db.mock.calls[0][1]).toEqual(['2026-10-01', '2026-10-31', 'authenticated-client', 'SEARCH'])
  expect(csv).toContain('Avg. CPC')
})
it('rejects invalid dates and unsupported channels', async () => {
  for (const q of [range + '&channel=ALL', 'startDate=2026-02-30&endDate=2026-03-02&channel=SEARCH']) {
    await expect(summary(event(q))).rejects.toMatchObject({ statusCode: 400 })
  }
  expect(mocks.db).not.toHaveBeenCalled()
})
function scope() {
  return { account_id: '1234567890', status: 'active', windows: [
    { start: '2026-10-01', end: '2026-10-31', ids: ['123'] }
  ] }
}
it('filters live detail to mapped campaigns and preserves fractional conversions', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({ more: 0, rows: [{ campaign: { id: '123', name: 'Campaign' },
    segments: { conversionActionName: 'Enquiry', externalConversionSource: 'WEBPAGE' },
    metrics: { conversions: 2.34 } }] })
  const csv = await detail(event(range + '&detail=actions&format=csv'))
  expect(mocks.google.mock.calls[0][0].query).toContain('campaign.id IN (123)')
  expect(csv).toContain('Campaign,Enquiry,WEBPAGE,2.34')
})
it.each([{ more: 1, rows: [] }, { more: 0, rows: [{ campaign: { id: '999' } }] }])('rejects partial or out-of-scope results', async (response) => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue(response)
  await expect(detail(event(range + '&detail=adGroups'))).rejects.toMatchObject({ statusCode: 502 })
})

it('keeps historical campaign scopes separate when a dealer mapping changes', async () => {
  mocks.db.mockResolvedValue([{ ...scope(), windows: [
    { start: '2026-10-01', end: '2026-10-31', ids: ['123'] },
    { start: '2026-11-01', end: '2026-11-05', ids: ['456'] }
  ] }])
  mocks.google.mockResolvedValue({ more: 0, rows: [] })
  await detail(event('startDate=2026-10-01&endDate=2026-11-05&detail=keywords'))
  const queries = mocks.google.mock.calls.map(([input]) => input.query)
  expect(queries).toHaveLength(2)
  expect(queries[0]).toContain('IN (123)\n            AND segments.date BETWEEN \'2026-10-01\' AND \'2026-10-31\'')
  expect(queries[1]).toContain('IN (456)\n            AND segments.date BETWEEN \'2026-11-01\' AND \'2026-11-05\'')
})

it('reads Search conversion actions and defaults omitted provider counts on a returned row', async () => {
  mocks.db.mockResolvedValue([scope()])
  mocks.google.mockResolvedValue({ more: 0, rows: [{ campaign: { id: '123', name: 'Sample' } }] })
  const csv = await detail(event(range + '&channel=SEARCH&detail=actions&format=csv'))
  expect(mocks.google.mock.calls[0][0].query).toContain('campaign.advertising_channel_type = \'SEARCH\'')
  expect(csv).toContain('Sample,,,0,0')
})

it('marks disconnected scopes as incomplete and refuses a partial CSV', async () => {
  mocks.db.mockResolvedValue([{ ...scope(), status: 'inactive' }])
  expect(await detail(event(range + '&detail=keywords'))).toMatchObject({ incomplete: true, rows: [] })
  await expect(detail(event(range + '&detail=keywords&format=csv'))).rejects.toMatchObject({ statusCode: 409 })
  expect(mocks.google).not.toHaveBeenCalled()
})

it.each(['Total', 'Campaign', 'Day'])('exports only the requested %s grain', async (level) => {
  const fixtures = ['Selected', 'Previous period'].flatMap(period =>
    ['Total', 'Campaign', 'Day'].map(grain => ({ period, level: grain, day: grain === 'Day' ? '2026-10-06' : null, observedDays: 1, campaign: period + '-' + grain })))
  mocks.db.mockResolvedValue(fixtures)
  const csv = await summary(event(range + '&channel=SEARCH&format=csv&level=' + level))
  expect(typeof csv).toBe('string')
  const lines = String(csv).split('\r\n').slice(1)
  expect(lines).toHaveLength(level === 'Total' ? 2 : level === 'Day' ? 31 : 1)
  if (level === 'Day') {
    expect(lines[0]).toContain('No stored campaign rows,,2026-10-01,0,')
    expect(lines[5]).toContain('Stored campaign rows,Selected-Day,2026-10-06,1,')
  }
  expect(lines.every(line => line.includes(',' + level + ','))).toBe(true)
})

it('labels a missing day covered by a receipt without inventing conversion counts', async () => {
  mocks.db.mockResolvedValueOnce([]).mockResolvedValueOnce([{ start: '2026-10-01', end: '2026-10-05' }])
  const csv = String(await summary(event(range + '&channel=SEARCH&format=csv&level=Day')))
  const lines = csv.split('\r\n')
  expect(lines[1]).toContain('linked account confirmed zero delivery,,2026-10-01,0,')
  expect(lines[6]).toContain('No stored campaign rows,,2026-10-06,0,')
  expect(lines[1]?.endsWith(',,,,,,,,')).toBe(true)
})
