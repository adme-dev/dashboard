import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import pg from 'pg'
import {
  authenticateSearchEvent, hostedSearchEventSchema, searchEventSchema, signHostedSearchReceipt, validSearchEventTime
} from '../../../server/utils/reporting/vehicleSearch/contract'
import { collectHostedSearchEvent, readAuditedHostedSearchReport, type HostedIntakeMode } from '../../../server/utils/reporting/vehicleSearch/hosted'
import { loadVehicleSearchReport } from '../../../server/utils/reporting/vehicleSearch/report'

const site = {
  siteId: '00000000-0000-4000-8000-000000000581',
  clientId: '00000000-0000-4000-8000-000000000582',
  dealerId: '00000000-0000-4000-8000-000000000583',
  hostname: 'dealer.example', dealerCode: 'example-dealer', clientName: 'Example Dealer'
}
const scope = { site, grantId: randomUUID(), appHost: 'reporting.example', dbRole: 'qa' }
const occurred = '2026-12-18T03:00:00.000Z'
const search = {
  version: 1, environment: 'internal', site_id: site.siteId, client_id: site.clientId,
  dealer_id: site.dealerId, hostname: site.hostname, source: 'driveagent_search', purpose: 'analytics',
  type: 'search_completed', search_id: randomUUID(), event_id: randomUUID(), occurred_at: occurred,
  result_count: 2, duration_ms: 140, consent: { analytics: true, decided_at: occurred }
}
const { consent: _consent, result_count: _resultCount, duration_ms: _durationMs, ...common } = search
const withdrawal = { ...common, event_id: randomUUID(), type: 'analytics_withdrawn' }

test('production-format envelope and receipt use separate signatures and strict scopes', () => {
  const key = 'synthetic-hosted-fixture-secret-only'
  const message = hostedSearchEventSchema.parse(search)
  const bytes = Buffer.from(JSON.stringify(search))
  const now = Date.parse(occurred)
  const timestamp = String(now / 1000)
  const sign = (prefix: string) => 'v1=' + createHmac('sha256', key).update(prefix + timestamp + '.').update(bytes).digest('hex')
  assert.equal(authenticateSearchEvent(key, timestamp, sign('vehicle-search.internal.v1.'), bytes, now, 'internal'), true)
  assert.equal(authenticateSearchEvent(key, timestamp, sign('vehicle-search.v1.'), bytes, now, 'internal'), false)
  assert.equal(authenticateSearchEvent(key, timestamp, sign('vehicle-search.internal.v1.'), bytes, now), false)
  assert.equal(authenticateSearchEvent(key, timestamp, sign('vehicle-search.internal.v1.'), bytes, now + 300_001, 'internal'), false)
  assert.equal(searchEventSchema.safeParse(search).success, false)
  assert.equal(hostedSearchEventSchema.safeParse({ ...search, environment: 'qa' }).success, false)
  assert.equal(hostedSearchEventSchema.safeParse({ ...search, client_id: undefined }).success, false)
  assert.equal(hostedSearchEventSchema.safeParse({ ...search, prompt: 'fixture text' }).success, false)
  assert.equal(hostedSearchEventSchema.safeParse({ ...withdrawal, consent: search.consent }).success, false)
  assert.equal(validSearchEventTime(message, now + 8 * 86_400_000), false)
  assert.equal(validSearchEventTime(hostedSearchEventSchema.parse(withdrawal), now + 8 * 86_400_000), true)
  const checksum = createHash('sha256').update(bytes).digest('hex')
  const receipt = signHostedSearchReceipt(key, message, bytes, 'accepted')
  assert.deepEqual(receipt.receipt, {
    version: 1, environment: 'internal', site_id: site.siteId, event_id: search.event_id, body_sha256: checksum, status: 'accepted'
  })
  assert.equal(receipt.signature, 'v1=' + createHmac('sha256', key)
    .update(`vehicle-search.internal.receipt.v1.${site.siteId}.${search.event_id}.${checksum}.accepted`).digest('hex'))
  assert.notEqual(signHostedSearchReceipt(key, message, bytes, 'duplicate').signature, receipt.signature)
})

