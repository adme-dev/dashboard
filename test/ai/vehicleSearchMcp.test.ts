import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, type H3Event } from 'h3'
import { vehicleSearchMcpAccessError } from '~~/shared/reporting/vehicleSearch'
import report from '../fixtures/vehicle-search/qa-report.json'
import type { ToolContext } from '~~/server/utils/ai/toolContext'
import type { MarketingReadScope } from '~~/server/utils/ai/marketing/readScope'

const edges = vi.hoisted(() => ({
  scope: vi.fn(),
  scopedClient: vi.fn(),
  readReport: vi.fn()
}))
vi.mock('~~/server/utils/ai/marketing/readScope', async load => ({
  ...await load<typeof import('~~/server/utils/ai/marketing/readScope')>(),
  resolveMarketingReadScope: edges.scope,
  requireScopedClient: edges.scopedClient
}))
vi.mock('~~/server/utils/reporting/vehicleSearch/report', () => ({ loadVehicleSearchReport: edges.readReport }))
vi.mock('~~/server/utils/db', async load => ({
  ...await load<typeof import('~~/server/utils/db')>(),
  withVehicleSearchQaDatabase: (read: (db: object) => Promise<unknown>) => read({})
}))

const { listReportClients } = await import('~~/server/utils/ai/tools/clientReportDirectory')
const { clientDefaultReportTool, getClientDefaultReport } = await import('~~/server/utils/ai/tools/clientDefaultReport')
const site = {
  siteId: report.siteId, clientId: '00000000-0000-4000-8000-000000000582',
  dealerId: '00000000-0000-4000-8000-000000000583', dealerCode: 'example-dealer',
  hostname: 'dealer.example', clientName: 'Example Dealer'
}
const actor = '00000000-0000-4000-8000-000000000584'
const ctx: ToolContext = {
  userId: actor, userRole: 'account_manager', source: 'mcp',
  event: { context: {} } as H3Event
}
const scope: MarketingReadScope = {
  actorUserId: actor, clientIds: [site.clientId], permissionGroups: ['CLIENTS'], activeClientsOnly: true,
  ownerVerified: false, reportingGranted: false, financialReadAllowed: false, ownerRefreshAllowed: false
}
const args = { clientId: site.clientId, startDate: report.from, endDate: report.from, detail: 'vehicleSearch' as const }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('VEHICLE_SEARCH_QA', '1')
  vi.stubEnv('VEHICLE_SEARCH_QA_READER_IDS', actor)
  vi.stubEnv('VEHICLE_SEARCH_QA_BINDING', JSON.stringify(site))
  edges.scope.mockResolvedValue(scope)
  edges.scopedClient.mockResolvedValue(undefined)
  edges.readReport.mockResolvedValue(report)
})
afterEach(() => vi.unstubAllEnvs())

