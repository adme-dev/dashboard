import pg from 'pg'
import { approvalAuthority, createApprovalRequest, digest, hash, productionApprovalFingerprint, verifyApproval } from './repair-northern-kia-approval'
import { leadPlatformForSourceSql, PORTAL_VISIBLE_LEADS_EXISTS } from '../../server/utils/leads/portalAnalytics'

const client = '0289db07-c268-44eb-9cf2-2aec55682c95'
const dealer = 'efb663e4-b0fd-4f5f-9488-72d207d55713'
const domain = 'northernkia.com.au'
const account = '8978410270'
const previousId = '23363941649'
const previousName = 'Capture_Rolling_Google_PMaxInventory_NorthernKia_New_Demo'
const observedTag = '23358844470'
const metaId = '120253983840800134'
const metaName = 'Capture_Fixed_Meta_Traffic_Northern_Kia_Sportage_GT_Diesel'
const incident = 'northern-kia-2026-12-01-07-google-attribution'
const from = '2026-12-01'
const until = '2026-12-08'
const timezone = 'Australia/Melbourne'
const dates = ['2026-12-06', '2026-12-07']
const production = {
  source: { project: 'little-brook-67566325', branch: 'br-muddy-firefly-aelkn85k', host: 'ep-patient-rain-ae5bkx9a.c-2.us-east-2.aws.neon.tech' },
  target: { project: 'square-tooth-23821574', branch: 'br-small-hall-a4qtwjgo', host: 'ep-lively-fog-a4dum154.us-east-1.aws.neon.tech' }
}

function connection(value: string | undefined, expectedHost: string | undefined, side: keyof typeof production) {
  if (!value || !expectedHost) throw new Error('An explicitly attested database connection is required')
  const url = new URL(value)
  const database = url.pathname.slice(1)
  const port = Number(url.port || 5432)
  const fixture = url.hostname === '127.0.0.1' && database === 'driveagent_bridge_test'
  const schema = fixture ? /^-c search_path=(kia_[a-f0-9]{32}(?:_source)?)$/.exec(url.searchParams.get('options') || '')?.[1] : 'public'
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== expectedHost || !schema || !url.username
    || (fixture
      ? schema.endsWith('_source') !== (side === 'source')
      : url.hostname !== production[side].host || database !== 'neondb' || port !== 5432 || !url.password))
    throw new Error('Database URL does not match the attested endpoint, database and schema')

  // Use the attested fields, never arbitrary DSN query options or pooled endpoints.
  const db = new pg.Client({
    host: url.hostname, port, database, user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password), ssl: fixture ? false : { rejectUnauthorized: true },
    options: `-c search_path=${schema}`, application_name: 'northern_kia_attribution_repair', connectionTimeoutMillis: 10_000
  })
  return { db, fixture, identity: { ...(fixture ? { project: 'loopback', branch: 'fixture' } : production[side]),
    host: url.hostname, port, database, schema } }
}

type Connection = ReturnType<typeof connection>

async function attest({ db, identity }: Connection, readOnly: boolean) {
  const result = await db.query(`SELECT current_database() AS database, current_schema() AS schema,
    current_setting('transaction_read_only') AS readonly, pg_is_in_recovery() AS replica`)
  const actual = result.rows[0]
  if (actual.database !== identity.database || actual.schema !== identity.schema
    || actual.readonly !== (readOnly ? 'on' : 'off')
    || (!readOnly && actual.replica) || (identity.host === production.source.host && !actual.replica))
    throw new Error('Connected database failed target or transaction attestation')
}

