import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getWeeklyQualifiedEnquiries } from '~~/server/utils/reporting/weeklyQualifiedEnquiries'

const db = vi.hoisted(() => ({ queryRowsFresh: vi.fn() }))
vi.mock('~~/server/utils/db', () => db)
const timezone = 'Australia/Melbourne'
const dealer = '10000000-0000-4000-8000-000000000001'
const neighbour = '10000000-0000-4000-8000-000000000002'
const dates = { startDate: '2025-10-05', endDate: '2025-10-22' }
// 00:15 Monday in Melbourne. The completed Sunday still belongs to the UTC "today".
const now = new Date('2025-10-12T13:15:00Z')

it('returns both complete local week ranges without reading restricted evidence', async () => {
  const result = await getWeeklyQualifiedEnquiries(dealer, dates, timezone, false, now)
  expect(result).toMatchObject({
    clientId: dealer, ...dates, timezone, crmBasis: 'accepted_lead_qualified_first_per_enquiry',
    current: { startDate: '2025-10-06', endDate: '2025-10-12', crm: { status: 'inaccessible' }, googleAds: null },
    previous: { startDate: '2025-09-29', endDate: '2025-10-05', attribution: { status: 'inaccessible' } }
  })
  expect(db.queryRowsFresh).not.toHaveBeenCalled()
})

const socket = process.env.WEEKLY_REPORT_TEST_PG_SOCKET
const integration = socket ? describe : describe.skip

