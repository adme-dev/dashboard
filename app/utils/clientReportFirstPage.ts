/**
 * First-page summary for the dealer client report (portal + print/PDF).
 *
 * Pure view-model builder: every figure is read from the client-report payload,
 * the stored channel summaries and (optionally) the live Search keyword detail.
 * Nothing is dealer-specific and nothing is invented — when a source is missing,
 * withheld or partial the matching figure becomes `null` and the note says why.
 */

export interface FirstPageChannelInput {
  key: string
  available?: boolean
  oldestSyncedAt?: string | null
  observedDays?: number
  spend?: number | null
  currency?: string | null
  spendWithheldReason?: string | null
  impressions?: number | null
  clicks?: number | null
  conversions?: number | null
  deliveryDates?: string[] | null
}

export interface FirstPageConversionAction {
  actionName: string
  conversions: number
}

export interface FirstPageImpressionShareRow {
  campaignName: string
  channel: string
  spend: number
  searchBudgetLostImpressionShare: number | string | null
  searchRankLostImpressionShare: number | string | null
}

export interface FirstPageKeywordDetail {
  columns: string[]
  rows: Array<Array<number | string | null>>
  incomplete?: boolean
}

export interface FirstPageInput {
  clientName: string
  timezone: string
  period: { startDate: string, endDate: string, isFullCalendarMonth: boolean }
  expectedDays: number
  shopper?: { sessions: number, vehicleViews: number, phoneClicks: number } | null
  metaLeadSplit?: { onsite: number, website: number } | null
  provisional?: boolean
  /** Portal-visible CRM enquiries recorded in XeroFlow for the period. */
  crmEnquiries?: number | null
  /** Number of GA4 properties mapped to the dealer. */
  ga4MappedProperties?: number | null
  /** True when this dealer has no verified Meta account. Absent means the caller did not check. */
  metaAccountUnverified?: boolean
  channels: FirstPageChannelInput[]
  conversionDefinitions?: {
    liveStatus: string
    actions: FirstPageConversionAction[]
  } | null
  ownImpressionShare?: FirstPageImpressionShareRow[] | null
  searchKeywords?: FirstPageKeywordDetail | null
}

export interface FirstPageKpi {
  key: 'spend' | 'clicks' | 'google_conversions' | 'meta_conversions'
  label: string
  value: string
  notes: string[]
  accent: 'total' | 'google' | 'meta'
}

export interface FirstPageSpendBar {
  key: string
  label: string
  spend: number
  spendLabel: string
  share: number
  shareLabel: string
  deliveryNote: string | null
  tone: string
}

export interface FirstPageConversionBar {
  key: string
  label: string
  conversions: number
  conversionsLabel: string
  costPerConversionLabel: string | null
  tone: string
}

export interface FirstPageActionSegment {
  label: string
  conversions: number
  conversionsLabel: string
  share: number
  tone: string
}

export interface FirstPageInsight {
  headline: string
  body: string
}

export interface FirstPageModel {
  summary: string
  paidFreshnessNote: string | null
  title: string
  monthLabel: string
  rangeLabel: string
  shortRangeLabel: string
  currency: string | null
  kpis: FirstPageKpi[]
  spend: {
    totalLabel: string | null
    bars: FirstPageSpendBar[]
    withheldNote: string | null
  }
  conversions: {
    available: boolean
    googleTotal: number | null
    googleTotalLabel: string
    metaTotalLabel: string | null
    byCampaignType: FirstPageConversionBar[]
    byAction: FirstPageActionSegment[]
    byActionTotalLabel: string | null
    byActionNote: string | null
    emptyNote: string | null
  }
  insight: FirstPageInsight | null
  sources: string[]
}

const CHANNEL_LABELS: Record<string, string> = {
  meta: 'Meta',
  google_search: 'Google Search',
  google_pmax: 'Google Performance Max',
  tiktok: 'TikTok'
}
const CHANNEL_TONES: Record<string, string> = {
  meta: '#e07b24',
  google_search: '#2f6fdf',
  google_pmax: '#8fb3f0',
  tiktok: '#13a89e'
}
const ACTION_TONES = ['#4f74a8', '#9fb2cc', '#7a5ea8', '#5fa89a', '#8a94a3']
const PAID_KEYS = ['meta', 'google_search', 'google_pmax', 'tiktok'] as const
const PRICE_INTENT = /\b(price|prices|pricing|cost|costs|drive ?away|driveaway|deal|deals|offer|offers|finance|discount|cheap)\b/i
const RANK_LOST_THRESHOLD = 20
const BUDGET_LOST_THRESHOLD = 20

