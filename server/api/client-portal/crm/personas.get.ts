import { z } from 'zod'
import { enquiryKeys, matchingEnquiryProfiles } from '~~/server/utils/reporting/enquiryActivity'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { isPersonaIdentityEnabled } from '~~/server/utils/persona/feature'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { listPersonaTimelines } from '~~/server/utils/persona/timeline'

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (client.leadCaptureMode !== 'full_crm') {
    return { enabled: false, generatedAt: new Date().toISOString(), personas: [] }
  }
  const q = getQuery(event)
  if (q.view === 'enquiryProfiles') {
    if (!client.permissions.canViewAnalytics || !await isPersonaIdentityEnabled(client.clientId))
      throw createError({ statusCode: 403, statusMessage: 'Enquiry profile access required' })
    const parsed = z.object({ startDate: z.iso.date(), endDate: z.iso.date(), ...enquiryKeys }).safeParse(q)
    if (!parsed.success || parsed.data.startDate > parsed.data.endDate
      || Date.parse(parsed.data.endDate) - Date.parse(parsed.data.startDate) > 366 * 86400000)
      throw createError({ statusCode: 400, statusMessage: 'Invalid enquiry filters' })
    const { startDate, endDate, ...filters } = parsed.data
    const profiles = await matchingEnquiryProfiles(client.clientId, startDate, endDate, await resolveClientTimezone(client.clientId), filters)
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    const result = await listPersonaTimelines(client.clientId, profiles.slice(0, 250).map(p => p.id))
    return { ...result, truncated: profiles.length > 250 }
  }
  return listPersonaTimelines(client.clientId)
})
