/**
 * Included 360 measurement for clients with an installed XeroFlow pixel.
 *
 * A site counts as installed only from production readback: recent events
 * whose browser origin is one of the site's own allowed origins, from at least
 * `minVisitors` distinct anonymous visitors. An issued write key with no
 * traffic, an inactive site, a removed site or a site whose traffic comes
 * from somewhere else does not qualify.
 *
 * Enrolment grants the tenant-scoped `persona.identity` entitlement with the
 * source `pixel_measurement_included`. It never changes billing plans,
 * subscriptions, lead-capture mode, CRM access, consent, retention, audience
 * authorisation or external conversion delivery.
 *
 * Any existing `persona.identity` decision is preserved: a client-level row in
 * any status (active, trial, suspended, cancelled...), a billing override, or a
 * measurement profile marked as an explicit opt-out. Each client is enrolled at
 * most once (unique `enabled` receipt) under a per-client advisory lock, so
 * retries and concurrent reconciliation cannot duplicate or overwrite it.
 */

export const INCLUDED_MEASUREMENT_FEATURE = 'persona.identity'
export const INCLUDED_MEASUREMENT_SOURCE = 'pixel_measurement_included'
export const INCLUDED_MEASUREMENT_LIMITS = Object.freeze({
  included: true,
  scope: 'internal_measurement'
})

export interface SqlClient {
  query(sql: string, params?: unknown[]): Promise<{ rows?: unknown[] }>
}

export type Transaction = <T>(callback: (db: SqlClient) => Promise<T>) => Promise<T>

export interface InstallationEvidence {
  clientId: string
  siteIds: string[]
  primarySiteId: string
  visitors: number
  sampledEvents: number
  firstSeenAt: string
  lastSeenAt: string
  origins: string[]
  /** Sites qualifying through independent installation verification. */
  verifiedSiteIds: string[]
}

export interface FindInstalledOptions {
  windowDays?: number
  minVisitors?: number
  clientIds?: string[] | null
  /** Include clients that already have a persona decision (inventory mode). */
  includeDecided?: boolean
}

export type EnrollmentOutcome = 'enabled' | 'already_enabled' | 'skipped_opt_out'

export interface EnrollmentResult {
  clientId: string
  outcome: EnrollmentOutcome
  reason: string
  entitlementBefore: EntitlementSnapshot | null
  entitlementAfter: EntitlementSnapshot | null
}

export interface EntitlementSnapshot {
  status: string
  source: string
  limits: Record<string, unknown>
}

const SAMPLE_LIMIT = 500
const ENABLED_STATUSES = new Set(['active', 'trial', 'grace'])

