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

  it('fails closed when agency portal access is rejected', async () => {
    const dependencies = deps()
    dependencies.createAccess = vi.fn().mockRejectedValue(new Error('forbidden'))
    const result = await getClientDefaultReport(args, ctx, dependencies)
    expect(result.ok).toBe(false)
    expect(dependencies.loadSources).not.toHaveBeenCalled()
  })
})
