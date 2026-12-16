import type { LeadTransactionClient } from '../leads/db'
import type { BridgeMessage } from './contract'
import { bridgeCampaignCandidatesSql } from './campaignEvidence'

type BridgeAttribution = BridgeMessage['attribution']

const unresolved = { campaignId: null, campaignName: null }

export async function resolveBridgedCampaign(
  db: LeadTransactionClient,
  clientId: string,
  attr: BridgeAttribution
): Promise<{ campaignId: string | null, campaignName: string | null }> {
  const tag = attr.utm_campaign?.trim()
  if (!tag) return unresolved

  // The bridge also runs in isolated schemas without the paid-media tables.
  const tables = await db.query(`SELECT to_regclass('media_spend') IS NOT NULL
    AND to_regclass('social_connections') IS NOT NULL AS available`, [])
  if (tables.rows?.[0]?.available !== true) return unresolved

  const { rows } = await db.query(
    `SELECT DISTINCT ON (ms.platform, ms.connection_id, ms.campaign_id)
       ms.campaign_id, ms.campaign_name
     ${bridgeCampaignCandidatesSql('$1', '$2', '$3', '$4', '$5', '$6')}
     ORDER BY ms.platform, ms.connection_id, ms.campaign_id, ms.period DESC,
              ms.synced_at DESC NULLS LAST, ms.id
     LIMIT 2`,
    [clientId, tag, attr.utm_source ?? null,
      Boolean(attr.gclid?.trim() || attr.gbraid?.trim() || attr.wbraid?.trim()),
      Boolean(attr.fbclid?.trim() || attr.fbc?.trim()), Boolean(attr.ttclid?.trim())]
  )
  if (rows?.length !== 1) return unresolved
  return { campaignId: rows[0].campaign_id, campaignName: rows[0].campaign_name }
}
