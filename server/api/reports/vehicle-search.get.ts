import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { resolveBrowserMarketingReadScope } from '~~/server/utils/ai/marketing/readScope'
import { readVehicleSearchReport } from '~~/server/utils/reporting/vehicleSearch/access'
import { resolveVehicleSearchReadGate } from '~~/server/utils/reporting/vehicleSearch/runtime'

export default defineEventHandler(async (event) => {
  const { site } = resolveVehicleSearchReadGate(event)
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const { format, ...window } = getQuery(event)
  if (format !== undefined && format !== 'json') {
    throw createError({ statusCode: 400, statusMessage: 'Invalid export format' })
  }
  const report = await readVehicleSearchReport(event, await resolveBrowserMarketingReadScope(event), { siteId: site.siteId, ...window })
  if (format === 'json') setResponseHeader(event, 'Content-Disposition', 'attachment; filename="vehicle-search-report.json"')
  return report
})