const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
const decFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })

function isoCurrency(code: string | null | undefined): string | null {
  const c = (code ?? '').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(c) ? c : null
}

export function formatFirstPageMoney(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-AU', {
      style: 'currency',
      currency,
      currencyDisplay: currency === 'AUD' ? 'narrowSymbol' : 'code',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value)
  } catch {
    return `${currency} ${value.toFixed(2)}`
  }
}

function countLabel(value: number): string {
  return decFmt.format(value)
}

function utcDate(iso: string): Date {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`)
}

const dayMonth = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const dayMonthLong = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
const monthYear = new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' })

function sameMonth(a: string, b: string) {
  return a.slice(0, 7) === b.slice(0, 7)
}

/** "1–28 February 2026" or "15 Jan – 14 Feb 2026". */
export function formatRangeLabel(start: string, end: string, long = true): string {
  const s = utcDate(start)
  const e = utcDate(end)
  const year = e.getUTCFullYear()
  if (start === end) return `${(long ? dayMonthLong : dayMonth).format(s)} ${year}`
  if (sameMonth(start, end)) {
    const month = (long ? dayMonthLong : dayMonth).format(e).replace(/^\d+\s*/, '')
    return `${s.getUTCDate()}–${e.getUTCDate()} ${month} ${year}`
  }
  const sameYear = s.getUTCFullYear() === year
  return `${dayMonth.format(s)}${sameYear ? '' : ` ${s.getUTCFullYear()}`} – ${dayMonth.format(e)} ${year}`
}

function addDays(iso: string, n: number): string {
  const d = utcDate(iso)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Collapse sorted ISO dates into contiguous ranges. */
export function toDateRanges(dates: string[]): Array<{ start: string, end: string }> {
  const sorted = [...new Set(dates.map(d => d.slice(0, 10)))].sort()
  const ranges: Array<{ start: string, end: string }> = []
  for (const day of sorted) {
    const last = ranges.at(-1)
    if (last && addDays(last.end, 1) === day) last.end = day
    else ranges.push({ start: day, end: day })
  }
  return ranges
}

function shortRange(r: { start: string, end: string }): string {
  const s = utcDate(r.start)
  const e = utcDate(r.end)
  if (r.start === r.end) return dayMonth.format(s)
  if (sameMonth(r.start, r.end)) return `${s.getUTCDate()}–${dayMonth.format(e)}`
  return `${dayMonth.format(s)} – ${dayMonth.format(e)}`
}

/**
 * Delivery note scoped to ONE channel / campaign type. It only states days on
 * which this channel's own stored rows show spend or impressions; it never
 * claims zero delivery for the whole account.
 */
export function describeChannelDelivery(
  dates: string[] | null | undefined,
  observedDays: number | undefined,
  period: { startDate: string, endDate: string },
  expectedDays: number
): string | null {
  const inPeriod = (dates ?? []).filter(d => d >= period.startDate && d <= period.endDate)
  if (!inPeriod.length) {
    return observedDays ? `stored on ${observedDays} of ${expectedDays} days` : null
  }
  const ranges = toDateRanges(inPeriod)
  const days = ranges.reduce((sum, r) => sum + Math.round((utcDate(r.end).getTime() - utcDate(r.start).getTime()) / 86_400_000) + 1, 0)
  if (days >= expectedDays) return `delivered on all ${expectedDays} days`
  if (ranges.length <= 2) {
    return `delivered ${ranges.map(shortRange).join(' and ')} only (${days} of ${expectedDays} days)`
  }
  return `delivered on ${days} of ${expectedDays} days`
}

function keywordIndex(columns: string[], name: string) {
  return columns.indexOf(name)
}

interface KeywordAgg {
  keyword: string
  adGroup: string | null
  spend: number
  clicks: number
  conversions: number
}

function aggregateKeywords(detail: FirstPageKeywordDetail | null | undefined): KeywordAgg[] {
  if (!detail?.rows?.length) return []
  const cols = detail.columns
  const iKeyword = keywordIndex(cols, 'Keyword')
  const iAdGroup = keywordIndex(cols, 'Ad group')
  const iSpend = keywordIndex(cols, 'Spend')
  const iClicks = keywordIndex(cols, 'Clicks')
  const iConv = keywordIndex(cols, 'Conversions')
  if ([iKeyword, iSpend, iClicks, iConv].some(i => i < 0)) return []
  const map = new Map<string, KeywordAgg>()
  for (const row of detail.rows) {
    const keyword = String(row[iKeyword] ?? '').trim()
    if (!keyword) continue
    const adGroup = iAdGroup >= 0 && row[iAdGroup] != null ? String(row[iAdGroup]) : null
    const key = `${adGroup ?? ''}::${keyword.toLowerCase()}`
    const agg = map.get(key) ?? { keyword, adGroup, spend: 0, clicks: 0, conversions: 0 }
    agg.spend += Number(row[iSpend]) || 0
    agg.clicks += Number(row[iClicks]) || 0
    agg.conversions += Number(row[iConv]) || 0
    map.set(key, agg)
  }
  return [...map.values()]
}

function numericShare(v: number | string | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${countLabel(n)} ${Math.abs(n - 1) < 1e-9 ? one : many}`
}

