import { createHash } from 'node:crypto'
import type { LeadTransactionClient } from '../leads/db'
import { createLeadIntakeService } from '../leads/intake'
import { linkLeadFingerprints } from '../leads/leadIdentity'
import { appendTrackingSignals, connectLeadSignalContext } from '../persona/signalLedger'
import { isPersonaIdentityEnabled } from '../persona/feature'
import { insertTrackingEvent } from '../tracking/eventPersistence'
import type { TrackingEventRow } from '../tracking/event-insert'
import { appendCanonicalConversionEvent } from '../measurement/outbox'
import { buildBrowserCanonicalConversion } from '../tracking/browserCanonicalConversion'
import type { BridgeMessage } from './contract'
import { bridgeAttributionForConsent, recordBridgeConsent, resolveBridgeConsent } from './consent'

type Link = { client_id: string, tracking_site_id: string, requires_explicit_consent: boolean }
type BridgeAttribution = BridgeMessage['attribution']
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/**
 * Normalize bridged attribution when paid click IDs are present without explicit
 * non-direct UTMs (e.g. Google Ads auto-tagging arriving as `direct / none`).
 */
export function normalizeBridgedAttribution(attr: BridgeAttribution): BridgeAttribution {
  const source = attr.utm_source?.trim()
  const medium = attr.utm_medium?.trim()
  const sourceBlankOrDirect = !source || source.toLowerCase() === 'direct'
  const mediumBlankOrNone = !medium || medium.toLowerCase() === 'none' || medium.toLowerCase() === '(none)'

  if (sourceBlankOrDirect && mediumBlankOrNone) {
    if (attr.gclid || attr.gbraid || attr.wbraid) {
      return { ...attr, utm_source: 'google', utm_medium: 'cpc' }
    }
    if (attr.fbclid || attr.fbc) {
      return { ...attr, utm_source: 'facebook', utm_medium: 'paid_social' }
    }
  }
  return attr
}

/**
 * Resolve `campaign_id` and `campaign_name` for a consented bridged lead:
 * 1. Match explicit `utm_campaign` against `media_spend` (or fall back to `utm_campaign` as name).
 * 2. When only a paid click ID (`gclid`/`gbraid`/`wbraid` or `fbclid`/`fbc`) is present,
 *    attach the campaign ONLY when there is unambiguously 1 active spending campaign on that
 *    platform for the client in the lead's `YYYY-MM` period.
 */
export async function resolveBridgedCampaign(
  db: LeadTransactionClient,
  clientId: string,
  occurredAt: string,
  attr: BridgeAttribution
): Promise<{ campaignId: string | null, campaignName: string | null }> {
  const utmCampaign = attr.utm_campaign?.trim() || null
  const periodMatch = /^(\d{4}-\d{2})/.exec(occurredAt)
  const period = periodMatch?.[1] ?? null

  const hasPaidClick = Boolean(attr.gclid || attr.gbraid || attr.wbraid || attr.fbclid || attr.fbc)
  if (!utmCampaign && !hasPaidClick) {
    return { campaignId: null, campaignName: null }
  }

  const tableCheck = await db.query(`SELECT to_regclass('media_spend') IS NOT NULL AS exists`, [])
  const hasMediaSpend = Boolean((tableCheck?.rows?.[0] as { exists?: boolean } | undefined)?.exists)

  if (utmCampaign) {
    if (hasMediaSpend) {
      const matched = await db.query(
        `SELECT campaign_id, campaign_name
           FROM media_spend
          WHERE client_id = $1
            AND (campaign_id = $2 OR LOWER(campaign_name) = LOWER($2))
          ORDER BY (period = $3) DESC, period DESC, actual_spend DESC NULLS LAST
          LIMIT 1`,
        [clientId, utmCampaign, period ?? '']
      )
      const row = matched?.rows?.[0] as { campaign_id?: string | null, campaign_name?: string | null } | undefined
      if (row) {
        return {
          campaignId: row.campaign_id ?? null,
          campaignName: row.campaign_name ?? utmCampaign
        }
      }
    }
    return { campaignId: null, campaignName: utmCampaign }
  }

  if (!hasMediaSpend || !period) {
    return { campaignId: null, campaignName: null }
  }

  const platform = (attr.gclid || attr.gbraid || attr.wbraid)
    ? 'google_ads'
    : (attr.fbclid || attr.fbc)
        ? 'meta'
        : null
  if (!platform) return { campaignId: null, campaignName: null }

  const active = await db.query(
    `SELECT DISTINCT campaign_id, campaign_name
       FROM media_spend
      WHERE client_id = $1
        AND platform = $2
        AND period = $3
        AND actual_spend > 0
        AND (campaign_id IS NOT NULL OR campaign_name IS NOT NULL)
      LIMIT 2`,
    [clientId, platform, period]
  )
  if (active?.rows?.length === 1) {
    const row = active.rows[0] as { campaign_id?: string | null, campaign_name?: string | null }
    return {
      campaignId: row.campaign_id ?? null,
      campaignName: row.campaign_name ?? null
    }
  }
  return { campaignId: null, campaignName: null }
}

