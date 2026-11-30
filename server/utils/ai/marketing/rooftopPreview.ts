import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { fail, ok, type ToolContext } from '../toolContext'
import { queryOneFresh } from '~~/server/utils/db'
import { isDealerFeedsEnabled, loadSocialDashboardConfig } from '~~/server/utils/feeds/config'
import { createSocialDashboardClient } from '~~/server/utils/feeds/socialDashboardClient'

const grantSchema = z.strictObject({
  routeId: z.string().uuid(), orgId: z.string().uuid(), key: z.string().regex(/^[a-f0-9]{64}$/),
  location: z.string().regex(/^\d{1,16}$/), make: z.string().regex(/^[A-Za-z0-9 -]{1,60}$/),
  seller: z.string().regex(/^[a-z0-9-]{1,100}$/), website: z.string().regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/),
  storeCode: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
})
const rowSchema = z.object({
  stock_number: z.string().regex(/^[a-zA-Z0-9_ -]{1,80}$/), condition: z.enum(['new', 'demo']),
  make: z.string(), price: z.number().finite().positive(), kms: z.number().finite().nonnegative().nullable(),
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
    const entry = JSON.parse(env.XEROFLOW_ROOFTOP_PREVIEW_GRANTS ?? '{}')[clientId]
    const parsed = grantSchema.safeParse(entry)
    if (!parsed.success) return setupNeeded()
    const g = parsed.data
    const link = await queryOneFresh('SELECT id FROM client_feed_links WHERE client_id=$1 AND external_org_id=$2 AND provider_id=$3',
      [clientId, g.orgId, 'social-dashboard'])
    if (!link) return setupNeeded()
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
        stockNumber: i.stock_number, condition: i.condition, priceAUD: i.price, km: i.kms,
      })),
    })
  } catch {
    return fail('Private rooftop preview unavailable. Check the approved route and provider.', 'unavailable')
  }
}
