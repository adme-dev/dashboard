import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, type H3Event } from 'h3'
import { clientScopeSql, type MarketingReadScope } from '~~/server/utils/ai/marketing/readScope'
import { digestMcpRequestBody, MCP_REQUEST_AUDIENCE, signMcpRequestClaim } from '~~/shared/utils/mcpRequestClaim'

const db = vi.hoisted(() => ({
  queryOneFresh: vi.fn(), queryRowsFresh: vi.fn(), execute: vi.fn(),
  queryOne: vi.fn(), queryRows: vi.fn(), transaction: vi.fn()
}))
const edges = vi.hoisted(() => ({
  owner: vi.fn(), staff: vi.fn(), nonce: vi.fn(), localCall: vi.fn(),
  readFranchise: vi.fn(), loadCreative: vi.fn(), loadCampaign: vi.fn(), loadAd: vi.fn(), loadTerms: vi.fn()
}))
vi.mock('~~/server/utils/db', async importOriginal => ({
  ...await importOriginal<typeof import('~~/server/utils/db')>(),
  ...db
}))
vi.mock('~~/server/utils/godMode/authority', async importOriginal => ({
  ...await importOriginal<typeof import('~~/server/utils/godMode/authority')>(),
  resolveGodModeAuthority: edges.owner
}))
vi.mock('~~/server/utils/ai/mcp/staffAuthority', () => ({ resolveMcpStaffContext: edges.staff }))
vi.mock('~~/server/utils/driveagent/reportFranchise', () => ({ readReportFranchise: edges.readFranchise }))
vi.mock('~~/server/utils/ai/marketing/campaignReads', () => ({
  readCampaignAnalytics: edges.loadCampaign,
  readLeadAttribution: vi.fn(async () => ({ totalSubmissions: 0, campaignAttributed: 0, adAttributed: 0 }))
}))
vi.mock('~~/server/utils/ai/marketing/creativeReads', () => ({ readCreativeText: edges.loadCreative }))
vi.mock('~~/server/utils/ai/marketing/adReads', () => ({
  selectScopedAdTargets: edges.loadAd,
  readAdSnapshots: vi.fn(async () => ({
    snapshotCoverage: { missingTargetCount: 0 }, rows: [], available: false
  }))
}))
vi.mock('~~/server/utils/ai/marketing/searchTermReads', () => ({ resolveScopedSearchTermTarget: edges.loadTerms }))
vi.mock('h3', async importOriginal => ({
  ...await importOriginal<typeof import('h3')>(),
  readBody: async (event: { body?: unknown }) => event.body,
  getHeader: (event: { headers?: Record<string, string> }, key: string) => event.headers?.[key],
  getMethod: () => 'POST',
  getRequestURL: (event: { path: string }) => new URL(event.path, 'https://app.example.test')
}))

const { requireClientAuth, mcpPortalReadIdentity } = await import('~~/server/utils/clientAuth')
const { projectMcpClientReportData } = await import('~~/server/utils/ai/mcp/clientPortalPolicy')
const list = (await import('~~/server/api/internal/mcp/tools.post')).default
const call = (await import('~~/server/api/internal/mcp/call.post')).default

const client = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Example Dealer' }
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const member = '11111111-1111-4111-8111-111111111111'
const row = {
  id: member, email: 'member@example.test', status: 'active',
  can_view_analytics: true, client_active: true, client_is_active: true,
  client_id: client.id, client_name: client.name, role: 'viewer', logo_url: null
}
const scope = ['mcp:read']
const signingSecret = 'test-request-signing-secret'
const serviceSecret = 'test-internal-service-secret'
const dates = { startDate: '2025-03-01', endDate: '2025-03-31' }
const expectedTools = [
  'list_report_clients', 'get_client_default_report', 'get_campaign_breakdown',
  'get_ad_breakdown', 'get_ad_creative_text', 'get_search_terms'
]
type InternalPath = '/api/internal/mcp/tools' | '/api/internal/mcp/call'

async function request(path: InternalPath, operation: Record<string, unknown> = {}, principalInBody = 'client_user') {
  const body = { userId: member, principalType: principalInBody, ...operation }
  const signature = await signMcpRequestClaim({
    uid: member, principalType: 'client_user', scope, godMode: false,
    audience: MCP_REQUEST_AUDIENCE, method: 'POST', path,
    ...(typeof operation.tool === 'string' ? { toolName: operation.tool } : {}),
    bodyDigest: await digestMcpRequestBody(body)
  }, signingSecret)
  return {
    path, body,
    headers: { 'x-mcp-secret': serviceSecret, 'x-mcp-assertion': signature },
    context: { cloudflare: { env: {
      MCP_SERVER_ENABLED: 'true',
      MCP_INTERNAL_SECRET: serviceSecret,
      MCP_REQUEST_SIGNING_SECRET: signingSecret
    } } }
  } as unknown as H3Event
}

async function invoke(tool: string, args: unknown = {}) {
  return call(await request('/api/internal/mcp/call', { tool, args, idempotencyKey: `mcp:${'a'.repeat(64)}` }))
}

