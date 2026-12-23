import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import pg from 'pg'
import {
  authenticateSearchEvent, inclusiveVehicleSearchWindow, reportWindowSchema, searchEventSchema, siteBindingSchema, validSearchEventTime
} from '../../../server/utils/reporting/vehicleSearch/contract'
import { adsExportSchema, storeOpenAiAdsExport } from '../../../server/utils/reporting/vehicleSearch/openAiExport'
import { loadVehicleSearchReport } from '../../../server/utils/reporting/vehicleSearch/report'
import { recordSearchEvent } from '../../../server/utils/reporting/vehicleSearch/store'
import { vehicleSearchMcpAccessError } from '../../../shared/reporting/vehicleSearch'
import { requireVehicleSearchGrant } from '../../../server/utils/reporting/vehicleSearch/runtime'

const site = {
  siteId: '00000000-0000-4000-8000-000000000581',
  clientId: '00000000-0000-4000-8000-000000000582',
  dealerId: '00000000-0000-4000-8000-000000000583',
  hostname: 'dealer.example', dealerCode: 'example-dealer', clientName: 'Example Dealer'
}
const window = { siteId: site.siteId, from: '2026-12-18', to: '2026-12-19' }
const stamp = '2026-12-18T03:00:00.000Z'
const now = Date.parse(stamp)
const fixture = async (name: string) => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'))
const base = {
  version: 1, environment: 'qa', dealer_id: site.dealerId, hostname: site.hostname,
  source: 'driveagent_search', purpose: 'analytics', event_id: randomUUID(), search_id: randomUUID(),
  occurred_at: '2026-12-17T13:00:00.000Z', consent: { analytics: true, decided_at: '2026-12-17T12:59:00.000Z' }
}
const completed = { ...base, type: 'search_completed', result_count: 6, duration_ms: 1200 }

test('accepts only explicit analytics and minimal, authenticated event data', () => {
  const event = searchEventSchema.parse(completed)
  assert.equal(validSearchEventTime(event, now), true)
  assert.equal(validSearchEventTime(event, now + 8 * 86_400_000), false)
  assert.equal(validSearchEventTime({ ...event, occurred_at: '2026-12-18T03:00:00.001Z' }, now), false)
  assert.equal(searchEventSchema.safeParse({ ...completed, consent: { analytics: false } }).success, false)
  assert.equal(searchEventSchema.safeParse({ ...completed, source: 'unknown' }).success, false)
  assert.equal(searchEventSchema.safeParse({ ...completed, raw_prompt: 'fixture' }).success, false)
  const { environment: _environment, ...unscoped } = completed
  assert.equal(searchEventSchema.safeParse(unscoped).success, false)
  assert.equal(searchEventSchema.safeParse({ ...completed, environment: 'internal' }).success, false)
  assert.equal(searchEventSchema.safeParse({ ...completed, event_id: '00000000-0000-0000-0000-000000000000' }).success, false)
  assert.equal(searchEventSchema.safeParse({ ...completed, occurred_at: '2026-12-17T13:00:00.000001Z' }).success, false)
  assert.throws(() => requireVehicleSearchGrant('', ''), { statusCode: 403 })
  assert.throws(() => requireVehicleSearchGrant(site.clientId + ',', ''), { statusCode: 403 })
  assert.doesNotThrow(() => requireVehicleSearchGrant(site.clientId + ',', site.clientId))
  assert.equal(siteBindingSchema.safeParse({ ...site, dealerId: site.clientId }).success, false)
  assert.equal(siteBindingSchema.safeParse({ hostname: site.hostname }).success, false)
  assert.throws(() => requireVehicleSearchGrant(site.clientId, site.dealerId), { statusCode: 403 })
  const bytes = Buffer.from(JSON.stringify(event))
  const timestamp = String(now / 1000)
  const secret = 'isolated-test-key-used-for-fixtures-only'
  const signature = 'v1=' + createHmac('sha256', secret).update(`vehicle-search.v1.${timestamp}.`).update(bytes).digest('hex')
  assert.equal(authenticateSearchEvent(secret, timestamp, signature, bytes, now), true)
  assert.equal(authenticateSearchEvent(secret, timestamp, signature, bytes, now + 301_000), false)
  assert.equal(authenticateSearchEvent(secret, timestamp, signature, Buffer.concat([bytes, Buffer.from(' ')]), now), false)
})