export async function ingestBridge(db: LeadTransactionClient, message: BridgeMessage) {
  const resolved = await db.query(
    `SELECT l.client_id,l.tracking_site_id,(s.consent_mode = 'consent_gated') AS requires_explicit_consent
       FROM driveagent_bridge_links l
       JOIN tracking_sites s ON s.id=l.tracking_site_id AND s.is_active
       JOIN agency_clients c ON c.id=l.client_id AND c.is_active
       JOIN client_measurement_profiles p ON p.client_id=l.client_id AND p.tracking_site_id=s.id
      WHERE l.driveagent_dealer_id=$1 AND l.driveagent_dealer_code=$2 AND l.domain=$3
        AND l.outbound_owner=$4 AND ('https://' || l.domain)=ANY(s.allowed_origins)
        AND (l.outbound_owner='xeroflow' OR p.collection_tier='backend_only')
        AND p.desired_enabled AND p.desired_state_source <> 'explicit_opt_out'
        AND p.environment <> 'paused' FOR SHARE OF l,s,c,p`,
    [message.dealer_id, message.dealer_code, message.domain, message.outbound_owner])
  const link = resolved.rows?.[0] as Link | undefined
  if (!link) return 'link_unavailable' as const

  const decision = await isPersonaIdentityEnabled(link.client_id, db)
    ? await resolveBridgeConsent(db, link.client_id, message, link.requires_explicit_consent)
    : null
  const consent = decision?.effective
  const attr = consent?.tracking === 'granted'
    ? normalizeBridgedAttribution(bridgeAttributionForConsent(message.attribution, consent))
    : null
  const permitted = attr !== null
  const eventHash = digest(message.event_id)
  const enquiryHash = message.kind === 'enquiry' ? digest(message.enquiry_id) : null
  const evidenceId = `driveagent:${message.kind}:${eventHash}`
  const inserted = await db.query(
    `INSERT INTO driveagent_bridge_receipts(client_id,kind,event_digest,enquiry_digest,permitted,attributed)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING 1`,
    [link.client_id, message.kind, eventHash, enquiryHash, permitted, attr !== null && Object.keys(attr).length > 0])
  if (!inserted.rows?.length) {
    const match = await db.query(
      `UPDATE driveagent_bridge_receipts SET duplicates=duplicates+1
       WHERE client_id=$1 AND kind=$2 AND event_digest=$3 AND enquiry_digest IS NOT DISTINCT FROM $4 RETURNING 1`,
      [link.client_id, message.kind, eventHash, enquiryHash])
    if (!match.rows?.length) return 'identity_conflict' as const
    if (decision) await recordBridgeConsent(db, link.client_id, message, evidenceId, decision, { withdrawalOnly: true })
    return 'duplicate' as const
  }
  if (decision) await recordBridgeConsent(db, link.client_id, message, evidenceId, decision)

  // Downstream conversion mapping has one consent decision across platforms.
  // Publish only when both advertising and analytics categories are granted.
  const outbound = permitted && message.outbound_owner === 'xeroflow'
    && consent?.marketing === 'granted' && consent.analytics === 'granted'
  const now = new Date().toISOString()
  if (message.kind === 'event') {
    if (!attr || !consent) return 'suppressed' as const
    const row: TrackingEventRow = {
      site_id: link.tracking_site_id, client_id: link.client_id, event_id: message.event_id,
      anon_id: message.anonymous_id, session_id: message.session_id ?? null, event_name: message.event,
      page_url: null, referrer: null, utm_source: attr.utm_source ?? null, utm_medium: attr.utm_medium ?? null,
      utm_campaign: attr.utm_campaign ?? null, utm_content: attr.utm_content ?? null, utm_term: attr.utm_term ?? null,
      gclid: attr.gclid ?? null, gbraid: attr.gbraid ?? null, wbraid: attr.wbraid ?? null, fbclid: attr.fbclid ?? null,
      fbc: attr.fbc ?? null, fbp: attr.fbp ?? null, ttclid: attr.ttclid ?? null, ga_client_id: attr.ga_client_id ?? null,
      msclkid: null, li_fat_id: null, event_data: { transport: 'driveagent' }, consent, ua: null, ip_hash: null,
      origin: null, occurred_at: message.occurred_at
    }
    if (!await insertTrackingEvent(db, row)) throw new BridgeIdentityConflict()
    await appendTrackingSignals(db, [row], now, { transactionalEntitlement: true, recordConsent: false })
    if (outbound) {
      const event = buildBrowserCanonicalConversion({ row, marketingConsent: 'granted', receivedAt: now })
      if (event) await appendCanonicalConversionEvent(db, event)
    }
  } else {
    const attribution = attr
      ? {
          ...attr, browserEventId: message.event_id,
          ...(message.anonymous_id && { anonymous_id: message.anonymous_id }),
          ...(message.session_id && { session_id: message.session_id })
        }
      : null
    const campaign = attr
      ? await resolveBridgedCampaign(db, link.client_id, message.occurred_at, attr)
      : { campaignId: null, campaignName: null }
    const intake = createLeadIntakeService({ transaction: callback => callback(db) })
    await intake.ingest({
      lead: {
        client_id: link.client_id, source: 'driveagent', source_lead_id: 'driveagent:' + message.dealer_id + ':' + message.enquiry_id,
        form_id: null, form_name: null, ad_id: null, ad_name: null,
        campaign_id: campaign.campaignId, campaign_name: campaign.campaignName,
        page_id: null, submitted_at: message.occurred_at, field_data: {}, attribution, assigned_to: null, created_by: null
      },
      consentDecision: attr && consent ? consent.marketing : 'denied', publishConversion: outbound, publishBrowserConfirmation: false,
      enrichAcceptedLead: async (connection, leadId) => {
        if (!attr || !consent) return
        const input = { clientId: link.client_id, leadId, occurredAt: message.occurred_at }
        const identity = await linkLeadFingerprints(connection, input, {
          emailFingerprint: message.email_hmac ?? null, phoneFingerprint: message.phone_hmac ?? null
        })
        if (identity.status === 'identity_conflict') throw new BridgeIdentityConflict()
        const signal = await connectLeadSignalContext(connection, {
          ...input, bridgeSubjects: { anon_id: message.anonymous_id, session_id: message.session_id },
          source: 'driveagent', browserEventId: message.event_id, fieldData: {}, attribution, consentDecision: consent.marketing
        })
        if (signal.status === 'identity_conflict') throw new BridgeIdentityConflict()
      }
    })
  }
  return 'accepted' as const
}

export class BridgeIdentityConflict extends Error {}