async function readOriginalEvidence(connection: Connection) {
  const { db } = connection
  await db.connect()
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query("SET LOCAL statement_timeout = '15s'")
    await db.query('SET LOCAL TIME ZONE \'UTC\'')
    await attest(connection, true)
    if (!connection.fixture) {
      const { rows } = await db.query(`SELECT NOT pg_is_wal_replay_paused()
        AND (pg_last_wal_receive_lsn() IS NULL
          OR pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn()) AS replay_current`)
      if (rows[0]?.replay_current !== true) throw new Error('DriveAgent replica has unapplied or paused WAL')
    }
    const { rows } = await db.query<{ id: string, day: string, submitted: string, page_url: string | null, click: string | null, contact: boolean }>(
      `SELECT id, (created_at AT TIME ZONE $4)::date::text AS day,
         created_at::text AS submitted, NULLIF(metadata->'attribution'->>'gclid', '') AS click,
         metadata->'sourceDetails'->>'pageUrl' AS page_url,
         COALESCE(metadata->>'googleConversionType' = 'contact_us', false) AS contact
       FROM enquiries WHERE dealer_id = $1
         AND created_at >= ($2::timestamp AT TIME ZONE $4)
         AND created_at < ($3::timestamp AT TIME ZONE $4)
       ORDER BY created_at, id LIMIT 7`, [dealer, from, until, timezone])
    if (rows.length !== 6) throw new Error('Original DriveAgent cohort differs from the six reviewed enquiries')
    const evidence = new Map<string, { day: string, clickDigest: string }>()
    for (const row of rows) {
      if (!row.contact || !row.page_url) continue
      const url = new URL(row.page_url, 'https://' + domain)
      const tags = url.searchParams.getAll('gad_campaignid')
      if (url.protocol === 'https:' && [domain, 'www.' + domain].includes(url.hostname)
        && tags.length === 1 && tags[0] === observedTag) {
        const clicks = url.searchParams.getAll('gclid')
        const click = row.click ?? clicks[0]
        if (!click || clicks.length > 1 || (clicks.length === 1 && clicks[0] !== click))
          throw new Error('Original Google click evidence is missing or contradictory')
        evidence.set(hash(row.id), { day: row.day, clickDigest: hash(click) })
      }
    }
    if (JSON.stringify([...evidence.values()].map(e => e.day).sort()) !== JSON.stringify(dates))
      throw new Error('Original Contact Us campaign evidence differs from the reviewed pair')
    return { evidence, identities: new Map(rows.map(row => [hash(row.id), row.day] as const)), baseline: digest(rows.map(row => [
      row.id, row.day, row.submitted, row.contact, row.page_url && hash(row.page_url), row.click && hash(row.click)
    ])) }
  } finally {
    await db.query('ROLLBACK').finally(() => db.end())
  }
}

type Lead = {
  id: string
  enquiry_digest: string | null
  day: string
  submitted: string
  source: string
  form_id: string | null
  attribution_digest: string | null
  campaign_id: string | null
  campaign_name: string | null
  google_click_digest: string | null
  google_candidate: boolean | null
  meta_unverified: boolean | null
  platform: string
  portal_visible: boolean
  status: string
}

function counts(leads: Lead[]) {
  return {
    total: leads.length,
    portalVisible: leads.filter(l => l.portal_visible).length,
    byStatus: histogram(leads.map(l => l.status)),
    paidGoogle: leads.filter(l => l.platform === 'google_ads').length,
    storedCampaigns: histogram(leads.map(l => l.campaign_id ?? 'unassigned'))
  }
}

function histogram(values: string[]) {
  return Object.fromEntries([...new Set(values)].sort().map(value => [value, values.filter(v => v === value).length]))
}

