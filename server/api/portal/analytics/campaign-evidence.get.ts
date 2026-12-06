import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { googleCampaignAudience } from '~~/server/utils/reporting/googleCampaignAudience'
import { queryRowsFresh } from '~~/server/utils/db'
import { campaignEvidence, campaignEvidenceSql, campaignKeys, type EvidenceMonth } from '~~/server/utils/reporting/campaignEvidence'

const filters = campaignKeys.extend({ startDate: z.iso.date(), endDate: z.iso.date() })
  .refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid campaign scope' })
  const q = parsed.data
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const months = await queryRowsFresh<EvidenceMonth>(campaignEvidenceSql, [q.startDate, q.endDate, client.clientId,
    q.platform === 'google' ? 'google_ads' : 'meta', q.accountId, q.campaignId, q.campaignSection ?? 'overview', [q.adId, q.creativeId].join('/')])
  return { clientId: client.clientId, ...q, ...await campaignEvidence(q, months, undefined, connection => googleCampaignAudience(event, q, connection)) }
})
