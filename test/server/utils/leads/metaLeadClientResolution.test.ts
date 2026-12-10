import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import { queryOne } from '~~/server/utils/db'
import { readMetaLeadFormRoutes, resolveMetaLeadClient } from '~~/server/utils/leads/metaLeadClient'
import { withDisposablePostgresSchema } from '../../../utils/disposablePostgresSchema'

vi.mock('~~/server/utils/db', () => ({ queryOne: vi.fn() }))

const parent = '10000000-0000-4000-8000-000000000001'
const dealer = '10000000-0000-4000-8000-000000000002'
const route = { pageId: '12345', pageClientId: parent, leadClientId: dealer, formIds: ['11111'] }
const webhook = readFileSync('server/api/leads/webhook/meta.post.ts', 'utf8')
const replay = readFileSync('server/api/leads/_internal/meta-backfill.post.ts', 'utf8')
const socialWebhook = readFileSync('server/api/webhooks/social/meta.post.ts', 'utf8')

function event(config?: unknown): H3Event {
  return { context: { cloudflare: { env: { META_LEAD_FORM_ROUTES: config } } } } as unknown as H3Event
}

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

describe('Meta lead-only client routing', () => {
  it('looks up the authorized lead tenant for the exact Page and form without changing the social owner', async () => {
    const routes = readMetaLeadFormRoutes(event(JSON.stringify([route])))
    vi.mocked(queryOne).mockResolvedValue({ client_id: dealer, lead_capture_mode: 'capture_only' })
    await expect(resolveMetaLeadClient('12345', '11111', routes)).resolves.toMatchObject({ client_id: dealer })
    const [sql, params] = vi.mocked(queryOne).mock.calls[0]!
    expect(params).toEqual(['12345', parent, dealer])
    expect(sql).toContain("account.platform = 'facebook'")
    expect(sql).toContain('account.client_id = $2')
    expect(sql).toContain('account.is_active = TRUE')
    expect(sql).toContain('client.is_active = TRUE')
    expect(sql).not.toContain('meta_lead_form_routes')
  })

  it('resolves social webhook ownership directly through social accounts', () => {
    expect(socialWebhook).toContain('SELECT id, client_id FROM social_accounts')
    expect(socialWebhook).not.toContain('resolveMetaLeadClient')
  })

  it.each([['12345', '22222'], ['54321', '11111'], ['12345', null]])('keeps the default Page-first lookup for Page %s, form %s', async (page, form) => {
    vi.mocked(queryOne).mockResolvedValue({ client_id: parent, lead_capture_mode: 'full_crm' })
    await expect(resolveMetaLeadClient(page, form, [route])).resolves.toMatchObject({ client_id: parent })
    const [sql, params] = vi.mocked(queryOne).mock.calls[0]!
    expect(params).toEqual([page, form ?? '', page === route.pageId ? null : page])
    expect(sql).toContain('SELECT client_id, lead_capture_mode, 1 AS priority FROM page_candidate')
    expect(sql).toContain('SELECT client_id, lead_capture_mode, 2 AS priority FROM form_candidate')
  })

  it('looks up enabled database routes when no explicit route owns the Page', async () => {
    const leadClient = { client_id: dealer, lead_capture_mode: 'capture_only' }
    vi.mocked(queryOne).mockResolvedValue(leadClient)

    await expect(resolveMetaLeadClient('12345', '11111')).resolves.toEqual(leadClient)
    const [sql, params] = vi.mocked(queryOne).mock.calls[0]!
    expect(params).toEqual(['12345', '11111', '12345'])
    expect(sql).toContain('FROM meta_lead_form_routes')
    expect(sql).toContain("$2 <> '' AND $2 = ANY(form_ids)")
    expect(sql).toContain('account.client_id = route.page_client_id')
    expect(sql).toContain('client.id = route.lead_client_id')
    expect(sql).toContain('client.is_active = TRUE')
  })

  it.each([null, '11111'])('does not retry ordinary resolution after a guarded lookup returns no client for form %s', async form => {
    vi.mocked(queryOne).mockResolvedValue(null)

    await expect(resolveMetaLeadClient('12345', form)).resolves.toBeNull()
    expect(queryOne).toHaveBeenCalledTimes(1)
    const [sql, params] = vi.mocked(queryOne).mock.calls[0]!
    expect(params).toEqual(['12345', form ?? '', '12345'])
    expect(sql).toContain('WHERE $2 <>')
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM scoped_route)')
  })

  it('keeps unique form fallback when the event has no Page ID', async () => {
    vi.mocked(queryOne).mockResolvedValue({ client_id: parent, lead_capture_mode: 'full_crm' })
    await expect(resolveMetaLeadClient(null, '11111')).resolves.toMatchObject({ client_id: parent })
    expect(vi.mocked(queryOne).mock.calls[0]![1]).toEqual(['', '11111', null])
  })

  it('covers every form only for a Page explicitly configured with a wildcard', async () => {
    const routes = readMetaLeadFormRoutes(event([{ ...route, formIds: '*' }]))
    await resolveMetaLeadClient('12345', '22222', routes)
    expect(vi.mocked(queryOne).mock.calls[0]![1]).toEqual(['12345', parent, dealer])
  })

  it('does not route an event with no form to the social owner of a dedicated lead Page', async () => {
    await expect(resolveMetaLeadClient('12345', null, [{ ...route, formIds: '*' }])).resolves.toBeNull()
    expect(queryOne).not.toHaveBeenCalled()
  })

  it('does not fall back to the Page owner when the explicit route fails its ownership guard', async () => {
    vi.mocked(queryOne).mockResolvedValue(null)
    await expect(resolveMetaLeadClient('12345', '11111', [route])).resolves.toBeNull()
    expect(queryOne).toHaveBeenCalledTimes(1)
  })

  it.each(['bad JSON', [route, route], [{ ...route, formIds: [] }]])('rejects unsafe or ambiguous route configuration', config => {
    expect(() => readMetaLeadFormRoutes(event(config))).toThrow(expect.objectContaining({ statusCode: 503 }))
  })

  it('uses the request binding before the local process fallback', () => {
    vi.stubEnv('META_LEAD_FORM_ROUTES', 'invalid local fallback')
    expect(readMetaLeadFormRoutes(event([]))).toEqual([])
  })

  it('applies the same configured routes to live and replayed leadgen events', () => {
    expect(webhook).toContain('resolveMetaLeadClient(pageId, resolved.form_id ?? change.value?.form_id, routes)')
    expect(replay).toContain('resolveMetaLeadClient(pageId, resolved.form_id ?? payload?.form_id, routes)')
  })
})