async function readCohort(db: pg.Client, write: boolean) {
  const scope = await db.query(`SELECT b.tracking_site_id, c.reporting_timezone, sc.id AS connection_id
    FROM driveagent_bridge_links b
    JOIN agency_clients c ON c.id = b.client_id AND c.is_active
    JOIN social_connections sc ON sc.client_id = c.id
      AND sc.platform = 'google' AND sc.account_id = $3
      AND sc.status = 'active' AND sc.attribution_hold IS NOT TRUE
    WHERE b.client_id = $1 AND b.driveagent_dealer_id = $2
      AND b.driveagent_dealer_code = 'northern-kia' AND b.domain = $4 AND b.outbound_owner = 'driveagent'
    ${write ? 'FOR SHARE OF b, c, sc' : ''}`, [client, dealer, account, domain])
  if (scope.rowCount !== 1) throw new Error('Exact client, bridge owner, domain or Google account scope changed')
  const { rows } = await db.query<Lead>(`SELECT l.id, l.source, l.form_id, l.submitted_at::text AS submitted,
      encode(sha256(convert_to(l.attribution::text, 'UTF8')), 'hex') AS attribution_digest,
      CASE WHEN split_part(l.source_lead_id, ':', 1) = 'driveagent'
        AND split_part(l.source_lead_id, ':', 2) = $2
        AND split_part(l.source_lead_id, ':', 4) = ''
        THEN encode(sha256(convert_to(split_part(l.source_lead_id, ':', 3), 'UTF8')), 'hex')
      END AS enquiry_digest,
      (l.submitted_at AT TIME ZONE $5)::date::text AS day,
      l.campaign_id, l.campaign_name, l.status,
      encode(sha256(convert_to(NULLIF(l.attribution->>'gclid', ''), 'UTF8')), 'hex') AS google_click_digest,
      l.source = 'driveagent' AND NULLIF(l.attribution->>'gclid', '') IS NOT NULL
        AND NULLIF(trim(l.attribution->>'utm_campaign'), '') IS NULL
        AND NULLIF(l.attribution->>'fbclid', '') IS NULL
        AND NULLIF(l.attribution->>'fbc', '') IS NULL
        AND NULLIF(l.attribution->>'ttclid', '') IS NULL
        AND l.attribution->>'utm_source' = 'google' AND l.attribution->>'utm_medium' = 'cpc' AS google_candidate,
      l.source = 'driveagent' AND NULLIF(trim(l.attribution->>'fbc'), '') IS NOT NULL
        AND NULLIF(trim(l.attribution->>'utm_campaign'), '') IS NULL
        AND NULLIF(trim(l.attribution->>'fbclid'), '') IS NULL
        AND NULLIF(trim(l.attribution->>'gclid'), '') IS NULL
        AND NULLIF(trim(l.attribution->>'gbraid'), '') IS NULL
        AND NULLIF(trim(l.attribution->>'wbraid'), '') IS NULL
        AND NULLIF(trim(l.attribution->>'ttclid'), '') IS NULL AS meta_unverified,
      ${leadPlatformForSourceSql('l')} AS platform, (${PORTAL_VISIBLE_LEADS_EXISTS}) AS portal_visible
    FROM leads l
    WHERE l.client_id = $1 AND l.deleted_at IS NULL AND l.is_test = FALSE
      AND l.submitted_at >= ($3::timestamp AT TIME ZONE $5)
      AND l.submitted_at < ($4::timestamp AT TIME ZONE $5)
    ORDER BY l.id LIMIT 7 ${write ? 'FOR UPDATE OF l' : ''}`, [client, dealer, from, until, timezone])
  if (rows.length !== 6) throw new Error('XeroFlow cohort differs from six reviewed enquiries')
  return { leads: rows, scope: scope.rows[0] }
}

function requireAttestedBaseline(leads: Lead[], pair: Lead[], original: Awaited<ReturnType<typeof readOriginalEvidence>>, corrected: boolean) {
  const byId = new Set(pair.map(l => l.id))
  const rest = leads.filter(l => !byId.has(l.id))
  const unassigned = (lead: Lead) => lead.campaign_id === null && lead.campaign_name === null
  const identities = new Set(leads.map(l => l.enquiry_digest))
  if (leads.length !== 6 || identities.size !== 6
    || !leads.every(l => l.portal_visible && l.source === 'driveagent' && l.enquiry_digest && original.identities.get(l.enquiry_digest) === l.day)
    || leads.filter(l => l.platform === 'google_ads').length !== 2 || !pair.every(l => l.platform === 'google_ads')
    || rest.filter(l => l.campaign_id === metaId && l.campaign_name === metaName && l.meta_unverified).length !== 1
    || rest.filter(unassigned).length !== 3
    || !pair.every(l => corrected ? unassigned(l) : l.campaign_id === previousId && l.campaign_name === previousName))
    throw new Error('Cohort differs from the attested visibility, source, paid channel or campaign baseline')
}

async function lockTargetWriters(db: pg.Client) {
  try {
    // Install the writer fence before any target reads. Row locks alone do not cover
    // newly inserted cohort members or rules that could alter visibility.
    await db.query(`LOCK TABLE agency_clients, driveagent_bridge_links, social_connections,
      lead_form_rules, lead_rule_destinations, leads, northern_kia_attribution_receipts IN SHARE ROW EXCLUSIVE MODE NOWAIT`)
  } catch (error) {
    if ((error as { code?: string }).code !== '55P03') throw error
    throw new Error('Target cohort or visibility writers are active; no changes made', { cause: error })
  }
}

