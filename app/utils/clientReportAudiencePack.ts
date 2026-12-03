/**
 * Audience layer for the monthly client PDF: headline tiles, Google/Meta mix,
 * model demand, session attribution, pixel showroom actions, six-month trend
 * and a next-month note.
 *
 * Every section is omitted unless its inputs resolved. Nothing here prints a
 * placeholder, and nothing is estimated from another dealer or another metric.
 */
import { formatFirstPageMoney } from '~/utils/clientReportFirstPage'

export type PixelBucket = 'calls' | 'directions' | 'service' | 'sales'
export type AttributionKey = 'paid_utm' | 'direct' | 'social' | 'organic' | 'gclid' | 'other'
export type DeviceKey = 'mobile' | 'desktop' | 'tablet' | 'unknown'

export interface MetaDetailTable {
  columns: string[]
  rows: Array<Array<number | string | null>>
  incomplete?: boolean
  liveDetailUnavailable?: boolean
  unavailableFields?: Array<{ field: string, reason: string }>
}

export interface ResolvedChannelMoney {
  /** False when the platform had no observed delivery in the period. */
  present: boolean
  spend: number | null
  previousSpend: number | null
  clicks: number | null
  previousClicks: number | null
  currency: string | null
}

export interface CampaignCtrCandidate {
  name: string
  platform: 'Google Ads' | 'Meta'
  impressions: number | null
  clicks: number | null
  /** Percent, matching the stored report (4.5 means 4.5%). */
  ctr: number | null
}

export interface AudienceDemandPayload {
  models: Array<{ label: string, views: number }>
  units: Array<{ stockRef: string, label: string, views: number }>
  attribution: Array<{ key: AttributionKey, sessions: number }>
  devices: Array<{ key: DeviceKey, sessions: number }>
  trajectory: Array<{
    month: string
    googleSpend: number
    metaSpend: number
    googleClicks: number
    metaClicks: number
    metaLandingPageViews: number | null
  }>
  landingPageViewsResolved: boolean
}

export interface AudiencePackInput {
  google: ResolvedChannelMoney
  meta: ResolvedChannelMoney
  /** TikTok is not part of the Google/Meta mix. A resolved figure is footnoted so the mix is not read as all paid media. */
  tiktok?: ResolvedChannelMoney | null
  metaLive: MetaDetailTable | null
  metaLivePrevious: MetaDetailTable | null
  metaActions: MetaDetailTable | null
  metaActionsPrevious: MetaDetailTable | null
  /** First-party sessions for a fully covered period. Null when coverage is not resolved. */
  sessions: { sessions: number, visitors: number | null, vehicleViews: number | null } | null
  previousSessions: number | null
  /** First-party coverage for the selected period is fully resolved. */
  demandReady: boolean
  demand: AudienceDemandPayload | null
  campaigns: CampaignCtrCandidate[]
}

export interface AudienceTile {
  key: string
  label: string
  value: string
  change: string | null
  detail: string | null
}

export interface AudienceBar {
  key: string
  label: string
  valueLabel: string
  shareLabel: string | null
  width: string
  tone: string
}

export interface AudiencePackModel {
  tiles: AudienceTile[]
  mix: { totalLabel: string, note: string | null, segments: AudienceBar[] } | null
  metaEfficiency: { reach: string | null, linkClicks: string | null, landingPageViews: string | null, costPerLandingPageView: string | null } | null
  models: { totalLabel: string, bars: AudienceBar[] } | null
  units: Array<{ stockRef: string, label: string, views: string }> | null
  attribution: { totalLabel: string, bars: AudienceBar[] } | null
  devices: AudienceBar[] | null
  pixel: { totalLabel: string, rows: Array<{ label: string, value: string }> } | null
  trajectory: {
    currency: string | null
    showLandingPageViews: boolean
    rows: Array<{
      month: string
      googleSpend: string | null
      metaSpend: string | null
      totalSpend: string | null
      googleClicks: string
      metaClicks: string
      landingPageViews: string | null
      costPerLandingPageView: string | null
    }>
  } | null
  actions: string[] | null
}

