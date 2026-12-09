import type { H3Event } from 'h3'
import { queryOneFresh, queryRowsFresh, transactionWithoutRetry } from '~~/server/utils/db'
import { executeGoogleAdsQuery } from '~~/server/utils/googleAds/query'
import { resolveGoogleReportAccountAuth, type GoogleAiMaxConnectionRow } from '~~/server/utils/googleAiMaxConnections'
import { GOOGLE_CREDENTIAL_PROFILE_JOIN, GOOGLE_CREDENTIAL_PROFILE_SELECT } from '~~/server/utils/googleCredentialProfiles'
import { extractConversions } from '~~/server/utils/metaClient'
import { resolveGoogleAdsRuntimeConfig } from '~~/server/utils/spendSync'
import type { CampaignRequest, GraphRead } from './campaignEvidence'

type Period = Pick<CampaignRequest, 'startDate' | 'endDate'>
type Availability = 'available' | 'reserved' | 'sold' | 'removed' | 'unknown'
type FeedStatus = 'synced' | 'linked_unsynced' | 'not_linked'
type ClickSource = 'google_shopping_performance' | 'meta_catalog_product_breakdown'
type Timestamp = Date | string | null
type Counts = ReadonlyMap<string, number> | null
type Traffic = { pageUrl: string | null, stockId: string | null }
type Metrics = { clicks: number | null, impressions: number | null, spend: number | null, conversions: number | null }
type AdProduct = Metrics & { id: string, title: string | null }
type ProductAds = { source: ClickSource, rows: AdProduct[], currency: string | null, asOf: string }
type GoogleRow = {
  customer?: { id?: string, currencyCode?: string }
  campaign?: { id?: string }
  segments?: { productItemId?: string, productTitle?: string }
  metrics?: { clicks?: unknown, impressions?: unknown, costMicros?: unknown, conversions?: unknown }
}
type GoogleQuery = (sql: string) => Promise<{ rows: GoogleRow[], more: number }>

export type FeedProduct = {
  productId: string
  stockId: string | null
  offerId: string | null
  offerIds: string[]
  sourceProductId: string
  sku: string | null
  name: string
  price: number | string | null
  currency: string | null
  imageUrl: string | null
  productUrl: string | null
  availability: Availability
  firstSeenAt: Timestamp
  deletedAt: Timestamp
  updatedAt: Timestamp
}
export type ProductFeed = { status: FeedStatus, rows: FeedProduct[], syncedAt: Timestamp }
type Item = Metrics & {
  productId: string
  stockId: string | null
  offerId: string | null
  name: string
  price: number | null
  currency: string | null
  imageUrl: string | null
  productUrl: string | null
  availability: Availability
  droppedOffDuringPeriod: boolean
  droppedOffAt: string | null
  firstSeenAt: string | null
  ctr: number | null
  vdpViews: number | null
  enquiries: number | null
  matchedFeed: boolean
  matchedAds: boolean
}

const MAX_ITEMS = 250
const MAX_VIEWS = 5000
const META_MAX_ROWS = 500
const emptyMetrics: Metrics = { clicks: null, impressions: null, spend: null, conversions: null }
const disclaimer = 'Feed drop-offs reflect products removed from the inventory feed during this period (potential sales, transfers, or withdrawals), not confirmed DMS sales.'

function cleanText(raw: unknown): string | null {
  return typeof raw === 'string' ? raw.trim() || null : null
}

function normalizeId(raw: unknown) {
  return cleanText(raw)?.toLowerCase() ?? null
}

function iso(raw: Timestamp) {
  if (raw == null) return null
  const date = new Date(raw)
  return Number.isFinite(date.valueOf()) ? date.toISOString() : null
}

function numeric(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value))) return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 && number <= Number.MAX_SAFE_INTEGER ? number : null
}

function integer(value: unknown) {
  const number = numeric(value)
  return Number.isSafeInteger(number) ? number : null
}

function add(left: number | null, right: number | null) {
  return left === null || right === null ? null : numeric(left + right)
}

function money(value: number | null) {
  return value === null ? null : Number(value.toFixed(6))
}

function sumMetrics(left: Metrics, right: Metrics): Metrics {
  return {
    clicks: add(left.clicks, right.clicks),
    impressions: add(left.impressions, right.impressions),
    spend: add(left.spend, right.spend),
    conversions: add(left.conversions, right.conversions)
  }
}

function checkedCurrency(value: unknown) {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : null
}