const database = process.env.VEHICLE_SEARCH_HOSTED_FIXTURE_DB
test('synthetic hosted SQL enforces independent grants, ordering, audit and rollback controls', { skip: !database }, async () => {
  const url = new URL(database!)
  assert.equal(url.protocol, 'postgresql:')
  assert.equal(url.hostname, '127.0.0.1')
  assert.equal(url.pathname, '/vehicle_search_hosted_fixture')
  assert.equal(url.username, scope.dbRole)
  assert.ok(url.port && !url.search && !url.hash)
  const db = new pg.Client({ connectionString: url.href })
  await db.connect()
  async function transaction<T>(work: () => Promise<T>) {
    await db.query('BEGIN')
    try {
      const result = await work()
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }
  }
  function collect(input: unknown, mode: HostedIntakeMode = 'active') {
    const event = hostedSearchEventSchema.parse(input)
    return transaction(() => collectHostedSearchEvent(db, scope, mode, event, Buffer.from(JSON.stringify(input))))
  }

  try {
    await db.query(await readFile(new URL('./qa-schema.sql', import.meta.url), 'utf8'))
    await db.query(await readFile(new URL('../../../server/database/migrations/538_vehicle_search_reporting.sql', import.meta.url), 'utf8'))
    await db.query('INSERT INTO agency_clients VALUES ($1,true)', [site.clientId])
    await db.query('INSERT INTO tracking_sites VALUES ($1,$2,true,$3)', [site.siteId, site.clientId, ['https://' + site.hostname]])
    await db.query(`INSERT INTO vehicle_search_hosted_grants
      (id,site_id,client_id,dealer_id,hostname,app_hostname,db_role) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [scope.grantId, site.siteId, site.clientId, site.dealerId, site.hostname, scope.appHost, scope.dbRole])
    const window = { siteId: site.siteId, from: '2026-12-18', to: '2026-12-19' }
    const read = () => transaction(() => readAuditedHostedSearchReport(db, scope, () => loadVehicleSearchReport(
      db, site, window, Date.parse(occurred), 'internal', null, scope.grantId)))
    assert.equal(await collect(search), 'paused')
    await assert.rejects(read(), { statusCode: 403 })
    await db.query(`UPDATE vehicle_search_hosted_grants SET read_enabled=true, events_enabled=true, withdrawal_enabled=true
      WHERE id=$1`, [scope.grantId])
    assert.equal(await collect({ ...search, hostname: 'other.example' }), 'unavailable')
    assert.equal(await collect({ ...search, client_id: randomUUID() }), 'unavailable')
    assert.equal(await collect({ ...search, site_id: randomUUID() }), 'unavailable')
    const exact = hostedSearchEventSchema.parse(search)
    const raw = Buffer.from(JSON.stringify(search))
    assert.equal(await transaction(() => collectHostedSearchEvent(
      db, { ...scope, dbRole: 'foreign_fixture' }, 'active', exact, raw)), 'unavailable')
    await assert.rejects(transaction(() => readAuditedHostedSearchReport(
      db, { ...scope, grantId: randomUUID() }, async () => null)), { statusCode: 403 })

    const unavailableAudit = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes('INSERT INTO vehicle_search_hosted_audit')) throw new Error('fixture audit unavailable')
        return db.query(sql, params)
      }
    }
    await assert.rejects(transaction(() => collectHostedSearchEvent(unavailableAudit, scope, 'active', exact, raw)),
      /fixture audit unavailable/)
    assert.equal(await collect(search), 'accepted')
    assert.equal(await collect(search), 'duplicate')
    assert.equal(await collect({ ...search, result_count: 8 }), 'identity_conflict')
    assert.equal((await read()).sources.search.metrics?.completedSearches, 1)

    assert.equal(await collect({ ...search, event_id: randomUUID() }, 'withdrawals_only'), 'paused')
    await db.query('UPDATE vehicle_search_hosted_grants SET events_enabled=false WHERE id=$1', [scope.grantId])
    assert.equal(await collect(withdrawal, 'withdrawals_only'), 'withdrawn')
    assert.equal(await collect(withdrawal, 'withdrawals_only'), 'withdrawn')
    assert.equal((await read()).sources.search.metrics, null)
    const newSearch = { ...search, search_id: randomUUID(), event_id: randomUUID() }
    await db.query('UPDATE vehicle_search_hosted_grants SET events_enabled=true WHERE id=$1', [scope.grantId])
    assert.equal(await collect(search), 'suppressed')
    assert.equal(await collect({ ...search, event_id: randomUUID() }), 'suppressed')
    const beforeFirstEvent = { ...withdrawal, search_id: randomUUID(), event_id: randomUUID() }
    assert.equal(await collect(beforeFirstEvent), 'withdrawn')
    assert.equal(await collect({ ...search, search_id: beforeFirstEvent.search_id, event_id: randomUUID() }), 'suppressed')
    assert.equal(await collect(newSearch), 'accepted')
    assert.equal((await read()).sources.search.metrics?.completedSearches, 1)
    await db.query(`UPDATE vehicle_search_hosted_grants SET read_enabled=false, events_enabled=false
      WHERE id=$1`, [scope.grantId])
    await assert.rejects(read(), { statusCode: 403 })
    assert.equal(await collect({ ...withdrawal, search_id: newSearch.search_id, event_id: randomUUID() }, 'withdrawals_only'), 'withdrawn')
    const { rows } = await db.query('SELECT outcome,count::int FROM vehicle_search_hosted_audit WHERE grant_id=$1', [scope.grantId])
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.outcome, row.count])), {
      read: 3, accepted: 2, duplicate: 1, identity_conflict: 1, paused: 2, suppressed: 3, withdrawn: 4
    })
  } finally {
    await db.end()
  }
})
