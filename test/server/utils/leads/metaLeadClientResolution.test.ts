import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import { queryOne } from '~~/server/utils/db'
import { readMetaLeadFormRoutes, resolveMetaLeadClient } from '~~/server/utils/leads/metaLeadClient'

vi.mock('~~/server/utils/db', () => ({ queryOne: vi.fn() }))

const parent = '10000000-0000-4000-8000-000000000001'
const dealer = '10000000-0000-4000-8000-000000000002'
const route = { pageId: '12345', pageClientId: parent, leadClientId: dealer, formIds: ['11111'] }
const webhook = readFileSync('server/api/leads/webhook/meta.post.ts', 'utf8')
const replay = readFileSync('server/api/leads/_internal/meta-backfill.post.ts', 'utf8')
const socialWebhook = readFileSync('server/api/webhooks/social/meta.post.ts', 'utf8')

function event(config?: unknown): H3Event {
  return { context: { cloudflare: { env: { META_LEAD_FORM_ROUTES: config } } } } as H3Event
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
    expect(socialWebhook).toContain('SELECT id, client_id FROM social_accounts')
    expect(socialWebhook).not.toContain('resolveMetaLeadClient')
  })

  it.each([['12345', '22222'], ['54321', '11111'], ['12345', null]])('keeps the default Page-first lookup for Page %s, form %s', async (page, form) => {
    vi.mocked(queryOne).mockResolvedValue({ client_id: parent, lead_capture_mode: 'full_crm' })
    await expect(resolveMetaLeadClient(page, form, [route])).resolves.toMatchObject({ client_id: parent })
    const [sql, params] = vi.mocked(queryOne).mock.calls[0]!
    expect(params).toEqual([page, form ?? ''])
    expect(sql).toContain('SELECT client_id, lead_capture_mode, 1 AS priority FROM page_candidate')
    expect(sql).toContain('SELECT client_id, lead_capture_mode, 2 AS priority FROM form_candidate')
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
