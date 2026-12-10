import { createError } from 'h3'
import { reportingOwnerSql } from '~~/server/utils/analyticsMetrics'
import { queryOneFresh, queryRowsFresh } from '~~/server/utils/db'

export async function findPaidCampaignGrantClient(clientName: string) {
  const candidates = await queryRowsFresh<{ id: string, name: string, granted: boolean }>(
    `SELECT c.id, c.name,
            EXISTS (SELECT 1 FROM paid_campaign_report_grants g WHERE g.client_id = c.id) AS granted
       FROM agency_clients c
      WHERE c.is_active AND lower(c.name) = lower($1)
      ORDER BY granted DESC
      LIMIT 2`,
    [clientName]
  )
  if (!candidates[0]?.granted) return null
  if (candidates.length > 1) throw createError({ statusCode: 403, statusMessage: 'Campaign reporting client is ambiguous' })
  return candidates[0] ?? null
}

export async function readPaidCampaignGrant(clientId: string, startDate: string, endDate: string) {
  const scope = await queryOneFresh<{ admitted: boolean, ownerName: string | null }>(
    `SELECT bool_or($2::date >= g.starts_on AND $3::date <= g.ends_on) AS admitted,
            min(owner.name) FILTER (WHERE owner.id = child.parent_client_id AND owner.is_active) AS "ownerName"
       FROM paid_campaign_report_grants g
       JOIN agency_clients child ON child.id = g.client_id
       JOIN agency_clients owner ON owner.id = g.owner_id
      WHERE g.client_id = $1
      HAVING count(*) > 0`,
    [clientId, startDate, endDate]
  )
  if (scope?.admitted === false) {
    throw createError({ statusCode: 403, statusMessage: 'Paid campaign reporting is unavailable for these dates' })
  }
  return scope?.admitted === true ? scope : null
}

/**
 * Used only by the stored paid-media reports. Aliases ms and sc are the
 * media_spend and social_connections sources. Recheck authority in the fact
 * query so a deleted grant, reassigned connection, or hold cannot leak rows.
 */
export function paidCampaignGrantSql(client: number, start: number, end: number, daily = true) {
  return `EXISTS (
    SELECT 1 FROM paid_campaign_report_grants g
    JOIN agency_clients child ON child.id = g.client_id AND child.is_active
    JOIN agency_clients owner ON owner.id = g.owner_id AND owner.is_active
    WHERE g.client_id = $${client}::uuid AND child.parent_client_id = g.owner_id
      AND sc.id = g.connection_id AND sc.client_id = g.owner_id AND sc.account_id = g.account_id
      AND sc.status = 'active' AND sc.attribution_hold IS NOT TRUE
      AND sc.platform = CASE g.platform WHEN 'google_ads' THEN 'google' ELSE 'meta' END
      AND ms.client_id = g.owner_id AND ms.client_id = ${reportingOwnerSql}
      AND ms.platform = g.platform AND ms.campaign_id = g.campaign_id
      AND ms.period = to_char(g.starts_on, 'YYYY-MM')
      AND NOT EXISTS (
        SELECT 1 FROM media_spend duplicate JOIN social_connections other ON other.id = duplicate.connection_id
        WHERE other.account_id = g.account_id AND duplicate.platform = g.platform
          AND duplicate.campaign_id = g.campaign_id AND duplicate.period = ms.period AND duplicate.id <> ms.id
      )
      AND $${start}::date >= g.starts_on AND $${end}::date <= g.ends_on
      ${daily ? 'AND ds.spend_date BETWEEN g.starts_on AND g.ends_on' : ''}
  )`
}
