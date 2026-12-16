import { createHash } from 'node:crypto'
import pg from 'pg'
import { leadPlatformForSourceSql, PORTAL_VISIBLE_LEADS_EXISTS } from '../../server/utils/leads/portalAnalytics'

const client = '0289db07-c268-44eb-9cf2-2aec55682c95'
const dealer = 'efb663e4-b0fd-4f5f-9488-72d207d55713'
const domain = 'northernkia.com.au'
const account = '8978410270'
const previousId = '23363941649'
const previousName = 'Capture_Rolling_Google_PMaxInventory_NorthernKia_New_Demo'
const observedTag = '23358844470'
const from = '2026-12-01'
const until = '2026-12-08'
const timezone = 'Australia/Melbourne'
const dates = ['2026-12-06', '2026-12-07']
const hash = (v: string) => createHash('sha256').update(v).digest('hex')

function connection(url: string | undefined, expectedHost: string | undefined) {
  if (!url || !expectedHost || new URL(url).hostname !== expectedHost)
    throw new Error('Database URL does not match the explicitly attested host')
  return new pg.Client({ connectionString: url })
}

async function readOriginalEvidence(db: pg.Client) {
  await db.connect()
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query("SET LOCAL statement_timeout = '15s'")
    const { rows } = await db.query<{ id: string, day: string, page_url: string | null, contact: boolean }>(
      `SELECT id, (created_at AT TIME ZONE $4)::date::text AS day,
         metadata->'sourceDetails'->>'pageUrl' AS page_url,
         COALESCE(metadata->>'googleConversionType' = 'contact_us', false) AS contact
       FROM enquiries WHERE dealer_id = $1
         AND created_at >= ($2::timestamp AT TIME ZONE $4)
         AND created_at < ($3::timestamp AT TIME ZONE $4)
       ORDER BY created_at, id LIMIT 7`, [dealer, from, until, timezone])
    if (rows.length !== 6) throw new Error('Original DriveAgent cohort differs from the six reviewed enquiries')
    const evidence = new Map<string, string>()
    for (const row of rows) {
      if (!row.contact || !row.page_url) continue
      const url = new URL(row.page_url, 'https://' + domain)
      const tags = url.searchParams.getAll('gad_campaignid')
      if (url.protocol === 'https:' && [domain, 'www.' + domain].includes(url.hostname)
        && tags.length === 1 && tags[0] === observedTag) {
        evidence.set(hash(row.id), row.day)
      }
    }
    if (JSON.stringify([...evidence.values()].sort()) !== JSON.stringify(dates))
      throw new Error('Original Contact Us campaign evidence differs from the reviewed pair')
    return evidence
  } finally {
    await db.query('ROLLBACK').finally(() => db.end())
  }
}

type Lead = {
  id: string
  enquiry_digest: string | null
  day: string
  campaign_id: string | null
  campaign_name: string | null
  google_click_digest: string | null
  google_candidate: boolean | null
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
  const scope = await db.query(`SELECT 1 FROM driveagent_bridge_links b
    JOIN agency_clients c ON c.id = b.client_id AND c.is_active
    JOIN social_connections sc ON sc.client_id = c.id
      AND sc.platform = 'google' AND sc.account_id = $3
      AND sc.status = 'active' AND sc.attribution_hold IS NOT TRUE
    WHERE b.client_id = $1 AND b.driveagent_dealer_id = $2
      AND b.driveagent_dealer_code = 'northern-kia' AND b.domain = $4 AND b.outbound_owner = 'driveagent'
    ${write ? 'FOR SHARE OF b, c, sc' : ''}`, [client, dealer, account, domain])
  if (scope.rowCount !== 1) throw new Error('Exact client, bridge owner, domain or Google account scope changed')
  const { rows } = await db.query<Lead>(`SELECT l.id,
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
        AND l.attribution->>'utm_source' = 'google' AND l.attribution->>'utm_medium' = 'cpc' AS google_candidate,
      ${leadPlatformForSourceSql('l')} AS platform, (${PORTAL_VISIBLE_LEADS_EXISTS}) AS portal_visible
    FROM leads l
    WHERE l.client_id = $1 AND l.deleted_at IS NULL AND l.is_test = FALSE
      AND l.submitted_at >= ($3::timestamp AT TIME ZONE $5)
      AND l.submitted_at < ($4::timestamp AT TIME ZONE $5)
    ORDER BY l.id LIMIT 7 ${write ? 'FOR UPDATE OF l' : ''}`, [client, dealer, from, until, timezone])
  if (rows.length !== 6) throw new Error('XeroFlow cohort differs from six reviewed enquiries')
  return rows
}

