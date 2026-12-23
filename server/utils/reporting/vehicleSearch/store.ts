import { createHash } from 'node:crypto'
import type { AcceptedEventStatus, HostedSearchEvent, QaSearchEvent, SearchEvent, SearchSiteBinding } from './contract'

export interface SearchDatabase {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
}

export const siteValues = (site: SearchSiteBinding) => [site.siteId, site.clientId, 'https://' + site.hostname]
export const sitePredicate = `s.id=$1 AND s.client_id=$2 AND s.is_active AND c.is_active
  AND $3 = ANY(s.allowed_origins)
  AND NOT EXISTS (SELECT 1 FROM tracking_sites conflicting
    WHERE conflicting.id<>s.id AND conflicting.is_active AND $3 = ANY(conflicting.allowed_origins))`

export async function hasQaSite(db: SearchDatabase, site: SearchSiteBinding) {
  const { rows } = await db.query(`SELECT 1 FROM tracking_sites s
    JOIN agency_clients c ON c.id=s.client_id WHERE current_database() = 'vehicle_search_qa' AND ${sitePredicate} FOR SHARE OF s,c`, siteValues(site))
  return rows.length === 1
}

export async function recordSearchEvent(db: SearchDatabase, site: SearchSiteBinding, message: QaSearchEvent) {
  if (message.dealer_id !== site.dealerId || message.hostname !== site.hostname) return 'unavailable'
  if (message.environment !== 'qa' || !await hasQaSite(db, site)) return 'unavailable'
  return recordScopedSearchEvent(db, site, site.siteId, message)
}

export async function recordScopedHostedSearchEvent(
  db: SearchDatabase, site: SearchSiteBinding, scopeId: string, message: HostedSearchEvent, body: Uint8Array
) {
  return recordScopedSearchEvent(db, site, scopeId, message, createHash('sha256').update(body).digest('hex'))
}

async function recordScopedSearchEvent(
  db: SearchDatabase, site: SearchSiteBinding, scopeId: string, message: SearchEvent, rawDigest?: string
): Promise<AcceptedEventStatus | 'identity_conflict'> {
  const { search_id: searchId, event_id: eventId, type } = message
  const scope = [site.siteId, message.environment, scopeId]
  const key = [...scope, searchId]
  const resultCount = type === 'search_completed' ? message.result_count : null
  const duration = type === 'search_completed' ? message.duration_ms : null
  const listingKey = type === 'vehicle_opened' ? message.listing_ref : ''
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const eventDigest = digest(eventId)
  const payloadDigest = rawDigest ?? digest(JSON.stringify([
    message.version, message.environment, message.dealer_id, message.hostname, message.source, message.purpose,
    searchId, type, message.occurred_at, type === 'analytics_withdrawn' ? null : message.consent.decided_at,
    listingKey, resultCount, duration
  ]))
  const { rows: created } = await db.query(`INSERT INTO vehicle_search_event_claims (site_id, environment, scope_id, event_digest, payload_digest)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING 1`, [...scope, eventDigest, payloadDigest])
  if (!created.length) {
    const { rows: [claim] } = await db.query(`SELECT payload_digest FROM vehicle_search_event_claims
      WHERE site_id=$1 AND environment=$2 AND scope_id=$3 AND event_digest=$4`, [...scope, eventDigest])
    if (claim?.payload_digest !== payloadDigest) return 'identity_conflict'
  }
  // The row lock serializes writes for a search with withdrawal and its tombstone.
  await db.query(`INSERT INTO vehicle_search_sessions(site_id, environment, scope_id, search_id)
    VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, key)
  const { rows: [session] } = await db.query(`SELECT withdrawn FROM vehicle_search_sessions
    WHERE site_id=$1 AND environment=$2 AND scope_id=$3 AND search_id=$4 FOR UPDATE`, key)
  if (!created.length) {
    if (type === 'analytics_withdrawn') return 'withdrawn'
    return session.withdrawn ? 'suppressed' : 'duplicate'
  }
  if (type === 'analytics_withdrawn') {
    await db.query(`UPDATE vehicle_search_sessions SET withdrawn=true WHERE site_id=$1 AND environment=$2 AND scope_id=$3 AND search_id=$4`, key)
    await db.query(`DELETE FROM vehicle_search_events WHERE site_id=$1 AND environment=$2 AND scope_id=$3 AND search_id=$4`, key)
    return 'withdrawn'
  }
  if (session.withdrawn) return 'suppressed'
  const { rows } = await db.query(`INSERT INTO vehicle_search_events
    (site_id, environment, scope_id, search_id, event_id, event_type, listing_key, occurred_at, result_count, duration_ms)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING 1`,
  [...key, eventId, type, listingKey, message.occurred_at, resultCount, duration])
  return rows.length ? 'accepted' : 'duplicate'
}
