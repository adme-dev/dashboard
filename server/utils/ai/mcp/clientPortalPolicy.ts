import type { H3Event } from 'h3'
import { readReportFranchise } from '~~/server/utils/driveagent/reportFranchise'
import { execute } from '~~/server/utils/db'
import { clientReportDirectoryTool } from '../tools/clientReportDirectory'
import { clientDefaultReportTool } from '../tools/clientDefaultReport'
import { campaignBreakdownTool } from '../tools/campaignBreakdown'
import { adBreakdownTool } from '../tools/adBreakdown'
import { adCreativeTextTool } from '../tools/adCreativeText'
import { searchTermsTool } from '../tools/searchTerms'
import type { AiTool } from '../toolRegistry'
import { fail, ok, type ToolContext } from '../toolContext'
import { runReadToolHandler, toMcpToolManifest } from './project'
import type { McpClientPortalAuthority } from './clientPortalAuthority'

const tools = [
  [clientReportDirectoryTool, 'Identify the single dealership available for reporting.'],
  [clientDefaultReportTool, 'Read the standard dealership report for a date range, an exact campaign section, or a specific report section.'],
  [campaignBreakdownTool, 'Read stored campaign delivery and performance for the dealership.'],
  [adBreakdownTool, 'Read stored ad delivery, approval and performance for the dealership.'],
  [adCreativeTextTool, 'Read stored headlines and advertising copy for the dealership.'],
  [searchTermsTool, 'Read stored Google Ads search terms and performance for a dealership campaign.']
] as const

const portalTools = new Map<string, AiTool<unknown>>(
  tools.map(([tool, description]) => [tool.name, { ...tool, description } as AiTool<unknown>])
)

export function projectMcpClientPortalTools() {
  return [...portalTools.values()].map((tool) => {
    const manifest = toMcpToolManifest(tool)
    const properties = { ...manifest.inputSchema.properties as Record<string, unknown> }
    delete properties.refresh
    properties.clientId ??= { type: 'string', format: 'uuid' }
    const required = Array.isArray(manifest.inputSchema.required)
      ? manifest.inputSchema.required.filter(key => key !== 'clientId' && key !== 'refresh')
      : []
    return { ...manifest, inputSchema: { ...manifest.inputSchema, properties, required } }
  })
}

// Existing report and breakdown shapes contain customer delivery metrics alongside some agency
// metadata. Preserve customer spend and cost-per-click while excluding internal finance, notes,
// credentials, refresh diagnostics and any owner-wide coverage data at every nesting level.
function privateReportField(key: string) {
  const field = key.toLowerCase().replace(/[^a-z0-9]/g, '')
  return /budget|commission|margin|internal|staffnote|crossclient|agencycost|agencyfee|credential|accesstoken|refreshtoken|sessiontoken|secret/.test(field)
    || ['notes', 'token', 'ownername', 'coveragedelta', 'coveragedeltastatus', 'refresh', 'diagnosticrefresh', 'lasterror', 'mediaspendid'].includes(field)
}

export function projectMcpClientReportData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(projectMcpClientReportData)
  if (value instanceof Date) return value.toJSON()
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !privateReportField(key))
    .map(([key, entry]) => [key, projectMcpClientReportData(entry)]))
}

export async function executeMcpClientPortalTool(
  event: H3Event,
  authority: McpClientPortalAuthority,
  toolName: string,
  input: unknown
) {
  const tool = portalTools.get(toolName)
  const reportIdentity = toolName === 'get_capabilities'
  const args = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : null
  const read = async () => {
    if (!tool && !reportIdentity) return fail('This tool is unavailable with Client Portal access.', 'forbidden')
    if (!args) return fail('Invalid arguments.', 'bad_args')
    if ((args.clientId !== undefined && args.clientId !== authority.clientId)
      || (args.clientName !== undefined && (typeof args.clientName !== 'string'
        || args.clientName.toLowerCase() !== authority.clientName.toLowerCase()))) {
      return fail('Report client scope mismatch.', 'forbidden')
    }
    if (args.refresh !== undefined && args.refresh !== false) return fail('Only stored reporting reads are available.', 'forbidden')
    if (reportIdentity) {
      // Reports needs a verified actor to start the workspace. Keep this
      // compatibility projection separate from the staff capabilities handler.
      if (args.projection !== 'reportNavigation' && args.projection !== 'identity') {
        return fail('Only report identity is available with Client Portal access.', 'forbidden')
      }
      return ok({
        identity: { id: authority.userId, principalType: 'client_user' },
        principalType: 'client_user',
        marketingNavigation: false,
        tools: []
      })
    }
    if (toolName === 'list_report_clients') {
      const franchise = args.campaignWatchBrands === true && args.clientId === authority.clientId
        ? await readReportFranchise(event, authority.clientId)
        : undefined
      const client = {
        id: authority.clientId, clientId: authority.clientId, name: authority.clientName,
        ...(franchise && { campaignWatchFranchise: franchise })
      }
      return ok({
        clients: [client],
        actorId: authority.userId,
        principalType: 'client_user',
        marketingNavigation: false,
        page: { limit: 1, hasMore: false, nextCursor: null }
      })
    }
    if (!tool) return fail('The requested report tool is unavailable.', 'forbidden')
    const ctx: ToolContext = {
      event,
      userId: authority.userId,
      userRole: 'client_user',
      source: 'mcp',
      assistantReadOnly: true,
      clientScope: authority.clientId,
      mcpScopes: ['mcp:read'],
      mcpClientPortalAuthority: authority
    }
    const pinned = {
      ...args,
      clientId: authority.clientId,
      // Campaign name resolution and the ad query's client-only filter require the canonical name.
      clientName: authority.clientName
    }
    const result = await runReadToolHandler(tool, pinned, ctx)
    return result.ok ? ok(projectMcpClientReportData(result.data)) : result
  }
  const outcome = await read()
  // Migration 181 defines user_id as non-null UUID with no staff FK. Record only
  // schema-declared argument keys, plus the canonical client scope and principal type.
  const keys = tool ? toMcpToolManifest(tool).inputSchema.properties ?? {} : {}
  const argKeys = Object.keys(args ?? {}).filter(key => key === 'clientId' || key === 'clientName' || Object.hasOwn(keys, key))
  await execute(
    `INSERT INTO ai_action_audit (user_id, tool_name, risk_tier, client_scope, payload, outcome)
     VALUES ($1, $2, 'auto', $3, $4, $5)`,
    [authority.userId, tool?.name ?? (reportIdentity ? 'get_capabilities' : 'mcp_client_tool_denied'), authority.clientId,
      JSON.stringify({ source: 'mcp', principalType: 'client_user', clientUserId: authority.userId, argKeys }),
      outcome.ok ? 'executed' : 'failed']
  ).catch(() => {})
  return outcome
}
