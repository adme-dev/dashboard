import type { AiTool } from '../toolRegistry'
import { fail, ok, type ToolContext } from '../toolContext'
import type { LeadTransactionClient } from '../../leads/db'
import { clientSchema, configureSchema } from '../../driveagent/management'
import { toMcpToolManifest, type McpExecutionDescriptor, type McpProjectionContext } from './project'

const definitions = [
  ['diagnose_driveagent_bridge', 'Inspect the scoped dealer link, transport, 360 entitlement and delivery destination readiness.'],
  ['configure_driveagent_bridge', 'Preview a one-to-one dealer link. Set apply=true to bind this exact existing tracking site and enrol included measurement. Existing tenant and ownership decisions are preserved.'],
  ['verify_driveagent_bridge', 'Verify seven-day bridge traffic, consent suppression, duplicate receipts and enquiry attribution coverage.']
] as const

export async function runBridgeTool(name: string, args: unknown, initial: ToolContext, db?: LeadTransactionClient) {
  const owner = name.startsWith('owner_')
  const configure = name.endsWith('_configure_driveagent_bridge')
  const input = (configure ? configureSchema : clientSchema).safeParse(args)
  if (!input.success) return fail('Invalid bridge arguments.', 'bad_args')
  try {
    const { requireMarketingDepartment } = await import('../marketing/departmentAuthority')
    const { requireClient, requireOwnerFeedContext, lockActiveOwner } = await import('../marketing/departmentFeedOperations')
    const ctx = owner ? await requireOwnerFeedContext(initial) : await requireMarketingDepartment(initial, configure)
    await requireClient(ctx, input.data.clientId)
    const { bridgeHealth, configureBridge } = await import('../../driveagent/management')
    const { transactionWithoutRetry } = await import('../../db')
    if (!configure) {
      const health = await transactionWithoutRetry(conn => bridgeHealth(conn, input.data.clientId))
      const bindings = ctx.event.context.cloudflare?.env ?? process.env
      const key = bindings.DRIVEAGENT_BRIDGE_HMAC_SECRET
      const signingConfigured = typeof key === 'string' && Buffer.byteLength(key) >= 32
      return ok({ ...health, signingConfigured, nextStep: signingConfigured ? health.nextStep : 'Ask the platform administrator to provision bridge signing.' })
    }
    const config = configureSchema.parse(input.data)
    if (owner && !db) return fail('Owner coordinator required.', 'coordinator_required')
    const run = async (conn: LeadTransactionClient) => {
      if (owner) await lockActiveOwner(conn, ctx.userId)
      return configureBridge(conn, config, ctx.userId)
    }
    return ok(await (db ? run(db) : transactionWithoutRetry(run)))
  } catch {
    // The owner coordinator must roll back its transaction on any failed mutation.
    if (db) throw new Error('Bridge configuration could not be applied')
    return fail('Check the active client, exact HTTPS site origin and existing dealer link.', 'unavailable')
  }
}

function toolsFor(prefix: 'owner' | 'marketing'): AiTool<unknown>[] {
  return definitions.map(([operation, description]) => {
    const name = prefix + '_' + operation
    const mutates = operation === 'configure_driveagent_bridge'
    return { name, description, parameters: mutates ? configureSchema : clientSchema,
      requiredPermission: prefix === 'marketing' ? 'MARKETING_MANAGEMENT' : undefined, mutates,
      handler: (args, ctx) => mutates ? Promise.resolve(fail('Execution coordinator required.', 'coordinator_required')) : runBridgeTool(name, args, ctx) }
  })
}

export const marketingBridgeTools = toolsFor('marketing')
const ownerTools = toolsFor('owner')
export function projectOwnerBridgeMcpSuite(context: McpProjectionContext) {
  return context.governanceBypass ? ownerTools.map(toMcpToolManifest) : []
}
export function resolveOwnerBridgeMcpExecutions(context: McpProjectionContext): McpExecutionDescriptor[] {
  return context.governanceBypass
    ? ownerTools.map(tool => ({
        name: tool.name, canonicalName: tool.name, tool, kind: 'supplemental',
        ...(tool.mutates && { executionClass: 'local-transactional', executeMutation: (args, ctx, db) => runBridgeTool(tool.name, args, ctx, db) })
      }))
    : []
}
