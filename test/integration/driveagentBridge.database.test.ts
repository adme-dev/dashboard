import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { configureBridge, bridgeHealth } from '../../server/utils/driveagent/management'
import { ingestBridge } from '../../server/utils/driveagent/ingest'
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
const actor = randomUUID()
const clientId = randomUUID()
const trackingSiteId = randomUUID()
const dealerId = randomUUID()
const input = { clientId, trackingSiteId, dealerId, dealerCode: 'test', domain: 'dealer.invalid', outboundOwner: 'driveagent' as const, apply: true }
let pool: Pool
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
      CREATE TABLE client_measurement_profiles(client_id uuid PRIMARY KEY, tracking_site_id uuid,
        collection_tier text DEFAULT 'shared_endpoint',config_version int DEFAULT 1,cache_status text,updated_at timestamptz,
        desired_enabled boolean DEFAULT true,desired_state_source text DEFAULT 'new_client_default', environment text DEFAULT 'test');
      CREATE TABLE client_entitlement_overrides(client_id uuid,feature_key text,status text,starts_at timestamptz,expires_at timestamptz);
      CREATE TABLE measurement_auto_enrollment_designations(client_id uuid);
      CREATE TABLE crm_products(client_id uuid,id uuid,UNIQUE(client_id,id));
      CREATE TABLE crm_lead_product_interests(client_id uuid,lead_id uuid,product_id uuid,is_primary boolean,match_confidence int,created_at timestamptz);
      CREATE TABLE conversion_destinations(client_id uuid,platform text,enabled boolean,environment text,health_status text);`)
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
    for (let i = 0; i < 2; i++) await pool.query(migration('529_driveagent_bridge'))
    await pool.query('INSERT INTO agency_clients(id) VALUES($1)', [clientId])
    await pool.query('INSERT INTO team_members VALUES($1)', [actor])
    await pool.query('INSERT INTO client_measurement_profiles(client_id) VALUES($1)', [clientId])
    await pool.query('INSERT INTO tracking_sites(id,client_id,name,write_key,allowed_origins) VALUES($1,$2,\'fixture\',$3,ARRAY[\'https://dealer.invalid\'])',
      [trackingSiteId, clientId, randomUUID()])
  })
  afterAll(async () => {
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
    const ingest = (msg: BridgeMessage) => tx(db => ingestBridge(db, msg))
    expect(await ingest({ ...event, outbound_owner: 'xeroflow' })).toBe('link_unavailable')
    expect(await ingest({ ...event, domain: 'other.invalid' })).toBe('link_unavailable')
    expect((await Promise.all([ingest(event), ingest(event)])).sort()).toEqual(['accepted', 'duplicate'])
    const consent = { tracking: true, analytics: true, marketing: true, updatedAt: base.occurred_at }
    // No outbound conversion table exists here. Accidental promotion fails the transaction.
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
    expect(JSON.stringify(health)).not.toContain(enquiry.email_hmac)
  })
})
