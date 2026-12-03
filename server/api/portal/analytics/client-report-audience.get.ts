/**
 * GET /api/portal/analytics/client-report-audience?startDate=&endDate=
 *
 * Dealer-scoped model demand, session attribution, device split and the
 * six-month paid trend for the monthly PDF. The dealer comes only from the
 * portal session.
 */
import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { getClientReportAudience } from '~~/server/utils/reporting/clientReportAudience'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'

const querySchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date()
}).refine(
  q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86_400_000,
  'Choose a valid date range of up to one year'
)

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }
  const parsed = querySchema.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: parsed.error.issues[0]?.message || 'Invalid report dates' })
  }
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const timezone = await resolveClientTimezone(client.clientId)
  return getClientReportAudience({
    clientId: client.clientId,
    startDate: parsed.data.startDate,
    endDate: parsed.data.endDate,
    timezone
  })
})
