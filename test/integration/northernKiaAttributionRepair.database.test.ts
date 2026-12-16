import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const fixture = process.env.DRIVEAGENT_BRIDGE_TEST_DATABASE_URL
if (fixture && (new URL(fixture).hostname !== '127.0.0.1' || new URL(fixture).pathname !== '/driveagent_bridge_test'))
  throw new Error('Requires dedicated loopback driveagent_bridge_test database')

const client = '0289db07-c268-44eb-9cf2-2aec55682c95'
const dealer = 'efb663e4-b0fd-4f5f-9488-72d207d55713'
const originalCampaign = '23363941649'
const originalName = 'Capture_Rolling_Google_PMaxInventory_NorthernKia_New_Demo'
const run = promisify(execFile)
const schema = 'kia_' + randomUUID().replaceAll('-', '')
const sourceSchema = schema + '_source'
let pool: Pool
let evidencePool: Pool

function scopedUrl(name: string) {
  const url = new URL(fixture!)
  url.searchParams.set('options', '-c search_path=' + name)
  return url.toString()
}

async function tool(mode: string, token?: string, source = true) {
  const { stdout } = await run(process.execPath, ['--import', 'tsx',
    'scripts/reporting/repair-northern-kia-attribution.ts', mode, ...(token ? [token] : [])], {
    env: {
      ...process.env,
      NORTHERN_KIA_XEROFLOW_HOST: '127.0.0.1',
      NORTHERN_KIA_XEROFLOW_DB: scopedUrl(schema),
      NORTHERN_KIA_DRIVEAGENT_HOST: '127.0.0.1',
      NORTHERN_KIA_DRIVEAGENT_READONLY_DB: source ? scopedUrl(sourceSchema) : ''
    }
  })
  return JSON.parse(stdout)
}

describe.skipIf(!fixture)('Northern Kia correction with PostgreSQL', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: scopedUrl(schema) })
    evidencePool = new Pool({ connectionString: scopedUrl(sourceSchema) })
    await pool.query(`CREATE SCHEMA ${schema}; CREATE SCHEMA ${sourceSchema};
      CREATE TABLE agency_clients (id uuid, is_active boolean);
      CREATE TABLE driveagent_bridge_links (client_id uuid, driveagent_dealer_id uuid,
        driveagent_dealer_code text, domain text, outbound_owner text);
      CREATE TABLE social_connections (client_id uuid, platform text, account_id text, status text, attribution_hold boolean);
      CREATE TABLE lead_form_rules (id uuid, client_id uuid, source text, form_id text, enabled boolean);
      CREATE TABLE lead_rule_destinations (rule_id uuid, destination_type text, enabled boolean);
      CREATE TABLE leads (id uuid DEFAULT gen_random_uuid(), client_id uuid, source text, source_lead_id text,
        submitted_at timestamptz, campaign_id text, campaign_name text, attribution jsonb,
        is_test boolean DEFAULT false, status text DEFAULT 'new', form_id text, deleted_at timestamptz)`)
    await evidencePool.query('CREATE TABLE enquiries (id uuid, dealer_id uuid, created_at timestamptz, metadata jsonb)')
    await pool.query('INSERT INTO agency_clients VALUES ($1,true)', [client])
    await pool.query("INSERT INTO driveagent_bridge_links VALUES ($1,$2,'northern-kia','northernkia.com.au','driveagent')", [client, dealer])
    await pool.query("INSERT INTO social_connections VALUES ($1,'google','8978410270','active',false)", [client])
    for (const day of [2, 3, 4, 5, 6, 7]) {
      const id = randomUUID()
      const date = `2026-12-0${day}T12:00:00+11:00`
      const google = day >= 6
      await evidencePool.query('INSERT INTO enquiries VALUES ($1,$2,$3,$4)', [id, dealer, date, {
        googleConversionType: google ? 'contact_us' : null,
        sourceDetails: { pageUrl: google ? '/contact?gad_campaignid=23358844470' : '/contact' }
      }])
      await pool.query(`INSERT INTO leads (client_id,source,source_lead_id,submitted_at,campaign_id,campaign_name,attribution)
        VALUES ($1,'driveagent',$2,$3,$4,$5,$6)`, [
        client, `driveagent:${dealer}:${id}`, date,
        google ? originalCampaign : day === 5 ? 'meta-fixture' : null,
        google ? originalName : day === 5 ? 'Meta fixture' : null,
        google ? { gclid: `synthetic-${day}`, utm_source: 'google', utm_medium: 'cpc' } : null
      ])
    }
    await pool.query(`INSERT INTO leads (client_id,source,source_lead_id,submitted_at,campaign_id,campaign_name)
      VALUES ($1,'driveagent','outside-client','2026-12-06T04:00:00Z',$3,$4),
             ($2,'driveagent','outside-window','2026-12-08T00:00:00+11:00',$3,$4)`,
    [randomUUID(), client, originalCampaign, originalName])
  })

  afterAll(async () => {
    if (pool) {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema}, ${sourceSchema} CASCADE`)
      await pool.end()
    }
    await evidencePool?.end()
  })

  it('requires matching source evidence and tokens, corrects only the pair, and reverses idempotently', async () => {
    const snapshot = () => pool.query('SELECT * FROM leads ORDER BY id').then(r => r.rows)
    const initial = await snapshot()
    const unverified = await tool('preview', undefined, false)
    expect(unverified).toMatchObject({ sourceVerified: false, candidateCount: 2 })
    expect(unverified).not.toHaveProperty('applyToken')
    const preview = await tool('preview')
    expect(preview).toMatchObject({
      sourceVerified: true, currentState: 'original',
      before: { total: 6, portalVisible: 6, paidGoogle: 2, storedCampaigns: { [originalCampaign]: 2, unassigned: 3 } },
      projectedAfter: { total: 6, portalVisible: 6, paidGoogle: 2, storedCampaigns: { 'meta-fixture': 1, unassigned: 5 } }
    })
    expect(JSON.stringify(preview)).not.toContain('synthetic-')
    await expect(tool('apply', '0'.repeat(64))).rejects.toThrow('Token does not match')
    await evidencePool.query(`UPDATE enquiries SET metadata = jsonb_set(metadata, '{sourceDetails,pageUrl}',
      '"/contact?gad_campaignid=23363941649"') WHERE created_at = '2026-12-06T12:00:00+11:00'`)
    await expect(tool('apply', preview.applyToken)).rejects.toThrow('campaign evidence differs')
    await evidencePool.query(`UPDATE enquiries SET metadata = jsonb_set(metadata, '{sourceDetails,pageUrl}',
      '"/contact?gad_campaignid=23358844470"') WHERE created_at = '2026-12-06T12:00:00+11:00'`)
    expect(await snapshot()).toEqual(initial)

    const applied = await tool('apply', preview.applyToken)
    expect(applied.changed).toBe(2)
    expect(applied.after).toEqual(preview.projectedAfter)
    expect((await tool('apply', preview.applyToken)).changed).toBe(0)
    expect(await snapshot()).toEqual(initial.map(row =>
      row.client_id === client && row.attribution?.gclid ? { ...row, campaign_id: null, campaign_name: null } : row))
    expect((await tool('rollback', applied.rollbackToken)).changed).toBe(2)
    expect((await tool('rollback', applied.rollbackToken)).changed).toBe(0)
    expect(await snapshot()).toEqual(initial)
  }, 15_000)
})