beforeEach(() => {
  vi.clearAllMocks()
  db.execute.mockResolvedValue(undefined)
  db.queryOneFresh.mockImplementation(async (sql: string, values: unknown[]) => {
    if (sql.includes('god_mode_mcp_request_nonces')) {
      edges.nonce(values)
      return { jti: values[0] }
    }
    if (sql.includes('FROM client_users')) return row
    if (sql.includes('FROM agency_clients c WHERE c.id =')) return { id: client.id }
    return null
  })
  db.queryRowsFresh.mockImplementation(async (sql: string) => sql.includes('parent.id AS parent_client_id') ? [client] : [])
  vi.stubGlobal('getCookie', vi.fn(() => undefined))
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('useNitroApp', () => ({ localCall: edges.localCall }))
  edges.localCall.mockImplementation(async ({ url, context, headers }) => {
    expect(headers).not.toHaveProperty('cookie')
    expect(context[mcpPortalReadIdentity]).toEqual({ userId: member, clientId: client.id })
    const portal = await requireClientAuth({ node: { req: { __unenv__: context } }, context: {} } as unknown as H3Event)
    const route = new URL(url, 'https://app.example.test')
    const query = Object.fromEntries(route.searchParams)
    const { section, enquiryWeekday: _weekday, ...args } = query
    const base = { ...args, clientId: portal.clientId, staffNotes: 'internal marker', budget: 42, commission: 10 }
    const result = section === 'firstFigures'
      ? { ...base, state: 'hit', asOf: '2025-04-02', freshnessAsOf: '2025-04-02', channelSummaries: [] }
      : section === 'seoEditionEligibility'
        ? { ...base, template: 'six-month-seo', eligibility: 'eligible' }
        : section === 'enquiries'
          ? { ...base, filters: { enquiryWeekday: Number(_weekday) } }
          : { ...base, cover: { clientId: portal.clientId, period: dates }, channelSummaries: [] }
    return { status: 200, body: JSON.stringify(result) }
  })
})

