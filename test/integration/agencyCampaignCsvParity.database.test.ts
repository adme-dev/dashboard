import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const fixture = process.env.DRIVEAGENT_BRIDGE_TEST_DATABASE_URL
if (fixture) {
  const url = new URL(fixture)
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/driveagent_bridge_test' || url.search)
    throw new Error('Requires a dedicated loopback driveagent_bridge_test database')
}

const state = vi.hoisted(() => ({ pool: null as Pool | null }))
const agencyUser = randomUUID()
const unassignedUser = randomUUID()
const unauthorizedUser = randomUUID()
const assigned = randomUUID()
const other = randomUUID()
const schema = 'agency_campaign_csv_' + randomUUID().replaceAll('-', '')

async function queryRows(sql: string, params?: unknown[]) {
  return (await state.pool!.query(sql, params)).rows
}

async function queryOne(sql: string, params?: unknown[]) {
  return (await queryRows(sql, params))[0] ?? null
}

function unexpectedDbOperation(): never {
  throw new Error('Unexpected database operation in campaign parity fixture')
}

vi.mock('~~/server/utils/db', () => ({
  query: queryRows,
  queryFresh: queryRows,
  queryRows,
  queryRowsFresh: queryRows,
  queryOne,
  queryOneFresh: queryOne,
  // Staff authority loads the MCP registry, which also imports write tools.
  execute: unexpectedDbOperation,
  transaction: unexpectedDbOperation,
  transactionWithoutRetry: unexpectedDbOperation,
  getTransactionFailureStage: unexpectedDbOperation
}))

vi.mock('~~/server/utils/auth', () => ({
  requireAuth: async (event: { context: { fixtureActor: string } }) => ({ id: event.context.fixtureActor })
}))

const testGlobal = globalThis as typeof globalThis & {
  defineEventHandler: <T>(fn: T) => T
  getQuery: (event: { query: object }) => object
  setResponseHeader: (...args: unknown[]) => void
}
testGlobal.defineEventHandler = fn => fn
testGlobal.getQuery = event => event.query
testGlobal.setResponseHeader = vi.fn()

const { default: campaigns } = await import('../../server/api/agency/analytics/campaigns.get')
const { default: csv } = await import('../../server/api/agency/analytics/export.get')

const dates = { startDate: '2026-12-01', endDate: '2026-12-07' }
const filters = { ...dates, platform: 'google', search: 'Match', sortBy: 'lead_count', includeBreakdowns: 'true' }

function request(query: Record<string, string>, fixtureActor = agencyUser) {
  return { query, context: { fixtureActor, cloudflare: { env: { GOD_MODE_DISABLED: 'true', MCP_MARKETING_STAFF_GRANTS: '' } } } }
}

