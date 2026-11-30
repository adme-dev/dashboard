/**
 * GET /api/portal/analytics/first-party-activity?startDate=&endDate=
 *
 * Dealer-scoped first-party shopper activity, campaign tagging, enquiry funnel
 * and Customer 360 summary for the client report and its printed PDF. The
 * dealer comes only from the portal session; any clientId in the query string
 * is ignored. Dates are local days in the dealer's reporting timezone.
 */
import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { kvGet, kvPut } from '~~/server/utils/kv'
import { getFirstPartyActivityReport, type FirstPartyActivityReport } from '~~/server/utils/reporting/firstPartyActivity'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'

const CACHE_VERSION = 'v2'
const OPEN_PERIOD_TTL_SECONDS = 10 * 60
const CLOSED_PERIOD_TTL_SECONDS = 60 * 60

interface CachedReport {
  expiresAt: number
  report: FirstPartyActivityReport
}

/** Local calendar date in the dealer's reporting timezone. */
function localToday(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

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
  const timezone = await resolveClientTimezone(client.clientId)
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  // Same gate as the portal Personas views: full CRM mode plus persona.identity.
  const customer360Access = client.leadCaptureMode === 'full_crm'
  const { startDate, endDate } = parsed.data
  // Keyed by the session's dealer only, so one dealer can never read another's entry.
  const cacheKey = `report:first-party:${CACHE_VERSION}:${client.clientId}:${timezone}:${startDate}:${endDate}:${customer360Access ? 'c360' : 'none'}`
  // The shared KV helper re-warms its in-memory copy for a fixed hour on every
  // hit, so the entry carries its own expiry and is ignored once that passes.
  const cached = await kvGet<CachedReport>(event, cacheKey)
  if (cached && typeof cached.expiresAt === 'number' && cached.expiresAt > Date.now() && cached.report) {
    return cached.report
  }

  const report = await getFirstPartyActivityReport({
    clientId: client.clientId,
    startDate,
    endDate,
    timezone,
    customer360Access
  })
  // A period that includes yesterday or today can still receive events and leads.
  const yesterday = new Date(Date.parse(`${localToday(timezone)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  const ttlSeconds = endDate >= yesterday ? OPEN_PERIOD_TTL_SECONDS : CLOSED_PERIOD_TTL_SECONDS
  await kvPut<CachedReport>(event, cacheKey, { expiresAt: Date.now() + ttlSeconds * 1000, report }, ttlSeconds)
  return report
})
