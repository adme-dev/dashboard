import { getCapabilities } from '~~/server/utils/ai/tools/capabilities'
import { describe, expect, it, vi } from 'vitest'
import type { ClientPortalAccessResult } from '~~/server/utils/clientPortal/access'
import type { ClientReportPrintSources } from '~~/app/utils/clientReportPrintLoader'
import type { ToolContext } from '~~/server/utils/ai/toolContext'
import { getClientDefaultReport, type ClientDefaultReportDeps } from '~~/server/utils/ai/tools/clientDefaultReport'

const args = {
  clientId: '44c4b033-d7cf-46b9-896f-462e8d778027',
  startDate: '2026-11-01',
  endDate: '2026-11-30',
  detail: 'full' as const
}
const ctx = {
  userId: 'user-1',
  userRole: 'admin',
  userEmail: 'am@example.com',
  userName: 'Account Manager',
  event: {}
} as ToolContext
const access: ClientPortalAccessResult = {
  sessionToken: 'internal-secret-session-token',
  sessionId: 'session-1',
  expiresAt: '2026-12-04T00:00:00.000Z',
  client: { id: args.clientId, name: 'GWS Kia', logoUrl: null },
  user: { id: 'viewer-1', email: 'agency@portal-access.local', name: 'AM (Agency)', status: 'active', agencyAccess: true }
}

function sources(): ClientReportPrintSources<unknown> {
  return {
    core: { cover: { clientName: 'GWS Kia' }, channelSummaries: [] },
    dealerContext: { status: 'fulfilled', value: { recordedCalls: 21 } },
    googleCalls: { status: 'fulfilled', value: { total: 21 } },
    googlePmax: { status: 'fulfilled', value: { rows: [] } },
    googleSearch: { status: 'fulfilled', value: null },
    metaActions: { status: 'rejected', reason: new Error('private upstream error') },
    metaEngagement: null,
    metaAccount: { status: 'fulfilled', value: null },
    meta: { status: 'fulfilled', value: { rows: [] } },
    ga4All: { status: 'fulfilled', value: { mapped: true } },
    gbp: { status: 'fulfilled', value: null },
    tiktok: { status: 'fulfilled', value: null },
    firstPartyActivity: { status: 'fulfilled', value: { visitors: 2646 } },
    previousFirstParty: { status: 'fulfilled', value: null },
    previousMetaAccount: { status: 'fulfilled', value: null },
    previousMetaActions: { status: 'fulfilled', value: null },
    audience: { status: 'fulfilled', value: null },
    googleSearchAdGroups: { status: 'fulfilled', value: null },
    googleSearchKeywords: { status: 'fulfilled', value: null },
    ga4PaidSearch: { status: 'fulfilled', value: null },
    ga4PaidSearchPages: { status: 'fulfilled', value: null },
    ga4Events: { status: 'fulfilled', value: null }
  }
}

function deps(): ClientDefaultReportDeps {
  return {
    createAccess: vi.fn().mockResolvedValue(access),
    loadSources: vi.fn().mockImplementation(async (fetcher) => {
      await fetcher('/api/portal/analytics/client-report', args)
      return sources()
    }),
    fetch: vi.fn().mockResolvedValue({ ok: true })
  }
}

