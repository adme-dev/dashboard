import { z } from 'zod'
import { META_GRAPH_BASE } from '~~/server/utils/metaClientReport'
import { verifiedMetaLeadSplit } from '~~/server/utils/metaLeadSplit'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { emptyCampaignFeedProducts } from './campaignFeedProducts'

const id = z.string().regex(/^\d{1,32}$/)
export const campaignKeys = z.object({
  accountId: id, campaignId: id, platform: z.enum(['meta', 'google']),
  campaignSection: z.enum(['overview', 'audience', 'creatives', 'preview', 'products']).optional(),
  adId: id.optional(), creativeId: id.optional(),
})
export type CampaignRequest = z.infer<typeof campaignKeys> & { startDate: string, endDate: string }

export const campaignEvidenceSql = `
  SELECT ms.id AS "mediaSpendId", ms.period, sc.id AS connection, sc.access_token AS token, sc.status,
    sc.token_expires_at AS expiry, ms.synced_at AS "asOf",
    (SELECT jsonb_build_object('asOf', snap.captured_at, 'data',
       CASE $7::text
         WHEN 'preview' THEN jsonb_build_object('creatives',snap.evidence->'creatives',
           'previews',jsonb_build_object($8::text,snap.evidence->'previews'->$8::text))
         WHEN 'creatives' THEN jsonb_build_object('creatives',snap.evidence->'creatives')
         WHEN 'audience' THEN jsonb_build_object('audience',snap.evidence->'audience')
         ELSE jsonb_build_object('objective',snap.evidence->'objective')
       END)
       FROM meta_campaign_evidence_snapshots snap
       WHERE snap.media_spend_id=ms.id AND snap.client_id=$3 AND snap.connection_id=sc.id
         AND snap.account_id=sc.account_id AND snap.campaign_id=ms.campaign_id
         AND snap.start_date=$1::date AND snap.end_date=$2::date
         AND snap.captured_at BETWEEN now()-interval '7 days' AND now()) AS snapshot,
    CASE WHEN ms.platform='meta' THEN COALESCE(ms.meta_account_currency,sc.metadata->>'currency')
      ELSE COALESCE(sc.metadata->>'currencyCode',sc.metadata->>'currency',sc.metadata->>'currency_code') END AS currency,
    CASE WHEN ms.meta_detail_synced_at IS NOT NULL AND $1::date=(ms.period||'-01')::date
      AND $2::date=((ms.period||'-01')::date+interval '1 month - 1 day')::date
      THEN jsonb_build_object('source','synced_meta_campaign_month','asOf',ms.meta_detail_synced_at,'reach',ms.reach,'frequency',ms.frequency,
        'attributionWindow','provider_default','linkClicks',ms.link_clicks,'landingPageViews',ms.landing_page_views,
        'onsiteLeads',ms.meta_onsite_leads,'websiteLeads',ms.meta_website_leads) END AS objective,
    CASE WHEN ms.platform='google_ads' THEN (SELECT CASE WHEN COUNT(*)>0 THEN jsonb_build_object(
      'count',COUNT(*),'asOf',MAX(call.last_synced_at),'source','google_ads_call_view',
      'timezone',MIN(call.customer_timezone)) END FROM google_ads_calls call
      WHERE call.client_id=$3 AND call.connection_id=sc.id AND call.campaign_id=ms.campaign_id
        AND call.customer_timezone IS NOT NULL AND call.started_at >= $1::date AND call.started_at < $2::date+1
        AND to_char(call.started_at,'YYYY-MM')=ms.period HAVING COUNT(DISTINCT call.customer_timezone)=1)
      END AS "recordedCalls",
    (SELECT jsonb_agg(jsonb_build_object('day',ds.spend_date,'spend',ds.spend,'impressions',ds.impressions,
      'clicks',ds.clicks) ORDER BY ds.spend_date) FROM daily_spend ds WHERE ds.media_spend_id=ms.id
      AND ds.spend_date BETWEEN $1 AND $2 AND to_char(ds.spend_date,'YYYY-MM')=ms.period) AS days
  FROM media_spend ms JOIN social_connections sc ON ms.connection_id=sc.id
  WHERE ms.platform=$4 AND sc.platform=CASE WHEN $4='google_ads' THEN 'google' ELSE $4 END
    AND sc.account_id=$5 AND ms.campaign_id=$6 AND sc.attribution_hold IS NOT TRUE
    AND ms.period BETWEEN left($1::text,7) AND left($2::text,7) AND ${buildClientCondition(3)}
    AND NOT EXISTS (SELECT 1 FROM media_spend sibling JOIN social_connections other ON other.id=sibling.connection_id
      WHERE other.account_id=sc.account_id AND sibling.platform=ms.platform AND sibling.campaign_id=ms.campaign_id
        AND sibling.period=ms.period AND sibling.id<>ms.id)
  ORDER BY ms.period`

