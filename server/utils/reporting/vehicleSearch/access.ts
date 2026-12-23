import { createError, type H3Event } from 'h3'
import { requireMarketingReadPermission, requireScopedClient, type MarketingReadScope } from '~~/server/utils/ai/marketing/readScope'
import { queryOneFresh, withVehicleSearchHostedDatabase, withVehicleSearchQaDatabase } from '~~/server/utils/db'
import { readAuditedHostedSearchReport } from './hosted'
import { reportWindowSchema } from './contract'
import { readOpenAiAdsScope } from './openAiExport'
import { loadVehicleSearchReport } from './report'
import { requireVehicleSearchGrant, resolveVehicleSearchReadGate } from './runtime'

export async function readVehicleSearchReport(event: H3Event, scope: MarketingReadScope, input: unknown) {
  const gate = resolveVehicleSearchReadGate(event)
  const { site } = gate
  requireVehicleSearchGrant(gate.readers, scope.actorUserId)
  requireMarketingReadPermission(scope, 'clients')
  const requested = reportWindowSchema.safeParse(input)
  if (!requested.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid report scope or dates' })
  }

  if (requested.data.siteId !== site.siteId) {
    throw createError({ statusCode: 403, statusMessage: 'Vehicle search report permission required' })
  }

  try {
    await requireScopedClient(scope, site.clientId)
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 404) {
      throw createError({ statusCode: 403, statusMessage: 'Vehicle search report permission required' })
    }
    throw error
  }

  const ads = readOpenAiAdsScope(event.context.cloudflare?.env ?? process.env)
  try {
    if (gate.environment === 'qa') {
      return await withVehicleSearchQaDatabase(db => loadVehicleSearchReport(db, site, requested.data, Date.now(), 'qa', ads))
    }
    const identity = await queryOneFresh(`SELECT 1 FROM team_members WHERE id=$1 AND is_active=true`, [scope.actorUserId])
    if (!identity) throw createError({ statusCode: 403, statusMessage: 'Vehicle search report permission required' })
    return await withVehicleSearchHostedDatabase(gate.connectionString, db => readAuditedHostedSearchReport(
      db, gate, () => loadVehicleSearchReport(db, site, requested.data, Date.now(), 'internal', ads, gate.grantId)
    ))
  } catch (error) {
    const code = (error as { statusCode?: number }).statusCode
    if (code === 404 || code === 403) throw error
    throw createError({ statusCode: 503, statusMessage: 'Report unavailable' })
  }
}
