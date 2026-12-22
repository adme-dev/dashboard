import { createError, defineEventHandler, setResponseHeader } from 'h3'
import { resolveBrowserMarketingReadScope } from '~~/server/utils/ai/marketing/readScope'
import { withVehicleSearchQaDatabase } from '~~/server/utils/db'
import { readBoundedInternalBytes } from '~~/server/utils/leads/emailInternalBody'
import { adsExportSchema, readOpenAiAdsScope, storeOpenAiAdsExport } from '~~/server/utils/reporting/vehicleSearch/openAiExport'
import { requireLocalVehicleSearchQa, requireVehicleSearchGrant } from '~~/server/utils/reporting/vehicleSearch/runtime'

export default defineEventHandler(async (event) => {
  const site = requireLocalVehicleSearchQa(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const actor = await resolveBrowserMarketingReadScope(event)
  requireVehicleSearchGrant(process.env.VEHICLE_SEARCH_QA_READER_IDS, actor.actorUserId)
  if (!actor.ownerVerified) throw createError({ statusCode: 403, statusMessage: 'Reporting operator required' })
  const scope = readOpenAiAdsScope(process.env)
  if (!scope) throw createError({ statusCode: 404, statusMessage: 'Export scope unavailable' })
  const bytes = await readBoundedInternalBytes(event, 4_096, 'Invalid export body')
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw createError({ statusCode: 422, statusMessage: 'Invalid export' })
  }
  const row = adsExportSchema.safeParse(body)
  if (!row.success || Date.parse(row.data.exportedAt) > Date.now()) {
    throw createError({ statusCode: 422, statusMessage: 'Invalid export' })
  }
  if (row.data.accountId !== scope.accountId || row.data.campaignId !== scope.campaignId || row.data.currency !== scope.currency) {
    throw createError({ statusCode: 403, statusMessage: 'Export scope mismatch' })
  }
  const status = await withVehicleSearchQaDatabase(db => storeOpenAiAdsExport(db, site, row.data), true).catch(() => {
    throw createError({ statusCode: 503, statusMessage: 'Export unavailable' })
  })
  if (status === 'unavailable') throw createError({ statusCode: 404, statusMessage: 'Export unavailable' })
  return { status }
})