type Day = { day: string, spend: number | null, clicks: number | null, impressions: number | null }
export interface CampaignSnapshot {
  objective?: Record<string, unknown>
  audience?: Record<string, { status: string, rows: unknown[] }>
  creatives?: { status: string, rows: { adId: string, creativeId: string, hasThumbnail: boolean }[] }
  previews?: Record<string, { mime: string, base64: string }>
}
export type EvidenceMonth = {
  mediaSpendId?: string
  snapshot?: { asOf: string, data: CampaignSnapshot } | null
  period: string, connection: string, token: string | null, status: string, expiry: string | null,
  asOf: string, currency: string | null, objective: Record<string, unknown> | null, recordedCalls?: { count: number, asOf: string, timezone: string, source: string } | null, days: Day[] | null
}
type GraphRow = Record<string, unknown>
export type GraphRead = (edge: string, params: Record<string, string>) => Promise<GraphRow[]>

function graphReader(token: string, req: CampaignRequest): GraphRead {
  return async (edge, params) => {
    const node = edge === 'adimages' ? `act_${req.accountId}` : req.campaignId
    const url = new URL(`${META_GRAPH_BASE}/${node}/${edge}`)
    url.search = new URLSearchParams({ ...params, limit: '500' }).toString()
    // Workers rejects `redirect: 'error'` at fetch time; `manual` fails closed on 3xx via `!res.ok`.
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error('Meta read unavailable')
    const body = await res.json() as { data?: GraphRow[], paging?: { next?: string } }
    if (!Array.isArray(body.data) || body.paging?.next || body.data.length > 500) throw new Error('Incomplete Meta response')
    return body.data
  }
}

function number(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value))) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

const unavailable = () => ({ status: 'unavailable' as const, rows: [] })
const hourlyBreakdown = 'hourly_stats_aggregated_by_advertiser_time_zone'
const dimensions = {
  age: ['age'],
  region: ['region'],
  placementDevice: ['publisher_platform', 'platform_position', 'impression_device'],
  gender: ['gender'],
  hourly: [hourlyBreakdown]
}

function matches(row: GraphRow, req: CampaignRequest) {
  return row.campaign_id === req.campaignId && row.account_id === req.accountId
}
function insightsQuery(req: CampaignRequest) {
  return { time_range: JSON.stringify({ since: req.startDate, until: req.endDate }) }
}
function matchesPeriod(row: GraphRow, req: CampaignRequest) {
  return matches(row, req) && row.date_start === req.startDate && row.date_stop === req.endDate
}

async function audience(req: CampaignRequest, read: GraphRead, fields: string[]) {
  try {
    const hourly = fields.includes(hourlyBreakdown)
    const base = {
      ...insightsQuery(req), level: 'campaign', breakdowns: fields.join(','),
      fields: 'account_id,campaign_id,account_currency,impressions,spend'
        + (hourly ? '' : ',reach') + ',inline_link_clicks'
    }
    const enriched = { ...base, fields: base.fields + ',actions', action_attribution_windows: '["default"]' }
    let rows: GraphRow[]
    try {
      rows = await read('insights', enriched)
    } catch {
      rows = []
    }
    if (!rows.length) rows = await read('insights', base)
    if (!rows.length || !rows.every(r => matchesPeriod(r, req))) return unavailable()
    // Meta's hourly breakdown does not support reach, so use impressions for suppression.
    const visible = rows.filter(r => (number(hourly ? r.impressions : r.reach) ?? 0) >= 10)
    const result = {
      status: visible.length === rows.length ? 'observed' : visible.length ? 'partial' : 'withheld',
      source: 'meta_campaign_insights',
      asOf: new Date().toISOString()
    }
    if (hourly) {
      const hourlyRows = visible.map(r => ({
        ...parseHourlyRange(r[hourlyBreakdown]),
        ...audienceMetrics(r)
      })).sort((a, b) => a.hourIndex - b.hourIndex)
      return { ...result, rows: hourlyRows }
    }
    return { ...result, rows: visible.map(r => ({
      ...Object.fromEntries(fields.map(f => [f, typeof r[f] === 'string' ? r[f] : null])),
      ...audienceMetrics(r),
      reach: number(r.reach)
    })) }
  } catch { return unavailable() }
}

