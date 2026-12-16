import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createApp, defineEventHandler, toNodeListener } from 'h3'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import handler from '../../server/api/internal/driveagent/bridge.post'
import { configureBridge, bridgeHealth } from '../../server/utils/driveagent/management'
import { ingestBridge } from '../../server/utils/driveagent/ingest'
import { hashPersonaSubject } from '../../server/utils/persona/signalLedger'
import type { BridgeMessage } from '../../server/utils/driveagent/contract'
import type { LeadTransactionClient } from '../../server/utils/leads/db'

const url = process.env.DRIVEAGENT_BRIDGE_TEST_DATABASE_URL
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/driveagent_bridge_test'))
  throw new Error('Requires dedicated loopback driveagent_bridge_test database')
const migration = (name: string) => readFileSync('server/database/migrations/' + name + '.sql', 'utf8')
// Reuse the production relation definitions without loading unrelated modules.
function table(file: string, name: string) {
  const sql = migration(file)
  const start = sql.indexOf('CREATE TABLE IF NOT EXISTS ' + name + ' (')
  if (start < 0) throw new Error('Missing fixture relation')
  return sql.slice(start, sql.indexOf('\n);', start) + 3)
}
const schema = 'bridge_' + randomUUID().replaceAll('-', '')
const bridgeTransaction = vi.hoisted(() => vi.fn())
vi.mock('~~/server/utils/db', async original => ({
  ...await original<typeof import('~~/server/utils/db')>(),
  transactionWithoutRetry: bridgeTransaction
}))

const actor = randomUUID()
const clientId = randomUUID()
const trackingSiteId = randomUUID()
const dealerId = randomUUID()
const input = { clientId, trackingSiteId, dealerId, dealerCode: 'test', domain: 'dealer.invalid', outboundOwner: 'driveagent' as const, apply: true }
let pool: Pool
let server: Server
let origin: string
const signingKey = randomBytes(32).toString('hex')
const optedIn = { tracking: true, analytics: true, marketing: true, updatedAt: '2026-12-01T00:00:00.000Z' }
const attribution = {
  gclid: 'fixture-gclid', gbraid: 'fixture-gbraid', wbraid: 'fixture-wbraid',
  fbclid: 'fixture-fbclid', fbc: 'fixture-fbc', fbp: 'fixture-fbp', ttclid: 'fixture-ttclid',
  ga_client_id: 'fixture.ga'
}

type BridgeEvent = Extract<BridgeMessage, { kind: 'event' }>

function event(overrides: Partial<BridgeEvent> = {}): BridgeEvent {
  return {
    version: 1, kind: 'event', event: 'phone_click', event_id: randomUUID(), dealer_id: dealerId,
    dealer_code: input.dealerCode, domain: input.domain, outbound_owner: 'driveagent',
    anonymous_id: randomUUID(), country: 'AU', consent: optedIn, attribution,
    occurred_at: '2026-12-02T00:00:00.000Z', ...overrides
  }
}

const ingest = (msg: BridgeMessage) => tx(db => ingestBridge(db, msg))

async function postSigned(message: BridgeMessage, timestamp = String(Math.floor(Date.now() / 1000))) {
  const body = JSON.stringify(message)
  const signature = 'v1=' + createHmac('sha256', signingKey).update('driveagent-bridge.v1.' + timestamp + '.' + body).digest('hex')
  return fetch(origin, {
    method: 'POST', body, headers: {
      'content-type': 'application/json',
      'x-driveagent-timestamp': timestamp,
      'x-driveagent-signature': signature
    }
  })
}

async function expectReceipt(message: BridgeMessage, status: 'accepted' | 'duplicate' | 'suppressed', timestamp?: string) {
  const response = await postSigned(message, timestamp)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status })
}

async function addTenant() {
  const code = 'test-' + randomUUID()
  const tenant = {
    clientId: randomUUID(), trackingSiteId: randomUUID(), dealerId: randomUUID(), dealerCode: code,
    domain: code + '.invalid', outboundOwner: 'xeroflow' as const, apply: true
  }
  await pool.query('INSERT INTO agency_clients(id) VALUES($1)', [tenant.clientId])
  await pool.query('INSERT INTO client_measurement_profiles(client_id) VALUES($1)', [tenant.clientId])
  await pool.query(
    'INSERT INTO tracking_sites(id,client_id,name,write_key,allowed_origins) VALUES($1,$2,$3,$4,ARRAY[$5])',
    [tenant.trackingSiteId, tenant.clientId, code, randomUUID(), 'https://' + tenant.domain]
  )
  await tx(db => configureBridge(db, tenant, actor))
  return tenant
}
async function tx<T>(callback: (db: LeadTransactionClient) => Promise<T>) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const value = await callback(db)
    await db.query('COMMIT')
    return value
  } catch (e) {
    await db.query('ROLLBACK')
    throw e
  } finally { db.release() }
}

