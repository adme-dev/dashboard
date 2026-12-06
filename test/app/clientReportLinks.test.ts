import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

import {
  clientReportDestination,
  clientReportLinkPath,
  clientReportLinkUrl,
  isIsoCalendarDate,
  lastMonthKey,
  monthRange,
  openClientReportDeepLink,
  parseClientReportRange,
  recentReportMonthOptions
} from '../../app/utils/clientReportLinks'
import { createClientPortalAccessRequestSession } from '../../app/utils/clientPortalAccessRequest'
import { safeInternalRedirect } from '../../shared/safeInternalRedirect'

const KNOX_FORD = '4ec4a3ba-c670-4e84-8ff5-7afa8415874d'
const GWS_KIA = '44c4b033-d7cf-46b9-896f-462e8d778027'

describe('client report link helpers', () => {
  it('builds a deep link that carries the client and the inclusive range', () => {
    const range = { startDate: '2026-11-01', endDate: '2026-11-30' }
    expect(clientReportLinkPath(KNOX_FORD, range))
      .toBe(`/agency/clients/${KNOX_FORD}/report?startDate=2026-11-01&endDate=2026-11-30`)
    expect(clientReportLinkUrl('https://app.xeroflow.io/', KNOX_FORD, range))
      .toBe(`https://app.xeroflow.io/agency/clients/${KNOX_FORD}/report?startDate=2026-11-01&endDate=2026-11-30`)
  })

  it('lands on the print report for exactly the same range', () => {
    expect(clientReportDestination({ startDate: '2026-11-03', endDate: '2026-12-03' }))
      .toBe('/portal/analytics/report-print?startDate=2026-11-03&endDate=2026-12-03')
  })

  it('computes month ranges including leap years', () => {
    expect(monthRange('2026-11')).toEqual({ startDate: '2026-11-01', endDate: '2026-11-30' })
    expect(monthRange('2028-02')).toEqual({ startDate: '2028-02-01', endDate: '2028-02-29' })
    expect(monthRange('2026-13')).toBeNull()
    expect(monthRange('nope')).toBeNull()
  })

  it('defaults to last month, rolling over the year boundary', () => {
    expect(lastMonthKey(new Date(2026, 11, 3))).toBe('2026-11')
    expect(lastMonthKey(new Date(2027, 0, 15))).toBe('2026-12')
    const options = recentReportMonthOptions(new Date(2026, 11, 3), 3)
    expect(options).toEqual([
      { label: 'November 2026', value: '2026-11' },
      { label: 'October 2026', value: '2026-10' },
      { label: 'September 2026', value: '2026-09' }
    ])
  })

  it('validates real calendar dates and ordered ranges', () => {
    expect(isIsoCalendarDate('2026-02-29')).toBe(false)
    expect(isIsoCalendarDate('2028-02-29')).toBe(true)
    expect(isIsoCalendarDate('2026-1-01')).toBe(false)
    expect(parseClientReportRange({ startDate: '2026-11-01', endDate: '2026-11-30' }))
      .toEqual({ startDate: '2026-11-01', endDate: '2026-11-30' })
    expect(parseClientReportRange({ startDate: ['2026-11-03', 'x'], endDate: '2026-12-03' }))
      .toEqual({ startDate: '2026-11-03', endDate: '2026-12-03' })
    expect(parseClientReportRange({ startDate: '2026-12-01', endDate: '2026-11-01' })).toBeNull()
    expect(parseClientReportRange({ startDate: '2026-11-01' })).toBeNull()
  })
})