async function main() {
  const [mode = 'preview', suppliedToken, ...extra] = process.argv.slice(2)
  const write = mode === 'apply' || mode === 'rollback'
  if ((!write && mode !== 'preview') || (write ? !/^[a-f0-9]{64}$/.test(suppliedToken ?? '') : Boolean(suppliedToken)) || extra.length)
    throw new Error('Use preview, apply <preview token> or rollback <apply receipt token>')

  const target = process.env.NORTHERN_KIA_XEROFLOW_DB
  const source = process.env.NORTHERN_KIA_DRIVEAGENT_READONLY_DB
  const evidence = source ? await readOriginalEvidence(connection(source, process.env.NORTHERN_KIA_DRIVEAGENT_HOST)) : null
  if (write && !evidence) throw new Error('DriveAgent read-only evidence is required')
  const db = connection(target, process.env.NORTHERN_KIA_XEROFLOW_HOST)
  await db.connect()
  try {
    await db.query(write ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query("SET LOCAL statement_timeout = '15s'")
    await db.query("SET LOCAL lock_timeout = '3s'")
    const before = await readCohort(db, write)
    const proven = before.filter(l => l.enquiry_digest && evidence?.get(l.enquiry_digest) === l.day)
    const candidates = evidence ? proven : before.filter(l => l.google_candidate && dates.includes(l.day))
    if (candidates.length !== 2 || candidates.some(l => !l.google_candidate)
      || new Set(candidates.map(l => l.google_click_digest)).size !== 2
      || JSON.stringify(candidates.map(l => l.day).sort()) !== JSON.stringify(dates))
      throw new Error('Historical Google-linked pair no longer matches the guarded scope')

    const old = candidates.every(l => l.campaign_id === previousId && l.campaign_name === previousName)
    const corrected = candidates.every(l => l.campaign_id === null && l.campaign_name === null)
    if (!old && !corrected) throw new Error('Campaign fields are mixed or differ from the reviewed values')

    const ids = candidates.map(l => l.id)
    const url = new URL(target!)
    const token = evidence ? hash(JSON.stringify(['northern-kia-attribution-v1', url.hostname, url.pathname, ids, [...evidence.keys()].sort(), previousId, previousName])) : null
    const rollbackToken = token ? hash('rollback:' + token) : null
    if (write && suppliedToken !== (mode === 'apply' ? token : rollbackToken))
      throw new Error('Token does not match this target and evidence')

    const restoring = mode === 'rollback'
    const next = restoring ? { campaign_id: previousId, campaign_name: previousName } : { campaign_id: null, campaign_name: null }
    const expected = before.map(l => ids.includes(l.id) ? { ...l, ...next } : l)
    const changeRequired = restoring ? corrected : old
    if (write && changeRequired) {
      const updated = await db.query(`UPDATE leads SET campaign_id = $3, campaign_name = $4
        WHERE client_id = $1 AND id = ANY($2::uuid[]) AND source = 'driveagent'
          AND campaign_id IS NOT DISTINCT FROM $5 AND campaign_name IS NOT DISTINCT FROM $6`,
      [client, ids, next.campaign_id, next.campaign_name, restoring ? null : previousId, restoring ? null : previousName])
      if (updated.rowCount !== 2) throw new Error('Conditional update did not affect exactly two leads')
    }
    if (write) {
      const actual = await readCohort(db, true)
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Post-update cohort failed verification')
      await db.query('COMMIT')
    }
    console.log(JSON.stringify({
      mode, sourceVerified: Boolean(evidence), candidateCount: candidates.length,
      currentState: old ? 'original' : 'corrected', changed: write && changeRequired ? 2 : 0,
      before: counts(before), [write ? 'after' : 'projectedAfter']: counts(expected),
      ...(mode === 'preview' && token ? { applyToken: token } : {}),
      ...(mode === 'apply' ? { rollbackToken } : {})
    }, null, 2))
  } finally {
    await db.query('ROLLBACK').finally(() => db.end())
  }
}

main().catch(error => {
  // Driver errors can contain SQL, values or connection details.
  const message = error instanceof Error && error.constructor === Error && !('code' in error)
    ? error.message : 'Database or input error'
  console.error('Northern Kia check stopped:', message)
  process.exitCode = 1
})