/**
 * Short retail takeaway grounded in Search keyword and impression-share data.
 * Returns null when the evidence is not there (no Search keyword spend,
 * unverified currency) rather than writing a generic paragraph.
 */
export function buildRetailInsight(
  detail: FirstPageKeywordDetail | null | undefined,
  impressionShare: FirstPageImpressionShareRow[] | null | undefined,
  currency: string | null
): FirstPageInsight | null {
  if (!currency) return null
  const keywords = aggregateKeywords(detail).filter(k => k.spend > 0)
  if (!keywords.length) return null
  const top = [...keywords].sort((a, b) => b.spend - a.spend || b.clicks - a.clicks)[0]!
  const converting = keywords.filter(k => k.conversions > 0)
  const best = converting.length >= 2
    ? [...converting].sort((a, b) => a.spend / a.conversions - b.spend / b.conversions || b.conversions - a.conversions)[0]!
    : null

  const parts: string[] = []
  parts.push(`“${top.keyword}” was the top Search keyword (${formatFirstPageMoney(top.spend, currency)}, ${plural(top.clicks, 'click')}, ${plural(top.conversions, 'conversion')})`)
  if (best && best !== top) {
    const where = best.adGroup ? ` in the ${best.adGroup} ad group` : ''
    parts[0] += `, and “${best.keyword}”${where} gave ${plural(best.conversions, 'conversion')} at ${formatFirstPageMoney(best.spend / best.conversions, currency)} each, the lowest cost per conversion among converting Search keywords.`
  } else if (best === top) {
    parts[0] += ', and it also had the lowest cost per conversion among converting Search keywords.'
  } else {
    parts[0] += '.'
  }

  const priceLed = PRICE_INTENT.test(top.keyword) || Boolean(best && PRICE_INTENT.test(best.keyword))
  if (priceLed) {
    parts.push('Next step: show drive-away pricing for the models searched, in the ads and on the landing page these keywords lead to.')
  }

  const searchCampaign = (impressionShare ?? [])
    .filter(r => r.channel === 'Search')
    .sort((a, b) => b.spend - a.spend)[0]
  const searchCampaignCount = (impressionShare ?? []).filter(r => r.channel === 'Search').length
  const rankLost = numericShare(searchCampaign?.searchRankLostImpressionShare)
  const budgetLost = numericShare(searchCampaign?.searchBudgetLostImpressionShare)
  const scope = searchCampaignCount > 1 && searchCampaign ? `The ${searchCampaign.campaignName} Search campaign` : 'Search'
  if (rankLost != null && rankLost >= RANK_LOST_THRESHOLD && (budgetLost == null || rankLost >= budgetLost)) {
    parts.push(`${scope} missed ${Math.round(rankLost)}% of eligible impressions on ad rank, so ad relevance and the landing page should come before more budget.`)
  } else if (budgetLost != null && budgetLost >= BUDGET_LOST_THRESHOLD) {
    parts.push(`${scope} missed ${Math.round(budgetLost)}% of eligible impressions because the daily budget ran out.`)
  }

  return {
    headline: priceLed ? 'Retail takeaway: buyers searched on price' : 'Retail takeaway: what Search buyers looked for',
    body: parts.join(' ')
  }
}

