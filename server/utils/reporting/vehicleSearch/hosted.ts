import { createError } from 'h3'
import type { AcceptedEventStatus, HostedSearchEvent, SearchSiteBinding } from './contract'
import { recordScopedHostedSearchEvent, sitePredicate, siteValues, type SearchDatabase } from './store'

export type HostedSearchScope = { grantId: string, site: SearchSiteBinding, appHost: string, dbRole: string }
type HostedIntakeStatus = AcceptedEventStatus | 'unavailable' | 'paused' | 'identity_conflict'
export type HostedIntakeMode = 'active' | 'withdrawals_only'

async function lockGrant(db: SearchDatabase, scope: HostedSearchScope) {
  // The grant update trigger uses the corresponding exclusive lock. The app role needs only SELECT.
  await db.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))', [scope.grantId])
  const { rows: [grant] } = await db.query(`
    SELECT g.read_enabled, g.events_enabled, g.withdrawal_enabled
    FROM vehicle_search_hosted_grants g
    JOIN tracking_sites s ON s.id=g.site_id JOIN agency_clients c ON c.id=s.client_id
    WHERE ${sitePredicate} AND current_database()<>'vehicle_search_qa'
      AND g.id=$4 AND g.client_id=s.client_id AND g.dealer_id=$5 AND g.hostname=$6
      AND g.app_hostname=$7 AND g.db_role=$8 AND current_user=g.db_role
  `, [...siteValues(scope.site), scope.grantId, scope.site.dealerId, scope.site.hostname, scope.appHost, scope.dbRole])
  return grant as { read_enabled: boolean, events_enabled: boolean, withdrawal_enabled: boolean } | undefined
}

async function audit(db: SearchDatabase, grantId: string, channel: 'intake' | 'read', outcome: string) {
  await db.query(`
    INSERT INTO vehicle_search_hosted_audit(grant_id,audit_day,channel,outcome)
    VALUES ($1,(now() AT TIME ZONE 'UTC')::date,$2,$3)
    ON CONFLICT (grant_id,audit_day,channel,outcome) DO UPDATE SET count=vehicle_search_hosted_audit.count+1
  `, [grantId, channel, outcome])
}

export async function collectHostedSearchEvent(
  db: SearchDatabase, scope: HostedSearchScope, mode: HostedIntakeMode, event: HostedSearchEvent, body: Uint8Array
): Promise<HostedIntakeStatus> {
  const { site, grantId } = scope
  if (event.environment !== 'internal' || event.site_id !== site.siteId || event.client_id !== site.clientId
    || event.dealer_id !== site.dealerId || event.hostname !== site.hostname) return 'unavailable'
  const grant = await lockGrant(db, scope)
  if (!grant) return 'unavailable'
  const withdrawing = event.type === 'analytics_withdrawn'
  if (!grant.withdrawal_enabled || (!withdrawing && (mode !== 'active' || !grant.events_enabled))) {
    await audit(db, grantId, 'intake', 'paused')
    return 'paused'
  }
  const result = await recordScopedHostedSearchEvent(db, site, grantId, event, body)
  await audit(db, grantId, 'intake', result)
  return result
}

export async function readAuditedHostedSearchReport<T>(db: SearchDatabase, scope: HostedSearchScope, read: () => Promise<T>) {
  if (!(await lockGrant(db, scope))?.read_enabled) {
    throw createError({ statusCode: 403, statusMessage: 'Vehicle search report permission required' })
  }
  const result = await read()
  await audit(db, scope.grantId, 'read', 'read')
  return result
}
