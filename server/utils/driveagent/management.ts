import { z } from 'zod'
import type { LeadTransactionClient } from '../leads/db'
import { isPersonaIdentityEnabled } from '../persona/feature'
import { codeSchema, domainSchema, ownerSchema } from './contract'

export const clientSchema = z.object({ clientId: z.string().uuid() }).strict()
export const configureSchema = clientSchema.extend({
  trackingSiteId: z.string().uuid(), dealerId: z.string().uuid(), dealerCode: codeSchema,
  domain: domainSchema, outboundOwner: ownerSchema.default('driveagent'), apply: z.boolean().default(false)
}).strict()

export async function configureBridge(db: LeadTransactionClient, input: z.infer<typeof configureSchema>, actor: string) {
  const params = [input.clientId, input.trackingSiteId, input.dealerId, input.dealerCode, input.domain, input.outboundOwner]
  const eligible = await db.query(
    `SELECT s.id FROM tracking_sites s
       JOIN agency_clients c ON c.id=s.client_id AND c.is_active
       JOIN client_measurement_profiles p ON p.client_id=c.id
      WHERE s.client_id=$1 AND s.id=$2 AND s.is_active AND ('https://' || $5::text)=ANY(s.allowed_origins)
        AND NOT EXISTS (SELECT 1 FROM tracking_sites other WHERE other.client_id <> s.client_id
          AND other.is_active AND ('https://' || $5::text)=ANY(other.allowed_origins))
        AND (p.tracking_site_id IS NULL OR p.tracking_site_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM driveagent_bridge_links l
          WHERE (l.client_id=$1 OR l.tracking_site_id=$2 OR l.driveagent_dealer_id=$3 OR l.driveagent_dealer_code=$4 OR l.domain=$5)
            AND (l.client_id,l.tracking_site_id,l.driveagent_dealer_id,l.driveagent_dealer_code,l.domain,l.outbound_owner)
              IS DISTINCT FROM ($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,$6::text))
      FOR UPDATE OF p,s`, params)
  if (!eligible.rows?.length) throw new Error('Ineligible link')
  if (input.apply) {
    const created = await db.query(
      `INSERT INTO driveagent_bridge_links(client_id,tracking_site_id,driveagent_dealer_id,driveagent_dealer_code,domain,outbound_owner,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (client_id) DO NOTHING RETURNING 1`, [...params, actor])
    const verified = await db.query(
      `SELECT 1 FROM driveagent_bridge_links WHERE client_id=$1 AND tracking_site_id=$2 AND driveagent_dealer_id=$3
        AND driveagent_dealer_code=$4 AND domain=$5 AND outbound_owner=$6 FOR SHARE`, params)
    if (!verified.rows?.length) throw new Error('Conflicting link')
    await db.query(
      `UPDATE client_measurement_profiles SET tracking_site_id=$2, collection_tier='backend_only',
         config_version=config_version+1, cache_status='stale', updated_at=now()
       WHERE client_id=$1 AND (tracking_site_id IS DISTINCT FROM $2 OR collection_tier <> 'backend_only')`, params.slice(0, 2))
    if (created.rows?.length) await db.query(
      `INSERT INTO client_feature_entitlements(client_id,feature_key,status,source,limits)
       SELECT $1,'persona.identity','active','driveagent_measurement_included','{"included":true,"scope":"internal_measurement"}'::jsonb
       WHERE NOT EXISTS (SELECT 1 FROM client_entitlement_overrides WHERE client_id=$1 AND feature_key='persona.identity')
         AND NOT EXISTS (SELECT 1 FROM measurement_auto_enrollment_designations WHERE client_id=$1)
         AND EXISTS (SELECT 1 FROM client_measurement_profiles WHERE client_id=$1 AND desired_enabled AND desired_state_source <> 'explicit_opt_out')
       ON CONFLICT (client_id,feature_key) DO NOTHING`, [input.clientId])
  }
  return { ...input, status: input.apply ? 'linked' : 'preview', collectionTier: 'backend_only',
    personaEnabled: await isPersonaIdentityEnabled(input.clientId, db) }
}

