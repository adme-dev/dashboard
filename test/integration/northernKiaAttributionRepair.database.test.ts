import { execFile } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const fixture = process.env.DRIVEAGENT_BRIDGE_TEST_DATABASE_URL
if (fixture && (new URL(fixture).hostname !== '127.0.0.1' || new URL(fixture).pathname !== '/driveagent_bridge_test'))
  throw new Error('Requires dedicated loopback driveagent_bridge_test database')

const client = '0289db07-c268-44eb-9cf2-2aec55682c95'
const dealer = 'efb663e4-b0fd-4f5f-9488-72d207d55713'
const originalCampaign = '23363941649'
const metaCampaign = '120253983840800134'
const metaName = 'Capture_Fixed_Meta_Traffic_Northern_Kia_Sportage_GT_Diesel'
const originalName = 'Capture_Rolling_Google_PMaxInventory_NorthernKia_New_Demo'
const run = promisify(execFile)
const schema = 'kia_' + randomUUID().replaceAll('-', '')
const sourceSchema = schema + '_source'
let pool: Pool
let evidencePool: Pool
const approver = generateKeyPairSync('ed25519')
const unrelatedSigner = generateKeyPairSync('ed25519')
const fingerprint = createHash('sha256').update(approver.publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
const metaAttribution = { fbc: 'synthetic-meta', utm_source: 'facebook', utm_medium: 'social' }
const approve = (request: string) => sign(null, Buffer.from(request, 'ascii'), approver.privateKey).toString('base64url')

function scopedUrl(name: string) {
  const url = new URL(fixture!)
  url.searchParams.set('options', '-c search_path=' + name)
  return url.toString()
}

async function tool(mode: string, args: string[] = [], source = true, targetHost = '127.0.0.1', publicKey = approver.publicKey) {
  const { stdout } = await run(process.execPath, ['--import', 'tsx',
    'scripts/reporting/repair-northern-kia-attribution.ts', mode, ...args], {
    env: {
      ...process.env,
      NORTHERN_KIA_FIXTURE_APPROVAL_FINGERPRINT: fingerprint,
      NORTHERN_KIA_APPROVAL_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      NORTHERN_KIA_XEROFLOW_HOST: targetHost,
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
      CREATE TABLE agency_clients (id uuid, is_active boolean, reporting_timezone text DEFAULT 'Australia/Brisbane');
      CREATE TABLE driveagent_bridge_links (client_id uuid, driveagent_dealer_id uuid,
        driveagent_dealer_code text, domain text, outbound_owner text, tracking_site_id uuid DEFAULT gen_random_uuid());
      CREATE TABLE social_connections (client_id uuid, platform text, account_id text, status text, attribution_hold boolean, id uuid DEFAULT gen_random_uuid());
      CREATE TABLE lead_form_rules (id uuid, client_id uuid, source text, form_id text, enabled boolean);
      CREATE TABLE lead_rule_destinations (rule_id uuid, destination_type text, enabled boolean);
      CREATE TABLE leads (id uuid DEFAULT gen_random_uuid(), client_id uuid, source text, source_lead_id text,
        submitted_at timestamptz, campaign_id text, campaign_name text, attribution jsonb,
        is_test boolean DEFAULT false, status text DEFAULT 'new', form_id text, deleted_at timestamptz);
      CREATE TABLE daily_spend (campaign_id text, clicks int, conversions int);
      INSERT INTO daily_spend VALUES ('23363941649',304,0)`)
    await pool.query(`CREATE FUNCTION prevent_measurement_append_only_mutation() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'receipt is append-only'; END; $$`)
    await pool.query(readFileSync('server/database/migrations/537_northern_kia_attribution_receipts.sql', 'utf8'))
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
        sourceDetails: { pageUrl: google ? `/contact?gad_campaignid=23358844470&gclid=synthetic-${day}` : '/contact' }
      }])
      await pool.query(`INSERT INTO leads (client_id,source,source_lead_id,submitted_at,campaign_id,campaign_name,attribution)
        VALUES ($1,'driveagent',$2,$3,$4,$5,$6)`, [
        client, `driveagent:${dealer}:${id}`, date,
        google ? originalCampaign : day === 5 ? metaCampaign : null,
        google ? originalName : day === 5 ? metaName : null,
        google ? { gclid: `synthetic-${day}`, utm_source: 'google', utm_medium: 'cpc' } : day === 5 ? metaAttribution : null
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

  it('binds the preview, serializes concurrent use and reverses only with a fresh receipt approval', async () => {
    const snapshot = () => pool.query('SELECT * FROM leads ORDER BY id').then(r => r.rows)
    const receipts = () => pool.query('SELECT id, action, parent_id FROM northern_kia_attribution_receipts ORDER BY committed_at').then(r => r.rows)
    const initial = await snapshot()
    const unverified = await tool('preview', [], false)
    expect(unverified).toMatchObject({ sourceVerified: false, candidateCount: 2 })
    expect(unverified).not.toHaveProperty('approvalRequest')
    const preview = await tool('preview')
    expect(preview).toMatchObject({
      sourceVerified: true, currentState: 'original',
      before: { total: 6, portalVisible: 6, paidGoogle: 2, storedCampaigns: { [originalCampaign]: 2, unassigned: 3 } },
      projectedAfter: { total: 6, portalVisible: 6, paidGoogle: 2, storedCampaigns: { [metaCampaign]: 1, unassigned: 5 } }
    })
    expect(JSON.stringify(preview)).not.toContain('synthetic-')
    const request = preview.approvalRequest
    expect(typeof request).toBe('string')

    // Each signed Google braid contradicts the retained FBC-only Meta evidence.
    for (const clickKey of ['gbraid', 'wbraid'] as const) {
      await pool.query('UPDATE leads SET attribution=$3 WHERE client_id=$1 AND campaign_id=$2',
        [client, metaCampaign, { ...metaAttribution, [clickKey]: `synthetic-${clickKey}` }])
      try {
        const contradictoryCohort = await snapshot()
        await expect(tool('preview'), clickKey).rejects.toThrow('Cohort differs from the attested')
        await expect(tool('apply', [request, approve(request)]), clickKey).rejects.toThrow('Cohort differs from the attested')
        expect(await snapshot(), clickKey).toEqual(contradictoryCohort)
        expect(await receipts(), clickKey).toEqual([])
      } finally {
        await pool.query('UPDATE leads SET attribution=$3 WHERE client_id=$1 AND campaign_id=$2',
          [client, metaCampaign, metaAttribution])
      }
    }
    expect(await snapshot()).toEqual(initial)

    const forged = sign(null, Buffer.from(request, 'ascii'), unrelatedSigner.privateKey).toString('base64url')
    await expect(tool('apply', [request, forged])).rejects.toThrow('approval signature is invalid')
    await expect(tool('preview', [], true, '127.0.0.1', unrelatedSigner.publicKey)).rejects.toThrow('does not match the independent pin')
    await expect(tool('apply', [request, approve(request)], false)).rejects.toThrow('Source evidence')
    await expect(tool('apply', [request, approve(request)], true, 'attested.example')).rejects.toThrow('attested endpoint')

    await evidencePool.query(`UPDATE enquiries SET metadata = jsonb_set(metadata, '{sourceDetails,pageUrl}',
      '"/contact?gad_campaignid=23363941649&gclid=synthetic-6"') WHERE created_at = '2026-12-06T12:00:00+11:00'`)
    await expect(tool('apply', [request, approve(request)])).rejects.toThrow('campaign evidence differs')
    await evidencePool.query(`UPDATE enquiries SET metadata = jsonb_set(metadata, '{sourceDetails,pageUrl}',
      '"/contact?gad_campaignid=23358844470&gclid=synthetic-6"') WHERE created_at = '2026-12-06T12:00:00+11:00'`)

    // Bind unrelated members of this exact dealer cohort, plus visibility and account scope.
    await pool.query(`UPDATE leads SET status='contacted' WHERE client_id=$1 AND campaign_id='120253983840800134'`, [client])
    await expect(tool('apply', [request, approve(request)])).rejects.toThrow('baseline, target or receipt changed')
    await pool.query(`UPDATE leads SET status='new' WHERE client_id=$1 AND campaign_id='120253983840800134'`, [client])
    await pool.query(`UPDATE leads SET attribution='{"utm_source":"facebook","utm_medium":"paid_social"}'::jsonb
      WHERE client_id=$1 AND campaign_id='120253983840800134'`, [client])
    await expect(tool('preview')).rejects.toThrow('Cohort differs from the attested')
    await expect(tool('apply', [request, approve(request)])).rejects.toThrow('Cohort differs from the attested')
    await pool.query(`UPDATE leads SET attribution=$2 WHERE client_id=$1 AND campaign_id='120253983840800134'`, [client, metaAttribution])
    const ruleId = randomUUID()
    // A separate application session writes visibility without the repair advisory lock.
    const visibilityWriter = await pool.connect()
    try {
      await visibilityWriter.query('BEGIN')
      await visibilityWriter.query('INSERT INTO lead_form_rules VALUES ($1,$2,\'unrelated\',\'other-form\',true)', [ruleId, client])
      await visibilityWriter.query('INSERT INTO lead_rule_destinations VALUES ($1,\'portal\',true)', [ruleId])
      await expect(tool('apply', [request, approve(request)])).rejects.toThrow('visibility writers are active')
      expect(await receipts()).toEqual([])
      await visibilityWriter.query('COMMIT')
    } finally {
      await visibilityWriter.query('ROLLBACK').finally(() => visibilityWriter.release())
    }
    await expect(tool('preview')).rejects.toThrow('Cohort differs from the attested')
    await expect(tool('apply', [request, approve(request)])).rejects.toThrow('Cohort differs from the attested')
    await pool.query('DELETE FROM lead_rule_destinations WHERE rule_id=$1', [ruleId])
    await pool.query('DELETE FROM lead_form_rules WHERE id=$1', [ruleId])
    const oldConnection = (await pool.query('SELECT id FROM social_connections')).rows[0].id
    await pool.query('UPDATE social_connections SET id=gen_random_uuid()')
    await expect(tool('apply', [request, approve(request)])).rejects.toThrow('baseline, target or receipt changed')
    await pool.query('UPDATE social_connections SET id=$1', [oldConnection])
    expect(await snapshot()).toEqual(initial)
    expect(await receipts()).toEqual([])

    // Restore the advertising tag but edit a non-pair source record while the
    // repair process is queued. It must read the source after acquiring its lock.
    const operator = await pool.connect()
    await operator.query('SELECT pg_advisory_lock(hashtextextended(\'northern-kia-2026-12-01-07-google-attribution\',0))')
    const waitingApply = tool('apply', [request, approve(request)]).catch(error => error)
    try {
      let waiting = false
      for (let i = 0; i < 80 && !waiting; i++) {
        const { rows } = await pool.query(`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE application_name='northern_kia_attribution_repair'
            AND wait_event='advisory' AND datname=current_database()
        ) AS waiting`)
        waiting = rows[0].waiting
        if (!waiting) await delay(25)
      }
      expect(waiting).toBe(true)
      await evidencePool.query(`UPDATE enquiries SET metadata = jsonb_set(metadata, '{sourceDetails,pageUrl}', '"/other"')
        WHERE created_at = '2026-12-02T12:00:00+11:00'`)
    } finally {
      await operator.query('SELECT pg_advisory_unlock(hashtextextended(\'northern-kia-2026-12-01-07-google-attribution\',0))')
        .finally(() => operator.release())
      const result = await waitingApply
      expect(result.message).toContain('baseline, target or receipt changed')
    }
    await evidencePool.query(`UPDATE enquiries SET metadata = jsonb_set(metadata, '{sourceDetails,pageUrl}', '"/contact"')
      WHERE created_at = '2026-12-02T12:00:00+11:00'`)
    expect(await receipts()).toEqual([])

    // A failed receipt insert rolls back the lead edits.
    await pool.query(`ALTER TABLE northern_kia_attribution_receipts ADD CONSTRAINT synthetic_failure CHECK (action <> 'apply')`)
    await expect(tool('apply', [request, approve(request)])).rejects.toThrow('Database or input error')
    expect(await snapshot()).toEqual(initial)
    await pool.query('ALTER TABLE northern_kia_attribution_receipts DROP CONSTRAINT synthetic_failure')

    const applied = await Promise.all([tool('apply', [request, approve(request)]), tool('apply', [request, approve(request)])])
    expect(applied.map(r => r.changed).sort()).toEqual([0, 2])
    expect(applied[0].receipt).toBe(applied[1].receipt)
    expect(applied[0].after).toEqual(preview.projectedAfter)
    expect(await snapshot()).toEqual(initial.map(row =>
      row.client_id === client && row.attribution?.gclid ? { ...row, campaign_id: null, campaign_name: null } : row))
    await expect(pool.query('UPDATE northern_kia_attribution_receipts SET committed_at=clock_timestamp()')).rejects.toThrow('append-only')
    await expect(pool.query('DELETE FROM northern_kia_attribution_receipts')).rejects.toThrow('append-only')
    await expect(pool.query('TRUNCATE northern_kia_attribution_receipts')).rejects.toThrow('append-only')

    const applyReceipt = applied[0].receipt
    await expect(tool('rollback', [request, approve(request)])).rejects.toThrow('baseline, target or receipt changed')
    await expect(tool('rollback-preview', [randomUUID()])).rejects.toThrow('not eligible')
    const rollback = (await tool('rollback-preview', [applyReceipt])).approvalRequest
    const stale = JSON.parse(Buffer.from(rollback, 'base64url').toString('utf8'))
    stale.issuedAt -= 31 * 60_000
    const expired = Buffer.from(JSON.stringify(stale)).toString('base64url')
    await expect(tool('rollback', [expired, approve(expired)])).rejects.toThrow('approval expired')
    await pool.query('UPDATE leads SET campaign_name=\'new evidence\' WHERE client_id=$1 AND campaign_id=$2', [client, metaCampaign])
    await expect(tool('rollback', [rollback, approve(rollback)])).rejects.toThrow('Cohort differs from the attested')
    await pool.query('UPDATE leads SET campaign_name=$3, status=\'contacted\' WHERE client_id=$1 AND campaign_id=$2', [client, metaCampaign, metaName])
    await expect(tool('rollback', [rollback, approve(rollback)])).rejects.toThrow('differs from the committed apply receipt')
    await pool.query('UPDATE leads SET status=\'new\' WHERE client_id=$1 AND campaign_id=$2', [client, metaCampaign])
    const reverse = await Promise.all([tool('rollback', [rollback, approve(rollback)]), tool('rollback', [rollback, approve(rollback)])])
    expect(reverse.map(r => r.changed).sort()).toEqual([0, 2])
    expect(reverse[0].receipt).toBe(reverse[1].receipt)
    expect(await receipts()).toEqual([
      { id: applyReceipt, action: 'apply', parent_id: null },
      { id: reverse[0].receipt, action: 'rollback', parent_id: applyReceipt }
    ])
    expect(await snapshot()).toEqual(initial)
    expect((await pool.query('SELECT * FROM daily_spend')).rows).toEqual([
      { campaign_id: originalCampaign, clicks: 304, conversions: 0 }
    ])
    expect(await tool('preview')).not.toHaveProperty('approvalRequest')
    await pool.query('UPDATE leads SET status=\'contacted\' WHERE client_id=$1 AND campaign_id=$2', [client, metaCampaign])
    await expect(tool('preview')).rejects.toThrow('differs from the committed apply receipt')
    await expect(tool('apply', [request, approve(request)])).rejects.toThrow('one-off incident is closed')
    expect(await receipts()).toHaveLength(2)
  }, 35_000)
})