function parseHourlyRange(value: unknown) {
  const hour = typeof value === 'string'
    ? /^([01]\d|2[0-3]):00:00 - \1:59:59$/.exec(value)?.[1]
    : undefined
  if (hour === undefined) throw new Error('Invalid Meta hourly range')
  return { hourIndex: Number(hour), hour: `${hour}:00 - ${hour}:59` }
}

function audienceMetrics(row: GraphRow) {
  const currency = validCurrency(row.account_currency)
  return {
    currency,
    spend: currency ? number(row.spend) : null,
    impressions: number(row.impressions),
    linkClicks: number(row.inline_link_clicks),
    attributionWindow: 'provider_default',
    landingPageViews: actionCount(row.actions, 'landing_page_view'),
    onsiteLeads: actionCount(row.actions, 'onsite_conversion.lead_grouped'),
    websiteLeads: actionCount(row.actions, 'offsite_conversion.fb_pixel_lead')
  }
}

function actionCount(actions: unknown, type: string) {
  if (!Array.isArray(actions)) return null
  const matches = actions.filter(a => a?.action_type === type)
  return matches.length === 1 ? number(matches[0].value) : null
}

function validCurrency(value: unknown) {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : null
}

async function campaignAds(req: CampaignRequest, read: GraphRead) {
  const [served, ads] = await Promise.all([
    read('insights', { ...insightsQuery(req), level: 'ad', fields: 'account_id,campaign_id,ad_id,impressions' }),
    read('ads', { fields: 'id,name,campaign_id,account_id,creative{id,image_hash,object_story_spec}' }),
  ])
  if (!served.every(r => matchesPeriod(r, req)) || !ads.every(r => matches(r, req))) throw new Error('Scope mismatch')
  const ids = new Set(served.filter(r => (number(r.impressions) ?? 0) > 0).map(r => r.ad_id))
  return ads.filter(r => ids.has(r.id)).flatMap(r => {
    const cr = r.creative as { id?: string, image_hash?: string, object_story_spec?: {
      template_data?: unknown, video_data?: { image_hash?: string }, link_data?: { image_hash?: string },
    } } | null
    if (typeof r.id !== 'string' || !cr?.id || !id.safeParse(cr.id).success) return []
    const story = cr.object_story_spec
    // Creative thumbnail_url can be a generic catalogue icon or a black square. An ad image
    // must trace to an uploaded asset on this account, including a video's actual poster.
    const basis = story?.template_data ? 'catalogue_template' : story?.video_data ? 'video_poster'
      : story?.link_data?.image_hash || cr.image_hash ? 'image' : 'unavailable'
    const hash = basis === 'catalogue_template' ? null : story?.video_data?.image_hash ?? story?.link_data?.image_hash ?? cr.image_hash
    return [{ adId: r.id, name: typeof r.name === 'string' ? r.name : null, creativeId: cr.id,
      mediaBasis: basis, hash: typeof hash === 'string' && /^[a-f\d]{32}$/i.test(hash) ? hash : null }]
  })
}

async function preview(raw: string | undefined) {
  if (!raw) return null
  const url = new URL(raw)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.fbcdn.net') || url.username || url.password || url.port) return null
  // Workers rejects `redirect: 'error'` at fetch time; `manual` fails closed on 3xx via `!res.ok`.
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
  const mime = res.headers.get('content-type')?.split(';')[0]
  if (!res.ok || !mime || !['image/jpeg','image/png','image/webp'].includes(mime) || !res.body) return null
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 48_000) { await reader.cancel(); return null }
    chunks.push(value)
  }
  const bytes = Buffer.concat(chunks)
  const valid = mime === 'image/jpeg' ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : mime === 'image/png' ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
  return valid ? { mime, base64: bytes.toString('base64') } : null
}

type ReadProducts = (connection: string, currency: string | null, read: GraphRead | null) =>
  ReturnType<typeof import('./campaignFeedProducts').campaignFeedProducts>