const ATTRIBUTION_LABELS: Record<AttributionKey, string> = {
  paid_utm: 'Paid campaigns (UTM)',
  direct: 'Direct',
  social: 'Social',
  organic: 'Organic search',
  gclid: 'Google click ID (gclid)',
  other: 'Other'
}
const ATTRIBUTION_TONES: Record<AttributionKey, string> = {
  paid_utm: '#2f6fdf',
  direct: '#64748b',
  social: '#e07b24',
  organic: '#0f766e',
  gclid: '#8fb3f0',
  other: '#94a3b8'
}
const DEVICE_LABELS: Record<DeviceKey, string> = {
  mobile: 'Mobile',
  desktop: 'Desktop',
  tablet: 'Tablet',
  unknown: 'Unknown device'
}
const PIXEL_LABELS: Record<PixelBucket, string> = {
  calls: 'Calls',
  directions: 'Directions',
  service: 'Service bookings',
  sales: 'Sales enquiries'
}
const PIXEL_ORDER: PixelBucket[] = ['calls', 'directions', 'service', 'sales']
const CTR_MIN_IMPRESSIONS = 1000

const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
const monthFmt = new Intl.DateTimeFormat('en-AU', { month: 'short', year: 'numeric', timeZone: 'UTC' })

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function count(value: number): string {
  return intFmt.format(Math.round(value))
}

export function relativeChange(current: number | null | undefined, previous: number | null | undefined): string | null {
  if (!finite(current) || !finite(previous) || previous === 0) return null
  const change = ((current - previous) / previous) * 100
  return `${change > 0 ? '+' : ''}${change.toFixed(1)}% on the previous month`
}

function money(value: number, currency: string): string {
  return formatFirstPageMoney(value, currency)
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}

function barWidth(value: number, max: number): string {
  if (max <= 0 || value <= 0) return '0%'
  return `${Math.max((value / max) * 100, 1.5).toFixed(2)}%`
}

function share(value: number, total: number): string | null {
  if (total <= 0) return null
  return `${((value / total) * 100).toFixed(1)}%`
}

/** Standard Meta delivery and engagement actions are not showroom outcomes. */
const PIXEL_DENY = /^(link_click|landing_page_view|page_view|view_content|video_view|post_engagement|page_engagement|post_reaction|comment|like|post|photo_view|rsvp|omni_|purchase|add_to_cart|initiate_checkout|lead$|onsite_conversion|offsite_conversion\.fb_pixel_lead|offsite_conversion\.fb_pixel_purchase)/i

/**
 * Classify one Meta action_type as a showroom outcome. Generic lead and
 * traffic actions return null so they are not added to the pixel section.
 */
export function classifyPixelShowroom(actionType: string): PixelBucket | null {
  const raw = actionType.trim().toLowerCase()
  if (!raw || PIXEL_DENY.test(raw)) return null
  // Meta repeats one outcome under aggregate names. `*_add_*` and content-view
  // actions are that overlap, even when the name ends in "calls".
  if (/content_view|view_content|landing_page|_add_/.test(raw)) return null
  const text = raw.replace(/[._]+/g, ' ')
  if (/direction|find location|getdirections|get directions|store locator/.test(text)) return 'directions'
  if (/bookservice|book service|service booking|service appointment|schedule service/.test(text)) return 'service'
  if (/service/.test(text) && /book|appointment|schedule/.test(text)) return 'service'
  if (/call to action|recall/.test(text)) return null
  if (/click to call|clicktocall|phone call|call now|\bcalls?\b/.test(text)) return 'calls'
  if (/enquir|inquiry|contact us|demo vehicle|used vehicle|new vehicle|sales lead|vehicle enquiry|vehicle inquiry/.test(text)) return 'sales'
  return null
}