async function main() {
  const [mode = 'preview', argument, signature, ...extra] = process.argv.slice(2)
  const write = mode === 'apply' || mode === 'rollback'
  const rollingBack = mode === 'rollback' || mode === 'rollback-preview'
  if (extra.length || (write
    ? !argument || !signature
    : signature
      || (mode === 'preview' ? Boolean(argument) : mode !== 'rollback-preview' || !argument)))
    throw new Error('Use preview, apply <request> <signature>, rollback-preview <receipt UUID>, or rollback <request> <signature>')

  const source = process.env.NORTHERN_KIA_DRIVEAGENT_READONLY_DB
  const sourceConnection = source ? connection(source, process.env.NORTHERN_KIA_DRIVEAGENT_HOST, 'source') : null
  const target = connection(process.env.NORTHERN_KIA_XEROFLOW_DB, process.env.NORTHERN_KIA_XEROFLOW_HOST, 'target')
  if (sourceConnection && sourceConnection.fixture !== target.fixture)
    throw new Error('Synthetic and production connections cannot be combined')
  const pem = process.env.NORTHERN_KIA_APPROVAL_PUBLIC_KEY
  const pin = target.fixture ? process.env.NORTHERN_KIA_FIXTURE_APPROVAL_FINGERPRINT ?? null : productionApprovalFingerprint
  const authority = pem ? approvalAuthority(pem, pin) : null
  if ((write || rollingBack) && (!sourceConnection || !authority)) throw new Error('Source evidence and pinned operator approval authority are required')
  const { db } = target
  await db.connect()
  let inTransaction = false
  try {
    if (write) {
      // Serialize competing operators before establishing the transaction snapshot.
      await db.query('SET lock_timeout = \'5s\'')
      await db.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [incident])
    }
    // Re-read after waiting on another tool operator. Source and target are
    // separate databases, so the approved source freeze still applies.
    const original = sourceConnection ? await readOriginalEvidence(sourceConnection) : null
    await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    inTransaction = true
    if (write) await lockTargetWriters(db)
    await db.query("SET LOCAL statement_timeout = '15s'")
    await db.query("SET LOCAL lock_timeout = '3s'")
    await db.query('SET LOCAL TIME ZONE \'UTC\'')
    await attest(target, !write)
    const { leads: before, scope } = await readCohort(db, write)
    const evidence = original?.evidence
    const candidates = evidence
      ? before.filter(l => l.enquiry_digest && evidence.has(l.enquiry_digest))
      : before.filter(l => l.google_candidate && dates.includes(l.day))
    if (candidates.length !== 2 || candidates.some(l => !l.google_candidate || (evidence
      && (evidence.get(l.enquiry_digest!)?.day !== l.day || evidence.get(l.enquiry_digest!)?.clickDigest !== l.google_click_digest)))
    || new Set(candidates.map(l => l.google_click_digest)).size !== 2
    || JSON.stringify(candidates.map(l => l.day).sort()) !== JSON.stringify(dates))
      throw new Error('Historical Google-linked pair no longer matches the guarded scope')

    const oldCampaign = { campaign_id: previousId, campaign_name: previousName }
    const emptyCampaign = { campaign_id: null, campaign_name: null }
    const old = candidates.every(l => l.campaign_id === previousId && l.campaign_name === previousName)
    const corrected = candidates.every(l => l.campaign_id === null && l.campaign_name === null)
    if (!old && !corrected) throw new Error('Campaign fields are mixed or differ from the reviewed values')

    const ids = candidates.map(l => l.id)
    const withCampaign = (campaign: typeof oldCampaign | typeof emptyCampaign) =>
      before.map(l => ids.includes(l.id) ? { ...l, ...campaign } : l)
    const baseline = [incident, 'v3', target.identity, sourceConnection?.identity, original?.baseline, client, dealer,
      'northern-kia', domain, account, scope, from, until, timezone, previousId, previousName, observedTag]
    const state = (leads: Lead[]) => digest([baseline, leads])
    const plan = state(withCampaign(oldCampaign))
    const cleared = state(withCampaign(emptyCampaign))
    const ledger = original && authority
      ? (await db.query(
          'SELECT id, action, parent_id, before_digest, after_digest, approval_digest, committed_at::text AS committed_at FROM northern_kia_attribution_receipts WHERE incident_key = $1',
          [incident])).rows
      : []
    const applied = ledger.find(r => r.action === 'apply')
    const reversed = ledger.find(r => r.action === 'rollback')
    if (reversed && mode === 'apply') throw new Error('This one-off incident is closed after rollback')
    if (original) requireAttestedBaseline(before, candidates, original, corrected)
    if (applied && (applied.before_digest !== plan || applied.after_digest !== cleared))
      throw new Error('Cohort or source differs from the committed apply receipt')
    if (corrected && original && authority && !applied)
      throw new Error('Corrected fields lack a matching committed apply receipt for this baseline')
    if (rollingBack && (!applied || (old && !reversed)))
      throw new Error('Rollback requires a committed apply receipt and matching post-change readback')
    if (mode === 'rollback-preview' && (argument !== applied?.id || reversed))
      throw new Error('Requested receipt is not eligible for a new rollback approval')

    const next = rollingBack ? oldCampaign : emptyCampaign
    const expected = withCampaign(next)
    const approval = authority
      ? {
          action: rollingBack ? 'rollback' as const : 'apply' as const,
          scope: rollingBack ? digest([cleared, applied?.id, applied?.committed_at, applied?.approval_digest]) : plan,
          receipt: rollingBack ? applied?.id ?? null : null,
          key: authority.fingerprint
        }
      : null
    const existing = rollingBack ? reversed : applied
    let receipt = existing?.id
    let changed = 0
    if (write) {
      const signed = verifyApproval(argument!, signature!, authority!, approval!)
      if (existing) {
        if (existing.approval_digest !== signed.digest || (rollingBack ? !old : !corrected || reversed))
          throw new Error('The committed receipt or current state differs from this operation')
      } else {
        if (!signed.fresh) throw new Error('Operator approval expired')
        if (rollingBack && signed.issuedAt < Date.parse(applied.committed_at))
          throw new Error('Rollback approval predates the committed receipt')
        const current = rollingBack ? emptyCampaign : oldCampaign
        const updated = await db.query(`UPDATE leads SET campaign_id = $3, campaign_name = $4
          WHERE client_id = $1 AND id = ANY($2::uuid[]) AND source = 'driveagent'
            AND campaign_id IS NOT DISTINCT FROM $5 AND campaign_name IS NOT DISTINCT FROM $6`,
        [client, ids, next.campaign_id, next.campaign_name, current.campaign_id, current.campaign_name])
        if (updated.rowCount !== 2) throw new Error('Conditional update did not affect exactly two leads')
        const actual = await readCohort(db, true)
        if (digest(actual) !== digest({ leads: expected, scope })) throw new Error('Post-update cohort failed verification')
        const inserted = await db.query(`INSERT INTO northern_kia_attribution_receipts
          (incident_key,action,parent_id,plan_digest,before_digest,after_digest,approval_digest)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [incident, mode, rollingBack ? applied.id : null, plan, state(before), state(expected), signed.digest])
        receipt = inserted.rows[0].id
        changed = 2
      }
      await db.query('COMMIT')
      inTransaction = false
    }
    const canApprove = original && approval
      && ((mode === 'preview' && old && !applied) || (mode === 'rollback-preview' && corrected))
    console.log(JSON.stringify({
      mode, sourceVerified: Boolean(original), candidateCount: candidates.length,
      currentState: old ? 'original' : 'corrected', changed,
      before: counts(before), [write ? 'after' : 'projectedAfter']: counts(expected),
      ...(receipt && write ? { receipt } : {}),
      ...(canApprove ? { approvalRequest: createApprovalRequest(approval) } : {})
    }, null, 2))
  } finally {
    try {
      if (inTransaction) await db.query('ROLLBACK')
    } finally { await db.end() }
  }
}

main().catch(error => {
  // Driver errors can contain SQL, values or connection details.
  const message = error instanceof Error && error.constructor === Error && !('code' in error)
    ? error.message : 'Database or input error'
  console.error('Northern Kia check stopped:', message)
  process.exitCode = 1
})
