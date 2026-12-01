import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { fail, ok, type ToolContext } from '../toolContext'
import { queryOneFresh } from '~~/server/utils/db'
import { PRIVATE_ROOFTOP_PREFIX } from '~~/server/utils/feeds/constants'
import { isDealerFeedsEnabled, loadSocialDashboardConfig } from '~~/server/utils/feeds/config'
import { createSocialDashboardClient } from '~~/server/utils/feeds/socialDashboardClient'

const grantSchema = z.strictObject({
  routeId: z.string().uuid(), orgId: z.string().uuid(), key: z.string().regex(/^[a-f0-9]{64}$/),
  location: z.string().regex(/^\d{1,16}$/), make: z.string().regex(/^[A-Za-z0-9 -]{1,60}$/),
  seller: z.string().regex(/^[a-z0-9-]{1,100}$/), website: z.string().regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/),
  storeCode: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
})
export function configuredRooftopGrant(env: Record<string, string | undefined>, clientId: string) {
  try {
    const entries = JSON.parse(env.XEROFLOW_ROOFTOP_PREVIEW_GRANTS ?? '{}')
    return grantSchema.safeParse(entries[clientId]).data
  } catch {
    return undefined
  }
}
const rowSchema = z.object({
  stock_number: z.string().regex(/^[a-zA-Z0-9_ -]{1,80}$/), condition: z.enum(['new', 'demo']),
  make: z.string(), price: z.number().finite().positive(), kms: z.number().finite().nonnegative().nullish(),
})
const resultSchema = z.object({
  ok: z.literal(true), items: z.array(rowSchema).max(100),
  matchedTotal: z.number().int().min(0).max(100), validatedTotal: z.number().int().min(0).max(100),
  invalidTotal: z.number().int().min(0).max(100),
  invalidIssueCounts: z.array(z.object({ field: z.string().regex(/^[\w:. -]{1,70}$/), count: z.number().int().min(0) })).max(100),
  invalidSummaries: z.array(z.object({ id: z.string().regex(/^[\w -]{1,80}$/).nullable() })).max(5),
})

// Both callers complete their existing active-client and role checks before entering.
export async function readRooftopPreview(ctx: ToolContext, clientId: string) {
  const env = ctx.event.context.cloudflare?.env as Record<string, string> | undefined
  const setupNeeded = () => fail('Ask the feed administrator to configure the approved private rooftop preview for this client.', 'not_ready')
  if (!env || !isDealerFeedsEnabled(env) || !ctx.userEmail) return setupNeeded()
  try {
    const g = configuredRooftopGrant(env, clientId)
    if (!g) return setupNeeded()
    const providerId = PRIVATE_ROOFTOP_PREFIX + g.routeId
    const link = await queryOneFresh<{ external_org_id: string, seller_refs: unknown, default_feed_ids: unknown }>(
      `SELECT external_org_id, seller_refs, default_feed_ids FROM client_feed_links
       WHERE client_id = $1 AND provider_id = $2 AND status = 'active'`, [clientId, providerId])
    if (link?.external_org_id !== g.orgId || !Array.isArray(link.seller_refs) || link.seller_refs.length !== 1
      || link.seller_refs[0] !== g.seller || !Array.isArray(link.default_feed_ids) || link.default_feed_ids.length)
      return fail('Ask the feed administrator to enable the approved private rooftop link for this client and verify its organisation and seller scope.', 'not_ready')
    const cfg = await loadSocialDashboardConfig({ env, runtimeEnv: env, queryOne: queryOneFresh })
    if (!cfg || new URL(cfg.baseUrl).href !== 'https://socials.driveagent.io/') return setupNeeded()
    const expires = String(Math.floor(Date.now() / 1000) + 60)
    const mac = createHmac('sha256', g.key).update(['rooftop-preview-v1', clientId, g.routeId, expires].join('\n')).digest('hex')
    const source = { type: 'meilisearch', url: 'https://automatch.me/api/internal/rooftop-preview/' + g.routeId,
      authType: 'bearer', authCredentials: expires + '.' + mac, requestConfig: { limit: 100 } }
    const client = createSocialDashboardClient({ ...cfg, fetchImpl: (url, init) => fetch(url, {
      ...init, redirect: 'manual', signal: AbortSignal.timeout(25_000),
    }) })
    const raw = await client.call({ actingUserEmail: ctx.userEmail, externalOrgId: g.orgId }, 'POST', '/api/feeds/preview', {
      limit: 100, filters: { sellerIds: [g.seller], makes: [g.make], condition: ['new', 'demo'] },
      validateForFeed: { feedType: 'google', source, platformSettings: { store_code: g.storeCode, website_domain: g.website,
        link_template: 'https://{domain}/cars/{condition}-{color}-{year}-{make}-{model}-{stock_number}' } },
    })
    const result = resultSchema.parse(raw)
    if (result.items.length !== result.validatedTotal || result.matchedTotal !== result.validatedTotal + result.invalidTotal
      || result.items.some(i => i.make !== g.make)) return fail('The source returned an inconsistent rooftop preview.', 'unavailable')
    const newStock = result.items.filter(i => i.condition === 'new')
    const demos = result.items.filter(i => i.condition === 'demo')
    const newCount = Math.min(newStock.length, Math.max(3, 5 - demos.length))
    return ok({
      clientId, routeId: g.routeId, locationId: g.location, make: g.make, previewType: 'private_on_demand',
      checkedAt: new Date().toISOString(), matched: result.matchedTotal, eligible: result.validatedTotal,
      excluded: result.invalidTotal, issues: result.invalidIssueCounts, excludedSample: result.invalidSummaries.map(i => i.id),
      samples: [...newStock.slice(0, newCount), ...demos.slice(0, 5 - newCount)].map(i => ({
        stockNumber: i.stock_number, condition: i.condition, priceAUD: i.price, km: i.kms ?? null,
      })),
    })
  } catch {
    return fail('Private rooftop preview unavailable. Check the approved route and provider.', 'unavailable')
  }
}