export function buildClientReportFirstPage(input: FirstPageInput): FirstPageModel {
  const { period, expectedDays } = input
  const byKey = new Map(input.channels.map(ch => [ch.key, ch]))
  const paid = PAID_KEYS
    .map(key => byKey.get(key))
    .filter((ch): ch is FirstPageChannelInput => Boolean(ch && ch.available && (ch.observedDays ?? 0) > 0))

  const rangeLabel = formatRangeLabel(period.startDate, period.endDate)
  const shortRangeLabel = formatRangeLabel(period.startDate, period.endDate, false)
  const monthLabel = period.isFullCalendarMonth ? monthYear.format(utcDate(period.startDate)) : shortRangeLabel

  // Currency: one verified ISO code across every paid channel with data, none withheld.
  const currencies = new Set(paid.map(ch => isoCurrency(ch.currency)))
  const currency = paid.length && currencies.size === 1 && !currencies.has(null) && paid.every(ch => ch.spend != null && !ch.spendWithheldReason)
    ? [...currencies][0]!
    : null
  const money = (v: number) => formatFirstPageMoney(v, currency!)

  const totalSpend = currency ? paid.reduce((sum, ch) => sum + Math.round((ch.spend ?? 0) * 100), 0) / 100 : null

  const google = (['google_search', 'google_pmax'] as const)
    .map(key => byKey.get(key))
    .filter((ch): ch is FirstPageChannelInput => Boolean(ch && ch.available && (ch.observedDays ?? 0) > 0))
  const meta = paid.find(ch => ch.key === 'meta') ?? null
  const metaUnverified = input.metaAccountUnverified === true && !meta
  const googleOnlyVerified = metaUnverified && paid.length > 0 && paid.every(ch => ch.key === 'google_search' || ch.key === 'google_pmax')
  const shortGoogle = (key: string) => key === 'google_pmax' ? 'Performance Max' : 'Search'

  const googleClicks = google.length && google.every(ch => ch.clicks != null)
    ? google.reduce((s, ch) => s + (ch.clicks ?? 0), 0)
    : null
  const googleImpressions = google.length && google.every(ch => ch.impressions != null)
    ? google.reduce((s, ch) => s + (ch.impressions ?? 0), 0)
    : null
  const googleConversions = google.length && google.every(ch => ch.conversions != null)
    ? Math.round(google.reduce((s, ch) => s + (ch.conversions ?? 0), 0) * 100) / 100
    : null

  const kpis: FirstPageKpi[] = []
  kpis.push({
    key: 'spend',
    label: googleOnlyVerified ? 'Verified Google spend' : 'Paid media spend',
    value: totalSpend != null ? money(totalSpend) : '—',
    accent: 'total',
    notes: !paid.length
      ? [metaUnverified ? 'Meta unavailable (account unverified). Meta is not treated as zero.' : 'No paid media delivery recorded in this period']
      : totalSpend == null
        ? ['Total withheld: spend needs one verified account currency']
        : [
            paid.map(ch => `${CHANNEL_LABELS[ch.key]} ${money(ch.spend ?? 0)}`).join(' · '),
            metaUnverified ? 'Meta unavailable (account unverified). This is not a combined paid total.' : ''
          ].filter(Boolean)
  })

  if (google.length || !meta) {
    kpis.push({
      key: 'clicks',
      label: 'Clicks from Google ads',
      value: googleClicks != null ? intFmt.format(googleClicks) : '—',
      accent: 'google',
      notes: google.length
        ? [
            google.length > 1 ? google.map(ch => `${shortGoogle(ch.key)} ${intFmt.format(ch.clicks ?? 0)}`).join(' · ') : `${shortGoogle(google[0]!.key)} only`,
            googleImpressions != null ? `${intFmt.format(googleImpressions)} Google ad impressions` : ''
          ].filter(Boolean)
        : ['No Google Ads delivery recorded in this period']
    })
  } else {
    kpis.push({
      key: 'clicks',
      label: 'Clicks from Meta ads',
      value: meta.clicks != null ? intFmt.format(meta.clicks) : '—',
      accent: 'meta',
      notes: ['All clicks as counted by Meta']
    })
  }

  kpis.push({
    key: 'google_conversions',
    label: 'Google Ads conversions',
    value: googleConversions != null ? countLabel(googleConversions) : '—',
    accent: 'google',
    notes: google.length
      ? [
          'Counted by Google Ads (primary actions)',
          google.length > 1 ? [...google].sort((a, b) => (b.conversions ?? 0) - (a.conversions ?? 0)).map(ch => `${shortGoogle(ch.key)} ${countLabel(ch.conversions ?? 0)}`).join(' · ') : ''
        ].filter(Boolean)
      : ['No Google Ads delivery recorded in this period']
  })

  kpis.push({
    key: 'meta_conversions',
    label: 'Meta-reported conversions',
    value: meta?.conversions != null ? countLabel(meta.conversions) : (metaUnverified ? 'Unavailable' : '—'),
    accent: 'meta',
    notes: meta
      ? [
          'Counted by Meta, its own attribution',
          [meta.impressions != null ? `${intFmt.format(meta.impressions)} impressions` : '', meta.clicks != null ? `${intFmt.format(meta.clicks)} clicks` : ''].filter(Boolean).join(' · ')
        ].filter(Boolean)
      : [metaUnverified
          ? 'Account unverified. This period and the previous period are not compared, and Meta is not treated as zero.'
          : 'No Meta Ads delivery recorded in this period']
  })

  // Spend allocation
  const bars: FirstPageSpendBar[] = currency && totalSpend && totalSpend > 0
    ? paid
        .filter(ch => (ch.spend ?? 0) > 0)
        .sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0))
        .map((ch) => {
          const share = (ch.spend ?? 0) / totalSpend
          return {
            key: ch.key,
            label: CHANNEL_LABELS[ch.key] ?? ch.key,
            spend: ch.spend ?? 0,
            spendLabel: money(ch.spend ?? 0),
            share,
            shareLabel: metaUnverified ? 'verified channel, not a share of a combined total' : `${(share * 100).toFixed(1)}%`,
            deliveryNote: describeChannelDelivery(ch.deliveryDates, ch.observedDays, period, expectedDays),
            tone: CHANNEL_TONES[ch.key] ?? '#64748b'
          }
        })
    : []
  const withheldNote = !paid.length
    ? 'No paid media spend was recorded for this dealer in the selected period.'
    : !currency
        ? 'Spend allocation is not shown because the ad accounts do not share one verified currency.'
        : null

  // Conversion breakdown (Google only; Meta counted separately)
  const byCampaignType: FirstPageConversionBar[] = [...google]
    .filter(ch => ch.conversions != null)
    .sort((a, b) => (b.conversions ?? 0) - (a.conversions ?? 0))
    .map(ch => ({
      key: ch.key,
      label: shortGoogle(ch.key),
      conversions: ch.conversions ?? 0,
      conversionsLabel: countLabel(ch.conversions ?? 0),
      costPerConversionLabel: currency && (ch.conversions ?? 0) > 0 && ch.spend != null
        ? `${money(ch.spend / (ch.conversions ?? 1))} per conversion`
        : (ch.conversions ?? 0) === 0 ? 'no conversions recorded' : null,
      tone: CHANNEL_TONES[ch.key] ?? '#64748b'
    }))

  const live = input.conversionDefinitions?.liveStatus === 'live'
  const actions = live
    ? (input.conversionDefinitions?.actions ?? []).filter(a => a.conversions > 0).sort((a, b) => b.conversions - a.conversions)
    : []
  const actionTotal = Math.round(actions.reduce((s, a) => s + a.conversions, 0) * 100) / 100
  const shownActions = actions.length > 4 ? actions.slice(0, 3) : actions
  const otherTotal = actions.length > 4 ? actions.slice(3).reduce((s, a) => s + a.conversions, 0) : 0
  const byAction: FirstPageActionSegment[] = actionTotal > 0
    ? [
        ...shownActions.map(a => ({ label: a.actionName, conversions: a.conversions })),
        ...(otherTotal > 0 ? [{ label: `${actions.length - 3} other actions`, conversions: otherTotal }] : [])
      ].map((a, i) => ({
        ...a,
        conversionsLabel: countLabel(a.conversions),
        share: a.conversions / actionTotal,
        tone: ACTION_TONES[i % ACTION_TONES.length]!
      }))
    : []
  let byActionNote: string | null = null
  if (byAction.length && googleConversions != null && Math.abs(actionTotal - googleConversions) >= 0.005) {
    byActionNote = `Primary action split read live from mapped Google campaigns (${countLabel(actionTotal)} in total); campaign-type figures are the stored daily totals (${countLabel(googleConversions)}). Daily figures are stored to two decimals. Google can also restate conversions.`
  } else if (!byAction.length && google.length && (googleConversions ?? 0) > 0) {
    byActionNote = input.conversionDefinitions?.liveStatus === 'live'
      ? null
      : 'Conversion actions could not be read from Google Ads for this period.'
  }

  const metaTotalLabel = meta?.conversions != null ? countLabel(meta.conversions) : null

  // Sources footer
  const sources: string[] = []
  const platforms = [google.length ? 'Google Ads' : null, meta ? 'Meta Ads' : null, paid.some(ch => ch.key === 'tiktok') ? 'TikTok Ads' : null].filter(Boolean)
  if (platforms.length) {
    sources.push(`Sources: ${platforms.join(', ')} accounts mapped to ${input.clientName}, ${rangeLabel} (${input.timezone}).`)
  } else {
    sources.push(`No ad platform data is mapped to ${input.clientName} for ${rangeLabel}.`)
  }
  if (google.length) sources.push('Google conversions count primary actions only.')
  if (google.length && meta) sources.push('Google and Meta can credit the same customer, so the two conversion counts are not added together.')
  if (input.crmEnquiries != null) {
    sources.push(input.crmEnquiries > 0
      ? `XeroFlow recorded ${plural(input.crmEnquiries, 'CRM enquiry', 'CRM enquiries')} for the dealership in this period; these can overlap with platform conversions.`
      : 'No CRM enquiries were recorded in XeroFlow for this period.')
  }
  const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: input.timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const stale = paid.filter(ch => !ch.oldestSyncedAt || !Number.isFinite(Date.parse(ch.oldestSyncedAt)) || localDay.format(new Date(ch.oldestSyncedAt)) <= period.endDate)
  const paidFreshnessNote = stale.length ? `Provisional paid figures. A sync after the final local day has yet to be verified for ${stale.map(ch => CHANNEL_LABELS[ch.key]).join(', ')}.` : null
  const verifiedSpendSentence = totalSpend != null
    ? `${googleOnlyVerified ? 'Verified Google spend' : 'Verified spend'} was ${money(totalSpend)}, including ${bars.map(bar => bar.spendLabel + ' on ' + bar.label).join(' and ')}. Meta unavailable (account unverified). This is not a combined paid total. Meta is not treated as zero, and no Meta comparison is shown for this period or the previous period.`
    : 'Meta unavailable (account unverified). Meta is not treated as zero, and no Meta comparison is shown for this period or the previous period.'
  const summary = [
    metaUnverified
      ? verifiedSpendSentence
      : totalSpend != null ? `Paid media spend was ${money(totalSpend)}, including ${bars.map(bar => bar.spendLabel + ' on ' + bar.label).join(' and ')}.` : kpis[0]!.notes[0] + '.',
    googleConversions != null ? `Google Ads recorded ${countLabel(googleConversions)} primary conversions.` : null,
    metaTotalLabel ? `Meta reported ${metaTotalLabel} conversions under its own attribution.` : null,
    input.metaLeadSplit ? `Meta attributed ${countLabel(input.metaLeadSplit.onsite)} on-platform leads and ${countLabel(input.metaLeadSplit.website)} website leads.` : null,
    input.shopper ? `The website recorded ${intFmt.format(input.shopper.sessions)} visits, ${intFmt.format(input.shopper.vehicleViews)} vehicle views and ${intFmt.format(input.shopper.phoneClicks)} phone taps.` : null
  ].filter(Boolean).join(' ')
  if (input.provisional) sources.push('The period includes today, so platforms may still restate recent figures.')

  return {
    summary,
    paidFreshnessNote,
    title: input.clientName,
    monthLabel,
    rangeLabel,
    shortRangeLabel,
    currency,
    kpis,
    spend: {
      totalLabel: metaUnverified || totalSpend == null ? null : money(totalSpend),
      bars,
      withheldNote
    },
    conversions: {
      available: google.length > 0,
      googleTotal: googleConversions,
      googleTotalLabel: googleConversions != null ? countLabel(googleConversions) : '—',
      metaTotalLabel,
      byCampaignType,
      byAction,
      byActionTotalLabel: byAction.length ? countLabel(actionTotal) : null,
      byActionNote,
      emptyNote: google.length ? null : 'No Google Ads delivery was recorded in this period, so there are no Google Ads conversions to break down.'
    },
    insight: buildRetailInsight(input.searchKeywords, input.ownImpressionShare, currency ?? isoCurrency(byKey.get('google_search')?.currency)),
    sources
  }
}
