import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { googleCampaignAudience } from '~~/server/utils/reporting/googleCampaignAudience'
import { queryRowsFresh } from '~~/server/utils/db'
import { campaignEvidence, campaignEvidenceSql, campaignKeys, type EvidenceMonth } from '~~/server/utils/reporting/campaignEvidence'
import { campaignFeedProducts, emptyCampaignFeedProducts } from '~~/server/utils/reporting/campaignFeedProducts'
import { paidCampaignGrantSql, readPaidCampaignGrant } from '~~/server/utils/reporting/paidCampaignGrant'

const grantedEvidenceSql = `
  SELECT ms.period, sc.id AS connection, NULL AS token, sc.status, NULL AS expiry, ms.synced_at AS "asOf",
    CASE WHEN ms.platform = 'meta' THEN COALESCE(ms.meta_account_currency, sc.metadata->>'currency')
         ELSE COALESCE(sc.metadata->>'currencyCode', sc.metadata->>'currency', sc.metadata->>'currency_code') END AS currency,
    NULL AS objective,
    (SELECT jsonb_agg(jsonb_build_object('day', calendar.day::date, 'spend', ds.spend,
       'impressions', ds.impressions, 'clicks', ds.clicks) ORDER BY calendar.day)
       FROM generate_series($1::date::timestamp, $2::date::timestamp, interval '1 day') calendar(day)
       LEFT JOIN daily_spend ds ON ds.media_spend_id = ms.id AND ds.spend_date = calendar.day::date
       WHERE to_char(calendar.day, 'YYYY-MM') = ms.period
       HAVING count(ds.id) > 0) AS days
  FROM media_spend ms JOIN social_connections sc ON ms.connection_id = sc.id
  WHERE ms.platform = $4 AND sc.account_id = $5 AND ms.campaign_id = $6
    AND ${paidCampaignGrantSql(3, 1, 2, false)}
  ORDER BY ms.period`

const filters = campaignKeys.extend({ startDate: z.iso.date(), endDate: z.iso.date() })
  .refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid campaign scope' })
  const q = parsed.data
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const grant = await readPaidCampaignGrant(client.clientId, q.startDate, q.endDate)
  const scope = { clientId: client.clientId, ...q }
  const params = [q.startDate, q.endDate, client.clientId, q.platform === 'google' ? 'google_ads' : 'meta', q.accountId, q.campaignId]
  if (grant) {
    if (q.campaignSection === 'products') return { ...scope, ...emptyCampaignFeedProducts(q), status: 'withheld' as const }
    if ((q.campaignSection ?? 'overview') !== 'overview' || q.adId || q.creativeId) {
      return { ...scope, status: 'withheld' }
    }
    const months = await queryRowsFresh<EvidenceMonth>(grantedEvidenceSql, params)
    return { ...scope, ...await campaignEvidence(q, months) }
  }
  const months = await queryRowsFresh<EvidenceMonth>(campaignEvidenceSql,
    [...params, q.campaignSection ?? 'overview', [q.adId, q.creativeId].join('/')])
  return { ...scope, ...await campaignEvidence(q, months, undefined,
    connection => googleCampaignAudience(event, q, connection),
    (connection, currency, read) => campaignFeedProducts(event, client.clientId, q, connection, currency, read)) }
})