test('caps both local date interfaces at 366 Melbourne calendar days', () => {
  const inclusive = inclusiveVehicleSearchWindow('2024-01-01', '2024-12-31')
  assert.deepEqual(inclusive, { from: '2024-01-01', to: '2025-01-01' })
  assert.equal(inclusiveVehicleSearchWindow('2024-01-01', '2025-01-01'), null)
  assert.equal(inclusiveVehicleSearchWindow('2024-02-30', '2024-03-01'), null)
  assert.equal(reportWindowSchema.safeParse({ ...inclusive, siteId: site.siteId }).success, true)
  assert.equal(reportWindowSchema.safeParse({ ...inclusive, to: '2025-01-02', siteId: site.siteId }).success, false)
})

test('MCP returns distinct safe errors for authentication and site permission', () => {
  assert.equal(vehicleSearchMcpAccessError(401)?.error, 'VEHICLE_SEARCH_AUTH_EXPIRED')
  assert.equal(vehicleSearchMcpAccessError(200, 'VEHICLE_SEARCH_AUTH_EXPIRED')?.upstreamStatus, 401)
  assert.equal(vehicleSearchMcpAccessError(403)?.error, 'VEHICLE_SEARCH_PERMISSION_DENIED')
  assert.equal(vehicleSearchMcpAccessError(200, 'VEHICLE_SEARCH_PERMISSION_DENIED')?.upstreamStatus, 403)
  assert.equal(vehicleSearchMcpAccessError(200, 'insufficient_scope')?.upstreamStatus, 403)
  assert.equal(vehicleSearchMcpAccessError(200, 'REPORT_DIRECTORY_AUTH_EXPIRED')?.upstreamStatus, 401)
  assert.equal(vehicleSearchMcpAccessError(200, 'REPORT_DIRECTORY_PERMISSION_DENIED')?.upstreamStatus, 403)
  assert.equal(vehicleSearchMcpAccessError(200, 'coverage_unverified'), null)
  assert.equal(vehicleSearchMcpAccessError(503), null)
})