export async function campaignEvidence(req: CampaignRequest, months: EvidenceMonth[], readOverride?: GraphRead,
  googleAudience?: (connection: string) => Promise<unknown>, readProducts?: ReadProducts) {
  if (!months.length) {
    return req.campaignSection === 'products'
      ? { ...emptyCampaignFeedProducts(req), status: 'withheld' as const }
      : { status: 'withheld' as const }
  }
  const first = months[0]!
  const last = months[months.length - 1]!
  const currencies = months.map(m => validCurrency(m.currency))
  const currency = currencies.every(c => c === currencies[0]) ? currencies[0] ?? null : null
  const section = req.campaignSection ?? 'overview'
  const ordinal = (date: string) => Number(date.slice(0,4)) * 12 + Number(date.slice(5,7))
  const completeScope = months.length === ordinal(req.endDate) - ordinal(req.startDate) + 1
    && first.period === req.startDate.slice(0,7) && last.period === req.endDate.slice(0,7)
    && months.every(m => m.connection === first.connection)
  const live = completeScope && req.platform === 'meta' && first.status === 'active' && first.token
    && (!first.expiry || Date.parse(first.expiry) > Date.now())
  const read = live ? readOverride ?? graphReader(first.token!, req) : null
  if (section === 'products') {
    const contiguous = months.every((month, index) => ordinal(month.period) === ordinal(req.startDate) + index)
    if (!completeScope || !contiguous || !readProducts) return emptyCampaignFeedProducts(req)
    return await readProducts(first.connection, currency, read)
  }
  const snapshot = live && months.length === 1 ? first.snapshot : null
  if (snapshot && section !== 'overview') {
    const data = snapshot.data
    if (section === 'creatives' && data.creatives) return { ...data.creatives, asOf: snapshot.asOf }
    if (section === 'preview') {
      const ad = data.creatives?.rows.find(row => row.adId === req.adId && row.creativeId === req.creativeId && row.hasThumbnail)
      const image = ad && data.previews?.[ad.adId + '/' + ad.creativeId]
      if (image) return { status: 'observed', asOf: snapshot.asOf, image }
    }
  }
  if (section === 'overview') {
    const daily = months.flatMap(m => (m.days ?? []).map(d => ({ ...d, spend: currency ? d.spend : null, asOf: m.asOf })))
    let objective = first.objective ?? snapshot?.data.objective ?? null
    if (!objective && read) {
      try {
        const rows = await read('insights', { ...insightsQuery(req), level: 'campaign',
          fields: 'account_id,campaign_id,reach,frequency,inline_link_clicks,actions' })
        const r = rows[0]
        if (rows.length === 1 && r && matchesPeriod(r, req)) {
          const actions = Array.isArray(r.actions) ? r.actions : []
          const split = verifiedMetaLeadSplit(actions)
          objective = { source: 'live_meta_campaign_insights', asOf: new Date().toISOString(),
            reach: number(r.reach), frequency: number(r.frequency), linkClicks: number(r.inline_link_clicks),
            attributionWindow: 'provider_default', landingPageViews: actionCount(actions, 'landing_page_view'),
            onsiteLeads: split?.onsite ?? null, websiteLeads: split?.website ?? null }
        }
      } catch { /* Daily delivery remains available independently. */ }
    }
    return { status: daily.length || objective ? 'observed' : 'unavailable', source: 'daily_spend', currency, objective, daily,
      recordedCalls: months.flatMap(m => m.recordedCalls ? [{ ...m.recordedCalls, month: m.period }] : []) }
  }
  if (section === 'audience' && req.platform === 'google' && completeScope && googleAudience) {
    try { return await googleAudience(first.connection) as { audience?: Record<string, unknown> } }
    catch { return unavailable() }
  }
  if (!read) return unavailable()
  if (section === 'audience') {
    const saved = snapshot?.data.audience
    const missingDimensions = Object.entries(dimensions).filter(([key]) => !saved?.[key])
    const entries = await Promise.all(missingDimensions.map(async ([key, fields]) => [key, await audience(req, read, fields)]))
    return { audience: { ...saved, ...Object.fromEntries(entries) } }
  }
  try {
    const ads = await campaignAds(req, read)
    if (section === 'preview') {
      const selected = ads.find(a => a.adId === req.adId && a.creativeId === req.creativeId)
      if (!selected?.hash) return unavailable()
      const media = await read('adimages', { fields: 'hash,url_128', hashes: JSON.stringify([selected.hash]) })
      if (media.length !== 1 || media[0]?.hash !== selected.hash || typeof media[0].url_128 !== 'string') return unavailable()
      const image = await preview(media[0].url_128)
      return image ? { status: 'observed', image } : unavailable()
    }
    return { status: ads.length ? 'observed' : 'unavailable', source: 'current_creative_on_period_delivered_ad',
      asOf: new Date().toISOString(), rows: ads.map(({ hash, ...ad }) => ({ ...ad, hasThumbnail: Boolean(hash) })) }
  } catch { return unavailable() }
}