describe('getClientDefaultReport', () => {
  it.each(['overview', 'full'] as const)('projects weekly evidence for the exact client and dates in %s', async (detail) => {
    const dependencies = deps()
    dependencies.checkFigureScope = vi.fn().mockResolvedValue(undefined)
    const dates = { startDate: args.startDate, endDate: args.endDate }
    const cover = { clientId: args.clientId, reportingTimezone: 'Australia/Melbourne', period: dates }
    const weekly = { ...dates, clientId: args.clientId, timezone: cover.reportingTimezone,
      crmBasis: 'accepted_lead_qualified_first_per_enquiry' }
    vi.mocked(dependencies.fetch).mockImplementation(async (_session, _path, query) =>
      query.section === 'weeklyQualifiedEnquiries' ? weekly : { cover })
    vi.mocked(dependencies.loadSources).mockResolvedValue({ ...sources(), core: { cover } })
    const request = { ...args, detail }
    expect(await getClientDefaultReport(request, ctx, dependencies)).toMatchObject({
      ok: true, data: { sources: { weeklyQualifiedEnquiries: { available: true, data: weekly } } }
    })
    weekly.clientId = '317af76c-81b6-4842-83e8-7c5ea4fe21d2'
    expect(await getClientDefaultReport(request, ctx, dependencies)).toMatchObject({
      ok: true, data: { sources: { weeklyQualifiedEnquiries: { available: false, data: null } } }
    })
  })

  it.each(['overview', 'full', 'summary'] as const)('reads only the selected paid sources for a %s campaign grant', async (detail) => {
    const dependencies = deps()
    dependencies.checkFigureScope = vi.fn().mockResolvedValue(undefined)
    dependencies.readPaidGrant = vi.fn().mockResolvedValue({ admitted: true, ownerName: 'Parent Group' })
    const period = { startDate: args.startDate, endDate: args.endDate }
    vi.mocked(dependencies.fetch).mockResolvedValueOnce({
      cover: { clientId: args.clientId, period, paidCampaignReportOnly: true }
    })
    const result = await getClientDefaultReport({ ...args, detail }, ctx, dependencies)
    expect(result).toMatchObject({ ok: true, data: { detail, sources: {
      googlePmax: { available: true }, googleSearch: { available: true }, meta: { available: true },
      dealerContext: { available: false, data: null }, googleCalls: { available: false, data: null },
      tiktok: { available: false, data: null }, gbp: { available: false, data: null },
      ga4All: { available: false, data: null }, ga4Events: { available: false, data: null }
    } } })
    expect(dependencies.loadSources).not.toHaveBeenCalled()
    expect(vi.mocked(dependencies.fetch).mock.calls.map(([, path, query]) => [path.split('/').pop(), query])).toEqual([
      ['client-report', period],
      ['google-campaign-report', { ...period, channel: 'PERFORMANCE_MAX' }],
      ['google-campaign-report', { ...period, channel: 'SEARCH' }],
      ['meta-campaign-report', period]
    ])
  })

  it('rejects a grant report with a mismatched or ordinary core response', async () => {
    const dependencies = deps()
    dependencies.readPaidGrant = vi.fn().mockResolvedValue({ admitted: true, ownerName: 'Parent Group' })
    vi.mocked(dependencies.fetch).mockResolvedValueOnce({
      cover: { clientId: args.clientId, period: args, paidCampaignReportOnly: false }
    })
    expect(await getClientDefaultReport(args, ctx, dependencies)).toMatchObject({ ok: false, code: 'REPORT_SCOPE_MISMATCH' })
  })

  it('uses the scoped enquiries read on demand and verifies the returned filter', async () => {
    const dependencies = deps()
    const request = { ...args, detail: 'enquiries' as const, enquiryHour: 9 }
    const response = { ...args, filters: { enquiryHour: 9 }, current: { total: 3 } }
    vi.mocked(dependencies.fetch).mockResolvedValueOnce(response).mockResolvedValueOnce({ ...response, filters: {} })
    expect((await getClientDefaultReport(request, ctx, dependencies)).ok).toBe(true)
    expect((await getClientDefaultReport(request, ctx, dependencies)).ok).toBe(false)
    expect(dependencies.loadSources).not.toHaveBeenCalled()
  })

  it('reads just the exact selected campaign through the authorised portal', async () => {
    const dependencies = deps()
    const query = { ...args, detail: 'campaign' as const, platform: 'meta' as const, accountId: '10', campaignId: '22' }
    vi.mocked(dependencies.fetch).mockResolvedValueOnce({ ...query, daily: [] }).mockResolvedValueOnce({ ...query, campaignId: '23' })
    const report = await getClientDefaultReport(query, ctx, dependencies)
    expect(report.ok).toBe(true)
    expect(dependencies.loadSources).not.toHaveBeenCalled()
    expect((await getClientDefaultReport(query, ctx, dependencies)).ok).toBe(false)
  })

  it('forwards the products section and preserves its campaign evidence', async () => {
    const dependencies = deps()
    const query = { ...args, detail: 'campaign' as const, platform: 'google' as const,
      accountId: '11', campaignId: '22', campaignSection: 'products' as const }
    const evidence = { ...query, products: { feedStatus: 'linked_unsynced', items: [{ productId: 'synthetic-item' }] } }
    vi.mocked(dependencies.fetch).mockResolvedValueOnce(evidence)
    expect(await getClientDefaultReport(query, ctx, dependencies)).toMatchObject({ ok: true, data: { evidence } })
    expect(dependencies.fetch).toHaveBeenCalledWith(expect.any(String), '/api/portal/analytics/campaign-evidence',
      expect.objectContaining({ campaignSection: 'products', campaignId: '22' }))
  })

  it('uses audited AM authority and the shared print loader without exposing its session token', async () => {
    const dependencies = deps()
    const result = await getClientDefaultReport(args, ctx, dependencies)
    expect(result.ok).toBe(true)
    expect(dependencies.createAccess).toHaveBeenCalledWith(args, ctx)
    expect(dependencies.fetch).toHaveBeenCalledWith(
      'internal-secret-session-token',
      '/api/portal/analytics/client-report',
      args
    )
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('internal-secret-session-token')
    expect(serialized).not.toContain('private upstream error')
    expect(serialized).toContain('2646')
    expect(serialized).toContain('xeroflow_standard_client_report_print_loader')
  })

  it('keeps failed sections unavailable rather than turning them into zero', async () => {
    const result = await getClientDefaultReport({ ...args, detail: 'summary' }, ctx, deps())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const data = result.data as {
      sources: { metaActions: { available: boolean, data: unknown } }
      sectionAvailability: { metaActions: boolean }
    }
    expect(data.sources.metaActions).toEqual({ available: false, data: null })
    expect(data.sectionAvailability.metaActions).toBe(false)
  })

  it('returns every ranked paid-search page for detail=full and keeps the selected dates', async () => {
    const ranked = (start: number, count: number) => Array.from({ length: count }, (_, index) => ({
      rank: start + index,
      dimensionValue: `/p${start + index}`
    }))
    const page = (pageNumber: number, rows: Array<{ rank: number, dimensionValue: string }>, totalPages: number) => ({
      mapped: true,
      incomplete: false,
      truncated: false,
      totalRows: 101,
      matchedRows: 101,
      page: pageNumber,
      pageSize: 100,
      totalPages,
      source: 'live_ga4',
      rows
    })
    const dependencies = deps()
    dependencies.loadSources = vi.fn().mockResolvedValue({
      ...sources(),
      ga4PaidSearchPages: {
        status: 'fulfilled',
        value: {
          mapped: true,
          incomplete: false,
          truncated: false,
          totalRows: 101,
          matchedRows: 101,
          page: 1,
          pageSize: 20,
          totalPages: 6,
          rows: ranked(1, 20)
        }
      }
    })
    dependencies.fetch = vi.fn(async (_token: string, url: string, query: Record<string, unknown>) => {
      if (!String(url).includes('ga4-dimensions')) return { ok: true }
      if (query.page === 1) return page(1, ranked(1, 100), 2)
      return page(2, ranked(101, 1), 2)
    })
    const result = await getClientDefaultReport(args, ctx, dependencies)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const data = result.data as {
      sources: { ga4PaidSearchPages: { available: boolean, data: { rows: Array<{ rank: number, dimensionValue: string }>, totalPages: number, pageSize: number, incomplete: boolean, truncated: boolean, matchedRows: number } } }
    }
    expect(data.sources.ga4PaidSearchPages.available).toBe(true)
    expect(data.sources.ga4PaidSearchPages.data).toMatchObject({
      incomplete: false,
      truncated: false,
      matchedRows: 101,
      totalPages: 1,
      pageSize: 101
    })
    const paths = data.sources.ga4PaidSearchPages.data.rows.map(row => row.dimensionValue)
    expect(paths).toHaveLength(101)
    expect(new Set(paths).size).toBe(101)
    expect(paths[0]).toBe('/p1')
    expect(paths[100]).toBe('/p101')
    expect(data.sources.ga4PaidSearchPages.data.rows.map(row => row.rank)).toEqual(ranked(1, 101).map(row => row.rank))
    expect(dependencies.fetch).toHaveBeenCalledWith(
      'internal-secret-session-token',
      '/api/portal/analytics/ga4-dimensions',
      {
        startDate: args.startDate,
        endDate: args.endDate,
        scope: 'paid_search',
        dimension: 'pagePath',
        page: 1,
        pageSize: 100
      }
    )
    expect(JSON.stringify(result)).not.toContain('internal-secret-session-token')
  })

  it('keeps a failed later page incomplete and does not append a repeated or duplicate row', async () => {
    const dependencies = deps()
    dependencies.loadSources = vi.fn().mockResolvedValue({
      ...sources(),
      ga4PaidSearchPages: {
        status: 'fulfilled',
        value: {
          mapped: true,
          incomplete: false,
          totalRows: 3,
          matchedRows: 3,
          page: 1,
          pageSize: 20,
          totalPages: 2,
          rows: [{ rank: 1, dimensionValue: '/a' }]
        }
      }
    })
    dependencies.fetch = vi.fn(async (_token: string, url: string, query: Record<string, unknown>) => {
      if (!String(url).includes('ga4-dimensions')) return { ok: true }
      if (query.page === 1) {
        return {
          mapped: true,
          incomplete: false,
          totalRows: 3,
          matchedRows: 3,
          page: 1,
          pageSize: 100,
          totalPages: 2,
          rows: [
            { rank: 1, dimensionValue: '/a' },
            { rank: 2, dimensionValue: '/b' }
          ]
        }
      }
      throw new Error('page down')
    })
    const failed = await getClientDefaultReport(args, ctx, dependencies)
    expect(failed.ok).toBe(true)
    if (!failed.ok) return
    const failedData = failed.data as { sources: { ga4PaidSearchPages: { available: boolean, data: { incomplete: boolean, matchedRows: number, rows: Array<{ dimensionValue: string }> } } } }
    expect(failedData.sources.ga4PaidSearchPages.available).toBe(true)
    expect(failedData.sources.ga4PaidSearchPages.data.incomplete).toBe(true)
    expect(failedData.sources.ga4PaidSearchPages.data.matchedRows).toBe(3)
    expect(failedData.sources.ga4PaidSearchPages.data.rows.map(row => row.dimensionValue)).toEqual(['/a', '/b'])

    dependencies.fetch = vi.fn(async (_token: string, url: string, query: Record<string, unknown>) => {
      if (query.page === 1) {
        return {
          mapped: true,
          incomplete: false,
          totalRows: 3,
          matchedRows: 3,
          page: 1,
          pageSize: 100,
          totalPages: 2,
          rows: [{ rank: 1, dimensionValue: '/a' }, { rank: 2, dimensionValue: '/b' }]
        }
      }
      return {
        mapped: true,
        incomplete: false,
        totalRows: 3,
        matchedRows: 3,
        page: 2,
        pageSize: 100,
        totalPages: 2,
        rows: [{ rank: 2, dimensionValue: '/b' }]
      }
    })
    const duplicate = await getClientDefaultReport(args, ctx, dependencies)
    expect(duplicate.ok).toBe(true)
    if (!duplicate.ok) return
    const duplicateData = duplicate.data as { sources: { ga4PaidSearchPages: { data: { incomplete: boolean, rows: Array<{ dimensionValue: string }> } } } }
    expect(duplicateData.sources.ga4PaidSearchPages.data.incomplete).toBe(true)
    expect(duplicateData.sources.ga4PaidSearchPages.data.rows.map(row => row.dimensionValue)).toEqual(['/a', '/b'])
  })

  it('does not page paid-search rows for summary or for a section that is already complete', async () => {
    const dependencies = deps()
    dependencies.loadSources = vi.fn().mockResolvedValue({
      ...sources(),
      ga4PaidSearchPages: {
        status: 'fulfilled',
        value: {
          mapped: true,
          incomplete: false,
          totalRows: 4,
          matchedRows: 4,
          page: 1,
          pageSize: 20,
          totalPages: 2,
          rows: [{ rank: 1, dimensionValue: '/a' }]
        }
      }
    })
    await getClientDefaultReport({ ...args, detail: 'summary' }, ctx, dependencies)
    expect(dependencies.fetch).not.toHaveBeenCalledWith(
      expect.any(String),
      '/api/portal/analytics/ga4-dimensions',
      expect.anything()
    )

    const complete = deps()
    const payload = {
      mapped: true,
      incomplete: false,
      totalRows: 1,
      matchedRows: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      rows: [{ rank: 1, dimensionValue: '/only' }]
    }
    complete.loadSources = vi.fn().mockResolvedValue({
      ...sources(),
      ga4PaidSearchPages: { status: 'fulfilled', value: payload }
    })
    const result = await getClientDefaultReport(args, ctx, complete)
    expect(complete.fetch).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining('ga4-dimensions'), expect.anything())
    if (!result.ok) return
    const data = result.data as { sources: { ga4PaidSearchPages: { data: unknown } } }
    expect(data.sources.ga4PaidSearchPages.data).toBe(payload)
  })

  it('loads visual and audience sources for detail=full while keeping detail=summary lightweight', async () => {
    const fullDeps = deps()
    const audiencePayload = {
      models: [{ label: 'Ford Ranger 2026', views: 168 }],
      units: [],
      attribution: [{ key: 'gclid', sessions: 1363 }],
      devices: [{ key: 'mobile', sessions: 3300 }],
      trajectory: [{ month: '2026-11', googleSpend: 1512.72, metaSpend: 4718.33, googleClicks: 701, metaClicks: 8848, metaLandingPageViews: 5589 }],
      landingPageViewsResolved: true
    }
    fullDeps.loadSources = vi.fn().mockResolvedValue({
      ...sources(),
      audience: { status: 'fulfilled', value: audiencePayload }
    })

    const fullResult = await getClientDefaultReport(args, ctx, fullDeps)
    expect(fullResult.ok).toBe(true)
    expect(fullDeps.loadSources).toHaveBeenCalledWith(
      expect.any(Function),
      { startDate: args.startDate, endDate: args.endDate },
      { startDate: args.startDate, endDate: args.endDate },
      { visual: true }
    )
    if (fullResult.ok) {
      const data = fullResult.data as { sources: { audience: { available: boolean, data: unknown } } }
      expect(data.sources.audience).toEqual({ available: true, data: audiencePayload })
    }

    const summaryDeps = deps()
    const summaryResult = await getClientDefaultReport({ ...args, detail: 'summary' }, ctx, summaryDeps)
    expect(summaryResult.ok).toBe(true)
    expect(summaryDeps.loadSources).toHaveBeenCalledWith(
      expect.any(Function),
      { startDate: args.startDate, endDate: args.endDate },
      { startDate: args.startDate, endDate: args.endDate },
      { visual: false }
    )
  })

  it('fails closed when agency portal access is rejected', async () => {
    const dependencies = deps()
    dependencies.createAccess = vi.fn().mockRejectedValue(new Error('forbidden'))
    const result = await getClientDefaultReport(args, ctx, dependencies)
    expect(result.ok).toBe(false)
    expect(dependencies.loadSources).not.toHaveBeenCalled()
  })
})