function clampInt(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Math.trunc(Number(value))
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

/**
 * Sites with verified, origin-matched production traffic, deduplicated to one
 * evidence record per client (multi-site groups enrol once).
 */
export async function findInstalledPixelClients(
  db: SqlClient,
  options: FindInstalledOptions = {}
): Promise<InstallationEvidence[]> {
  const windowDays = clampInt(options.windowDays, 14, 1, 120)
  const minVisitors = clampInt(options.minVisitors, 3, 1, 1000)
  const clientIds = options.clientIds?.length ? options.clientIds : null
  const includeDecided = options.includeDecided === true

  const result = await db.query(
    `WITH candidate_sites AS (
       SELECT site.id AS site_id, site.client_id, site.allowed_origins,
              EXISTS (
                SELECT 1 FROM tracking_site_installation_verifications verification
                 WHERE verification.site_id = site.id
                   AND verification.client_id = site.client_id
                   AND verification.expires_at > NOW()
              ) AS verified
         FROM tracking_sites site
         JOIN agency_clients client
           ON client.id = site.client_id
          AND client.is_active = TRUE
        WHERE site.is_active = TRUE
          AND cardinality(site.allowed_origins) > 0
          AND ($1::uuid[] IS NULL OR site.client_id = ANY($1::uuid[]))
          AND NOT EXISTS (
            SELECT 1 FROM measurement_auto_enrollment_designations designation
             WHERE designation.client_id = site.client_id
          )
          AND (
            $4::boolean
            OR (
              NOT EXISTS (
                SELECT 1 FROM client_feature_entitlements entitlement
                 WHERE entitlement.client_id = site.client_id
                   AND entitlement.feature_key = $5
              )
              AND NOT EXISTS (
                SELECT 1 FROM client_entitlement_overrides override_row
                 WHERE override_row.client_id = site.client_id
                   AND override_row.feature_key = $5
              )
              AND NOT EXISTS (
                SELECT 1 FROM client_measurement_profiles profile
                 WHERE profile.client_id = site.client_id
                   AND (profile.desired_enabled = FALSE
                        OR profile.desired_state_source = 'explicit_opt_out')
              )
            )
          )
     )
     SELECT candidate.site_id,
            candidate.client_id,
            candidate.verified,
            sample.visitors,
            sample.events,
            sample.first_seen,
            sample.last_seen,
            sample.origins
       FROM candidate_sites candidate
       CROSS JOIN LATERAL (
         SELECT COUNT(DISTINCT recent.anon_id)::int AS visitors,
                COUNT(*)::int AS events,
                MIN(recent.received_at) AS first_seen,
                MAX(recent.received_at) AS last_seen,
                ARRAY_AGG(DISTINCT recent.origin) AS origins
           FROM (
             SELECT event.anon_id, event.received_at, event.origin
               FROM tracking_events event
              WHERE event.client_id = candidate.client_id
                AND event.site_id = candidate.site_id
                AND event.received_at > NOW() - MAKE_INTERVAL(days => $2::int)
                AND event.origin = ANY(candidate.allowed_origins)
              ORDER BY event.received_at DESC
              LIMIT ${SAMPLE_LIMIT}
           ) recent
       ) sample
      WHERE sample.visitors >= $3::int
         OR (candidate.verified AND sample.visitors >= 1)
      ORDER BY candidate.client_id, sample.visitors DESC, candidate.site_id`,
    [clientIds, windowDays, minVisitors, includeDecided, INCLUDED_MEASUREMENT_FEATURE]
  )

  const byClient = new Map<string, InstallationEvidence>()
  for (const raw of (result.rows ?? []) as Array<Record<string, unknown>>) {
    const clientId = String(raw.client_id)
    const siteId = String(raw.site_id)
    const origins = Array.isArray(raw.origins) ? raw.origins.map(String) : []
    const existing = byClient.get(clientId)
    if (!existing) {
      byClient.set(clientId, {
        clientId,
        siteIds: [siteId],
        primarySiteId: siteId,
        visitors: Number(raw.visitors) || 0,
        sampledEvents: Number(raw.events) || 0,
        firstSeenAt: iso(raw.first_seen),
        lastSeenAt: iso(raw.last_seen),
        origins,
        verifiedSiteIds: raw.verified ? [siteId] : []
      })
      continue
    }
    existing.siteIds.push(siteId)
    if (raw.verified) existing.verifiedSiteIds.push(siteId)
    existing.sampledEvents += Number(raw.events) || 0
    existing.visitors += Number(raw.visitors) || 0
    if (iso(raw.first_seen) < existing.firstSeenAt) existing.firstSeenAt = iso(raw.first_seen)
    if (iso(raw.last_seen) > existing.lastSeenAt) existing.lastSeenAt = iso(raw.last_seen)
    for (const origin of origins) {
      if (!existing.origins.includes(origin)) existing.origins.push(origin)
    }
  }
  return [...byClient.values()]
}

function snapshot(row: Record<string, unknown> | undefined): EntitlementSnapshot | null {
  if (!row) return null
  return {
    status: String(row.status),
    source: String(row.source),
    limits: (row.limits && typeof row.limits === 'object' ? row.limits : {}) as Record<string, unknown>
  }
}

async function writeReceipt(
  db: SqlClient,
  input: {
    clientId: string
    siteId: string | null
    batchId: string
    outcome: EnrollmentOutcome
    before: EntitlementSnapshot | null
    after: EntitlementSnapshot | null
    evidence: Record<string, unknown>
    actor: string
  }
) {
  await db.query(
    `INSERT INTO measurement_auto_enrollment_receipts (
       client_id, site_id, batch_id, outcome,
       entitlement_before, entitlement_after, evidence, actor
     ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8)
     ON CONFLICT DO NOTHING`,
    [
      input.clientId,
      input.siteId,
      input.batchId,
      input.outcome,
      input.before ? JSON.stringify(input.before) : null,
      input.after ? JSON.stringify(input.after) : null,
      JSON.stringify(input.evidence),
      input.actor
    ]
  )
}

/**
 * Enrol one client inside a single transaction. Re-checks every opt-out under
 * a per-client advisory lock so concurrent runs settle to one decision.
 */
export async function enrollInstalledClient(
  transaction: Transaction,
  evidence: InstallationEvidence,
  context: { batchId: string, actor: string }
): Promise<EnrollmentResult> {
  return transaction(async (db) => {
    await db.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('measurement-auto-enroll:' || $1::text, 0))`,
      [evidence.clientId]
    )

    const evidenceJson = {
      siteIds: evidence.siteIds,
      visitorsSampled: evidence.visitors,
      eventsSampled: evidence.sampledEvents,
      firstSeenAt: evidence.firstSeenAt,
      lastSeenAt: evidence.lastSeenAt,
      origins: evidence.origins,
      verifiedSiteIds: evidence.verifiedSiteIds
    }
    const base = {
      clientId: evidence.clientId,
      siteId: evidence.primarySiteId,
      batchId: context.batchId,
      evidence: evidenceJson,
      actor: context.actor
    }

    const existing = await db.query(
      `SELECT status, source, limits
         FROM client_feature_entitlements
        WHERE client_id = $1 AND feature_key = $2
        FOR UPDATE`,
      [evidence.clientId, INCLUDED_MEASUREMENT_FEATURE]
    )
    const before = snapshot(existing.rows?.[0] as Record<string, unknown> | undefined)

    if (before) {
      const outcome: EnrollmentOutcome = ENABLED_STATUSES.has(before.status)
        ? 'already_enabled'
        : 'skipped_opt_out'
      await writeReceipt(db, { ...base, outcome, before, after: before })
      return {
        clientId: evidence.clientId,
        outcome,
        reason: outcome === 'already_enabled'
          ? `existing ${before.source} entitlement (${before.status}) preserved`
          : `existing ${before.source} entitlement is ${before.status}; decision preserved`,
        entitlementBefore: before,
        entitlementAfter: before
      }
    }

    const blockers = await db.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM client_entitlement_overrides
            WHERE client_id = $1 AND feature_key = $2
         ) AS has_override,
         EXISTS (
           SELECT 1 FROM client_measurement_profiles
            WHERE client_id = $1
              AND (desired_enabled = FALSE OR desired_state_source = 'explicit_opt_out')
         ) AS profile_opt_out,
         EXISTS (
           SELECT 1 FROM measurement_auto_enrollment_designations WHERE client_id = $1
         ) AS designated,
         EXISTS (
           SELECT 1 FROM agency_clients WHERE id = $1 AND is_active = TRUE
         ) AS client_active`,
      [evidence.clientId, INCLUDED_MEASUREMENT_FEATURE]
    )
    const flags = (blockers.rows?.[0] ?? {}) as Record<string, unknown>
    if (flags.has_override || flags.profile_opt_out || flags.designated || !flags.client_active) {
      const reason = flags.has_override
        ? 'billing override for persona.identity preserved'
        : flags.profile_opt_out
          ? 'measurement profile explicit opt-out preserved'
          : flags.designated
            ? 'designated internal property; excluded from client rollout'
            : 'client is inactive'
      await writeReceipt(db, { ...base, outcome: 'skipped_opt_out', before: null, after: null, evidence: { ...evidenceJson, reason } })
      return {
        clientId: evidence.clientId,
        outcome: 'skipped_opt_out',
        reason,
        entitlementBefore: null,
        entitlementAfter: null
      }
    }

    const inserted = await db.query(
      `INSERT INTO client_feature_entitlements (
         client_id, feature_key, status, source, limits, starts_at, updated_at
       ) VALUES ($1, $2, 'active', $3, $4::jsonb, NOW(), NOW())
       ON CONFLICT (client_id, feature_key) DO NOTHING
       RETURNING status, source, limits`,
      [
        evidence.clientId,
        INCLUDED_MEASUREMENT_FEATURE,
        INCLUDED_MEASUREMENT_SOURCE,
        JSON.stringify(INCLUDED_MEASUREMENT_LIMITS)
      ]
    )
    const after = snapshot(inserted.rows?.[0] as Record<string, unknown> | undefined)
    if (!after) {
      // Lost a race with a writer that does not take the advisory lock.
      const current = await db.query(
        `SELECT status, source, limits FROM client_feature_entitlements
          WHERE client_id = $1 AND feature_key = $2`,
        [evidence.clientId, INCLUDED_MEASUREMENT_FEATURE]
      )
      const now = snapshot(current.rows?.[0] as Record<string, unknown> | undefined)
      const outcome: EnrollmentOutcome = now && ENABLED_STATUSES.has(now.status) ? 'already_enabled' : 'skipped_opt_out'
      await writeReceipt(db, { ...base, outcome, before: now, after: now })
      return { clientId: evidence.clientId, outcome, reason: 'concurrent decision preserved', entitlementBefore: now, entitlementAfter: now }
    }

    await writeReceipt(db, { ...base, outcome: 'enabled', before: null, after })
    return {
      clientId: evidence.clientId,
      outcome: 'enabled',
      reason: 'installed pixel; included measurement enabled',
      entitlementBefore: null,
      entitlementAfter: after
    }
  })
}