export function sumPixelActions(table: MetaDetailTable | null | undefined): Record<PixelBucket, number> | null {
  if (!table || table.incomplete || table.liveDetailUnavailable) return null
  const typeIdx = table.columns.indexOf('Action type')
  const valueIdx = table.columns.indexOf('Default attribution')
  if (typeIdx < 0 || valueIdx < 0) return null
  const totals: Record<PixelBucket, number> = { calls: 0, directions: 0, service: 0, sales: 0 }
  let matched = 0
  for (const row of table.rows) {
    const bucket = classifyPixelShowroom(String(row[typeIdx] ?? ''))
    const value = row[valueIdx]
    if (!bucket || typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue
    totals[bucket] += value
    matched += 1
  }
  if (matched === 0) return null
  return totals
}

export interface MetaLiveMetrics {
  reach: number | null
  linkClicks: number
  landingPageViews: number
  spend: number | null
  currency: string | null
}

/** Read one live Meta account-detail table. Null when the live read did not resolve. */
export function parseMetaAccountDetail(table: MetaDetailTable | null | undefined): MetaLiveMetrics | null {
  if (!table || table.incomplete || table.liveDetailUnavailable || table.rows.length === 0) return null
  const index = (name: string) => table.columns.indexOf(name)
  const spendIdx = index('Spend')
  const reachIdx = index('Period reach')
  const linkIdx = index('Link clicks')
  const lpvIdx = index('Landing page views')
  const currencyIdx = index('Currency')
  if (linkIdx < 0 || lpvIdx < 0) return null
  let linkClicks = 0
  let landingPageViews = 0
  let spend = 0
  let spendKnown = true
  const currencies = new Set<string>()
  const reaches: Array<number | null> = []
  for (const row of table.rows) {
    const links = row[linkIdx]
    const lpv = row[lpvIdx]
    if (typeof links !== 'number' || typeof lpv !== 'number') return null
    linkClicks += links
    landingPageViews += lpv
    const rowSpend = spendIdx >= 0 ? row[spendIdx] : null
    if (typeof rowSpend !== 'number') spendKnown = false
    else spend += rowSpend
    const code = currencyIdx >= 0 && typeof row[currencyIdx] === 'string' ? row[currencyIdx].trim().toUpperCase() : ''
    if (/^[A-Z]{3}$/.test(code)) currencies.add(code)
    const reach = reachIdx >= 0 ? row[reachIdx] : null
    reaches.push(typeof reach === 'number' ? reach : null)
  }
  const reachUnavailable = (table.unavailableFields ?? []).some(field => /reach/i.test(field.field))
  const reach = !reachUnavailable && table.rows.length === 1 && finite(reaches[0]) ? reaches[0] : null
  const currency = currencies.size === 1 ? [...currencies][0]! : null
  return {
    reach,
    linkClicks,
    landingPageViews,
    spend: spendKnown && currency ? spend : null,
    currency
  }
}

function addPresent(parts: Array<{ present: boolean, value: number | null }>): number | null {
  const active = parts.filter(part => part.present)
  if (active.length === 0) return null
  if (active.some(part => !finite(part.value))) return null
  return active.reduce((sum, part) => sum + (part.value ?? 0), 0)
}

interface PlatformSpend {
  label: string
  spend: number
  currency: string
}

function resolvedSpend(channel: ResolvedChannelMoney, label: string): PlatformSpend | null | 'blocked' {
  if (!channel.present) return null
  if (!finite(channel.spend) || !channel.currency) return 'blocked'
  return { label, spend: channel.spend, currency: channel.currency }
}

export function buildClientReportAudiencePack(input: AudiencePackInput): AudiencePackModel | null {
  const tiles: AudienceTile[] = []
  const googleSpend = resolvedSpend(input.google, 'Google')
  const metaSpend = resolvedSpend(input.meta, 'Meta')
  const spendBlocked = googleSpend === 'blocked' || metaSpend === 'blocked'
  const spendParts = [googleSpend, metaSpend].filter((part): part is PlatformSpend => part != null && part !== 'blocked')
  const spendCurrency = spendParts.length > 0 && spendParts.every(part => part.currency === spendParts[0]!.currency)
    ? spendParts[0]!.currency
    : null
  let mix: AudiencePackModel['mix'] = null
  if (!spendBlocked && spendCurrency && spendParts.length > 0) {
    const total = roundMoney(spendParts.reduce((sum, part) => sum + part.spend, 0))
    if (total > 0) {
      const previousParts = [
        input.google.present ? input.google.previousSpend : 0,
        input.meta.present ? input.meta.previousSpend : 0
      ]
      const previousKnown = input.google.present ? finite(input.google.previousSpend) : true
      const metaPreviousKnown = input.meta.present ? finite(input.meta.previousSpend) : true
      const previousCurrencyOk = (!input.google.present || input.google.currency != null)
        && (!input.meta.present || input.meta.currency != null)
        && (!input.google.present || !finite(input.google.previousSpend) || input.google.currency === spendCurrency)
        && (!input.meta.present || !finite(input.meta.previousSpend) || input.meta.currency === spendCurrency)
      const previousTotal = previousKnown && metaPreviousKnown && previousCurrencyOk
        ? roundMoney(previousParts.reduce<number>((sum, value) => sum + (value ?? 0), 0))
        : null
      tiles.push({
        key: 'spend',
        label: 'Paid spend',
        value: money(total, spendCurrency),
        change: relativeChange(total, previousTotal),
        detail: spendParts.map(part => `${part.label} ${money(part.spend, spendCurrency)}`).join(' · ')
      })
      const tiktok = input.tiktok
      const tiktokNote = tiktok?.present
        ? (finite(tiktok.spend) && tiktok.currency
            ? `TikTok spend of ${money(tiktok.spend, tiktok.currency)} is separate and is not included in this Google and Meta mix.`
            : 'TikTok had delivery in this period. Its spend is not included in this Google and Meta mix.')
        : null
      mix = {
        totalLabel: money(total, spendCurrency),
        note: tiktokNote,
        segments: spendParts.map(part => ({
          key: part.label.toLowerCase(),
          label: part.label,
          valueLabel: money(part.spend, spendCurrency),
          shareLabel: share(part.spend, total),
          width: `${((part.spend / total) * 100).toFixed(2)}%`,
          tone: part.label === 'Meta' ? '#e07b24' : '#2f6fdf'
        }))
      }
    }
  }

  const live = parseMetaAccountDetail(input.metaLive)
  const livePrevious = parseMetaAccountDetail(input.metaLivePrevious)
  const metaLinkClicks = live ? live.linkClicks : null
  const googleClicksKnown = !input.google.present || finite(input.google.clicks)
  const metaClicksKnown = !input.meta.present || finite(metaLinkClicks) || (live == null && finite(input.meta.clicks))
  const clickParts: string[] = []
  let clickTotal: number | null = null
  if (googleClicksKnown && metaClicksKnown && (input.google.present || input.meta.present || finite(metaLinkClicks))) {
    const googleClicks = input.google.present ? input.google.clicks! : 0
    const metaClicks = finite(metaLinkClicks) ? metaLinkClicks : (input.meta.present ? input.meta.clicks! : 0)
    clickTotal = googleClicks + metaClicks
    if (input.google.present) clickParts.push(`${count(googleClicks)} Google clicks`)
    if (finite(metaLinkClicks)) clickParts.push(`${count(metaLinkClicks)} Meta link clicks`)
    else if (input.meta.present) clickParts.push(`${count(metaClicks)} Meta clicks`)
  }
  const reachDetail = live && finite(live.reach) ? `Meta reach ${count(live.reach)}` : null
  const lpvDetail = live ? `${count(live.landingPageViews)} Meta landing-page views` : null
  if (clickTotal != null || reachDetail) {
    const metaPreviousClicks = finite(metaLinkClicks)
      ? (livePrevious ? livePrevious.linkClicks : null)
      : input.meta.previousClicks
    const previousClicks = clickTotal == null
      ? null
      : addPresent([
          { present: input.google.present, value: input.google.previousClicks },
          { present: input.meta.present || finite(metaLinkClicks), value: metaPreviousClicks }
        ])
    tiles.push({
      key: 'reach',
      label: 'Reach and clicks',
      value: clickTotal != null ? count(clickTotal) : count(live!.reach!),
      change: clickTotal != null ? relativeChange(clickTotal, previousClicks) : relativeChange(live?.reach, livePrevious?.reach),
      detail: [reachDetail, clickParts.join(' · ') || null, lpvDetail].filter(Boolean).join(' · ') || null
    })
  }

  let metaEfficiency: AudiencePackModel['metaEfficiency'] = null
  if (live) {
    const cost = finite(live.spend) && live.currency && live.landingPageViews > 0
      ? money(live.spend / live.landingPageViews, live.currency)
      : null
    metaEfficiency = {
      reach: finite(live.reach) ? count(live.reach) : null,
      linkClicks: count(live.linkClicks),
      landingPageViews: count(live.landingPageViews),
      costPerLandingPageView: cost
    }
    if (!finite(live.reach) && live.linkClicks === 0 && live.landingPageViews === 0) metaEfficiency = null
  }

  if (input.sessions && finite(input.sessions.sessions)) {
    const bits = [
      finite(input.sessions.visitors) ? `${count(input.sessions.visitors)} visitors` : null,
      finite(input.sessions.vehicleViews) ? `${count(input.sessions.vehicleViews)} vehicle pages` : null
    ].filter(Boolean)
    tiles.push({
      key: 'sessions',
      label: 'Website sessions',
      value: count(input.sessions.sessions),
      change: relativeChange(input.sessions.sessions, input.previousSessions),
      detail: bits.join(' · ') || null
    })
  }

  const pixel = sumPixelActions(input.metaActions)
  const pixelPrevious = sumPixelActions(input.metaActionsPrevious)
  let pixelSection: AudiencePackModel['pixel'] = null
  if (pixel) {
    const total = PIXEL_ORDER.reduce((sum, key) => sum + pixel[key], 0)
    if (total > 0) {
      pixelSection = {
        totalLabel: count(total),
        rows: PIXEL_ORDER.filter(key => pixel[key] > 0).map(key => ({ label: PIXEL_LABELS[key], value: count(pixel[key]) }))
      }
      const previousTotal = pixelPrevious ? PIXEL_ORDER.reduce((sum, key) => sum + pixelPrevious[key], 0) : null
      tiles.push({
        key: 'showroom',
        label: 'Showroom actions',
        value: count(total),
        change: relativeChange(total, previousTotal),
        detail: pixelSection.rows.map(row => `${row.value} ${row.label.toLowerCase()}`).join(' · ')
      })
    }
  }

  const models = input.demandReady && input.demand
    ? barsFromCounts(input.demand.models.map(row => ({ key: row.label, label: row.label, value: row.views })), '#1e3a5f', 'vehicle pages')
    : null
  const units = input.demandReady && input.demand && input.demand.units.length > 0
    ? input.demand.units.map(row => ({ stockRef: row.stockRef, label: row.label, views: count(row.views) }))
    : null
  const attribution = input.demandReady && input.demand
    ? barsFromCounts(
        input.demand.attribution
          .filter(row => row.sessions > 0)
          .map(row => ({ key: row.key, label: ATTRIBUTION_LABELS[row.key], value: row.sessions, tone: ATTRIBUTION_TONES[row.key] })),
        '#1e3a5f',
        'sessions'
      )
    : null
  const deviceRows = input.demandReady && input.demand
    ? input.demand.devices.filter(row => row.sessions > 0)
    : []
  const devices = deviceRows.length > 0
    ? deviceRows.map(row => {
        const total = deviceRows.reduce((sum, item) => sum + item.sessions, 0)
        return {
          key: row.key,
          label: DEVICE_LABELS[row.key],
          valueLabel: count(row.sessions),
          shareLabel: share(row.sessions, total),
          width: barWidth(row.sessions, Math.max(...deviceRows.map(item => item.sessions))),
          tone: row.key === 'mobile' ? '#1e3a5f' : row.key === 'desktop' ? '#64748b' : row.key === 'tablet' ? '#94a3b8' : '#cbd5e1'
        }
      })
    : null

  const trajectory = buildTrajectory(input.demand, spendCurrency)
  const actions = buildActions(input, models, devices)

  const model: AudiencePackModel = {
    tiles,
    mix,
    metaEfficiency,
    models,
    units,
    attribution,
    devices,
    pixel: pixelSection,
    trajectory,
    actions
  }
  const hasContent = tiles.length > 0 || mix || metaEfficiency || models || units || attribution || devices || pixelSection || trajectory || actions
  return hasContent ? model : null
}

function barsFromCounts(
  rows: Array<{ key: string, label: string, value: number, tone?: string }>,
  tone: string,
  noun: string
): { totalLabel: string, bars: AudienceBar[] } | null {
  const usable = rows.filter(row => row.label.trim() && finite(row.value) && row.value > 0)
  if (usable.length === 0) return null
  const total = usable.reduce((sum, row) => sum + row.value, 0)
  const max = Math.max(...usable.map(row => row.value))
  return {
    totalLabel: `${count(total)} ${noun}`,
    bars: usable.map(row => ({
      key: row.key,
      label: row.label,
      valueLabel: count(row.value),
      shareLabel: share(row.value, total),
      width: barWidth(row.value, max),
      tone: row.tone ?? tone
    }))
  }
}

function buildTrajectory(demand: AudienceDemandPayload | null, currency: string | null): AudiencePackModel['trajectory'] {
  if (!demand || demand.trajectory.length < 2) return null
  const showLandingPageViews = demand.landingPageViewsResolved
    && demand.trajectory.every(row => finite(row.metaLandingPageViews))
  const rows = demand.trajectory.map(row => {
    const total = row.googleSpend + row.metaSpend
    const lpv = row.metaLandingPageViews
    return {
      month: formatMonth(row.month),
      googleSpend: currency ? money(row.googleSpend, currency) : null,
      metaSpend: currency ? money(row.metaSpend, currency) : null,
      totalSpend: currency ? money(total, currency) : null,
      googleClicks: count(row.googleClicks),
      metaClicks: count(row.metaClicks),
      landingPageViews: showLandingPageViews && finite(lpv) ? count(lpv) : null,
      costPerLandingPageView: showLandingPageViews && currency && finite(lpv) && lpv > 0
        ? money(row.metaSpend / lpv, currency)
        : null
    }
  })
  if (!currency && rows.every(row => row.googleClicks === '0' && row.metaClicks === '0')) return null
  return { currency, showLandingPageViews, rows }
}

function formatMonth(month: string): string {
  const parsed = /^(\d{4})-(\d{2})$/.exec(month)
  if (!parsed) return month
  return monthFmt.format(new Date(Date.UTC(Number(parsed[1]), Number(parsed[2]) - 1, 1)))
}

function buildActions(
  input: AudiencePackInput,
  models: { bars: AudienceBar[] } | null,
  devices: AudienceBar[] | null
): string[] | null {
  const lines: string[] = []
  const topModels = (models?.bars ?? []).slice(0, 3)
  if (topModels.length > 0) {
    const names = topModels.map(bar => `${bar.label} (${bar.valueLabel} vehicle pages)`).join(', ')
    lines.push(`The most-viewed models were ${names}.`)
  }
  const ranked = input.campaigns
    .filter(row => row.name.trim() && finite(row.ctr) && row.ctr > 0 && finite(row.impressions) && row.impressions >= CTR_MIN_IMPRESSIONS)
    .sort((a, b) => (b.ctr ?? 0) - (a.ctr ?? 0) || (b.clicks ?? 0) - (a.clicks ?? 0) || a.name.localeCompare(b.name))
  const best = ranked[0]
  if (best && finite(best.ctr)) {
    const clicks = finite(best.clicks) ? ` from ${count(best.clicks)} clicks` : ''
    lines.push(`${best.name} on ${best.platform} had the highest click-through rate of the campaigns with at least ${count(CTR_MIN_IMPRESSIONS)} impressions, at ${best.ctr.toFixed(1)}%${clicks}.`)
  }
  const mobile = devices?.find(row => row.key === 'mobile')
  if (mobile?.shareLabel) {
    lines.push(`${mobile.shareLabel} of website sessions were on mobile (${mobile.valueLabel} sessions).`)
  }
  const next: string[] = []
  if (topModels.length > 0) next.push('put the creative against the models people opened')
  if (best) next.push('keep the strongest click-through campaign in market')
  if (mobile?.shareLabel) next.push('check the landing page on a phone')
  if (next.length > 0) lines.push(`Next month: ${next.join('; ')}.`)
  return lines.length > 0 ? lines : null
}

/** First day of the month five months before the month containing `endDate`. */
export function sixMonthRange(endDate: string): { startDate: string, months: string[] } {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(endDate)
  if (!match) throw new Error('Invalid end date')
  const year = Number(match[1])
  const month = Number(match[2])
  const months: string[] = []
  for (let i = 5; i >= 0; i -= 1) {
    const date = new Date(Date.UTC(year, month - 1 - i, 1))
    months.push(date.toISOString().slice(0, 7))
  }
  return { startDate: `${months[0]}-01`, months }
}