it('rechecks current dealer access on every snapshot and never returns a mismatched scope', async () => {
  const d = deps()
  const input = { ...args, detail: 'firstFigures' as const }
  d.checkFigureScope = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('revoked'))
  const snapshot = { state: 'hit', clientId: args.clientId, startDate: args.startDate, endDate: args.endDate,
    asOf: '2026-12-03T04:00:00Z', freshnessAsOf: '2026-12-03T04:00:00Z', channelSummaries: [{ key: 'google_pmax', spend: 1984.9 }] }
  d.fetch = vi.fn().mockResolvedValueOnce(snapshot).mockResolvedValueOnce({ ...snapshot, endDate: '2026-12-02' })
  expect(await getClientDefaultReport(input, ctx, d)).toMatchObject({ ok: true, data: { state: 'hit', asOf: snapshot.asOf, freshnessAsOf: snapshot.freshnessAsOf } })
  expect(await getClientDefaultReport(input, ctx, d)).toMatchObject({ data: { state: 'miss' } })
  expect(await getClientDefaultReport(input, ctx, d)).toMatchObject({ ok: false })
  expect(d.fetch).toHaveBeenCalledTimes(2)
  expect(d.createAccess).toHaveBeenCalledTimes(2)
  expect(d.loadSources).not.toHaveBeenCalled()
})

