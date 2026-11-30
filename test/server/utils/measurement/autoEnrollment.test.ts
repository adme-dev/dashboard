import { describe, expect, it } from 'vitest'
import {
  INCLUDED_MEASUREMENT_SOURCE,
  enrollInstalledClient,
  findInstalledPixelClients,
  readAutoEnrollmentSettings,
  reconcileIncludedMeasurementEnrollment,
  type InstallationEvidence,
  type SqlClient,
  type Transaction
} from '../../../../server/utils/measurement/autoEnrollment'

interface Entitlement { status: string, source: string, limits: Record<string, unknown> }

/** Minimal in-memory stand-in for the tables the enrolment path touches. */
function fakeStore(seed: {
  entitlements?: Record<string, Entitlement>
  overrides?: string[]
  profileOptOut?: string[]
  designated?: string[]
  inactive?: string[]
  ineligible?: string[]
  siteRows?: Array<Record<string, unknown>>
} = {}) {
  const entitlements = new Map(Object.entries(seed.entitlements ?? {}))
  const receipts: Array<Record<string, unknown>> = []
  const statements: string[] = []
  let locks = 0

  const db: SqlClient = {
    async query(sql, params = []) {
      statements.push(sql)
      const clientId = String(params[0])
      if (sql.includes('pg_advisory_xact_lock')) {
        locks++
        return { rows: [{}] }
      }
      if (sql.includes('FOR SHARE')) return { rows: [] }
      if (sql.includes('WITH candidate_sites')) {
        const scoped = Array.isArray(params[0]) ? params[0] as string[] : null
        const rows = seed.siteRows ?? (scoped
          ? scoped.filter(id => !(seed.ineligible ?? []).includes(id)).map(id => ({
              site_id: 'site-a', client_id: id, verified: false, visitors: 12, events: 120,
              first_seen: '2026-11-20T00:00:00.000Z', last_seen: '2026-11-30T00:00:00.000Z', origins: ['https://dealer.example']
            }))
          : [])
        return { rows: scoped ? rows.filter(row => scoped.includes(String(row.client_id))) : rows }
      }
      if (sql.includes('outcome IN (\'enabled\', \'rolled_back\')')) {
        return { rows: receipts.filter(r => r.client_id === clientId && ['enabled', 'rolled_back'].includes(String(r.outcome))) }
      }
      if (sql.includes('AS used FROM measurement_auto_enrollment_receipts')) {
        return { rows: [{ used: receipts.filter(r => r.batch_id === params[0] && r.outcome === 'enabled').length }] }
      }
      if (sql.includes('FROM client_feature_entitlements') && sql.includes('FOR UPDATE')) {
        const row = entitlements.get(clientId)
        return { rows: row ? [row] : [] }
      }
      if (sql.includes('AS has_override')) {
        return {
          rows: [{
            has_override: (seed.overrides ?? []).includes(clientId),
            profile_opt_out: (seed.profileOptOut ?? []).includes(clientId),
            designated: (seed.designated ?? []).includes(clientId),
            client_active: !(seed.inactive ?? []).includes(clientId)
          }]
        }
      }
      if (sql.includes('INSERT INTO client_feature_entitlements')) {
        if (entitlements.has(clientId)) return { rows: [] }
        const row = { status: 'active', source: String(params[2]), limits: JSON.parse(String(params[3])) }
        entitlements.set(clientId, row)
        return { rows: [row] }
      }
      if (sql.includes('FROM client_feature_entitlements')) {
        const row = entitlements.get(clientId)
        return { rows: row ? [row] : [] }
      }
      if (sql.includes('INSERT INTO measurement_auto_enrollment_receipts')) {
        const outcome = String(params[3])
        if (outcome === 'enabled' && receipts.some(r => r.client_id === clientId && r.outcome === 'enabled')) {
          throw new Error('duplicate key value violates unique constraint "idx_measurement_auto_enrollment_one_enable"')
        }
        receipts.push({ client_id: clientId, site_id: params[1], batch_id: params[2], outcome, evidence: JSON.parse(String(params[6])) })
        return { rows: [] }
      }
      throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`)
    }
  }
  const transaction: Transaction = async callback => callback(db)
  return { db, transaction, entitlements, receipts, statements, locks: () => locks }
}

function evidence(clientId: string, overrides: Partial<InstallationEvidence> = {}): InstallationEvidence {
  return {
    clientId,
    siteIds: ['site-a'],
    primarySiteId: 'site-a',
    visitors: 12,
    sampledEvents: 120,
    firstSeenAt: '2026-11-20T00:00:00.000Z',
    lastSeenAt: '2026-11-30T00:00:00.000Z',
    origins: ['https://dealer.example'],
    verifiedSiteIds: [],
    ...overrides
  }
}

const context = { batchId: 'batch-1', actor: 'test' }

describe('included pixel measurement enrolment', () => {
  it('enables persona.identity for an installed, undecided client with a receipt', async () => {
    const store = fakeStore()
    const result = await enrollInstalledClient(store.transaction, evidence('client-1'), context)

    expect(result.outcome).toBe('enabled')
    expect(store.entitlements.get('client-1')).toEqual({
      status: 'active',
      source: INCLUDED_MEASUREMENT_SOURCE,
      limits: { included: true, scope: 'internal_measurement' }
    })
    expect(store.receipts).toEqual([
      expect.objectContaining({ client_id: 'client-1', outcome: 'enabled', site_id: 'site-a' })
    ])
    expect(store.locks()).toBe(2) // batch lock, then client lock
  })

  it('only grants persona.identity — never CRM, lead-capture, billing or consent writes', async () => {
    const store = fakeStore()
    await enrollInstalledClient(store.transaction, evidence('client-1'), context)
    const writes = store.statements.filter(sql => /\b(INSERT|UPDATE|DELETE)\b/.test(sql))
    expect(writes.join('\n')).not.toMatch(/crm\.core|lead_capture_mode|client_subscriptions|billing_plan|consent|retention_days|audience/i)
    expect(writes.every(sql => /client_feature_entitlements|measurement_auto_enrollment_receipts/.test(sql))).toBe(true)
  })

  it('is idempotent on repeat installation and retries', async () => {
    const store = fakeStore()
    await enrollInstalledClient(store.transaction, evidence('client-1'), context)
    const second = await enrollInstalledClient(store.transaction, evidence('client-1'), { ...context, batchId: 'batch-2' })

    expect(second.outcome).toBe('already_enabled')
    expect(store.receipts.filter(r => r.outcome === 'enabled')).toHaveLength(1)
    expect(store.entitlements.size).toBe(1)
  })

  it('preserves an existing pilot enrolment and its limits', async () => {
    const pilot = { status: 'trial', source: 'south_morang_pilot', limits: { read_only: true, max_profiles: 250 } }
    const store = fakeStore({ entitlements: { 'client-1': pilot } })
    const result = await enrollInstalledClient(store.transaction, evidence('client-1'), context)

    expect(result.outcome).toBe('already_enabled')
    expect(store.entitlements.get('client-1')).toEqual(pilot)
    expect(store.statements.some(sql => sql.includes('INSERT INTO client_feature_entitlements'))).toBe(false)
  })

  it.each([
    ['suspended entitlement', { entitlements: { 'client-1': { status: 'suspended', source: 'agency', limits: {} } } }],
    ['cancelled entitlement', { entitlements: { 'client-1': { status: 'cancelled', source: 'billing', limits: {} } } }],
    ['billing override', { overrides: ['client-1'] }],
    ['measurement profile opt-out', { profileOptOut: ['client-1'] }],
    ['internal designation', { designated: ['client-1'] }],
    ['inactive client', { inactive: ['client-1'] }]
  ])('preserves an explicit decision: %s', async (_label, seed) => {
    const store = fakeStore(seed)
    const before = store.entitlements.get('client-1')
    const result = await enrollInstalledClient(store.transaction, evidence('client-1'), context)

    expect(result.outcome).toBe('skipped_opt_out')
    expect(store.entitlements.get('client-1')).toEqual(before)
    expect(store.receipts).toEqual([expect.objectContaining({ outcome: 'skipped_opt_out' })])
  })

  it('treats a concurrent writer that wins the insert as the decision of record', async () => {
    const store = fakeStore()
    const raced: SqlClient = {
      async query(sql, params) {
        if (sql.includes('INSERT INTO client_feature_entitlements')) {
          store.entitlements.set('client-1', { status: 'active', source: 'agency', limits: {} })
          return { rows: [] }
        }
        return store.db.query(sql, params)
      }
    }
    const result = await enrollInstalledClient(async cb => cb(raced), evidence('client-1'), context)
    expect(result.outcome).toBe('already_enabled')
    expect(store.entitlements.get('client-1')?.source).toBe('agency')
  })

  it('dedupes multi-site groups to one tenant record and keeps tenants separate', async () => {
    const store = fakeStore({
      siteRows: [
        { site_id: 'site-a', client_id: 'group-1', verified: false, visitors: 40, events: 500, first_seen: '2026-11-20T00:00:00Z', last_seen: '2026-11-30T00:00:00Z', origins: ['https://a.example'] },
        { site_id: 'site-b', client_id: 'group-1', verified: true, visitors: 1, events: 2, first_seen: '2026-11-18T00:00:00Z', last_seen: '2026-11-29T00:00:00Z', origins: ['https://b.example'] },
        { site_id: 'site-c', client_id: 'other-1', verified: false, visitors: 5, events: 30, first_seen: '2026-11-25T00:00:00Z', last_seen: '2026-11-30T01:00:00Z', origins: ['https://c.example'] }
      ]
    })
    const found = await findInstalledPixelClients(store.db)

    expect(found).toHaveLength(2)
    expect(found[0]).toMatchObject({
      clientId: 'group-1',
      siteIds: ['site-a', 'site-b'],
      primarySiteId: 'site-a',
      verifiedSiteIds: ['site-b'],
      firstSeenAt: '2026-11-18T00:00:00Z',
      origins: ['https://a.example', 'https://b.example']
    })
    expect(found[1]).toMatchObject({ clientId: 'other-1', siteIds: ['site-c'] })
  })

  it('requires origin-matched traffic and lets verified low-volume sites qualify', async () => {
    const store = fakeStore()
    await findInstalledPixelClients(store.db, { windowDays: 14, minVisitors: 3 })
    const sql = store.statements.find(s => s.includes('WITH candidate_sites')) ?? ''
    expect(sql).toContain('event.origin = ANY(candidate.allowed_origins)')
    expect(sql).toContain('site.is_active = TRUE')
    expect(sql).toContain('client.is_active = TRUE')
    expect(sql).toContain('measurement_auto_enrollment_designations')
    expect(sql).toMatch(/OR candidate\.verified\s/)
    expect(sql).not.toMatch(/candidate\.verified AND sample\.visitors/)
    expect(sql).toContain('event.client_id = candidate.client_id')
  })

  it('reconciles a fleet, counting each outcome, and dry runs write nothing', async () => {
    const siteRows = [
      { site_id: 's1', client_id: 'new-1', verified: false, visitors: 9, events: 90, first_seen: 'a', last_seen: 'b', origins: [] },
      { site_id: 's2', client_id: 'pilot-1', verified: false, visitors: 9, events: 90, first_seen: 'a', last_seen: 'b', origins: [] },
      { site_id: 's3', client_id: 'optout-1', verified: false, visitors: 9, events: 90, first_seen: 'a', last_seen: 'b', origins: [] }
    ]
    const seed = {
      siteRows,
      entitlements: { 'pilot-1': { status: 'trial', source: 'pilot', limits: {} } },
      profileOptOut: ['optout-1']
    }
    const dry = fakeStore(seed)
    const drySummary = await reconcileIncludedMeasurementEnrollment(dry, { dryRun: true })
    expect(drySummary.candidates).toBe(3)
    expect(dry.receipts).toHaveLength(0)

    const store = fakeStore(seed)
    const summary = await reconcileIncludedMeasurementEnrollment(store, { batchId: 'b1' })
    expect(summary).toMatchObject({ candidates: 3, enabled: 1, alreadyEnabled: 1, skipped: 1, failed: 0 })
  })

  it('caps new enrolments per run', async () => {
    const siteRows = ['a', 'b', 'c', 'd'].map(id => ({ site_id: `s-${id}`, client_id: `c-${id}`, verified: false, visitors: 9, events: 9, first_seen: 'a', last_seen: 'b', origins: [] }))
    const store = fakeStore({ siteRows })
    const summary = await reconcileIncludedMeasurementEnrollment(store, { maxEnrollments: 2 })
    expect(summary.enabled).toBe(2)
    expect(store.entitlements.size).toBe(2)
  })

  it('treats a missing or unreadable arm switch as disarmed', async () => {
    const missingTable = {
      query: async () => {
        throw new Error('relation does not exist')
      }
    }
    await expect(readAutoEnrollmentSettings(missingTable))
      .resolves.toEqual({ autoEnabled: false, maxPerRun: 0 })
    await expect(readAutoEnrollmentSettings({ query: async () => ({ rows: [] }) }))
      .resolves.toEqual({ autoEnabled: false, maxPerRun: 0 })
    await expect(readAutoEnrollmentSettings({ query: async () => ({ rows: [{ auto_enabled: true, max_per_run: 5 }] }) }))
      .resolves.toEqual({ autoEnabled: true, maxPerRun: 5 })
  })

  it('lets a currently verified site with no traffic in the window qualify (null timestamps)', async () => {
    const store = fakeStore({
      siteRows: [
        { site_id: 'quiet', client_id: 'group-q', verified: true, visitors: 0, events: 0, first_seen: null, last_seen: null, origins: [] },
        { site_id: 'busy', client_id: 'group-q', verified: false, visitors: 4, events: 40, first_seen: '2026-11-25T00:00:00Z', last_seen: '2026-11-30T00:00:00Z', origins: ['https://busy.example'] },
        { site_id: 'solo', client_id: 'quiet-only', verified: true, visitors: 0, events: 0, first_seen: null, last_seen: null, origins: [] }
      ]
    })
    const found = await findInstalledPixelClients(store.db)
    expect(found.find(item => item.clientId === 'group-q')).toMatchObject({
      siteIds: ['quiet', 'busy'],
      verifiedSiteIds: ['quiet'],
      firstSeenAt: '2026-11-25T00:00:00Z',
      lastSeenAt: '2026-11-30T00:00:00Z'
    })
    const solo = found.find(item => item.clientId === 'quiet-only')
    expect(solo).toMatchObject({ verifiedSiteIds: ['solo'], firstSeenAt: null, lastSeenAt: null, visitors: 0 })
    const result = await enrollInstalledClient(store.transaction, solo!, context)
    expect(result.outcome).toBe('enabled')
  })

  it('re-evaluates eligibility inside the grant: a site deactivated after discovery is not granted', async () => {
    const store = fakeStore({ ineligible: ['client-1'] })
    const result = await enrollInstalledClient(store.transaction, evidence('client-1'), context)
    expect(result.outcome).toBe('not_eligible')
    expect(store.entitlements.size).toBe(0)
    expect(store.receipts).toHaveLength(0)
    const order = store.statements.map(sql => sql.includes('FOR SHARE') ? 'share' : sql.includes('WITH candidate_sites') ? 'find' : sql.includes('INSERT INTO client_feature_entitlements') ? 'grant' : '')
      .filter(Boolean)
    expect(order).toEqual(['share', 'share', 'share', 'find'])
  })

  it('does not re-enrol a client whose earlier included grant was removed', async () => {
    const store = fakeStore()
    await enrollInstalledClient(store.transaction, evidence('client-1'), context)
    store.entitlements.delete('client-1')
    const again = await enrollInstalledClient(store.transaction, evidence('client-1'), { ...context, batchId: 'batch-later' })
    expect(again.outcome).toBe('skipped_opt_out')
    expect(store.entitlements.has('client-1')).toBe(false)
    expect(store.receipts.filter(r => r.outcome === 'enabled')).toHaveLength(1)
  })

  it('enforces a per-batch grant budget across separate invocations', async () => {
    const store = fakeStore()
    const first = await enrollInstalledClient(store.transaction, evidence('a'), { ...context, maxForBatch: 1 })
    const second = await enrollInstalledClient(store.transaction, evidence('b'), { ...context, maxForBatch: 1 })
    expect([first.outcome, second.outcome]).toEqual(['enabled', 'budget_exhausted'])
    expect(store.entitlements.has('b')).toBe(false)
  })
})
