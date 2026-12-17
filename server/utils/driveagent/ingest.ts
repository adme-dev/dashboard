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
import { bridgeConsent, type BridgeMessage } from './contract'
import { resolveBridgedCampaign } from './campaign'

type Link = { client_id: string, tracking_site_id: string, consent_mode: string }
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
    const googleClick = Boolean(attr.gclid || attr.gbraid || attr.wbraid)
    const metaClick = Boolean(attr.fbclid || attr.fbc)
    if (googleClick && !metaClick) {
      return { ...attr, utm_source: 'google', utm_medium: 'cpc' }
    }
    if (metaClick && !googleClick) {
      return { ...attr, utm_source: 'facebook', utm_medium: 'paid_social' }
    }
  }
  return attr
}

export async function ingestBridge(db: LeadTransactionClient, message: BridgeMessage) {
  const resolved = await db.query(
    `SELECT l.client_id,l.tracking_site_id,s.consent_mode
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

  const consent = bridgeConsent(message)
  const permitted = consent.tracking === 'granted'
    && !(link.consent_mode === 'consent_gated' && message.consent === null)
    && await isPersonaIdentityEnabled(link.client_id, db)
  const eventHash = digest(message.event_id)
  const enquiryHash = message.kind === 'enquiry' ? digest(message.enquiry_id) : null
  const inserted = await db.query(
    `INSERT INTO driveagent_bridge_receipts(client_id,kind,event_digest,enquiry_digest,permitted,attributed)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING 1`,
    [link.client_id, message.kind, eventHash, enquiryHash, permitted, permitted && Object.keys(message.attribution).length > 0])
  if (!inserted.rows?.length) {
    const match = await db.query(
      `UPDATE driveagent_bridge_receipts SET duplicates=duplicates+1
       WHERE client_id=$1 AND kind=$2 AND event_digest=$3 AND enquiry_digest IS NOT DISTINCT FROM $4 RETURNING 1`,
      [link.client_id, message.kind, eventHash, enquiryHash])
    return match.rows?.length ? 'duplicate' as const : 'identity_conflict' as const
  }
  if (!permitted && message.kind === 'event') return 'suppressed' as const

  // Downstream conversion mapping has one consent decision across platforms.
  // Publish only when both advertising and analytics categories are granted.
  const outbound = permitted && message.outbound_owner === 'xeroflow'
    && consent.marketing === 'granted' && consent.analytics === 'granted'
  const attr = permitted ? normalizeBridgedAttribution(message.attribution) : message.attribution
  const now = new Date().toISOString()
  if (message.kind === 'event') {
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
    await appendTrackingSignals(db, [row], now, true)
    if (outbound) {
      const event = buildBrowserCanonicalConversion({ row, marketingConsent: 'granted', receivedAt: now })
      if (event) await appendCanonicalConversionEvent(db, event)
    }
  } else {
    const attribution = permitted
      ? {
          ...attr, browserEventId: message.event_id,
          ...(message.anonymous_id && { anonymous_id: message.anonymous_id }),
          ...(message.session_id && { session_id: message.session_id })
        }
      : null
    const campaign = permitted
      ? await resolveBridgedCampaign(db, link.client_id, attr)
      : { campaignId: null, campaignName: null }
    const intake = createLeadIntakeService({ transaction: callback => callback(db) })
    await intake.ingest({
      lead: {
        client_id: link.client_id, source: 'driveagent', source_lead_id: 'driveagent:' + message.dealer_id + ':' + message.enquiry_id,
        form_id: null, form_name: null, ad_id: null, ad_name: null,
        campaign_id: campaign.campaignId, campaign_name: campaign.campaignName,
        page_id: null, submitted_at: message.occurred_at, field_data: {}, attribution, assigned_to: null, created_by: null
      },
      consentDecision: permitted ? consent.marketing : 'denied', publishConversion: outbound, publishBrowserConfirmation: false,
      enrichAcceptedLead: async (connection, leadId) => {
        if (!permitted) return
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