it('misses a first-figures response lacking independent freshness evidence', async () => {
  const d = deps()
  d.checkFigureScope = vi.fn().mockResolvedValue(undefined)
  d.fetch = vi.fn().mockResolvedValue({ state: 'hit', clientId: args.clientId, startDate: args.startDate,
    endDate: args.endDate, asOf: '2026-07-02T00:00:00Z', channelSummaries: [] })
  expect(await getClientDefaultReport({ ...args, detail: 'firstFigures' }, ctx, d)).toMatchObject({ data: { state: 'miss' } })
})

it('uses the admitted actor for the report identity projection without loading unrelated diagnostics', async () => {
  const deps = { inspect: vi.fn(), inspectGenerationSpend: vi.fn(), inspectDataSyncRuns: vi.fn() }
  const result = await getCapabilities({ projection: 'identity' }, ctx, deps)
  expect(result).toEqual({ ok: true, data: { identity: { id: ctx.userId } } })
  expect(deps.inspect).not.toHaveBeenCalled()
  expect(deps.inspectGenerationSpend).not.toHaveBeenCalled()
  expect(deps.inspectDataSyncRuns).not.toHaveBeenCalled()
})

it('reads a dated SEO eligibility decision only after a fresh scope check', async () => {
  const d = deps()
  const input = { ...args, detail: 'seoEditionEligibility' as const }
  const gate = { clientId: args.clientId, startDate: args.startDate, endDate: args.endDate, template: 'six-month-seo' }
  d.checkFigureScope = vi.fn().mockResolvedValue(undefined)
  d.fetch = vi.fn().mockResolvedValueOnce({ ...gate, eligibility: 'eligible' }).mockResolvedValueOnce(gate)
    .mockResolvedValueOnce({ ...gate, clientId: 'different' })
  expect(await getClientDefaultReport(input, ctx, d)).toMatchObject({ ok: true, data: { eligibility: 'eligible' } })
  expect(await getClientDefaultReport(input, ctx, d)).toMatchObject({ ok: true, data: { eligibility: 'withheld' } })
  expect(await getClientDefaultReport(input, ctx, d)).toMatchObject({ ok: false })
  expect(d.checkFigureScope).toHaveBeenCalledTimes(3)
  expect(d.loadSources).not.toHaveBeenCalled()
})