integration('weekly qualified enquiries against PostgreSQL', () => {
  let conn: pg.Client
  beforeAll(async () => {
    conn = new pg.Client({ host: socket, port: 54193, database: 'postgres' })
    await conn.connect()
    db.queryRowsFresh.mockImplementation(async (sql: string, params: unknown[]) => (await conn.query(sql, params)).rows)
    await conn.query(`
      CREATE TEMP TABLE agency_clients (id uuid, name text, xero_contact_id text, is_active boolean);
      CREATE TEMP TABLE paid_campaign_report_grants (client_id uuid);
      CREATE TEMP TABLE client_measurement_profiles (id int, client_id uuid, outcome_authority text, updated_at timestamptz);
      CREATE TEMP TABLE measurement_lifecycle_mappings (client_id uuid, profile_id int, is_active boolean, canonical_event_name text, updated_at timestamptz);
      CREATE TEMP TABLE leads (id int, client_id uuid, deleted_at timestamptz, source text, campaign_id text, is_test boolean, form_id text);
      CREATE TEMP TABLE lead_status_events (lead_id int, client_id uuid, authority_decision text, canonical_event_name text, occurred_at timestamptz);
      CREATE TEMP TABLE lead_form_rules (id int, source text, form_id text, client_id uuid, enabled boolean);
      CREATE TEMP TABLE lead_rule_destinations (rule_id int, destination_type text, enabled boolean);
      CREATE TEMP TABLE social_connections (id int, client_id uuid, account_id text, platform text, status text, attribution_hold boolean, metadata jsonb);
      CREATE TEMP TABLE ad_account_client_map (connection_id int, xero_client_name text, xero_client_code text, campaign_id text, campaign_name_pattern text);
      CREATE TEMP TABLE media_spend (id int, client_id uuid, connection_id int, campaign_id text, campaign_name text, platform text, period text, synced_at timestamptz);
      CREATE TEMP TABLE daily_spend (media_spend_id int, spend_date date, spend numeric, conversions numeric);
      CREATE TEMP TABLE google_ads_calls (client_id uuid, connection_id int, customer_id text, customer_timezone text);

      INSERT INTO agency_clients VALUES ('${dealer}', 'First Dealer', NULL, true), ('${neighbour}', 'Other Dealer', NULL, true);
      INSERT INTO client_measurement_profiles VALUES (1, '${dealer}', 'zero_native', '2025-01-01Z');
      INSERT INTO measurement_lifecycle_mappings VALUES ('${dealer}', 1, true, 'lead_qualified', '2025-01-01Z');
      INSERT INTO lead_form_rules VALUES (1, 'google', 'visible', '${dealer}', true);
      INSERT INTO lead_rule_destinations VALUES (1, 'portal', true);
      INSERT INTO leads VALUES
        (1, '${dealer}', NULL, 'google', '10', false, 'visible'),
        (2, '${dealer}', NULL, 'google', '10', false, 'visible'),
        (3, '${dealer}', NULL, 'google', '10', false, 'invisible'),
        (4, '${dealer}', NULL, 'google', '20', true, 'visible'),
        (5, '${dealer}', NULL, 'google', '20', false, 'visible'),
        (6, '${neighbour}', NULL, 'google', '10', false, 'visible'),
        (7, '${dealer}', NULL, 'google', '10', false, 'visible');
      INSERT INTO lead_status_events VALUES
        (1, '${dealer}', 'accepted', 'lead_qualified', '2025-10-05 13:00:00Z'),
        (1, '${dealer}', 'accepted', 'lead_qualified', '2025-10-06 03:00:00Z'),
        (2, '${dealer}', 'accepted', 'lead_qualified', '2025-10-05 12:59:59Z'),
        (2, '${dealer}', 'accepted', 'lead_qualified', '2025-10-07 00:00:00Z'),
        (3, '${dealer}', 'accepted', 'lead_qualified', '2025-10-07 00:00:00Z'),
        (4, '${dealer}', 'accepted', 'lead_qualified', '2025-10-07 00:00:00Z'),
        (5, '${dealer}', 'proposed', 'lead_qualified', '2025-10-07 00:00:00Z'),
        (5, '${dealer}', 'accepted', 'lead_won', '2025-10-07 00:00:00Z'),
        (6, '${neighbour}', 'accepted', 'lead_qualified', '2025-10-07 00:00:00Z'),
        (7, '${dealer}', 'accepted', 'lead_qualified', '2025-09-28 13:59:59Z'),
        (7, '${dealer}', 'accepted', 'lead_qualified', '2025-10-08 00:00:00Z');
      INSERT INTO social_connections VALUES
        (1, '${dealer}', '100', 'google', 'active', false, '{"currencyCode":"AUD"}'),
        (2, '${neighbour}', '200', 'google', 'active', false, '{"currencyCode":"NZD","timeZone":"Australia/Melbourne"}');
      INSERT INTO google_ads_calls VALUES ('${dealer}', 1, '100', '${timezone}');
      INSERT INTO media_spend VALUES
        (1, '${dealer}', 1, '10', 'Scoped campaign', 'google_ads', '2025-10', '2025-10-15Z'),
        (2, '${dealer}', 1, '10', 'Scoped campaign', 'google_ads', '2025-09', '2025-10-15Z'),
        (3, '${dealer}', 1, '20', 'Unmatched campaign', 'google_ads', '2025-10', '2025-10-15Z'),
        (4, '${neighbour}', 2, '10', 'Other dealer campaign', 'google_ads', '2025-10', '2025-10-15Z');
      INSERT INTO daily_spend SELECT 1, d::date, 10, 0.5 FROM generate_series('2025-10-01'::date, '2025-10-12'::date, interval '1 day') d;
      INSERT INTO daily_spend SELECT 2, d::date, 4, 0 FROM generate_series('2025-09-29'::date, '2025-09-30'::date, interval '1 day') d;
      INSERT INTO daily_spend VALUES (3, '2025-10-10', 900, 9), (4, '2025-10-10', 9000, 90);
    `)
  })
  afterAll(async () => {
    await conn?.end()
  })

  it('deduplicates first accepted qualifications, aligns scoped spend and isolates the other client', async () => {
    const report = await getWeeklyQualifiedEnquiries(dealer, dates, timezone, true, now)
    const scopeId = expect.stringMatching(/^[a-f0-9]{64}$/)
    expect(report).toMatchObject({
      clientId: dealer, ...dates, timezone, crmBasis: 'accepted_lead_qualified_first_per_enquiry',
      current: {
        startDate: '2025-10-06', endDate: '2025-10-12', crm: { status: 'complete', count: 1 },
        googleAds: { status: 'complete', spend: 70, conversions: 3.5, currency: 'AUD', campaignScopeId: scopeId },
        attribution: { status: 'available', matched: 1, denominator: 1, currency: 'AUD', campaignScopeId: scopeId }
      },
      previous: {
        startDate: '2025-09-29', endDate: '2025-10-05', crm: { status: 'complete', count: 1 },
        googleAds: { status: 'complete', spend: 58, conversions: 2.5, currency: 'AUD' },
        attribution: { status: 'available', matched: 1, denominator: 1 }
      }
    })
    expect(report?.current.googleAds?.campaignScopeId).toBe(report?.previous.googleAds?.campaignScopeId)
    expect(await getWeeklyQualifiedEnquiries(neighbour, dates, timezone, true, now)).toMatchObject({
      clientId: neighbour, current: { crm: { status: 'partial', count: 1 }, attribution: { status: 'unavailable' },
        googleAds: { status: 'partial', spend: 9000, currency: 'NZD' } },
      previous: { crm: { status: 'unavailable' }, googleAds: null }
    })
  })

  it('withholds cost evidence for unmatched leads, missing days, unknown alignment and paid-only grants', async () => {
    await conn.query(`INSERT INTO lead_status_events VALUES (5, '${dealer}', 'accepted', 'lead_qualified', '2025-10-07 00:00:00Z');
      DELETE FROM daily_spend WHERE media_spend_id = 1 AND spend_date = '2025-10-10';
      DELETE FROM media_spend WHERE id = 3;`)
    expect(await getWeeklyQualifiedEnquiries(dealer, dates, timezone, true, now)).toMatchObject({
      current: { crm: { status: 'complete', count: 2 }, googleAds: { status: 'partial', spend: 60 },
        attribution: { status: 'available', matched: 1, denominator: 2 } }
    })
    await conn.query('DELETE FROM google_ads_calls WHERE connection_id = 1')
    expect(await getWeeklyQualifiedEnquiries(dealer, dates, timezone, true, now)).toMatchObject({
      current: { googleAds: null, attribution: { status: 'available', matched: 1, denominator: 2 } }
    })
    await conn.query('INSERT INTO paid_campaign_report_grants VALUES ($1)', [dealer])
    expect(await getWeeklyQualifiedEnquiries(dealer, dates, timezone, true, now)).toBeNull()
  })
})