function sameCurrency(currencies: Array<string | null>) {
  return currencies[0] && currencies.every(currency => currency === currencies[0]) ? currencies[0] : null
}

function productAds(source: ClickSource, rows: AdProduct[], currency: string | null): ProductAds {
  const groups = new Map<string, AdProduct>()
  for (const row of rows) {
    const key = normalizeId(row.id)!
    const current = groups.get(key)
    groups.set(key, current ? { id: current.id, title: current.title ?? row.title, ...sumMetrics(current, row) } : row)
  }
  return { source, rows: [...groups.values()], currency, asOf: new Date().toISOString() }
}

export async function googleProductBreakdown(q: CampaignRequest, query: GoogleQuery) {
  try {
    const result = await query(`SELECT customer.id, customer.currency_code, campaign.id,
      segments.product_item_id, segments.product_title, metrics.clicks, metrics.impressions,
      metrics.cost_micros, metrics.conversions FROM shopping_performance_view
      WHERE campaign.id = ${q.campaignId} AND segments.date BETWEEN '${q.startDate}' AND '${q.endDate}'`)
    if (!result.rows.length || result.more || !result.rows.every(row => row.customer?.id === q.accountId
      && row.campaign?.id === q.campaignId && cleanText(row.segments?.productItemId))) return null
    const currency = sameCurrency(result.rows.map(row => checkedCurrency(row.customer?.currencyCode)))
    return productAds('google_shopping_performance', result.rows.map((row) => {
      const micros = integer(row.metrics?.costMicros)
      return {
        id: cleanText(row.segments?.productItemId)!, title: cleanText(row.segments?.productTitle),
        clicks: integer(row.metrics?.clicks), impressions: integer(row.metrics?.impressions),
        spend: currency && micros !== null ? micros / 1e6 : null, conversions: numeric(row.metrics?.conversions)
      }
    }), currency)
  } catch { return null }
}

export async function googleCampaignProducts(event: H3Event, q: CampaignRequest, connection: string) {
  try {
    const source = await queryOneFresh<GoogleAiMaxConnectionRow>(`
      SELECT sc.id, sc.account_id, sc.account_name, sc.metadata, sc.access_token, sc.refresh_token, sc.token_expires_at,
        ${GOOGLE_CREDENTIAL_PROFILE_SELECT} FROM social_connections sc ${GOOGLE_CREDENTIAL_PROFILE_JOIN}
      WHERE sc.id=$1 AND sc.account_id=$2 AND sc.platform='google'
        AND sc.attribution_hold IS NOT TRUE AND sc.status='active'
    `, [connection, q.accountId])
    if (!source) return null
    const config = resolveGoogleAdsRuntimeConfig(undefined, event)
    const auth = { ...await resolveGoogleReportAccountAuth(source, config), developerToken: config.googleDeveloperToken }
    return await googleProductBreakdown(q, query => executeGoogleAdsQuery<GoogleRow>({
      auth, customerId: q.accountId, query, maxRows: 5000, retries: 0
    }))
  } catch { return null }
}

function metaConversions(actions: unknown) {
  if (!Array.isArray(actions)) return null
  const aggregate = actions.filter(action => action?.action_type === 'conversion')
  if (aggregate.length) return aggregate.length === 1 ? numeric(aggregate[0].value) : null
  const supported = actions.filter(action => [
    'lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead',
    'omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'
  ].includes(action?.action_type))
  if (!supported.length || !supported.every(action => numeric(action.value) !== null)
    || new Set(supported.map(action => action.action_type)).size !== supported.length) return null
  return extractConversions(supported.map(action => ({ action_type: action.action_type, value: String(action.value) })))
}

export async function metaCampaignProducts(q: CampaignRequest, read: GraphRead) {
  try {
    const rows = await read('insights', {
      level: 'campaign', breakdowns: 'product_id', limit: String(META_MAX_ROWS),
      product_id_limit: String(META_MAX_ROWS + 1),
      time_range: JSON.stringify({ since: q.startDate, until: q.endDate }),
      fields: 'account_id,campaign_id,account_currency,clicks,impressions,spend,actions'
    })
    if (!rows.length || rows.length > META_MAX_ROWS || !rows.every(row => row.account_id === q.accountId
      && row.campaign_id === q.campaignId && row.date_start === q.startDate && row.date_stop === q.endDate)) return null
    const currency = sameCurrency(rows.map(row => checkedCurrency(row.account_currency)))
    const products: AdProduct[] = []
    for (const row of rows) {
      const raw = cleanText(row.product_id)
      if (!raw) return null
      const comma = raw.indexOf(',')
      const id = comma === -1 ? raw : raw.slice(0, comma).trim()
      if (!id) return null
      products.push({
        id, title: comma === -1 ? null : cleanText(raw.slice(comma + 1)),
        clicks: integer(row.clicks), impressions: integer(row.impressions),
        spend: currency ? numeric(row.spend) : null, conversions: metaConversions(row.actions)
      })
    }
    return productAds('meta_catalog_product_breakdown', products, currency)
  } catch { return null }
}