const location = process.env.VEHICLE_SEARCH_TEST_DB
test('real SQL reconciles one synthetic journey and isolates the exact website', { skip: !location }, async () => {
  const url = new URL(location!)
  assert.equal(url.protocol, 'postgresql:')
  assert.equal(url.hostname, '127.0.0.1')
  assert.equal(url.pathname, '/vehicle_search_qa')
  assert.ok(url.port && !url.search && !url.hash)
  const db = new pg.Client({ connectionString: url.href })
  await db.connect()
  try {
    await db.query(await readFile(new URL('./qa-schema.sql', import.meta.url), 'utf8'))
    await db.query(await readFile(new URL('../../../server/database/migrations/538_vehicle_search_reporting.sql', import.meta.url), 'utf8'))
    await db.query('INSERT INTO agency_clients VALUES ($1, true)', [site.clientId])
    await db.query('INSERT INTO tracking_sites VALUES ($1,$2,true,$3)', [site.siteId, site.clientId, ['https://' + site.hostname]])
    const foreign = randomUUID()
    await db.query('INSERT INTO tracking_sites VALUES ($1,$2,true,$3)', [foreign, site.clientId, ['https://franchise.example']])
    await db.query('INSERT INTO driveagent_bridge_links VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [site.clientId, site.siteId, site.hostname, site.dealerId, site.dealerCode, 'driveagent', '2026-12-01'])
    const empty = await loadVehicleSearchReport(db, site, window, now)
    assert.equal(empty.sources.search.metrics, null)
    assert.equal(empty.sources.outcomes.metrics, null)
    await assert.rejects(loadVehicleSearchReport(db, site, { ...window, siteId: foreign }, now), { statusCode: 403 })

    async function record(input: unknown) {
      await db.query('BEGIN')
      try {
        const result = await recordSearchEvent(db, site, searchEventSchema.parse(input))
        await db.query('COMMIT')
        return result
      } catch (error) {
        await db.query('ROLLBACK')
        throw error
      }
    }

    assert.equal(await record({ ...completed, hostname: 'franchise.example' }), 'unavailable')
    assert.equal(await record({ ...base, event_id: randomUUID(), type: 'search_failed' }), 'accepted')
    assert.equal(await record(completed), 'accepted')
    assert.equal(await record(completed), 'duplicate')
    assert.equal(await record({ ...completed, event_id: randomUUID(), occurred_at: stamp }), 'duplicate')
    const open = { ...base, type: 'vehicle_opened', event_id: randomUUID(), listing_ref: randomUUID() }
    assert.equal(await record(open), 'accepted')
    assert.equal(await record({ ...open, event_id: randomUUID() }), 'duplicate')
    assert.equal(await record({ ...open, event_id: randomUUID(), listing_ref: randomUUID() }), 'accepted')
    assert.equal(await record({ ...base, type: 'comparison_viewed', event_id: randomUUID() }), 'accepted')
    const { consent: _consent, ...withdrawBase } = base
    const withdrawn = { ...withdrawBase, event_id: randomUUID(), search_id: randomUUID(), type: 'analytics_withdrawn' }
    assert.equal(await record(withdrawn), 'withdrawn')
    assert.equal(await record(withdrawn), 'withdrawn')
    assert.equal(await record({ ...withdrawn, search_id: randomUUID() }), 'identity_conflict')
    assert.equal(searchEventSchema.safeParse({ ...withdrawn, consent: base.consent }).success, false)
    assert.equal(await record({ ...completed, search_id: withdrawn.search_id, event_id: randomUUID() }), 'suppressed')
    const revokedLater = { ...completed, search_id: randomUUID(), event_id: randomUUID() }
    assert.equal(await record(revokedLater), 'accepted')
    assert.equal(await record({ ...withdrawn, event_id: randomUUID(), search_id: revokedLater.search_id }), 'withdrawn')
    assert.equal(await record(revokedLater), 'suppressed')
    assert.equal(await record({ ...revokedLater, search_id: randomUUID() }), 'identity_conflict')
    assert.equal(await record({ ...open, event_id: randomUUID(), search_id: randomUUID() }), 'accepted')
    assert.equal(await record({ ...open, event_id: randomUUID(), occurred_at: '2026-12-18T13:00:00.000Z' }), 'accepted')
    assert.equal(await record({ ...base, type: 'search_failed', search_id: randomUUID(), event_id: randomUUID(),
      occurred_at: '2026-12-18T13:00:00.000Z' }), 'accepted') // Exclusive Melbourne midnight

    const enquiry = randomUUID()
    await db.query('INSERT INTO leads VALUES ($1,$2,$3,$4,$5,null,false)',
      [randomUUID(), site.clientId, 'driveagent', `driveagent:${site.dealerId}:${enquiry}`, base.occurred_at])
    await db.query(`INSERT INTO driveagent_bridge_receipts VALUES
      ($1,'enquiry',encode(sha256(convert_to($2,'UTF8')),'hex'),$3,1)`, [site.clientId, enquiry, stamp])
    await db.query('UPDATE vehicle_search_events SET received_at=$1', [stamp])
    const report = await loadVehicleSearchReport(db, site, window, now)
    assert.deepEqual(report, await fixture('./qa-report.json'))
    const nextDay = await loadVehicleSearchReport(db, site, { ...window, from: '2026-12-19', to: '2026-12-20' },
      Date.parse('2026-12-19T03:00:00Z'))
    assert.equal(nextDay.sources.search.metrics?.failedSearches, 1)
    assert.equal(nextDay.sources.search.metrics?.vehicleOpens, null)

    const verifiedFixture = await fixture('./qa-verified-empty-report.json')
    const emptyWindow = { ...window, from: verifiedFixture.from, to: verifiedFixture.to }
    const verifiedAt = '2026-12-29T03:00:00.000Z'
    const verification = [site.siteId, site.clientId, site.dealerId, site.hostname, emptyWindow.from,
      emptyWindow.to, '2026-12-21T13:00:00.000Z', verifiedAt]
    const seedCoverage = (environment: string, scoped = verification) => db.query(`INSERT INTO vehicle_search_coverage
      (site_id, client_id, dealer_id, hostname, environment, source, authority, from_date, to_date, covered_through, verified_at)
      VALUES ($1,$2,$3,$4,$9,'search','collector_reconciliation',$5,$6,$7,$8),
             ($1,$2,$3,$4,$9,'outcomes','receipt_reconciliation',$5,$6,$7,$8)`, [...scoped, environment])
    await seedCoverage('internal')
    await seedCoverage('qa', [foreign, ...verification.slice(1)])
    assert.equal((await loadVehicleSearchReport(db, site, emptyWindow, Date.parse(verifiedAt))).sources.search.status, 'unavailable')
    await seedCoverage('qa')
    assert.equal((await loadVehicleSearchReport(db, site, emptyWindow, Date.parse(verifiedAt) - 1)).sources.search.status, 'unavailable')
    assert.deepEqual(await loadVehicleSearchReport(db, site, emptyWindow, Date.parse(verifiedAt)), verifiedFixture)

    const providerRow = {
      version: 1, source: 'openai_ads_manager_export', siteId: site.siteId, hostname: site.hostname,
      accountId: 'account_fixture', campaignId: 'campaign_fixture', from: window.from, to: window.to, exportedAt: stamp, timeZone: 'Australia/Melbourne',
      currency: 'AUD', impressions: 200, clicks: 10, spend: '12.50',
      conversions: 3, clickThroughConversions: 2, viewThroughConversions: 1,
      clickWindowDays: 7, viewWindowDays: 1, attributionTimeBasis: 'ad_event_time'
    }
    assert.equal(adsExportSchema.safeParse({ ...providerRow, currency: 'XYZ' }).success, false)
    assert.equal(adsExportSchema.safeParse({ ...providerRow, conversions: 2 }).success, false)
    assert.equal(await storeOpenAiAdsExport(db, site, adsExportSchema.parse(providerRow)), 'accepted')
    assert.equal(await storeOpenAiAdsExport(db, site, adsExportSchema.parse({ ...providerRow, spend: '20.00' })), 'not_newer')
    assert.equal(await storeOpenAiAdsExport(db, site, adsExportSchema.parse({
      ...providerRow, spend: '13.12', exportedAt: '2026-12-18T03:01:00.000Z'
    })), 'accepted')
    assert.deepEqual(await loadVehicleSearchReport(db, site, window, now + 60_000, 'qa', providerRow),
      await fixture('./qa-delayed-report.json'))
    assert.deepEqual(await loadVehicleSearchReport(db, site, window, Date.parse('2026-12-27T03:00:00Z'), 'qa', providerRow),
      await fixture('./qa-stale-report.json'))
    assert.equal((await loadVehicleSearchReport(db, site, window, now + 60_000, 'qa',
      { ...providerRow, accountId: 'other_fixture' })).sources.ads.metrics, null)

    // Melbourne's three calendar days span 73 elapsed hours in autumn and 71 in spring.
    for (const [from, to, dueAt] of [
      ['2026-04-03', '2026-04-04', '2026-04-06T14:00:00.000Z'],
      ['2026-10-02', '2026-10-03', '2026-10-05T13:00:00.000Z']
    ]) {
      const dstWindow = { ...window, from, to }
      const due = Date.parse(dueAt)
      const beforeCutoff = new Date(due - 1).toISOString()
      const exportRow = { ...providerRow, ...dstWindow, exportedAt: beforeCutoff }
      const freshness = async (at: number) => (await loadVehicleSearchReport(db, site, dstWindow, at, 'qa', providerRow)).sources.ads
      await storeOpenAiAdsExport(db, site, adsExportSchema.parse(exportRow))
      for (const at of [due - 1, due, due + 1]) {
        const observed = await freshness(at)
        assert.equal(observed.freshness, 'delayed')
        assert.equal(observed.asOf, beforeCutoff)
      }
      const stale = await freshness(due + 7 * 86_400_000)
      assert.equal(stale.freshness, 'stale')
      assert.equal(stale.asOf, beforeCutoff)
      assert.equal(stale.metrics?.grossCampaignSpend, '12.50')
      assert.equal(stale.reason, 'billing_and_paid_receipt_unverified')
      await storeOpenAiAdsExport(db, site, adsExportSchema.parse({ ...exportRow, exportedAt: dueAt }))
      assert.equal((await freshness(due - 1)).freshness, 'unknown')
      const fresh = await freshness(due)
      assert.equal(fresh.freshness, 'current')
      assert.equal(fresh.asOf, dueAt)
      assert.equal((await freshness(due + 7 * 86_400_000)).freshness, 'current')
      assert.equal((await freshness(due + 7 * 86_400_000 + 1)).freshness, 'stale')
    }
  } finally {
    await db.end()
  }
})