describe('internal vehicle search report', () => {
  it('passes the exact site and exclusive Melbourne end to the browser report service', async () => {
    const result = await getClientDefaultReport(args, ctx)
    expect(result).toEqual({ ok: true, data: {
      client: { id: site.clientId, name: site.clientName }, detail: 'vehicleSearch', vehicleSearch: report
    } })
    expect(edges.scopedClient).toHaveBeenCalledWith(scope, site.clientId)
    expect(edges.readReport).toHaveBeenCalledWith({}, site, { siteId: site.siteId, from: report.from, to: report.to },
      expect.any(Number), 'qa', null)
  })

  it('denies shared-client portal and ungranted internal identities before any report reads', async () => {
    const portal = await getClientDefaultReport(args, {
      ...ctx, userRole: 'client_user', clientScope: site.clientId,
      mcpClientPortalAuthority: { userId: actor, clientId: site.clientId, clientName: site.clientName, logoUrl: null }
    })
    expect(portal).toMatchObject({ ok: false, code: 'VEHICLE_SEARCH_PERMISSION_DENIED' })
    expect(edges.scope).not.toHaveBeenCalled()
    vi.stubEnv('VEHICLE_SEARCH_QA_READER_IDS', '')
    const ungranted = await getClientDefaultReport(args, ctx)
    expect(ungranted).toMatchObject({ ok: false, code: 'VEHICLE_SEARCH_PERMISSION_DENIED' })
    expect(edges.scopedClient).not.toHaveBeenCalled()
    expect(edges.readReport).not.toHaveBeenCalled()
  })

  it('keeps authentication failures and forbidden clients distinct without exposing detail', async () => {
    edges.scope.mockRejectedValueOnce(createError({ statusCode: 401, statusMessage: 'Fixture private detail' }))
    const failure = await getClientDefaultReport(args, ctx)
    expect(failure).toMatchObject({ ok: false, code: 'VEHICLE_SEARCH_AUTH_EXPIRED' })
    expect(JSON.stringify(failure)).not.toContain('Fixture private detail')
    expect(vehicleSearchMcpAccessError(200, failure.code)?.upstreamStatus).toBe(401)
    edges.scopedClient.mockRejectedValueOnce(createError({ statusCode: 404 }))
    const forbidden = await getClientDefaultReport(args, ctx)
    expect(forbidden).toMatchObject({ ok: false, code: 'VEHICLE_SEARCH_PERMISSION_DENIED' })
    expect(vehicleSearchMcpAccessError(200, forbidden.code)?.upstreamStatus).toBe(403)
    expect(edges.readReport).not.toHaveBeenCalled()
  })
  it('returns a sanitized unavailable result when the aggregate query fails', async () => {
    edges.readReport.mockRejectedValueOnce(new Error('Private aggregate driver detail'))
    const result = await getClientDefaultReport(args, ctx)
    expect(result).toMatchObject({ ok: false, code: 'default_report_unavailable' })
    expect(JSON.stringify(result)).not.toContain('Private aggregate driver detail')
    expect(vehicleSearchMcpAccessError(200, result.code)).toBeNull()
  })

  it('validates the inclusive MCP window at 366 days before dispatch', () => {
    const startDate = '2024-01-01'
    expect(clientDefaultReportTool.parameters.safeParse({ ...args, startDate, endDate: '2024-12-31' }).success).toBe(true)
    expect(clientDefaultReportTool.parameters.safeParse({ ...args, startDate, endDate: '2025-01-01' }).success).toBe(false)
  })

  it('keeps defensive invalid-window failures distinct from access denial', async () => {
    const result = await getClientDefaultReport({ ...args, startDate: '2024-01-01', endDate: '2025-01-01' }, ctx)
    expect(result).toMatchObject({
      ok: false, code: 'INVALID_DATE_RANGE', details: { upstreamStatus: 400 }
    })
    expect(vehicleSearchMcpAccessError(200, result.code)).toBeNull()
    expect(edges.scope).not.toHaveBeenCalled()
    expect(edges.readReport).not.toHaveBeenCalled()
  })

  it('returns actor identity for a client-scoped directory lookup', async () => {
    const result = await listReportClients({ clientId: site.clientId, query: '', limit: 1 }, ctx, {
      listClients: async () => [{ id: site.clientId, name: site.clientName }]
    })
    expect(result).toMatchObject({
      ok: true,
      data: { actorId: actor, clients: [{ clientId: site.clientId, name: site.clientName }] }
    })
  })

  it.each([401, 403])('preserves directory authorization status %i through the internal tool', async (status) => {
    const result = await listReportClients({ clientId: site.clientId, query: '', limit: 1 }, ctx, {
      listClients: async () => { throw createError({ statusCode: status, statusMessage: 'Private fixture detail' }) }
    })
    expect(result).toMatchObject({
      ok: false, code: status === 401 ? 'REPORT_DIRECTORY_AUTH_EXPIRED' : 'REPORT_DIRECTORY_PERMISSION_DENIED',
      details: { upstreamStatus: status }
    })
    expect(JSON.stringify(result)).not.toContain('Private fixture detail')
    expect(vehicleSearchMcpAccessError(200, result.code)?.upstreamStatus).toBe(status)
  })
})
