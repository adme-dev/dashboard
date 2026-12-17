import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { authenticateBridge, bridgeConsent, messageSchema } from '../../server/utils/driveagent/contract'
import { normalizeBridgedAttribution } from '../../server/utils/driveagent/ingest'
import { resolveBridgedCampaign } from '../../server/utils/driveagent/campaign'
import type { LeadTransactionClient } from '../../server/utils/leads/db'
import { configureSchema } from '../../server/utils/driveagent/management'
import { marketingBridgeTools, resolveOwnerBridgeMcpExecutions, runBridgeTool } from '../../server/utils/ai/mcp/bridgeTools'
import { isWriteScopeToolName } from '../../server/utils/ai/mcp/scope'
import type { McpProjectionContext } from '../../server/utils/ai/mcp/project'
import type { ToolContext } from '../../server/utils/ai/toolContext'

describe('DriveAgent signed messages', () => {
  it('authenticates the exact body and timestamp; fails closed on configuration, format, freshness and tampering', () => {
    const key = randomBytes(32).toString('hex')
    const stamp = String(Math.floor(Date.now() / 1000))
    const body = Buffer.from('{}')
    const sig = 'v1=' + createHmac('sha256', key).update('driveagent-bridge.v1.' + stamp + '.').update(body).digest('hex')
    expect(authenticateBridge(key, stamp, sig, body)).toBe(true)
    for (const secret of [undefined, '', 'short', randomUUID()]) expect(authenticateBridge(secret, stamp, sig, body)).toBe(false)
    expect(authenticateBridge(key, stamp, sig, Buffer.from('{ }'))).toBe(false)
    expect(authenticateBridge(key, stamp, sig, body, Date.now() + 301000)).toBe(false)
    expect(authenticateBridge(key, stamp, 'v1=0', body)).toBe(false)
  })
  it('honours the visitor decision and permits only Australian implicit first-party measurement', () => {
    for (const country of ['FR', 'GB', null]) expect(bridgeConsent({ country, consent: null }).tracking).toBe('denied')
    expect(bridgeConsent({ country: 'AU', consent: null })).toMatchObject({ tracking: 'granted', marketing: 'denied' })
    const consent = { updatedAt: new Date().toISOString(), tracking: false, marketing: false, analytics: false }
    expect(bridgeConsent({ country: 'AU', consent }).tracking).toBe('denied')
    expect(bridgeConsent({ country: 'GB', consent: { ...consent, tracking: true } }).tracking).toBe('granted')
  })
  it('rejects raw contact fields, tenant overrides and automatic Full CRM promotion', () => {
    const base = { version: 1, kind: 'enquiry', dealer_id: randomUUID(), dealer_code: 'test',
      domain: 'dealer.invalid', outbound_owner: 'driveagent', event_id: randomUUID(), occurred_at: new Date().toISOString(),
      enquiry_id: randomUUID(), country: null, consent: null }
    expect(messageSchema.safeParse(base).success).toBe(true)
    for (const extra of [{ email: '' }, { client_id: randomUUID() }, { crm_core: true }, { phone_hmac: 'raw' }])
      expect(messageSchema.safeParse({ ...base, ...extra }).success).toBe(false)
  })
})
describe('DriveAgent MCP authority', () => {
  it('projects matching schemas, uses the owner transaction coordinator and rejects direct mutations', async () => {
    const owner = resolveOwnerBridgeMcpExecutions({ governanceBypass: true } as McpProjectionContext)
    expect(resolveOwnerBridgeMcpExecutions({ governanceBypass: false } as McpProjectionContext)).toEqual([])
    expect(owner.map(t => t.name.replace('owner_', 'marketing_'))).toEqual(marketingBridgeTools.map(t => t.name))
    for (const [i, t] of owner.entries()) expect(t.tool.parameters).toBe(marketingBridgeTools[i]!.parameters)
    const input = { clientId: randomUUID(), trackingSiteId: randomUUID(), dealerId: randomUUID(), dealerCode: 'test', domain: 'dealer.invalid' }
    expect(configureSchema.parse(input)).toMatchObject({ apply: false, outboundOwner: 'driveagent' })
    expect(configureSchema.safeParse({ ...input, crmCore: true }).success).toBe(false)
    const write = owner.find(t => t.tool.mutates)!
    expect(write.executionClass).toBe('local-transactional')
    expect(isWriteScopeToolName('marketing_configure_driveagent_bridge')).toBe(true)
    expect((await write.tool.handler(input, {} as ToolContext)).ok).toBe(false)
    for (const name of ['owner_configure_driveagent_bridge', 'marketing_configure_driveagent_bridge'])
      expect((await runBridgeTool(name, input, { event: { context: {} } } as ToolContext)).ok).toBe(false)
  })
})

describe('DriveAgent bridged attribution and campaign resolution', () => {
  it('infers google/cpc and facebook/paid_social for paid click IDs when UTMs are missing or direct/none', () => {
    expect(normalizeBridgedAttribution({ gclid: 'EAIaIQobChMI123', utm_source: 'direct', utm_medium: 'none' }))
      .toEqual({ gclid: 'EAIaIQobChMI123', utm_source: 'google', utm_medium: 'cpc' })
    expect(normalizeBridgedAttribution({ gbraid: '0AAAAAD_test' }))
      .toEqual({ gbraid: '0AAAAAD_test', utm_source: 'google', utm_medium: 'cpc' })
    expect(normalizeBridgedAttribution({ fbclid: 'IwZXh0bg', utm_source: 'direct', utm_medium: 'none' }))
      .toEqual({ fbclid: 'IwZXh0bg', utm_source: 'facebook', utm_medium: 'paid_social' })
    expect(normalizeBridgedAttribution({
      gclid: 'EAIaIQobChMI123', utm_source: 'google', utm_medium: 'pmax', utm_campaign: 'Brand_PMax'
    })).toEqual({
      gclid: 'EAIaIQobChMI123', utm_source: 'google', utm_medium: 'pmax', utm_campaign: 'Brand_PMax'
    })
  })

  it('never consults spend for an enquiry with only a click identifier', async () => {
    const db = {
      query: () => { throw new Error('Unexpected campaign lookup') }
    } as unknown as LeadTransactionClient
    for (const attr of [{ gclid: 'google-fixture' }, { fbclid: 'meta-fixture' }, {}])
      await expect(resolveBridgedCampaign(db, 'test-client', attr)).resolves.toEqual({ campaignId: null, campaignName: null })
  })

  it('leaves the raw campaign tag untouched where the media schema is absent', async () => {
    const db = { query: async () => ({ rows: [{ available: false }] }) } as unknown as LeadTransactionClient
    const attr = { utm_campaign: 'tag-fixture' }
    await expect(resolveBridgedCampaign(db, 'test-client', attr)).resolves.toEqual({ campaignId: null, campaignName: null })
    expect(attr.utm_campaign).toBe('tag-fixture')
  })
})