export interface AutoEnrollmentSettings {
  autoEnabled: boolean
  maxPerRun: number
}

/** Arm switch for the cron path. Missing table/row means disarmed. */
export async function readAutoEnrollmentSettings(db: SqlClient): Promise<AutoEnrollmentSettings> {
  try {
    const result = await db.query(
      `SELECT auto_enabled, max_per_run FROM measurement_auto_enrollment_settings WHERE singleton = TRUE`
    )
    const row = result.rows?.[0] as { auto_enabled?: boolean, max_per_run?: number } | undefined
    return { autoEnabled: row?.auto_enabled === true, maxPerRun: clampInt(row?.max_per_run, 0, 0, 100) }
  } catch {
    return { autoEnabled: false, maxPerRun: 0 }
  }
}

export interface ReconcileSummary {
  batchId: string
  candidates: number
  enabled: number
  alreadyEnabled: number
  skipped: number
  failed: number
  results: EnrollmentResult[]
  failures: Array<{ clientId: string, error: string }>
}

/**
 * Find installed, undecided clients and enrol each one. Safe to run on every
 * cron tick: decided clients are excluded up front and re-checked under lock.
 */
export async function reconcileIncludedMeasurementEnrollment(
  deps: { db: SqlClient, transaction: Transaction },
  options: FindInstalledOptions & {
    batchId?: string
    actor?: string
    dryRun?: boolean
    /** Enrol at most this many new clients; the rest wait for the next run. */
    maxEnrollments?: number
  } = {}
): Promise<ReconcileSummary & { evidence: InstallationEvidence[] }> {
  const batchId = options.batchId || `auto-${new Date().toISOString().slice(0, 10)}`
  const actor = options.actor || 'system:measurement-auto-enrollment'
  const evidence = await findInstalledPixelClients(deps.db, { ...options, includeDecided: false })
  const summary: ReconcileSummary & { evidence: InstallationEvidence[] } = {
    batchId,
    candidates: evidence.length,
    enabled: 0,
    alreadyEnabled: 0,
    skipped: 0,
    failed: 0,
    results: [],
    failures: [],
    evidence
  }
  if (options.dryRun) return summary

  const cap = options.maxEnrollments === undefined ? Infinity : Math.max(0, options.maxEnrollments)
  for (const item of evidence) {
    if (summary.enabled >= cap) break
    try {
      const result = await enrollInstalledClient(deps.transaction, item, { batchId, actor })
      summary.results.push(result)
      if (result.outcome === 'enabled') summary.enabled++
      else if (result.outcome === 'already_enabled') summary.alreadyEnabled++
      else summary.skipped++
    } catch (error) {
      summary.failed++
      summary.failures.push({
        clientId: item.clientId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return summary
}