describe('Client Portal MCP endpoints', () => {
  it('returns the exact six reads and never resolves staff authority', async () => {
    const result = await list(await request('/api/internal/mcp/tools'))
    expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual(expectedTools)
    for (const tool of result.tools) expect(tool.inputSchema.properties).not.toHaveProperty('refresh')
    expect(result.catalog).toMatchObject({ toolCount: 6, fullOwnerProjection: false })
    expect(db.queryOneFresh).toHaveBeenCalledWith(expect.stringContaining('FROM client_users'), [member])
    expect(edges.owner).not.toHaveBeenCalled()
    expect(edges.staff).not.toHaveBeenCalled()
  })

  it('provides the report workspace actor without staff capabilities', async () => {
    await expect(invoke('get_capabilities', { projection: 'reportNavigation' })).resolves.toMatchObject({
      ok: true, data: {
        identity: { id: member, principalType: 'client_user' },
        principalType: 'client_user', marketingNavigation: false, tools: []
      }
    })
    await expect(invoke('get_capabilities')).resolves.toMatchObject({ ok: false, code: 'forbidden' })
    expect(edges.staff).not.toHaveBeenCalled()
    expect(edges.owner).not.toHaveBeenCalled()
  })

  it('returns franchise codes only for an explicit client portal read of the linked client', async () => {
    edges.readFranchise.mockResolvedValue({ status: 'mapped', oemCodes: ['kia', 'ford'] })
    await expect(invoke('list_report_clients', { clientId: other, campaignWatchBrands: true }))
      .resolves.toMatchObject({ ok: false, code: 'forbidden' })
    await invoke('list_report_clients', { campaignWatchBrands: true })
    expect(edges.readFranchise).not.toHaveBeenCalled()
    await expect(invoke('list_report_clients', { clientId: client.id, campaignWatchBrands: true }))
      .resolves.toMatchObject({ ok: true, data: { clients: [{
        clientId: client.id, campaignWatchFranchise: { status: 'mapped', oemCodes: ['kia', 'ford'] }
      }] } })
    expect(edges.readFranchise).toHaveBeenCalledExactlyOnceWith(expect.anything(), client.id)
  })

  it('checks identity, analytics permission and client activity again for list and call', async () => {
    await list(await request('/api/internal/mcp/tools'))
    for (const revoked of [
      { status: 'inactive' },
      { can_view_analytics: false },
      { client_active: false },
      { email: 'proxy@PORTAL-ACCESS.LOCAL' }
    ]) {
      // Each signed request consumes its nonce first, then reads the current row.
      db.queryOneFresh.mockReset().mockImplementation(async (sql: string, values: unknown[]) =>
        sql.includes('god_mode_mcp_request_nonces') ? { jti: values[0] } : { ...row, ...revoked })
      await expect(invoke('list_report_clients')).rejects.toMatchObject({ statusCode: 403 })
      await expect(list(await request('/api/internal/mcp/tools'))).rejects.toMatchObject({ statusCode: 403 })
    }
  })

  it('rejects a signed claim and body with different principals before consuming the nonce', async () => {
    await expect(list(await request('/api/internal/mcp/tools', {}, 'staff'))).rejects.toMatchObject({ statusCode: 403 })
    expect(edges.nonce).not.toHaveBeenCalled()
    expect(edges.owner).not.toHaveBeenCalled()
  })

  it.each(['confirm_action', 'remember', 'get_tasks', 'get_capabilities', 'generate_banner_image', 'get_financial_summary', 'google_ads_plan_pause_campaign', 'marketing_get_department'])('rejects a direct call to %s', async (tool) => {
    await expect(invoke(tool)).resolves.toMatchObject({ ok: false, code: 'forbidden' })
    expect(edges.owner).not.toHaveBeenCalled()
    expect(edges.staff).not.toHaveBeenCalled()
  })

  it('returns a single dealership and audits only the principal, scope and argument keys', async () => {
    const outcome = await invoke('list_report_clients', { query: 'synthetic query', cursor: '20', limit: 10 })
    expect(outcome).toMatchObject({ ok: true, data: {
      clients: [{ ...client, clientId: client.id }], principalType: 'client_user', marketingNavigation: false,
      page: { limit: 1, hasMore: false, nextCursor: null }
    } })
    const values = db.execute.mock.calls[0]?.[1]
    expect(values.slice(0, 3)).toEqual([member, 'list_report_clients', client.id])
    expect(JSON.parse(values[3])).toEqual({ source: 'mcp', principalType: 'client_user', clientUserId: member, argKeys: ['query', 'cursor', 'limit'] })
    expect(values[3]).not.toContain('synthetic query')
  })

  it.each(expectedTools)('rejects cross-client input for %s', async (tool) => {
    await expect(invoke(tool, { clientId: other })).resolves.toMatchObject({ ok: false, code: 'forbidden' })
    await expect(invoke(tool, { clientName: 'Another Dealer' })).resolves.toMatchObject({ ok: false, code: 'forbidden' })
  })

  it.each(['overview', 'full', 'summary', 'firstFigures', 'enquiries', 'platformSignals', 'microsoft', 'seoEditionEligibility'])('runs %s through the existing Client Portal report reads', async (detail) => {
    const outcome = await invoke('get_client_default_report', { ...dates, detail, ...(detail === 'enquiries' ? { enquiryWeekday: 1 } : {}) })
    expect(outcome).toMatchObject({ ok: true, data: { client, detail } })
    expect(JSON.stringify(outcome)).not.toMatch(/staffNotes|commission|budget|internal marker/)
    expect(db.transaction).not.toHaveBeenCalled()
  })

  it.each(['overview', 'audience', 'creatives', 'preview', 'products'])('reads a portal campaign %s without issuing a session', async (campaignSection) => {
    const outcome = await invoke('get_client_default_report', {
      ...dates, detail: 'campaign', campaignSection, platform: 'meta', campaignId: '12', accountId: '34',
      ...(campaignSection === 'preview' ? { adId: '56', creativeId: '78' } : {})
    })
    expect(outcome).toMatchObject({ ok: true, data: { client, detail: 'campaign', evidence: { clientId: client.id, campaignSection } } })
    expect(JSON.stringify(outcome)).not.toMatch(/staffNotes|commission|budget|internal marker/)
  })

  it('pins breakdown scopes before any stored data read and disallows owner refresh', async () => {
    edges.loadCampaign.mockResolvedValue({ campaigns: [], total: 0 })
    edges.loadAd.mockResolvedValue({ targets: [], truncatedAtSource: false })
    edges.loadCreative.mockResolvedValue([])
    edges.loadTerms.mockResolvedValue(null)
    const tools = [
      ['get_campaign_breakdown', {}, edges.loadCampaign],
      ['get_ad_breakdown', {}, edges.loadAd],
      ['get_ad_creative_text', { platform: 'meta' }, edges.loadCreative],
      ['get_search_terms', { campaignId: '123' }, edges.loadTerms]
    ] as const
    for (const [tool, args, read] of tools) {
      await invoke(tool, { ...args, ...dates, clientName: client.name.toLowerCase() })
      expect(read).toHaveBeenCalled()
      const readScope = read.mock.calls[0]?.[0] as MarketingReadScope
      expect(readScope).toMatchObject({ clientIds: [client.id], ownerVerified: false, ownerRefreshAllowed: false, financialReadAllowed: false })
      const params: unknown[] = []
      expect(clientScopeSql(readScope, 'ms.client_id', params)).toContain('ms.client_id = ANY($1::uuid[])')
      expect(params).toEqual([[client.id]])
      await expect(invoke(tool, { ...args, refresh: true })).resolves.toMatchObject({ ok: false, code: 'forbidden' })
    }
  })

  it('strips nested financial and agency metadata while retaining delivery metrics', () => {
    expect(projectMcpClientReportData({ rows: [{ budgetAllocated: 50, budget: 80, agency_cost: 60, commissionRate: 0.1,
      grossMargin: 1, accessToken: 'synthetic secret', internal_notes: 'restricted', spend: 4, cpc: 0.9 }], crossClientSummary: {} }))
      .toEqual({ rows: [{ spend: 4, cpc: 0.9 }] })
  })
})
