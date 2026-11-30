/**
 * Native PostgreSQL regressions for included pixel measurement enrolment
 * (migrations 525–527 + server/utils/measurement/autoEnrollment.ts).
 *
 * Requires an isolated database named pixel_measurement_test; every run works
 * inside its own schema and drops it afterwards.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  enrollInstalledClient,
  findInstalledPixelClients,
  reconcileIncludedMeasurementEnrollment,
  rollbackEnrollmentBatch,
  type SqlClient,
  type Transaction
} from '../../server/utils/measurement/autoEnrollment'

const connection = process.env.PIXEL_MEASUREMENT_TEST_DATABASE_URL
if (connection && new URL(connection).pathname !== '/pixel_measurement_test') {
  throw new Error('Pixel measurement tests require an isolated pixel_measurement_test database')
}

const schema = `pixel_measurement_${randomUUID().replaceAll('-', '')}`
let pool: Pool | null = null

const migrations = [
  '525_pixel_measurement_auto_enrollment.sql',
  '526_pixel_measurement_auto_enrollment_arm.sql',
  '527_pixel_measurement_receipt_site_reference.sql'
].map(name => readFileSync(`server/database/migrations/${name}`, 'utf8'))

const STUB_SCHEMA = `
  CREATE TABLE agency_clients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
  );
  CREATE TABLE tracking_sites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    allowed_origins TEXT[] NOT NULL DEFAULT '{}',
    is_active BOOLEAN NOT NULL DEFAULT TRUE
  );
  CREATE TABLE tracking_events (
    id BIGSERIAL PRIMARY KEY,
    site_id UUID NOT NULL REFERENCES tracking_sites(id) ON DELETE CASCADE,
    client_id UUID NOT NULL,
    anon_id TEXT NOT NULL,
    origin TEXT,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE client_feature_entitlements (
    client_id UUID NOT NULL REFERENCES agency_clients(id) ON DELETE CASCADE,
    feature_key TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'agency',
    limits JSONB NOT NULL DEFAULT '{}'::jsonb,
    starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, feature_key)
  );
  CREATE TABLE client_entitlement_overrides (
    client_id UUID NOT NULL,
    feature_key TEXT NOT NULL,
    status TEXT NOT NULL,
    starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ
  );
  CREATE TABLE client_measurement_profiles (
    client_id UUID UNIQUE NOT NULL,
    desired_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    desired_state_source TEXT NOT NULL DEFAULT 'new_client_default'
  );
`

const db: SqlClient = { query: (sql, params) => pool!.query(sql, params as unknown[]) }
const transaction: Transaction = async (callback) => {
  const client = await pool!.connect()
  try {
    await client.query('BEGIN')
    const result = await callback({ query: (sql, params) => client.query(sql, params as unknown[]) })
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

async function addClient(name: string) {
  return (await pool!.query(`INSERT INTO agency_clients (name) VALUES ($1) RETURNING id`, [name])).rows[0].id as string
}
async function addSite(clientId: string, host: string) {
  return (await pool!.query(
    `INSERT INTO tracking_sites (client_id, name, allowed_origins) VALUES ($1, $2, $3) RETURNING id`,
    [clientId, host, [`https://${host}`]]
  )).rows[0].id as string
}
async function addVisitors(clientId: string, siteId: string, host: string, count: number) {
  for (let index = 0; index < count; index++) {
    await pool!.query(
      `INSERT INTO tracking_events (site_id, client_id, anon_id, origin) VALUES ($1, $2, $3, $4)`,
      [siteId, clientId, `anon-${siteId}-${index}`, `https://${host}`]
    )
  }
}
async function installed(name: string, visitors = 4) {
  const clientId = await addClient(name)
  const host = `${name}.example`
  const siteId = await addSite(clientId, host)
  await addVisitors(clientId, siteId, host, visitors)
  return { clientId, siteId, host }
}
async function grant(clientId: string) {
  return (await pool!.query(
    `SELECT status, source FROM client_feature_entitlements WHERE client_id = $1 AND feature_key = 'persona.identity'`,
    [clientId]
  )).rows[0] ?? null
}
async function receipts(clientId: string) {
  return (await pool!.query(
    `SELECT outcome, batch_id, site_id FROM measurement_auto_enrollment_receipts WHERE client_id = $1 ORDER BY created_at`,
    [clientId]
  )).rows
}
async function arm(enabled: boolean, maxPerRun = 5) {
  await pool!.query(`UPDATE measurement_auto_enrollment_settings SET auto_enabled = $1, max_per_run = $2`, [enabled, maxPerRun])
}
/** Wait until another backend in this database is blocked on a lock. */
async function waitForLockWaiter() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const waiting = await pool!.query(
      `SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`
    )
    if (waiting.rows.length) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('no backend ever waited on the lock')
}
async function hold(sql: string, params: unknown[]): Promise<PoolClient> {
  const client = await pool!.connect()
  await client.query('BEGIN')
  await client.query(sql, params)
  return client
}
async function release(client: PoolClient) {
  await client.query('COMMIT')
  client.release()
}