describe.skipIf(!url)('DriveAgent bridge PostgreSQL transactions', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: url, options: '-c search_path=' + schema })
    await pool.query('CREATE SCHEMA ' + schema)
    await pool.query(`CREATE TABLE agency_clients(id uuid PRIMARY KEY,is_active boolean DEFAULT true);
      CREATE TABLE team_members(id uuid PRIMARY KEY);
      CREATE TABLE client_measurement_profiles(id uuid DEFAULT gen_random_uuid(),client_id uuid PRIMARY KEY, tracking_site_id uuid,
        collection_tier text DEFAULT 'shared_endpoint',config_version int DEFAULT 1,cache_status text,updated_at timestamptz,
        desired_enabled boolean DEFAULT true,desired_state_source text DEFAULT 'new_client_default',
        environment text DEFAULT 'test',consent_mode text DEFAULT 'consent_gated',enabled boolean DEFAULT false,cache_version int);
      CREATE TABLE client_entitlement_overrides(client_id uuid,feature_key text,status text,starts_at timestamptz,expires_at timestamptz);
      CREATE TABLE measurement_auto_enrollment_designations(client_id uuid);
      CREATE TABLE crm_products(client_id uuid,id uuid,UNIQUE(client_id,id));
      CREATE TABLE crm_lead_product_interests(client_id uuid,lead_id uuid,product_id uuid,is_primary boolean,match_confidence int,created_at timestamptz);
      CREATE TABLE conversion_destinations(client_id uuid,platform text,enabled boolean,environment text,health_status text);
      CREATE TABLE conversion_events(id uuid DEFAULT gen_random_uuid(),client_id uuid,profile_id uuid,event_name text,enquiry_type text,
        source_system text,source_entity_type text,source_entity_id text,source_event_id text,occurred_at timestamptz,
        idempotency_key text,config_version int,consent_mode text,attribution jsonb,value numeric,currency_code text,
        outbox_status text,last_error_class text, UNIQUE (client_id,idempotency_key));`)
    await pool.query(migration('125-tracking-foundation'))
    await pool.query(table('087-leads-engine', 'leads'))
    await pool.query(`ALTER TABLE leads DROP CONSTRAINT leads_source_check, ADD COLUMN is_test boolean, ADD COLUMN test_run_id uuid;
      CREATE UNIQUE INDEX leads_live ON leads(source,source_lead_id) WHERE deleted_at IS NULL;
      ALTER TABLE tracking_events ADD COLUMN ga_client_id text;`)
    for (const name of ['client_feature_entitlements', 'crm_identity_profiles', 'crm_identity_keys', 'crm_lead_identity_links'])
      await pool.query(table('291_crm_identity_product_entitlements', name))
    await pool.query(table('293_persona_identity_pilot', 'crm_identity_evidence'))
    for (const name of ['crm_customer_signals', 'crm_consent_history'])
      await pool.query(table('295_persona_signal_ledger_and_cohorts', name))
    await pool.query('ALTER TABLE crm_consent_history ADD COLUMN policy_version text, ADD COLUMN notice_url text, ADD COLUMN decision_method text, ADD COLUMN evidence jsonb')
    const suppression = migration('298_persona_consent_suppression_control_plane')
    await pool.query(table('298_persona_consent_suppression_control_plane', 'crm_persona_suppression_events'))
    await pool.query(suppression.slice(
      suppression.indexOf('CREATE OR REPLACE VIEW crm_persona_current_suppressions'),
      suppression.indexOf('CREATE OR REPLACE FUNCTION crm_persona_marketing_eligible')
    ))
    for (let i = 0; i < 2; i++) await pool.query(migration('529_driveagent_bridge'))
    await pool.query('INSERT INTO agency_clients(id) VALUES($1)', [clientId])
    await pool.query('INSERT INTO team_members VALUES($1)', [actor])
    await pool.query('INSERT INTO client_measurement_profiles(client_id) VALUES($1)', [clientId])
    await pool.query('INSERT INTO tracking_sites(id,client_id,name,write_key,allowed_origins) VALUES($1,$2,\'fixture\',$3,ARRAY[\'https://dealer.invalid\'])',
      [trackingSiteId, clientId, randomUUID()])
    bridgeTransaction.mockImplementation(tx)
    const app = createApp()
    app.use(defineEventHandler((request) => {
      request.context.cloudflare = { env: { DRIVEAGENT_BRIDGE_HMAC_SECRET: signingKey } }
    }))
    app.use('/api/internal/driveagent/bridge', handler)
    server = createServer(toNodeListener(app))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    origin = 'http://127.0.0.1:' + address.port + '/api/internal/driveagent/bridge'
  })
  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()))
    if (pool) {
      try {
        await pool.query('DROP SCHEMA ' + schema + ' CASCADE')
      } finally {
        await pool.end()
      }
    }
  })
  it('previews, binds, isolates, deduplicates and measures through the real intake and ledger', async () => {
    await tx(db => configureBridge(db, { ...input, apply: false }, actor))
    expect((await pool.query('SELECT * FROM driveagent_bridge_links')).rowCount).toBe(0)
    await tx(db => configureBridge(db, input, actor))
    await tx(db => configureBridge(db, input, actor))
    await expect(tx(db => configureBridge(db, { ...input, dealerId: randomUUID() }, actor))).rejects.toThrow()
    expect((await pool.query('SELECT feature_key FROM client_feature_entitlements')).rows).toEqual([{ feature_key: 'persona.identity' }])
    const base = { version: 1 as const, dealer_id: dealerId, dealer_code: 'test', domain: input.domain,
      outbound_owner: 'driveagent' as const, occurred_at: new Date().toISOString(), event_id: randomUUID(),
      anonymous_id: randomUUID(), session_id: randomUUID(), attribution: { gclid: randomUUID() }, country: 'AU', consent: null }
    const event: BridgeMessage = { ...base, kind: 'event', event: 'phone_click' }
    expect(await ingest({ ...event, outbound_owner: 'xeroflow' })).toBe('link_unavailable')
    expect(await ingest({ ...event, domain: 'other.invalid' })).toBe('link_unavailable')
    expect((await Promise.all([ingest(event), ingest(event)])).sort()).toEqual(['accepted', 'duplicate'])
    const consent = { tracking: true, analytics: true, marketing: true, updatedAt: base.occurred_at }
    expect(await ingest({ ...event, consent, event_id: randomUUID() })).toBe('accepted')
    const enquiry: BridgeMessage = { ...base, kind: 'enquiry', enquiry_id: randomUUID(), consent, email_hmac: randomBytes(32).toString('hex') }
    expect(await ingest(enquiry)).toBe('accepted')
    expect(await ingest(enquiry)).toBe('duplicate')
    expect(await ingest({ ...enquiry, event_id: randomUUID() })).toBe('identity_conflict')
    expect(await ingest({ ...event, event_id: randomUUID(), country: 'GB' })).toBe('suppressed')
    expect(await ingest({ ...enquiry, event_id: randomUUID(), enquiry_id: randomUUID(), consent: { ...consent, tracking: false } })).toBe('accepted')
    expect((await pool.query('SELECT * FROM crm_lead_identity_links')).rowCount).toBe(1)
    expect((await pool.query('SELECT * FROM crm_customer_signals')).rowCount).toBe(3)
    expect((await pool.query('SELECT attribution FROM leads WHERE attribution IS NULL')).rowCount).toBe(1)
    const health = await tx(db => bridgeHealth(db, clientId))
    expect(health).toMatchObject({ events: 2, enquiries: 2, retries: 2, suppressed_measurements: 2, matchedEnquiries: 1, attributionMatchRate: 0.5,
      collection_tier: 'backend_only', configuredLiveDestinations: { ga4: false, googleAds: false, meta: false } })
    expect(JSON.stringify(health)).not.toContain(base.attribution.gclid)
    expect((await pool.query('SELECT count(*)::int AS n FROM conversion_events')).rows[0].n).toBe(0)
    expect(JSON.stringify(health)).not.toContain(enquiry.email_hmac)
  })

  it('minimizes mixed essential, denied and granted events before persistence or promotion', async () => {
    const tenant = await addTenant()
    const scope = {
      outbound_owner: 'xeroflow' as const, dealer_id: tenant.dealerId,
      dealer_code: tenant.dealerCode, domain: tenant.domain
    }
    const [essential, unknown, noMarketing, noAnalytics, denied, granted] = [
      event({ ...scope, consent: null }),
      event({ ...scope, consent: null, country: null }),
      event({ ...scope, consent: { ...optedIn, marketing: false } }),
      event({ ...scope, consent: { ...optedIn, analytics: false } }),
      event({ ...scope, consent: { ...optedIn, tracking: false } }),
      event(scope)
    ]
    expect(await Promise.all([essential, unknown, noMarketing, noAnalytics, denied, granted].map(ingest)))
      .toEqual(['accepted', 'suppressed', 'accepted', 'accepted', 'suppressed', 'accepted'])
    const stored = await pool.query(
      `SELECT event_id,gclid,gbraid,wbraid,fbclid,fbc,fbp,ttclid,ga_client_id,consent
       FROM tracking_events WHERE client_id=$1`, [tenant.clientId]
    )
    const byId = new Map(stored.rows.map(row => [row.event_id, row]))
    const noAds = { gclid: null, gbraid: null, wbraid: null, fbclid: null, fbc: null, fbp: null, ttclid: null }
    expect(byId.get(essential.event_id)).toMatchObject({ ...noAds, ga_client_id: null, consent: { tracking: 'granted' } })
    expect(byId.get(noMarketing.event_id)).toMatchObject({ ...noAds, ga_client_id: attribution.ga_client_id })
    expect(byId.get(noAnalytics.event_id)).toMatchObject({ ...attribution, ga_client_id: null })
    expect(byId.get(granted.event_id)).toMatchObject(attribution)
    expect(byId.has(unknown.event_id)).toBe(false)
    expect(byId.has(denied.event_id)).toBe(false)
    const receipts = await pool.query(
      'SELECT permitted,attributed,count(*)::int AS n FROM driveagent_bridge_receipts WHERE client_id=$1 GROUP BY 1,2 ORDER BY 1,2',
      [tenant.clientId]
    )
    expect(receipts.rows).toEqual([
      { permitted: false, attributed: false, n: 2 },
      { permitted: true, attributed: false, n: 1 },
      { permitted: true, attributed: true, n: 3 }
    ])
    const outbox = await pool.query('SELECT source_entity_id,attribution FROM conversion_events WHERE client_id=$1', [tenant.clientId])
    expect(outbox.rows).toEqual([{
      source_entity_id: granted.event_id,
      attribution: expect.objectContaining({ gclid: attribution.gclid, gaClientId: attribution.ga_client_id })
    }])

    const { anonymous_id: _, event: _event, ...enquiry } = event(scope)
    const enquiryId = randomUUID()
    expect(await ingest({ ...enquiry, kind: 'enquiry', enquiry_id: enquiryId })).toBe('accepted')
    const lead = await pool.query(
      'SELECT attribution FROM leads WHERE client_id=$1 AND source_lead_id=$2',
      [tenant.clientId, `driveagent:${tenant.dealerId}:${enquiryId}`]
    )
    expect(lead.rows).toEqual([{ attribution: null }])
    expect((await pool.query('SELECT count(*)::int AS n FROM conversion_events WHERE client_id=$1', [tenant.clientId])).rows[0].n).toBe(1)
  })

  it('uses decision time for out-of-order grants, denials, retries and a later re-grant', async () => {
    const subject = { anonymous_id: randomUUID(), session_id: randomUUID() }
    const deniedAt = '2026-12-03T00:00:00.000Z'
    const denial = event({ ...subject, consent: { ...optedIn, tracking: false, updatedAt: deniedAt }, occurred_at: deniedAt })
    expect(await ingest(denial)).toBe('suppressed')
    // Late arrivals can carry a much newer event time than the old decision.
    const stale = event({ ...subject, occurred_at: '2026-12-08T00:00:00.000Z' })
    expect(await ingest(stale)).toBe('suppressed')
    expect(await ingest(event({ ...subject, consent: null }))).toBe('suppressed')
    expect(await ingest(event({ ...subject, consent: { ...optedIn, updatedAt: deniedAt }, occurred_at: deniedAt }))).toBe('suppressed')
    const subjectHash = await hashPersonaSubject(clientId, 'anon', subject.anonymous_id)
    const history = await pool.query('SELECT tracking FROM crm_consent_history WHERE client_id=$1 AND subject_hash=$2', [clientId, subjectHash])
    expect(history.rows).toEqual([{ tracking: 'denied' }])

    const enquiryId = randomUUID()
    const { anonymous_id: _, event: _event, ...enquiry } = event(subject)
    expect(await ingest({ ...enquiry, kind: 'enquiry', enquiry_id: enquiryId })).toBe('accepted')
    const lead = await pool.query(
      'SELECT attribution,campaign_id FROM leads WHERE client_id=$1 AND source_lead_id=$2',
      [clientId, `driveagent:${dealerId}:${enquiryId}`]
    )
    expect(lead.rows).toEqual([{ attribution: null, campaign_id: null }])

    const newDate = '2026-12-04T00:00:00.000Z'
    expect(await ingest(event({ ...subject, consent: { ...optedIn, updatedAt: newDate }, occurred_at: newDate }))).toBe('accepted')
    expect(await ingest(stale)).toBe('duplicate')
    expect((await pool.query('SELECT event_id FROM tracking_events WHERE event_id=$1', [stale.event_id])).rowCount).toBe(0)
  })

  it('checks known browser decisions and tenant constraints without crossing tenants', async () => {
    const subject = randomUUID()
    const subjectHash = await hashPersonaSubject(clientId, 'anon', subject)
    await pool.query(
      `INSERT INTO crm_consent_history(client_id,subject_hash,snapshot_hash,tracking,analytics,marketing,
       consent_source,source_event_id,occurred_at,evidence)
       VALUES ($1,$2,'fixture','granted','denied','denied','explicit_cookie','old-native-fixture',
         '2026-12-05T00:00:00Z','{"cookieUpdatedAt":"2026-12-03T00:00:00Z"}')`,
      [clientId, subjectHash]
    )
    const restricted = event({ anonymous_id: subject })
    expect(await ingest(restricted)).toBe('accepted')
    expect((await pool.query('SELECT gclid,ga_client_id FROM tracking_events WHERE event_id=$1', [restricted.event_id])).rows)
      .toEqual([{ gclid: null, ga_client_id: null }])

    const alias = randomUUID()
    const aliasHash = await hashPersonaSubject(clientId, 'anon', alias)
    const profileId = randomUUID()
    await pool.query('INSERT INTO crm_identity_profiles(id,client_id) VALUES($1,$2)', [profileId, clientId])
    await pool.query(
      'INSERT INTO crm_identity_keys(client_id,profile_id,identity_type,identity_hash) VALUES($1,$2,\'browser\',$3),($1,$2,\'browser\',$4)',
      [clientId, profileId, subjectHash, aliasHash]
    )
    await pool.query(
      `INSERT INTO crm_persona_suppression_events(client_id,subject_hash,purpose,action,reason_code,source_type,source_id)
       VALUES ($1,$2,'all','suppress','fixture','system','bridge-test')`, [clientId, subjectHash]
    )
    expect(await ingest(event({ anonymous_id: alias }))).toBe('suppressed')

    const tenant = await addTenant()
    await pool.query('UPDATE tracking_sites SET consent_mode=$2 WHERE id=$1', [tenant.trackingSiteId, 'consent_gated'])
    const linked = {
      anonymous_id: subject, outbound_owner: 'xeroflow' as const, dealer_id: tenant.dealerId,
      dealer_code: tenant.dealerCode, domain: tenant.domain
    }
    expect(await ingest(event({ ...linked, consent: null }))).toBe('suppressed')
    expect(await ingest(event(linked))).toBe('accepted')
    await pool.query('UPDATE client_measurement_profiles SET desired_state_source=\'explicit_opt_out\' WHERE client_id=$1', [tenant.clientId])
    expect(await ingest(event(linked))).toBe('link_unavailable')
  })

  it('checks a concurrent stale event after a matching withdrawal retry releases the visitor lock', async () => {
    const subject = { anonymous_id: randomUUID(), session_id: randomUUID() }
    const original = event(subject)
    await expectReceipt(original, 'accepted')
    const deniedAt = '2026-12-03T00:00:00.000Z'
    const denial = { ...original, consent: { ...optedIn, tracking: false, updatedAt: deniedAt } }
    const stale = event({ ...subject, occurred_at: '2026-12-08T00:00:00.000Z' })
    let retry: Promise<Awaited<ReturnType<typeof ingest>>>
    await tx(async (db) => {
      expect(await ingestBridge(db, denial)).toBe('duplicate')
      // Hold the first transaction until the retry has reached the same lock.
      await new Promise<void>((resolve) => {
        retry = tx(connection => ingestBridge({
          query(sql, params) {
            if (sql.includes('pg_advisory_xact_lock')) resolve()
            return connection.query(sql, params)
          }
        }, stale))
      })
    })
    expect(await retry!).toBe('suppressed')
  })

  it('records a signed matching withdrawal at decision time without replaying its conversion', async () => {
    const tenant = await addTenant()
    const original = event({
      outbound_owner: 'xeroflow', dealer_id: tenant.dealerId,
      dealer_code: tenant.dealerCode, domain: tenant.domain, session_id: randomUUID()
    })
    const deniedAt = '2026-12-05T00:00:00.000Z'
    const withdrawal = {
      ...original,
      consent: { tracking: false, analytics: false, marketing: false, updatedAt: deniedAt },
      attribution: {}
    }
    await expectReceipt(original, 'accepted')
    // Fail after the evidence INSERT to exercise rollback of both evidence and receipt counters.
    bridgeTransaction.mockImplementationOnce(callback => tx(db => callback({
      async query(sql: string, params?: unknown[]) {
        const result = await db.query(sql, params)
        if (sql.includes('INSERT INTO crm_consent_history')) throw new Error('Synthetic write failure')
        return result
      }
    })))
    expect((await postSigned(withdrawal)).status).toBe(503)
    expect((await pool.query('SELECT duplicates FROM driveagent_bridge_receipts WHERE client_id=$1',
      [tenant.clientId])).rows).toEqual([{ duplicates: 0 }])
    await expectReceipt(withdrawal, 'duplicate')
    const subjectHash = await hashPersonaSubject(tenant.clientId, 'anon', original.anonymous_id)
    const evidence = await pool.query(
      'SELECT tracking,occurred_at FROM crm_consent_history WHERE client_id=$1 AND subject_hash=$2 ORDER BY occurred_at',
      [tenant.clientId, subjectHash]
    )
    expect(evidence.rows).toEqual([
      { tracking: 'granted', occurred_at: new Date(optedIn.updatedAt) },
      { tracking: 'denied', occurred_at: new Date(deniedAt) }
    ])

    await expectReceipt(withdrawal, 'duplicate', String(Math.floor(Date.now() / 1000) + 1))
    const receipts = await pool.query(
      'SELECT permitted,attributed,duplicates FROM driveagent_bridge_receipts WHERE client_id=$1', [tenant.clientId]
    )
    expect(receipts.rows).toEqual([{ permitted: true, attributed: true, duplicates: 2 }])
    expect((await pool.query('SELECT count(*)::int AS n FROM crm_consent_history WHERE client_id=$1 AND subject_hash=$2',
      [tenant.clientId, subjectHash])).rows[0].n).toBe(2)
    expect((await pool.query('SELECT count(*)::int AS n FROM tracking_events WHERE client_id=$1', [tenant.clientId])).rows[0].n).toBe(1)
    expect((await pool.query('SELECT count(*)::int AS n FROM crm_customer_signals WHERE client_id=$1', [tenant.clientId])).rows[0].n).toBe(1)
    expect((await pool.query('SELECT count(*)::int AS n FROM conversion_events WHERE client_id=$1', [tenant.clientId])).rows[0].n).toBe(1)

    const regrantedAt = '2026-12-07T00:00:00.000Z'
    await expectReceipt({ ...original, consent: { ...optedIn, updatedAt: regrantedAt } }, 'duplicate')
    await expectReceipt({
      ...original, event_id: randomUUID(), consent: { ...optedIn, updatedAt: '2026-12-04T00:00:00.000Z' },
      occurred_at: '2026-12-06T00:00:00.000Z'
    }, 'suppressed')
    await expectReceipt({
      ...original, event_id: randomUUID(), consent: { ...optedIn, updatedAt: regrantedAt }, occurred_at: regrantedAt
    }, 'accepted')
    await expectReceipt({
      ...original, event_id: randomUUID(), consent: { ...optedIn, updatedAt: '2026-12-04T00:00:00.000Z' },
      occurred_at: '2026-12-06T00:00:00.000Z'
    }, 'suppressed')
    await expectReceipt({ ...original, event_id: randomUUID(), consent: null }, 'suppressed')
    await expectReceipt(withdrawal, 'duplicate')
    await expectReceipt({
      ...original, event_id: randomUUID(), consent: { ...optedIn, updatedAt: regrantedAt }, occurred_at: '2026-12-08T00:00:00.000Z'
    }, 'accepted')
    await expectReceipt({ ...original, event_id: randomUUID(), consent: null, occurred_at: '2026-12-08T00:00:00.000Z' }, 'accepted')
  })

  it('keeps independent denials on tied and partial withdrawals within the signed tenant', async () => {
    const tenant = await addTenant()
    const original = event({
      outbound_owner: 'xeroflow', dealer_id: tenant.dealerId, dealer_code: tenant.dealerCode, domain: tenant.domain
    })
    await expectReceipt(original, 'accepted')
    // Legacy sender retries carried the capture decision time. Denial still wins a tie.
    await expectReceipt({ ...original, consent: { ...optedIn, analytics: false } }, 'duplicate')
    await expectReceipt({
      ...original,
      consent: { ...optedIn, marketing: false, updatedAt: '2026-12-05T00:00:00.000Z' }
    }, 'duplicate')
    const stale = { ...original, event_id: randomUUID(), occurred_at: '2026-12-08T00:00:00.000Z' }
    await expectReceipt(stale, 'accepted')
    const stored = await pool.query('SELECT gclid,ga_client_id,consent FROM tracking_events WHERE client_id=$1 AND event_id=$2',
      [tenant.clientId, stale.event_id])
    expect(stored.rows).toEqual([{
      gclid: null, ga_client_id: null,
      consent: expect.objectContaining({ tracking: 'granted', analytics: 'denied', marketing: 'denied' })
    }])
    expect((await pool.query('SELECT count(*)::int AS n FROM conversion_events WHERE client_id=$1', [tenant.clientId])).rows[0].n).toBe(1)

    const otherTenant = event({ anonymous_id: original.anonymous_id })
    await expectReceipt(otherTenant, 'accepted')
    const otherStored = await pool.query('SELECT gclid,ga_client_id FROM tracking_events WHERE client_id=$1 AND event_id=$2',
      [clientId, otherTenant.event_id])
    expect(otherStored.rows).toEqual([{ gclid: attribution.gclid, ga_client_id: attribution.ga_client_id }])
  })

  it('never persists positive permissions first presented after the original event', async () => {
    const tenant = await addTenant()
    const withdrawal = event({
      outbound_owner: 'xeroflow', dealer_id: tenant.dealerId, dealer_code: tenant.dealerCode, domain: tenant.domain,
      consent: { ...optedIn, marketing: false, updatedAt: '2026-12-05T00:00:00.000Z' }
    })
    await expectReceipt(withdrawal, 'suppressed')
    const evidence = await pool.query('SELECT tracking,analytics,marketing,occurred_at FROM crm_consent_history WHERE client_id=$1',
      [tenant.clientId])
    expect(evidence.rows).toEqual([{
      tracking: 'unknown', analytics: 'unknown', marketing: 'denied',
      occurred_at: new Date('2026-12-05T00:00:00.000Z')
    }])
    const receipts = await pool.query('SELECT permitted,attributed FROM driveagent_bridge_receipts WHERE client_id=$1', [tenant.clientId])
    expect(receipts.rows).toEqual([{ permitted: false, attributed: false }])

    const { event: _event, ...enquiry } = withdrawal
    await expectReceipt({ ...enquiry, kind: 'enquiry', enquiry_id: randomUUID() }, 'accepted')
    expect((await pool.query('SELECT attribution FROM leads WHERE client_id=$1', [tenant.clientId])).rows).toEqual([{ attribution: null }])
    expect((await pool.query('SELECT count(*)::int AS n FROM tracking_events WHERE client_id=$1', [tenant.clientId])).rows[0].n).toBe(0)
    expect((await pool.query('SELECT count(*)::int AS n FROM conversion_events WHERE client_id=$1', [tenant.clientId])).rows[0].n).toBe(0)
  })
})