describe('openClientReportDeepLink', () => {
  const query = { startDate: '2026-11-01', endDate: '2026-11-30' }

  it('binds the exact dealer before opening the fixed Customer 360 overview', async () => {
    const requestAccess = vi.fn().mockResolvedValue(undefined)
    const navigate = vi.fn()
    await openClientReportDeepLink(GWS_KIA, { ...query, destination: 'enquiryProfiles', enquiryHour: '9' }, { requestAccess, navigate })
    expect(requestAccess).toHaveBeenCalledWith(GWS_KIA)
    expect(navigate).toHaveBeenCalledWith('/portal/crm?view=enquiryProfiles&startDate=2026-11-01&endDate=2026-11-30&enquiryHour=9')
  })

  it('opens portal access for the linked client before navigating to the report', async () => {
    const calls: string[] = []
    const requestAccess = vi.fn(async (id: string) => {
      calls.push(`access:${id}`)
    })
    const navigate = vi.fn((path: string) => {
      calls.push(`navigate:${path}`)
    })

    const result = await openClientReportDeepLink(GWS_KIA, query, { requestAccess, navigate })

    expect(result).toEqual({ ok: true, destination: '/portal/analytics/report-print?startDate=2026-11-01&endDate=2026-11-30' })
    expect(calls).toEqual([
      `access:${GWS_KIA}`,
      'navigate:/portal/analytics/report-print?startDate=2026-11-01&endDate=2026-11-30'
    ])
  })

  it('uses the audited access endpoint with an idempotency key', async () => {
    const send = vi.fn(async () => ({ ok: true }))
    const session = createClientPortalAccessRequestSession(send, { randomUUID: () => 'fixed-uuid' })
    const navigate = vi.fn()

    await openClientReportDeepLink(KNOX_FORD, query, { requestAccess: id => session.request(id), navigate })

    expect(send).toHaveBeenCalledWith('/api/agency/client-portal/access', {
      method: 'POST',
      body: { clientId: KNOX_FORD },
      headers: { 'Idempotency-Key': 'portal-access:fixed-uuid' }
    })
  })

  it('never navigates when access is denied (no stale client report)', async () => {
    const denied = Object.assign(new Error('Client not found'), { statusCode: 404 })
    const navigate = vi.fn()

    const result = await openClientReportDeepLink(KNOX_FORD, query, {
      requestAccess: async () => { throw denied },
      navigate
    })

    expect(result).toEqual({ ok: false, reason: 'access_failed', error: denied })
    expect(navigate).not.toHaveBeenCalled()
  })

  it('rejects malformed client ids and ranges without calling the API', async () => {
    const requestAccess = vi.fn()
    const navigate = vi.fn()

    expect(await openClientReportDeepLink('../../api', query, { requestAccess, navigate }))
      .toEqual({ ok: false, reason: 'invalid_client' })
    expect(await openClientReportDeepLink(KNOX_FORD, { startDate: '2026-11-31', endDate: '2026-12-01' }, { requestAccess, navigate }))
      .toEqual({ ok: false, reason: 'invalid_range' })
    expect(requestAccess).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe('safeInternalRedirect', () => {
  it('keeps same-origin paths with their query', () => {
    const link = `/agency/clients/${KNOX_FORD}/report?startDate=2026-11-01&endDate=2026-11-30`
    expect(safeInternalRedirect(link)).toBe(link)
  })

  it.each([
    'https://evil.example/agency',
    '//evil.example/agency',
    '/\\evil.example',
    'javascript:alert(1)',
    '/agency\n//evil',
    '',
    undefined,
    42
  ])('rejects %j', (value) => {
    expect(safeInternalRedirect(value, '/agency')).toBe('/agency')
  })
})

describe('report link wiring', () => {
  const page = readFileSync(new URL('../../app/pages/agency/client-report/[id].vue', import.meta.url), 'utf8')

  it('serves the deep link at /agency/clients/:id/report behind the portal-access role middleware', () => {
    expect(page).toContain('path: \'/agency/clients/:id/report\'')
    expect(page).toContain('middleware: [\'role-client-portal-access\']')
    expect(page).toContain('createClientPortalAccessRequestSession')
  })

  it('login honours a safe return path for password and magic-link sign-in', () => {
    const login = readFileSync(new URL('../../app/pages/auth/login.vue', import.meta.url), 'utf8')
    expect(login).toContain('safeInternalRedirect(route.query.redirect')
    expect(login).toContain('window.location.href = returnTo.value')
    const callback = readFileSync(new URL('../../server/api/auth/magic-link/callback.get.ts', import.meta.url), 'utf8')
    expect(callback).toContain('safeInternalRedirect(query.redirect')
  })

  it('only offers the copy-link button to agency viewers on the portal report', () => {
    const report = readFileSync(new URL('../../app/pages/portal/analytics/report.vue', import.meta.url), 'utf8')
    expect(report).toContain('portalUser.value?.agencyAccess ? portalUser.value.clientId : null')
    expect(report).toContain('<ClientsClientReportLinkButton')
  })
})