describe.skipIf(!connection)('pixel measurement enrolment on native PostgreSQL', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    const admin = new Pool({ connectionString: connection, max: 1 })
    await admin.query(`CREATE SCHEMA "${schema}"`)
    await admin.end()
    const scoped = new URL(connection!)
    scoped.searchParams.set('options', `-c search_path=${schema}`)
    pool = new Pool({ connectionString: scoped.toString(), max: 8 })
    await pool.query(STUB_SCHEMA)
    for (const sql of migrations) await pool.query(sql)
    for (const sql of migrations) await pool.query(sql) // idempotent re-run
  }, 120_000)

  beforeEach(async () => {
    await arm(false, 5)
  })

  afterAll(async () => {
    if (!pool) return
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await pool.end()
  }, 120_000)

  it('deleting a receipted tracking site keeps the receipt and its site reference', async () => {
    const { clientId, siteId } = await installed('deletable')
    await reconcileIncludedMeasurementEnrollment({ db, transaction }, { clientIds: [clientId], batchId: 'delete-batch' })
    await pool!.query(`DELETE FROM tracking_sites WHERE id = $1`, [siteId])
    expect(await receipts(clientId)).toEqual([{ outcome: 'enabled', batch_id: 'delete-batch', site_id: siteId }])
    await expect(pool!.query(`UPDATE measurement_auto_enrollment_receipts SET batch_id = 'x' WHERE client_id = $1`, [clientId]))
      .rejects.toThrow(/append-only/)
  })

  it('a currently verified quiet site with no traffic in the window qualifies', async () => {
    const clientId = await addClient('quiet')
    const siteId = await addSite(clientId, 'quiet.example')
    expect(await findInstalledPixelClients(db, { clientIds: [clientId] })).toHaveLength(0)
    await pool!.query(
      `INSERT INTO tracking_site_installation_verifications (site_id, client_id, method, verified_by)
       VALUES ($1, $2, 'operator_live_check', 'test')`,
      [siteId, clientId]
    )
    const summary = await reconcileIncludedMeasurementEnrollment({ db, transaction }, { clientIds: [clientId], batchId: 'quiet-batch' })
    expect(summary.enabled).toBe(1)
    expect(summary.evidence[0]).toMatchObject({ visitors: 0, firstSeenAt: null, verifiedSiteIds: [siteId] })
  })

  it('a sole site deactivated after discovery (committed) is not granted', async () => {
    const { clientId, siteId } = await installed('deactivated-before')
    const [discovered] = await findInstalledPixelClients(db, { clientIds: [clientId] })
    await pool!.query(`UPDATE tracking_sites SET is_active = FALSE WHERE id = $1`, [siteId])
    const result = await enrollInstalledClient(transaction, discovered!, { batchId: 'stale', actor: 'test' })
    expect(result.outcome).toBe('not_eligible')
    expect(await grant(clientId)).toBeNull()
    expect(await receipts(clientId)).toEqual([])
  })

  it('a deactivation racing the grant is serialised: the grant waits, then sees it', async () => {
    const { clientId, siteId } = await installed('deactivated-racing')
    const [discovered] = await findInstalledPixelClients(db, { clientIds: [clientId] })
    const deactivation = await hold(`UPDATE tracking_sites SET is_active = FALSE WHERE id = $1`, [siteId])
    const pending = enrollInstalledClient(transaction, discovered!, { batchId: 'race', actor: 'test' })
    await waitForLockWaiter()
    await release(deactivation)
    expect((await pending).outcome).toBe('not_eligible')
    expect(await grant(clientId)).toBeNull()
  })

  it('a grant in flight blocks a deactivation until it commits', async () => {
    const { clientId, siteId } = await installed('grant-first')
    const [discovered] = await findInstalledPixelClients(db, { clientIds: [clientId] })
    let deactivationDone = false
    const result = await transaction(async (tx) => {
      // Run the grant body in an outer transaction we control, then try to deactivate.
      const inner: Transaction = async callback => callback(tx)
      const enrolled = await enrollInstalledClient(inner, discovered!, { batchId: 'grant-first', actor: 'test' })
      const blocked = pool!.query(`UPDATE tracking_sites SET is_active = FALSE WHERE id = $1`, [siteId])
        .then(() => { deactivationDone = true })
      await waitForLockWaiter()
      expect(deactivationDone).toBe(false)
      void blocked
      return enrolled
    })
    expect(result.outcome).toBe('enabled')
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(deactivationDone).toBe(true)
  })

  it('another still-qualifying site keeps the client eligible', async () => {
    const { clientId, siteId, host } = await installed('two-sites')
    void host
    const second = await addSite(clientId, 'two-sites-b.example')
    await addVisitors(clientId, second, 'two-sites-b.example', 3)
    const [discovered] = await findInstalledPixelClients(db, { clientIds: [clientId] })
    await pool!.query(`UPDATE tracking_sites SET is_active = FALSE WHERE id = $1`, [siteId])
    const result = await enrollInstalledClient(transaction, discovered!, { batchId: 'two-sites', actor: 'test' })
    expect(result.outcome).toBe('enabled')
    expect((await receipts(clientId))[0]).toMatchObject({ outcome: 'enabled', site_id: second })
  })

  it('cap = 1 holds across simultaneous invocations of the same logical tick', async () => {
    const ids = await Promise.all(['cap-a', 'cap-b', 'cap-c'].map(async name => (await installed(name)).clientId))
    await arm(true, 1)
    const runs = await Promise.all([1, 2, 3].map(() =>
      reconcileIncludedMeasurementEnrollment({ db, transaction }, {
        clientIds: ids, batchId: 'auto-tick', maxEnrollments: 1, requireArmed: true
      })
    ))
    const granted = (await Promise.all(ids.map(grant))).filter(Boolean)
    const enabledReceipts = (await pool!.query(
      `SELECT COUNT(*)::int AS n FROM measurement_auto_enrollment_receipts WHERE batch_id = 'auto-tick' AND outcome = 'enabled'`
    )).rows[0].n
    expect(granted).toHaveLength(1)
    expect(enabledReceipts).toBe(1)
    expect(runs.reduce((sum, run) => sum + run.enabled, 0)).toBe(1)
  })

  it('a disarm committed before a claim applies to that claim; earlier grants stand', async () => {
    const first = await installed('disarm-a')
    const second = await installed('disarm-b')
    await arm(true, 5)
    const [a] = await findInstalledPixelClients(db, { clientIds: [first.clientId] })
    const [b] = await findInstalledPixelClients(db, { clientIds: [second.clientId] })
    const one = await enrollInstalledClient(transaction, a!, { batchId: 'disarm', actor: 'test', requireArmed: true })
    await arm(false, 5)
    const two = await enrollInstalledClient(transaction, b!, { batchId: 'disarm', actor: 'test', requireArmed: true })
    expect([one.outcome, two.outcome]).toEqual(['enabled', 'disarmed'])
    expect(await grant(first.clientId)).toMatchObject({ status: 'active' })
    expect(await grant(second.clientId)).toBeNull()
    expect(await receipts(second.clientId)).toEqual([])
  })

  it('a cap reduction committed before a claim applies to that claim', async () => {
    const ids = await Promise.all(['shrink-a', 'shrink-b'].map(async name => (await installed(name)).clientId))
    await arm(true, 5)
    const [a] = await findInstalledPixelClients(db, { clientIds: [ids[0]!] })
    const [b] = await findInstalledPixelClients(db, { clientIds: [ids[1]!] })
    expect((await enrollInstalledClient(transaction, a!, { batchId: 'shrink', actor: 'test', requireArmed: true, maxForBatch: 5 })).outcome).toBe('enabled')
    await arm(true, 1)
    expect((await enrollInstalledClient(transaction, b!, { batchId: 'shrink', actor: 'test', requireArmed: true, maxForBatch: 5 })).outcome).toBe('budget_exhausted')
  })

  it('repeated reconciliation after a removal never re-grants without a receipt', async () => {
    const { clientId } = await installed('removed')
    await reconcileIncludedMeasurementEnrollment({ db, transaction }, { clientIds: [clientId], batchId: 'first' })
    await pool!.query(`DELETE FROM client_feature_entitlements WHERE client_id = $1`, [clientId])
    for (const batchId of ['later-1', 'later-2']) {
      const summary = await reconcileIncludedMeasurementEnrollment({ db, transaction }, { clientIds: [clientId], batchId })
      expect(summary.enabled).toBe(0)
    }
    const [forced] = await findInstalledPixelClients(db, { clientIds: [clientId], includeDecided: true })
    expect((await enrollInstalledClient(transaction, forced!, { batchId: 'forced', actor: 'test' })).outcome).toBe('skipped_opt_out')
    expect(await grant(clientId)).toBeNull()
    expect((await receipts(clientId)).filter(row => row.outcome === 'enabled')).toHaveLength(1)
  })

  it('rollback suspends only the grant its batch owns and blocks re-enrolment', async () => {
    const owned = await installed('rollback-owned')
    const other = await installed('rollback-other')
    const pilot = await installed('rollback-pilot')
    await pool!.query(
      `INSERT INTO client_feature_entitlements (client_id, feature_key, status, source) VALUES ($1, 'persona.identity', 'trial', 'pilot')`,
      [pilot.clientId]
    )
    await reconcileIncludedMeasurementEnrollment({ db, transaction }, { clientIds: [owned.clientId, pilot.clientId], batchId: 'rb-1' })
    await reconcileIncludedMeasurementEnrollment({ db, transaction }, { clientIds: [other.clientId], batchId: 'rb-2' })

    expect(await rollbackEnrollmentBatch(transaction, 'rb-1', 'test'))
      .toEqual({ rolledBack: [owned.clientId], superseded: [], alreadyRolledBack: [] })
    expect(await grant(owned.clientId)).toMatchObject({ status: 'suspended' })
    expect(await grant(other.clientId)).toMatchObject({ status: 'active' })
    expect(await grant(pilot.clientId)).toMatchObject({ status: 'trial', source: 'pilot' })
    expect(await rollbackEnrollmentBatch(transaction, 'rb-1', 'test'))
      .toEqual({ rolledBack: [], superseded: [], alreadyRolledBack: [owned.clientId] })

    const again = await reconcileIncludedMeasurementEnrollment({ db, transaction }, { clientIds: [owned.clientId], batchId: 'rb-3' })
    expect(again.enabled).toBe(0)
    expect(await grant(owned.clientId)).toMatchObject({ status: 'suspended' })
  })

  async function enrolled(name: string, batchId: string) {
    const { clientId } = await installed(name)
    await reconcileIncludedMeasurementEnrollment({ db, transaction }, { clientIds: [clientId], batchId })
    expect(await grant(clientId)).toMatchObject({ status: 'active', source: 'pixel_measurement_included' })
    return clientId
  }

  it('rollback leaves an operator-edited grant alone (limits and expiry, updated_at bumped)', async () => {
    const clientId = await enrolled('edited-limits', 'cas-edit')
    await pool!.query(
      `UPDATE client_feature_entitlements
          SET limits = '{"max_profiles": 500}'::jsonb, expires_at = NOW() + INTERVAL '1 year', updated_at = NOW()
        WHERE client_id = $1`,
      [clientId]
    )
    expect(await rollbackEnrollmentBatch(transaction, 'cas-edit', 'test'))
      .toEqual({ rolledBack: [], superseded: [clientId], alreadyRolledBack: [] })
    expect(await grant(clientId)).toMatchObject({ status: 'active' })
  })

  it('rollback detects a suspend/reactivate round trip that left every value untouched (row version)', async () => {
    const clientId = await enrolled('edited-silently', 'cas-silent')
    // Same values, no updated_at bump: only the row version tells this apart.
    await pool!.query(`UPDATE client_feature_entitlements SET status = 'suspended' WHERE client_id = $1`, [clientId])
    await pool!.query(`UPDATE client_feature_entitlements SET status = 'active' WHERE client_id = $1`, [clientId])
    expect((await rollbackEnrollmentBatch(transaction, 'cas-silent', 'test')).superseded).toEqual([clientId])
    expect(await grant(clientId)).toMatchObject({ status: 'active' })
  })

  it('rollback leaves a suspended-then-reactivated grant alone, even with identical values', async () => {
    const clientId = await enrolled('reactivated', 'cas-reactivate')
    const original = (await pool!.query(`SELECT updated_at FROM client_feature_entitlements WHERE client_id = $1`, [clientId])).rows[0].updated_at
    await pool!.query(`UPDATE client_feature_entitlements SET status = 'suspended' WHERE client_id = $1`, [clientId])
    await pool!.query(`UPDATE client_feature_entitlements SET status = 'active', updated_at = $2 WHERE client_id = $1`, [clientId, original])
    expect((await rollbackEnrollmentBatch(transaction, 'cas-reactivate', 'test')).superseded).toEqual([clientId])
    expect(await grant(clientId)).toMatchObject({ status: 'active' })
  })

  it('a concurrent operator edit that commits first wins over rollback', async () => {
    const clientId = await enrolled('concurrent-edit', 'cas-concurrent')
    const edit = await hold(`UPDATE client_feature_entitlements SET limits = '{"edited": true}'::jsonb WHERE client_id = $1`, [clientId])
    const pending = rollbackEnrollmentBatch(transaction, 'cas-concurrent', 'test')
    await waitForLockWaiter()
    await release(edit)
    expect(await pending).toEqual({ rolledBack: [], superseded: [clientId], alreadyRolledBack: [] })
    expect(await grant(clientId)).toMatchObject({ status: 'active' })
  })

  it('an older receipt without an ownership snapshot is never rolled back', async () => {
    const { clientId, siteId } = await installed('legacy-receipt')
    await pool!.query(
      `INSERT INTO client_feature_entitlements (client_id, feature_key, status, source) VALUES ($1, 'persona.identity', 'active', 'pixel_measurement_included')`,
      [clientId]
    )
    await pool!.query(
      `INSERT INTO measurement_auto_enrollment_receipts (client_id, site_id, batch_id, outcome, entitlement_after, actor)
       VALUES ($1, $2, 'legacy', 'enabled', '{"status":"active","source":"pixel_measurement_included","limits":{}}'::jsonb, 'test')`,
      [clientId, siteId]
    )
    expect((await rollbackEnrollmentBatch(transaction, 'legacy', 'test')).superseded).toEqual([clientId])
    expect(await grant(clientId)).toMatchObject({ status: 'active' })
  })

  it('an unchanged grant rolls back and records the grant it owned', async () => {
    const clientId = await enrolled('unchanged', 'cas-unchanged')
    expect(await rollbackEnrollmentBatch(transaction, 'cas-unchanged', 'test'))
      .toEqual({ rolledBack: [clientId], superseded: [], alreadyRolledBack: [] })
    const rows = (await pool!.query(
      `SELECT outcome, entitlement_before FROM measurement_auto_enrollment_receipts WHERE client_id = $1 ORDER BY created_at`,
      [clientId]
    )).rows
    expect(rows.map(row => row.outcome)).toEqual(['enabled', 'rolled_back'])
    expect(rows[1].entitlement_before).toHaveProperty('rowVersion')
  })
})