const databaseUrl = process.env.META_LEAD_ROUTING_TEST_DATABASE_URL

describe.skipIf(!databaseUrl)('Meta lead-only routing in PostgreSQL', () => {
  it('applies migration 536 twice and executes the resolver against synthetic routes', async () => {
    await withDisposablePostgresSchema({
      client: new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 }),
      schema: `meta_lead_routes_${randomUUID().replaceAll('-', '')}`,
      bootstrapSql: `
        CREATE TABLE agency_clients (id uuid PRIMARY KEY, lead_capture_mode text, is_active boolean);
        CREATE TABLE social_accounts (
          platform text, platform_account_id text, client_id uuid, is_active boolean
        );
        CREATE TABLE lead_form_rules (source text, form_id text, client_id uuid, enabled boolean);
      `,
      migrationSql: readFileSync('server/database/migrations/536_meta_lead_form_routes.sql', 'utf8'),
      async run(db) {
        vi.mocked(queryOne).mockImplementation(async (sql, params) =>
          (await db.query(sql, params)).rows[0] ?? null,
        )
        await db.query(
          `INSERT INTO agency_clients VALUES ($1, 'full_crm', TRUE), ($2, 'capture_only', TRUE)`,
          [parent, dealer],
        )
        await db.query(`INSERT INTO social_accounts VALUES ('facebook', '12345', $1, TRUE)`, [parent])
        await db.query(`INSERT INTO lead_form_rules VALUES ('meta', '11111', $1, TRUE)`, [parent])
        await db.query(
          `INSERT INTO meta_lead_form_routes (page_id, page_client_id, lead_client_id, route_all_forms)
           VALUES ('12345', $1, $2, TRUE)`,
          [parent, dealer],
        )

        const leadOwner = { client_id: dealer, lead_capture_mode: 'capture_only' }
        const pageOwner = { client_id: parent, lead_capture_mode: 'full_crm' }
        await expect(resolveMetaLeadClient('12345', '22222')).resolves.toEqual(leadOwner)
        await expect(resolveMetaLeadClient('12345', null)).resolves.toBeNull()
        await expect(resolveMetaLeadClient('12345', '22222', [route])).resolves.toEqual(pageOwner)
        await expect(resolveMetaLeadClient('12345', '22222', [
          { ...route, formIds: '*', leadClientId: parent },
        ])).resolves.toEqual(pageOwner)

        await db.query(`UPDATE meta_lead_form_routes SET route_all_forms = FALSE, form_ids = ARRAY['11111']`)
        await expect(resolveMetaLeadClient('12345', '11111')).resolves.toEqual(leadOwner)
        await expect(resolveMetaLeadClient('12345', '22222')).resolves.toEqual(pageOwner)
        await expect(resolveMetaLeadClient(null, '11111')).resolves.toEqual(pageOwner)

        await db.query('UPDATE meta_lead_form_routes SET page_client_id = $1', [dealer])
        await expect(resolveMetaLeadClient('12345', '11111')).resolves.toBeNull()
        await db.query('UPDATE meta_lead_form_routes SET page_client_id = $1', [parent])
        await db.query('UPDATE agency_clients SET is_active = FALSE WHERE id = $1', [dealer])
        await expect(resolveMetaLeadClient('12345', '11111')).resolves.toBeNull()
        await db.query('UPDATE social_accounts SET is_active = FALSE')
        await db.query('UPDATE agency_clients SET is_active = TRUE WHERE id = $1', [dealer])
        await expect(resolveMetaLeadClient('12345', '11111')).resolves.toBeNull()

        await db.query('UPDATE meta_lead_form_routes SET enabled = FALSE')
        await expect(resolveMetaLeadClient('12345', '11111')).resolves.toEqual(pageOwner)
        await expect(db.query('UPDATE meta_lead_form_routes SET form_ids = ARRAY[]::text[]'))
          .rejects.toMatchObject({ code: '23514', constraint: 'chk_meta_lead_form_routes_scope' })
      },
    })
  })
})