describe.skipIf(!fixture)('Agency campaign table and CSV PostgreSQL parity', () => {
  beforeAll(async () => {
    state.pool = new Pool({ connectionString: fixture, options: `-c search_path=${schema} -c timezone=UTC` })
    const [version] = await queryRows(`SELECT current_setting('server_version_num')::int AS version`)
    if (Math.trunc(version.version / 10000) !== 17) throw new Error('Campaign parity fixture requires PostgreSQL 17')
    await queryRows(`CREATE SCHEMA ${schema};
      CREATE TABLE agency_clients (id uuid PRIMARY KEY, name text, is_active boolean);
      CREATE TABLE team_members (id uuid PRIMARY KEY, user_role text, custom_role_id uuid, name text, email text, is_active boolean);
      CREATE TABLE custom_roles (id uuid PRIMARY KEY, slug text, is_system boolean, is_read_only boolean);
      CREATE TABLE role_permission_groups (role_id uuid, permission_group text);
      CREATE TABLE client_team_assignments (team_member_id uuid, client_id uuid);
      CREATE TABLE xero_org_connection (tenant_id text, updated_at timestamptz);
      CREATE TABLE client_kpi_targets (client_id uuid, result_type text, target_cost_per_result numeric, target_ctr numeric, max_frequency numeric);
      CREATE TABLE social_connections (id uuid PRIMARY KEY, client_id uuid, account_id text, platform text,
        status text, attribution_hold boolean DEFAULT false, metadata jsonb DEFAULT '{}');
      CREATE TABLE media_spend (
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY, client_id uuid, connection_id uuid, platform text, campaign_id text,
        campaign_name text, campaign_type text DEFAULT 'SEARCH', campaign_status text DEFAULT 'ENABLED',
        budget_allocated numeric DEFAULT 50, budget_rolling boolean DEFAULT false,
        meta_onsite_leads int, meta_website_leads int, google_form_leads int, google_call_clicks int, google_directions int,
        reach int, cost_per_result numeric, result_type text, frequency numeric, serving_status text,
        serving_status_reasons text[], provider_serving_status_reasons text[], serving_status_synced_at timestamptz,
        serving_status_unavailable_reason text, quality_ranking text, engagement_rate_ranking text, conversion_rate_ranking text,
        impression_share numeric, lost_impression_share_budget numeric, lost_impression_share_rank numeric,
        impression_share_synced_at timestamptz, impression_share_unavailable_reason text, end_date date, bid_strategy text, budget_type text,
        period text DEFAULT '2026-12', synced_at timestamptz DEFAULT now()
      );
      CREATE TABLE daily_spend (media_spend_id uuid, spend_date date, spend numeric, impressions int, clicks int, conversions int, revenue numeric);
      CREATE TABLE spend_breakdowns (media_spend_id uuid, dimension_type text, dimension_value text,
        spend numeric, impressions int, clicks int, conversions int, revenue numeric);
      CREATE TABLE leads (client_id uuid, source text, campaign_id text, campaign_name text, status text,
        is_test boolean DEFAULT false, deleted_at timestamptz, submitted_at timestamptz, attribution jsonb);`)
    const mediaBuyer = randomUUID()
    const producer = randomUUID()
    await queryRows('INSERT INTO custom_roles VALUES ($1,\'buyer\',false,false),($2,\'producer\',false,false)', [mediaBuyer, producer])
    await queryRows('INSERT INTO role_permission_groups VALUES ($1,\'MEDIA_BUYING\'),($2,\'CREATIVE\')', [mediaBuyer, producer])
    await queryRows(`INSERT INTO team_members (id, custom_role_id, is_active)
      VALUES ($1,$4,true),($2,$4,true),($3,$5,true)`, [agencyUser, unassignedUser, unauthorizedUser, mediaBuyer, producer])
    await queryRows('INSERT INTO agency_clients VALUES ($1,\'Visible client\',true),($2,\'Other client\',true)', [assigned, other])
    await queryRows('INSERT INTO client_team_assignments VALUES ($1,$2),($3,$2)', [agencyUser, assigned, unauthorizedUser])
    const [mainConnection, secondConnection, foreignConnection, metaConnection] = Array.from({ length: 4 }, () => randomUUID())
    await queryRows(`INSERT INTO social_connections (id, client_id, account_id, platform, status)
      VALUES ($3,$1,'111','google','active'),($4,$1,'222','google','active'),($5,$2,'333','google','active'),
             ($6,$1,'444','meta','active')`, [assigned, other, mainConnection, secondConnection, foreignConnection, metaConnection])
    const fixtures = [
      { client: assigned, account: mainConnection, id: '101', name: 'Match confirmed', date: '2026-12-02' },
      { client: assigned, account: mainConnection, id: '202', name: 'Match ambiguous', date: '2026-12-07' },
      // This matching ID is absent from the visible date/search rows but must still mask lead fields.
      { client: assigned, account: secondConnection, id: '202', name: 'Second connection', date: '2026-11-01' },
      { client: other, account: foreignConnection, id: '101', name: 'Match foreign', date: '2026-12-02' },
      { client: assigned, account: mainConnection, id: '303', name: 'Match out of dates', date: '2026-12-08' },
      { client: assigned, account: mainConnection, id: '404', name: 'Match archived', date: '2026-12-02', status: 'ARCHIVED' },
      { client: assigned, account: metaConnection, id: '505', name: 'Match other platform', date: '2026-12-02', platform: 'meta' }
    ]
    for (const row of fixtures) {
      const [spend] = await queryRows(`INSERT INTO media_spend (client_id, connection_id, platform, campaign_id, campaign_name, campaign_status)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [row.client, row.account, row.platform ?? 'google_ads', row.id, row.name, row.status ?? 'ENABLED'])
      await queryRows('INSERT INTO daily_spend VALUES ($1,$2,80,600,99,4,0)', [spend.id, row.date])
      await queryRows('INSERT INTO spend_breakdowns VALUES ($1,\'age\',$2,80,600,99,4,0)', [spend.id, row.name + ' detail'])
    }
    await queryRows(`INSERT INTO leads (client_id,source,campaign_id,status,submitted_at,attribution) VALUES
      ($1,'google','101','qualified','2026-12-01T00:00:00Z',NULL),
      ($1,'driveagent','101','new','2026-12-07T23:59:59Z','{"utm_source":"google","gclid":"synthetic","utm_campaign":"101"}'),
      ($1,'google','101','new','2026-12-08T00:00:00Z',NULL),
      ($1,'google','202','qualified','2026-12-03T12:00:00Z',NULL),
      ($2,'google','101','won','2026-12-03T12:00:00Z',NULL)`, [assigned, other])
  })

  afterAll(async () => {
    if (!state.pool) return
    try {
      await queryRows(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    } finally {
      await state.pool.end()
    }
  })

  it('applies real assignments, filters and account masking to both outputs', async () => {
    const table = await campaigns(request(filters))
    expect(table.campaigns.map(c => c.campaignName)).toEqual(['Match confirmed', 'Match ambiguous'])
    expect(table.campaigns[0]).toMatchObject({ leadCount: 2, leadQualifiedCount: 1, costPerLead: 40, conversions: 4 })
    expect(table.campaigns[1]).toMatchObject({ leadCount: null, leadQualifiedCount: null, costPerLead: null, conversions: 4 })
    const output = await csv(request(filters))
    const rows = output.split('\r\n').slice(1, 3).map(row => row.split(','))
    expect(rows.map(row => row[1])).toEqual(table.campaigns.map(c => c.campaignName))
    expect(rows[0].slice(7, 15)).toEqual(['2', '1', '0', '1', '0', '0', '40.00', '4'])
    expect(rows[1].slice(7, 15)).toEqual(['', '', '', '', '', '', '', '4'])
    for (const title of ['Other client', 'Second connection', 'Match out of dates', 'Match archived', 'Match other platform']) {
      expect(output).not.toContain(title)
    }
    expect(output).toContain('Match confirmed detail')
  })

  it('returns no data to unassigned staff and denies foreign and unprivileged requests', async () => {
    for (const route of [campaigns, csv]) {
      await expect(route(request({ ...filters, clientId: other }))).rejects.toMatchObject({ statusCode: 404 })
      await expect(route(request(filters, unauthorizedUser))).rejects.toMatchObject({ statusCode: 403 })
    }
    expect((await campaigns(request(filters, unassignedUser))).campaigns).toEqual([])
    expect((await csv(request(filters, unassignedUser))).split('\r\n')).toHaveLength(1)
  })
})