it('reads only scoped overview sources, preserves partial results and rechecks permission', async () => {
  const d = deps()
  d.checkFigureScope = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
  const core = { cover: { clientId: args.clientId, period: { startDate: args.startDate, endDate: args.endDate } }, channelSummaries: [] }
  d.fetch = vi.fn(async (_token, url) => {
    if (url.endsWith('/client-report')) return core
    if (url.endsWith('/ga4-report')) return { mapped: true }
    if (url.endsWith('/gbp-report')) throw new Error('unavailable')
    return { rows: [] }
  })
  const input = { ...args, detail: 'overview' as const }
  const result = await getClientDefaultReport(input, ctx, d)
  expect(result).toMatchObject({ ok: true, data: { client: access.client, actorId: ctx.userId, detail: 'overview', core,
    sources: { gbp: { available: false, data: null }, ga4Events: { available: true, data: { rows: [] } } } } })
  expect(Object.keys((result.data as { sources: object }).sources).sort()).toEqual(
    ['dealerContext', 'googlePmax', 'googleSearch', 'meta', 'gbp', 'googleCalls', 'ga4All', 'ga4Events', 'tiktok', 'weeklyQualifiedEnquiries'].sort())
  expect(await getClientDefaultReport(input, ctx, d)).toMatchObject({ ok: false })
  expect(d.fetch).toHaveBeenCalledTimes(11)
  expect(d.loadSources).not.toHaveBeenCalled()
})