function indexUnique(index: Map<string, string | null>, key: string | null, id: string) {
  if (key) index.set(key, !index.has(key) || index.get(key) === id ? id : null)
}

function productPage(raw: string | null) {
  if (!raw) return null
  try {
    const url = new URL(raw)
    const path = url.pathname.replace(/\/+$/, '')
    return path && ['http:', 'https:'].includes(url.protocol) ? url.host + path : null
  } catch { return null }
}

export function matchVdpViews(products: FeedProduct[], events: Traffic[]): Counts {
  if (!events.length) return null
  const byPage = new Map<string, string | null>()
  const byStock = new Map<string, string | null>()
  const counts = new Map<string, number>()
  for (const product of products) {
    const page = productPage(product.productUrl)
    const stock = normalizeId(product.stockId)
    indexUnique(byPage, page, product.productId)
    indexUnique(byStock, stock, product.productId)
  }
  for (const id of [...byPage.values(), ...byStock.values()]) if (id) counts.set(id, 0)
  for (const event of events) {
    const page = byPage.get(productPage(event.pageUrl) ?? '')
    const stock = byStock.get(normalizeId(event.stockId) ?? '')
    if (page && stock && page !== stock) continue
    const id = page ?? stock
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts.size ? counts : null
}

function inventoryDuringPeriod(rows: FeedProduct[], q: Period) {
  return rows.flatMap((product) => {
    const firstSeenAt = iso(product.firstSeenAt)
    const deletedAt = iso(product.deletedAt)
    const terminal = product.availability === 'sold' || product.availability === 'removed'
    const departure = deletedAt ?? (terminal ? iso(product.updatedAt) : null)
    const day = departure?.slice(0, 10)
    const droppedOffAt = day && day >= q.startDate && day <= q.endDate ? departure : null
    if (!droppedOffAt && (!firstSeenAt || firstSeenAt.slice(0, 10) > q.endDate || (day && day < q.startDate))) return []
    const activeAtEnd = day ? day > q.endDate : !terminal && !deletedAt
    return [{ product, firstSeenAt, droppedOffAt, activeAtEnd, deletedAt }]
  })
}

function itemMetrics(ad: AdProduct | undefined): Metrics & { ctr: number | null } {
  if (!ad) return { ...emptyMetrics, ctr: null }
  return {
    clicks: ad.clicks, impressions: ad.impressions, spend: money(ad.spend), conversions: ad.conversions,
    ctr: ad.clicks != null && ad.impressions ? ad.clicks / ad.impressions * 100 : null
  }
}

export function mergeCampaignFeedProducts(q: Period, feed: ProductFeed | null, ads: ProductAds | null,
  views: Counts = null, enquiries: Counts = null) {
  const inventory = inventoryDuringPeriod(feed?.rows ?? [], q)
  const identifierIndex = new Map<string, string | null>()
  for (const { product } of inventory) {
    for (const key of [product.offerId, ...product.offerIds, product.stockId, product.sourceProductId, product.sku]) {
      indexUnique(identifierIndex, normalizeId(key), product.productId)
    }
  }
  const adMatches = new Map<string, AdProduct>()
  const items: Item[] = []
  let totals: Metrics = { clicks: 0, impressions: 0, spend: 0, conversions: 0 }
  for (const ad of ads?.rows ?? []) {
    totals = sumMetrics(totals, ad)
    const key = identifierIndex.get(normalizeId(ad.id)!)
    if (key) {
      const current = adMatches.get(key)
      adMatches.set(key, current ? { id: current.id, title: current.title ?? ad.title, ...sumMetrics(current, ad) } : ad)
      continue
    }
    items.push({
      productId: ad.id, offerId: ad.id, stockId: null, name: ad.title ?? ad.id, price: null,
      currency: ads?.currency ?? null, imageUrl: null, productUrl: null, availability: 'unknown',
      droppedOffDuringPeriod: false, droppedOffAt: null, firstSeenAt: null, ...itemMetrics(ad),
      vdpViews: null, enquiries: null, matchedAds: true, matchedFeed: false
    })
  }
  for (const { product, firstSeenAt, droppedOffAt, deletedAt } of inventory) {
    const ad = adMatches.get(product.productId)
    items.push({
      productId: product.productId, stockId: product.stockId, offerId: product.offerId, name: product.name,
      price: numeric(product.price), currency: product.currency ?? ads?.currency ?? null,
      imageUrl: product.imageUrl, productUrl: product.productUrl,
      availability: deletedAt && product.availability !== 'sold' ? 'removed' : product.availability,
      droppedOffDuringPeriod: droppedOffAt !== null, droppedOffAt, firstSeenAt,
      ...itemMetrics(ad), vdpViews: views?.get(product.productId) ?? null,
      enquiries: enquiries ? enquiries.get(product.productId) ?? 0 : null,
      matchedFeed: true, matchedAds: Boolean(ad)
    })
  }

  const synced = feed?.status === 'synced'
  let status: 'ready' | 'partial' | 'no_feed_linked' | 'unavailable' = 'unavailable'
  if (feed?.status === 'not_linked') status = 'no_feed_linked'
  else if (synced && ads) status = 'ready'
  else if (feed || ads) status = 'partial'
  const count = (field: 'vdpViews' | 'enquiries') => items.reduce((sum, item) => sum + (item[field] ?? 0), 0)
  return {
    status,
    feedStatus: feed?.status ?? 'not_linked' as const,
    clickSource: ads?.source ?? 'unavailable' as const,
    clickStatus: ads ? 'ready' as const : 'unavailable' as const,
    vdpViewsAvailable: views !== null,
    syncedAt: iso(feed?.syncedAt ?? null),
    asOf: ads?.asOf ?? iso(feed?.syncedAt ?? null),
    disclaimer,
    summary: {
      totalInFeedDuringPeriod: synced ? inventory.length : null,
      activeAtPeriodEnd: synced ? inventory.filter(item => item.activeAtEnd).length : null,
      droppedOffCount: synced ? inventory.filter(item => item.droppedOffAt !== null).length : null,
      droppedOffWithClicksCount: synced && ads && totals.clicks !== null
        ? items.filter(item => item.droppedOffDuringPeriod && (item.clicks ?? 0) > 0).length
        : null,
      totalProductClicks: ads ? totals.clicks : null,
      totalProductImpressions: ads ? totals.impressions : null,
      totalProductSpend: ads ? money(totals.spend) : null,
      totalVdpViews: views ? count('vdpViews') : null,
      totalEnquiries: enquiries ? count('enquiries') : null
    },
    items: items.sort((a, b) => Number(b.droppedOffDuringPeriod) - Number(a.droppedOffDuringPeriod)
      || (b.clicks ?? -1) - (a.clicks ?? -1) || (b.impressions ?? -1) - (a.impressions ?? -1)
      || (b.droppedOffAt ?? '').localeCompare(a.droppedOffAt ?? '') || a.productId.localeCompare(b.productId))
      .slice(0, MAX_ITEMS)
  }
}

async function readFeed(clientId: string, q: Period): Promise<ProductFeed> {
  // Use UTC day boundaries consistently with the product timestamp serialization.
  type FeedState = { syncedAt: Timestamp, hasProducts: boolean, linked: boolean }
  const result = await queryRowsFresh<FeedState & { product: FeedProduct | null }>(`
    WITH feed_state AS (
      SELECT MAX(source.last_synced_at) AS "syncedAt",
        EXISTS (SELECT 1 FROM crm_products WHERE client_id = $1) AS "hasProducts",
        (COUNT(source.id) > 0 OR EXISTS (SELECT 1 FROM client_feed_links WHERE client_id = $1 AND status = 'active')) AS linked
      FROM crm_catalog_sources source WHERE source.client_id = $1
    ), inventory AS (
      SELECT p.id AS "productId", p.stock_id AS "stockId", publication.offers[1] AS "offerId",
        COALESCE(publication.offers, ARRAY[]::text[]) AS "offerIds", p.source_product_id AS "sourceProductId",
        p.sku, p.name, p.price, p.currency, p.primary_image_url AS "imageUrl", p.product_url AS "productUrl",
        p.availability, p.created_at AS "firstSeenAt", p.deleted_at AS "deletedAt", p.updated_at AS "updatedAt"
      FROM crm_products p
      JOIN crm_catalog_sources source ON source.client_id = p.client_id AND source.id = p.catalog_source_id
      LEFT JOIN LATERAL (
        SELECT ARRAY_AGG(m.offer_id ORDER BY m.updated_at DESC, m.id) AS offers
        FROM google_merchant_product_publications m
        WHERE m.client_id = p.client_id AND m.catalog_source_id = p.catalog_source_id AND m.product_id = p.id
      ) publication ON TRUE
      WHERE p.client_id = $1 AND (
        (p.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
          AND (p.deleted_at IS NULL OR p.deleted_at >= ($2::date::timestamp AT TIME ZONE 'UTC')))
        OR (p.availability IN ('removed', 'sold') AND (COALESCE(p.deleted_at, p.updated_at) AT TIME ZONE 'UTC')::date BETWEEN $2 AND $3)
      )
    )
    SELECT feed_state.*, to_jsonb(inventory) AS product
    FROM feed_state LEFT JOIN inventory ON TRUE
  `, [clientId, q.startDate, q.endDate])
  const state = result[0]
  const rows = result.flatMap(row => row.product ? [row.product] : [])
  const status = rows.length || state?.hasProducts || state?.syncedAt ? 'synced' : state?.linked ? 'linked_unsynced' : 'not_linked'
  return { status, rows, syncedAt: state?.syncedAt ?? null }
}

async function readEnquiries(clientId: string, q: Period, products: FeedProduct[]): Promise<Counts> {
  if (!products.length) return null
  try {
    const rows = await queryRowsFresh<{ productId: string, count: number }>(`
      SELECT interest.product_id AS "productId", COUNT(DISTINCT lead.id)::int AS count
      FROM crm_lead_product_interests interest
      JOIN leads lead ON lead.id = interest.lead_id AND lead.client_id = interest.client_id
      WHERE interest.client_id = $1 AND interest.product_id = ANY($4::uuid[])
        AND lead.submitted_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
        AND lead.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
        AND lead.deleted_at IS NULL AND lead.is_test IS NOT TRUE AND lead.status <> 'spam_suspected'
      GROUP BY interest.product_id
    `, [clientId, q.startDate, q.endDate, products.map(product => product.productId)])
    return new Map(rows.map(row => [row.productId, row.count]))
  } catch { return null }
}

async function readViews(clientId: string, q: Period, products: FeedProduct[]): Promise<Counts> {
  if (!products.some(product => product.productUrl || product.stockId)) return null
  // Bound both database work and the endpoint wait, including connection setup.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1200) }),
      transactionWithoutRetry(async (db) => {
        await db.query('SET LOCAL statement_timeout = \'750ms\'')
        const result = await db.query<Traffic>(`
          SELECT e.page_url AS "pageUrl", COALESCE(e.event_data->>'stock_id', e.event_data->>'stockId') AS "stockId"
          FROM tracking_events e
          WHERE e.client_id = $1 AND e.event_name = 'page_view'
            AND e.received_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
            AND e.received_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
            AND EXISTS (SELECT 1 FROM tracking_sites site WHERE site.id = e.site_id AND site.client_id = $1)
          ORDER BY e.received_at DESC LIMIT $4
        `, [clientId, q.startDate, q.endDate, MAX_VIEWS + 1])
        return result.rows.length > MAX_VIEWS ? null : matchVdpViews(products, result.rows)
      })
    ])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function emptyCampaignFeedProducts(q: Period) {
  return { currency: null, status: 'unavailable' as const, products: mergeCampaignFeedProducts(q, null, null) }
}

export async function campaignFeedProducts(event: H3Event, clientId: string, q: CampaignRequest,
  connection: string, currency: string | null, read: GraphRead | null) {
  const [feed, ads] = await Promise.all([
    readFeed(clientId, q).catch(() => null),
    q.platform === 'google' ? googleCampaignProducts(event, q, connection) : read ? metaCampaignProducts(q, read) : null
  ])
  const inventory = inventoryDuringPeriod(feed?.rows ?? [], q).map(row => row.product)
  const [views, enquiries] = await Promise.all([
    readViews(clientId, q, inventory),
    readEnquiries(clientId, q, inventory)
  ])
  const products = mergeCampaignFeedProducts(q, feed, ads, views, enquiries)
  return {
    currency: ads?.currency ?? currency,
    status: feed?.status === 'synced' || ads ? 'ready' as const : 'unavailable' as const,
    products
  }
}
