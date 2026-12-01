import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { consumeMcpRequestClaim } from '../../server/utils/ai/mcp/requestClaim'
import { digestMcpRequestBody, MCP_REQUEST_AUDIENCE, signMcpRequestClaim } from '../../shared/utils/mcpRequestClaim'
import { marketingBridgeTools, resolveOwnerBridgeMcpExecutions, runBridgeTool } from '../../server/utils/ai/mcp/bridgeTools'
import type { ToolContext } from '../../server/utils/ai/toolContext'
import type { McpProjectionContext } from '../../server/utils/ai/mcp/project'
import type { LeadTransactionClient } from '../../server/utils/leads/db'

const clientId = randomUUID()
const userId = randomUUID()
const binding = randomBytes(32).toString('hex')
const context = () => ({
  event: { context: { cloudflare: { env: { DRIVEAGENT_BRIDGE_HMAC_SECRET: binding } } } },
  source: 'mcp', userId, clientScope: clientId,
  mcpScopes: ['mcp:read', 'mcp:write'],
  assistantScope: { clientAccessMode: 'assigned', assignedClientIds: [clientId] }
} as unknown as ToolContext)

const mocks = vi.hoisted(() => ({ fresh: vi.fn(), freshOne: vi.fn(), query: vi.fn(), health: vi.fn(), configure: vi.fn() }))
vi.mock('../../server/utils/ai/mcp/staffAuthority', () => ({ resolveMcpStaffContext: mocks.fresh }))
vi.mock('../../server/utils/db', async original => ({
  ...await original<typeof import('../../server/utils/db')>(),
  queryOneFresh: mocks.freshOne,
  transactionWithoutRetry: (callback: (db: LeadTransactionClient) => unknown) => callback({ query: mocks.query })
}))
vi.mock('../../server/utils/driveagent/management', async original => ({
  ...await original<typeof import('../../server/utils/driveagent/management')>(),
  bridgeHealth: mocks.health, configureBridge: mocks.configure
}))

await Promise.all([import('../../server/utils/ai/marketing/departmentAuthority'), import('../../server/utils/ai/marketing/departmentFeedOperations')])

describe('scoped bridge tool execution', () => {
  it('admits fresh assigned Marketing staff and verified owners, rejects cross-client and revoked access', async () => {
    const staff = context()
    const config = { clientId, dealerId: randomUUID(), dealerCode: 'fixture', domain: 'dealer.invalid', trackingSiteId: randomUUID(), apply: true }
    mocks.fresh.mockResolvedValue({ ...staff, permissionGroups: ['MARKETING_MANAGEMENT'], marketingCapabilities: ['department_management'], mcpStaffAuthority: 'fresh' })
    mocks.freshOne.mockImplementation(async (sql: string) => sql.includes('team_members') ? { id: userId, email: 'fixture' } : { id: clientId })
    mocks.health.mockResolvedValue({ events: 1, nextStep: 'Monitor recent activity.' })
    mocks.configure.mockResolvedValue({ status: 'linked' })
    const read = marketingBridgeTools.find(tool => tool.name === 'marketing_verify_driveagent_bridge')!
    const result = await read.handler({ clientId }, staff)
    expect(result).toEqual({ ok: true, data: { events: 1, nextStep: 'Monitor recent activity.', signingConfigured: true } })
    expect(JSON.stringify(result)).not.toContain(binding)
    expect((await read.handler({ clientId: randomUUID() }, staff)).ok).toBe(false)
    expect((await runBridgeTool('marketing_configure_driveagent_bridge', config, { ...staff, mcpScopes: ['mcp:read'] })).ok).toBe(false)
    expect(mocks.configure).not.toHaveBeenCalled()
    expect((await runBridgeTool('marketing_configure_driveagent_bridge', config, staff)).ok).toBe(true)
    mocks.fresh.mockResolvedValue({ ...staff, permissionGroups: [], marketingCapabilities: [], mcpStaffAuthority: 'fresh' })
    expect((await read.handler({ clientId }, staff)).ok).toBe(false)

    const owner = context()
    const tool = 'owner_configure_driveagent_bridge'
    const entry = resolveOwnerBridgeMcpExecutions({ governanceBypass: true } as McpProjectionContext).find(t => t.name === tool)!
    const body = { userId, tool, args: config }
    const signingSecret = randomBytes(32).toString('hex')
    const path = '/api/internal/mcp/call'
    const claim = await signMcpRequestClaim({
      uid: userId, scope: ['mcp:read', 'mcp:write'], godMode: true, audience: MCP_REQUEST_AUDIENCE,
      method: 'POST', path, toolName: tool, bodyDigest: await digestMcpRequestBody(body)
    }, signingSecret)
    await consumeMcpRequestClaim(owner.event, claim, userId, { signingSecret, body, method: 'POST', path, scopeHeader: undefined, consumeNonce: async () => true })
    mocks.query.mockResolvedValue({ rows: [{ id: userId }] })
    expect((await entry.executeMutation!(config, owner, { query: mocks.query })).ok).toBe(true)
    expect(mocks.configure).toHaveBeenCalledTimes(2)
    mocks.query.mockResolvedValue({ rows: [] })
    await expect(entry.executeMutation!(config, owner, { query: mocks.query })).rejects.toThrow('Bridge configuration could not be applied')
    expect(mocks.configure).toHaveBeenCalledTimes(2)
  })
})