export async function bridgeHealth(db: LeadTransactionClient, clientId: string) {
  const result = await db.query(
    `SELECT l.driveagent_dealer_id,l.driveagent_dealer_code,l.domain,l.tracking_site_id,l.outbound_owner,
       p.collection_tier,p.desired_enabled,p.environment,
       EXISTS(SELECT 1 FROM tracking_sites s WHERE s.client_id=c.id AND s.is_active) AS has_site,
       EXISTS(SELECT 1 FROM tracking_events e JOIN tracking_sites s ON s.id=e.site_id
         WHERE s.client_id=c.id AND e.origin=ANY(s.allowed_origins) AND e.received_at >= now()-interval '7 days') AS browser_seen
       FROM agency_clients c LEFT JOIN driveagent_bridge_links l ON l.client_id=c.id
       LEFT JOIN client_measurement_profiles p ON p.client_id=c.id WHERE c.id=$1 AND c.is_active`, [clientId])
  const link = result.rows?.[0] as { driveagent_dealer_id: string | null, browser_seen: boolean } | undefined
  if (!link) throw new Error('Unavailable client')
  const counts = await db.query(
    `SELECT count(*) FILTER (WHERE kind='event' AND permitted)::int AS events,
       count(*) FILTER (WHERE kind='enquiry')::int AS enquiries,
       count(*) FILTER (WHERE kind='enquiry' AND attributed)::int AS attributed_enquiries,
       count(*) FILTER (WHERE NOT permitted)::int AS suppressed_measurements,
       coalesce(sum(duplicates),0)::int AS retries
       FROM driveagent_bridge_receipts WHERE client_id=$1 AND received_at >= now()-interval '7 days'`, [clientId])
  const health = counts.rows![0] as { events: number, enquiries: number, attributed_enquiries: number }
  const matched = await db.query(
    `SELECT count(*)::int AS matched FROM leads lead JOIN driveagent_bridge_links l ON l.client_id=lead.client_id
      WHERE lead.client_id=$1 AND lead.source='driveagent'
        AND lead.source_lead_id LIKE ('driveagent:' || l.driveagent_dealer_id::text || ':%')
        AND lead.deleted_at IS NULL AND lead.ingested_at >= now()-interval '7 days'
        AND EXISTS (SELECT 1 FROM tracking_events e WHERE e.site_id=l.tracking_site_id
          AND e.event_data->>'transport'='driveagent'
          AND (e.event_id=lead.attribution->>'browserEventId' OR
            (e.session_id=lead.attribution->>'session_id' AND e.anon_id=lead.attribution->>'anonymous_id'
              AND e.occurred_at <= lead.submitted_at AND e.occurred_at >= lead.submitted_at-interval '7 days'))
          AND (e.gclid=lead.attribution->>'gclid' OR e.gbraid=lead.attribution->>'gbraid'
            OR e.wbraid=lead.attribution->>'wbraid' OR e.fbclid=lead.attribution->>'fbclid'
            OR e.utm_campaign=lead.attribution->>'utm_campaign'))`, [clientId])
  const matchedEnquiries = Number((matched.rows?.[0] as { matched: number }).matched)
  const candidates = await db.query('SELECT id FROM tracking_sites WHERE client_id=$1 AND is_active ORDER BY id LIMIT 50', [clientId])
  const readiness = await db.query(
    `SELECT platform, bool_or(enabled AND environment='live' AND health_status='ready') AS ready
       FROM conversion_destinations WHERE client_id=$1 AND platform IN ('ga4','meta','google_data_manager') GROUP BY platform`, [clientId])
  const platforms = new Map((readiness.rows as Array<{ platform: string, ready: boolean }>).map(r => [r.platform, r.ready]))
  return { transport: link.driveagent_dealer_id ? 'driveagent_server' : link.browser_seen ? 'external_browser_observed' : 'unverified',
    ...link, personaEnabled: await isPersonaIdentityEnabled(clientId, db), windowDays: 7, ...health,
    trackingSiteIds: (candidates.rows as { id: string }[]).map(s => s.id),
    matchedEnquiries, attributionMatchRate: health.enquiries ? matchedEnquiries / health.enquiries : null,
    configuredLiveDestinations: { ga4: platforms.get('ga4') ?? false, googleAds: platforms.get('google_data_manager') ?? false, meta: platforms.get('meta') ?? false },
    nextStep: !link.driveagent_dealer_id
      ? 'Preview the dealer link against an active tracking site with its exact HTTPS origin.'
      : !health.events
          ? 'Check sender signing, tenant mapping, consent and the agreed outbound owner.'
          : !health.enquiries ? 'Await a genuine accepted enquiry.' : !health.attributed_enquiries ? 'Check the saved enquiry attribution on the sender.' : 'Monitor recent activity.' }
}
