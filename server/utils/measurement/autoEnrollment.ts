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
  /** Null when a verified site had no origin-matched traffic in the window. */
  firstSeenAt: string | null
  lastSeenAt: string | null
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

export type EnrollmentOutcome = 'enabled' | 'already_enabled' | 'skipped_opt_out' | 'not_eligible' | 'budget_exhausted' | 'disarmed'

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
  /** Exact row version at grant time (text, microsecond precision); rollback ownership key. */
  startsAt?: string | null
  expiresAt?: string | null
  updatedAt?: string | null
  /** Row version (xmin) at grant time; changes on every UPDATE by any writer. */
  rowVersion?: string | null
}

const SAMPLE_LIMIT = 500
const ENABLED_STATUSES = new Set(['active', 'trial', 'grace'])

function clampInt(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Math.trunc(Number(value))
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function earlier(a: string | null, b: string | null) {
  if (!a) return b
  if (!b) return a
  return b < a ? b : a
}

function later(a: string | null, b: string | null) {
  if (!a) return b
  if (!b) return a
  return b > a ? b : a
}

/**
 * Sites with verified, origin-matched production traffic, deduplicated to one
 * evidence record per client (multi-site groups enrol once). A current
 * independent installation verification qualifies a quiet site on its own,
 * even with no traffic in the window.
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
                SELECT 1 FROM measurement_auto_enrollment_receipts receipt
                 WHERE receipt.client_id = site.client_id
                   AND receipt.outcome IN ('enabled', 'rolled_back')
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
                COALESCE(ARRAY_AGG(DISTINCT recent.origin) FILTER (WHERE recent.origin IS NOT NULL), '{}') AS origins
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
         OR candidate.verified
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
    existing.firstSeenAt = earlier(existing.firstSeenAt, iso(raw.first_seen))
    existing.lastSeenAt = later(existing.lastSeenAt, iso(raw.last_seen))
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
    limits: (row.limits && typeof row.limits === 'object' ? row.limits : {}) as Record<string, unknown>,
    ...('updated_at_text' in row
      ? {
          startsAt: row.starts_at_text == null ? null : String(row.starts_at_text),
          expiresAt: row.expires_at_text == null ? null : String(row.expires_at_text),
          updatedAt: row.updated_at_text == null ? null : String(row.updated_at_text),
          rowVersion: row.row_version == null ? null : String(row.row_version)
        }
      : {})
  }
}

async function writeReceipt(
  db: SqlClient,
  input: {
    clientId: string
    siteId: string | null
    batchId: string
    outcome: Exclude<EnrollmentOutcome, 'not_eligible' | 'budget_exhausted' | 'disarmed'>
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
     ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8)`,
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
 * a per-client advisory lock so concurrent runs settle to one decision, and
 * re-evaluates installation inside the transaction: the client, its tracking
 * sites and their verifications are share-locked through commit, so a site
 * deactivated, re-pointed or de-verified after discovery cannot be granted on
 * stale evidence. When no site still qualifies nothing is written.
 */
export async function enrollInstalledClient(
  transaction: Transaction,
  discovered: InstallationEvidence,
  context: {
    batchId: string
    actor: string
    criteria?: Pick<FindInstalledOptions, 'windowDays' | 'minVisitors'>
    /** Atomic budget of new grants for this batch id across retries and overlaps. */
    maxForBatch?: number
    /**
     * Cron path: re-read the arm switch and cap inside this transaction
     * (share-locked through commit). A disarm or cap reduction committed before
     * this claim applies to it; grants already committed are not undone.
     */
    requireArmed?: boolean
  }
): Promise<EnrollmentResult> {
  return transaction(async (db) => {
    // Lock order is always batch, then client, so concurrent runs cannot deadlock.
    await db.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('measurement-auto-enroll-batch:' || $1::text, 0))`,
      [context.batchId]
    )
    await db.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('measurement-auto-enroll:' || $1::text, 0))`,
      [discovered.clientId]
    )
    await db.query(
      `SELECT client.id FROM agency_clients client WHERE client.id = $1 FOR SHARE`,
      [discovered.clientId]
    )
    await db.query(
      `SELECT site.id FROM tracking_sites site WHERE site.client_id = $1 FOR SHARE`,
      [discovered.clientId]
    )
    await db.query(
      `SELECT verification.id FROM tracking_site_installation_verifications verification
        WHERE verification.client_id = $1 FOR SHARE`,
      [discovered.clientId]
    )
    const current = await findInstalledPixelClients(db, {
      ...context.criteria,
      clientIds: [discovered.clientId],
      includeDecided: true
    })
    const evidence = current.find(item => item.clientId === discovered.clientId)
    if (!evidence) {
      return {
        clientId: discovered.clientId,
        outcome: 'not_eligible',
        reason: 'no site still qualifies at grant time; nothing written',
        entitlementBefore: null,
        entitlementAfter: null
      }
    }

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

    let budget = context.maxForBatch
    if (context.requireArmed) {
      const control = await db.query(
        `SELECT auto_enabled, max_per_run FROM measurement_auto_enrollment_settings
          WHERE singleton = TRUE
          FOR SHARE`
      )
      const row = control.rows?.[0] as { auto_enabled?: boolean, max_per_run?: number } | undefined
      const cap = clampInt(row?.max_per_run, 0, 0, 100)
      if (row?.auto_enabled !== true || cap <= 0) {
        return {
          clientId: evidence.clientId,
          outcome: 'disarmed',
          reason: 'automatic enrolment is disarmed at claim time; nothing written',
          entitlementBefore: null,
          entitlementAfter: null
        }
      }
      budget = budget === undefined ? cap : Math.min(budget, cap)
    }

    const prior = await db.query(
      `SELECT outcome FROM measurement_auto_enrollment_receipts
        WHERE client_id = $1 AND outcome IN ('enabled', 'rolled_back')
        LIMIT 1`,
      [evidence.clientId]
    )
    if (prior.rows?.length) {
      const reason = 'previously enrolled and since removed or rolled back; removal preserved'
      await writeReceipt(db, { ...base, outcome: 'skipped_opt_out', before: null, after: null, evidence: { ...evidenceJson, reason } })
      return { clientId: evidence.clientId, outcome: 'skipped_opt_out', reason, entitlementBefore: null, entitlementAfter: null }
    }

    if (budget !== undefined) {
      const used = await db.query(
        `SELECT COUNT(*)::int AS used FROM measurement_auto_enrollment_receipts
          WHERE batch_id = $1 AND outcome = 'enabled'`,
        [context.batchId]
      )
      if (Number((used.rows?.[0] as { used?: number } | undefined)?.used ?? 0) >= budget) {
        return {
          clientId: evidence.clientId,
          outcome: 'budget_exhausted',
          reason: `batch ${context.batchId} has used its ${budget} grants; left for a later run`,
          entitlementBefore: null,
          entitlementAfter: null
        }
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
       RETURNING status, source, limits,
                 starts_at::text AS starts_at_text,
                 expires_at::text AS expires_at_text,
                 updated_at::text AS updated_at_text,
                 xmin::text AS row_version`,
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
  notEligible: number
  failed: number
  stoppedBy?: 'budget_exhausted' | 'disarmed'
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
    /** Cron path: each grant re-checks the arm switch and cap authoritatively. */
    requireArmed?: boolean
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
    notEligible: 0,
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
      const result = await enrollInstalledClient(deps.transaction, item, {
        batchId,
        actor,
        criteria: { windowDays: options.windowDays, minVisitors: options.minVisitors },
        maxForBatch: options.maxEnrollments,
        requireArmed: options.requireArmed
      })
      summary.results.push(result)
      if (result.outcome === 'enabled') summary.enabled++
      else if (result.outcome === 'already_enabled') summary.alreadyEnabled++
      else if (result.outcome === 'not_eligible') summary.notEligible++
      else if (result.outcome === 'budget_exhausted' || result.outcome === 'disarmed') {
        summary.stoppedBy = result.outcome
        break
      } else summary.skipped++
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

/**
 * Roll back one batch with compare-and-set ownership. A grant is suspended
 * only when the current row is still exactly the row the batch's `enabled`
 * receipt recorded: same row version (xmin, which any UPDATE changes, even
 * one that leaves updated_at alone), updated_at, status, source, limits and
 * dates. Edited, reactivated or otherwise superseded grants are skipped and
 * reported, as are older receipts with no ownership snapshot. The UPDATE
 * re-checks the version on the locked row, so an edit committed concurrently
 * wins. Each suspension appends a `rolled_back` receipt in the same
 * transaction; a rolled-back client is never re-enrolled automatically.
 */
export interface RollbackResult {
  rolledBack: string[]
  superseded: string[]
  alreadyRolledBack: string[]
}

export async function rollbackEnrollmentBatch(
  transaction: Transaction,
  batchId: string,
  actor: string
): Promise<RollbackResult> {
  return transaction(async (db) => {
    const targets = await db.query(
      `SELECT receipt.client_id,
              EXISTS (
                SELECT 1 FROM measurement_auto_enrollment_receipts done
                 WHERE done.client_id = receipt.client_id AND done.outcome = 'rolled_back'
              ) AS already_rolled_back
         FROM measurement_auto_enrollment_receipts receipt
        WHERE receipt.batch_id = $1 AND receipt.outcome = 'enabled'`,
      [batchId]
    )
    const result = await db.query(
      `WITH targets AS (
         SELECT receipt.client_id, receipt.site_id, receipt.entitlement_after AS granted
           FROM measurement_auto_enrollment_receipts receipt
          WHERE receipt.batch_id = $1 AND receipt.outcome = 'enabled'
            AND NOT EXISTS (
              SELECT 1 FROM measurement_auto_enrollment_receipts done
               WHERE done.client_id = receipt.client_id AND done.outcome = 'rolled_back'
            )
            AND receipt.entitlement_after ? 'rowVersion'
            AND receipt.entitlement_after ? 'updatedAt'
       ), suspended AS (
         UPDATE client_feature_entitlements entitlement
            SET status = 'suspended', updated_at = NOW()
           FROM targets
          WHERE entitlement.client_id = targets.client_id
            AND entitlement.feature_key = $2
            AND entitlement.xmin::text = targets.granted->>'rowVersion'
            AND entitlement.updated_at = (targets.granted->>'updatedAt')::timestamptz
            AND entitlement.source = $3
            AND entitlement.source = targets.granted->>'source'
            AND entitlement.status = 'active'
            AND entitlement.status = targets.granted->>'status'
            AND entitlement.limits = targets.granted->'limits'
            AND entitlement.starts_at IS NOT DISTINCT FROM (targets.granted->>'startsAt')::timestamptz
            AND entitlement.expires_at IS NOT DISTINCT FROM (targets.granted->>'expiresAt')::timestamptz
          RETURNING entitlement.client_id
       )
       INSERT INTO measurement_auto_enrollment_receipts (
         client_id, site_id, batch_id, outcome, entitlement_before, entitlement_after, evidence, actor
       )
       SELECT targets.client_id, targets.site_id, $1, 'rolled_back',
              targets.granted,
              jsonb_build_object('status', 'suspended', 'source', $3::text),
              '{}'::jsonb, $4
         FROM targets JOIN suspended USING (client_id)
       RETURNING client_id`,
      [batchId, INCLUDED_MEASUREMENT_FEATURE, INCLUDED_MEASUREMENT_SOURCE, actor]
    )
    const rolledBack = (result.rows ?? []).map(row => String((row as { client_id: string }).client_id))
    const rows = (targets.rows ?? []) as Array<{ client_id: string, already_rolled_back: boolean }>
    return {
      rolledBack,
      alreadyRolledBack: rows.filter(row => row.already_rolled_back).map(row => String(row.client_id)),
      superseded: rows
        .filter(row => !row.already_rolled_back && !rolledBack.includes(String(row.client_id)))
        .map(row => String(row.client_id))
    }
  })
}
