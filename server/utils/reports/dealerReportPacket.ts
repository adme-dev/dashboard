import { z } from 'zod'
import { serializeSafeCsv } from '../safeCsv'

const date = z.iso.date()
const money = z.number().finite().nonnegative().nullable().optional()
const status = {
  ownershipStatus: z.string().nullish(),
  spendWithheldReason: z.string().nullish()
}
const channel = z.object({
  key: z.string(), label: z.string(), available: z.boolean(), currency: z.string().nullish(),
  spend: money, observedDays: money, expectedDays: z.number().int().positive(), ...status
})
const reportSchema = z.object({
  client: z.object({ id: z.string().uuid(), name: z.string() }),
  startDate: date, endDate: date,
  core: z.object({
    cover: z.object({ clientId: z.string(), period: z.object({ startDate: date, endDate: date }),
      metaAccountUnverified: z.boolean().optional() }),
    channelSummaries: z.array(channel), ownershipNotice: z.string().nullish()
  }),
  sources: z.record(z.string(), z.unknown())
})
const campaign = z.object({
  campaign: z.string().min(1), campaignId: z.string().nullish(), period: z.literal('Selected'),
  level: z.literal('Campaign'), start: date, end: date, currency: z.string().nullish(),
  accountCurrency: z.string().nullish(), spend: money, observedDays: money, clicks: money, allClicks: money, ...status
})
const campaignSource = z.object({ available: z.literal(true), data: z.object({ rows: z.array(z.unknown()) }) })
const activity = z.object({ available: z.literal(true), data: z.object({
  coverage: z.object({ periodStart: date, periodEnd: date, status: z.literal('available') }),
  shopper: z.object({ sessions: money })
}) })
const sources = new Map([['google_pmax', 'googlePmax'], ['google_search', 'googleSearch'], ['meta', 'meta'], ['tiktok', 'tiktok']])
export type DealerCadence = 'monthly' | 'weekly'
export type DealerPeriod = { clientId: string, startDate: string, endDate: string }
export type ReportPacket = { subject: string, text: string, csv: string }

export function deliveryWindow(start: string, cadence: DealerCadence, timezone: string, now: Date) {
  const cursor = new Date(date.parse(start) + 'T00:00:00Z')
  if (cadence === 'monthly' ? cursor.getUTCDate() !== 1 : cursor.getUTCDay() !== 1)
    throw new Error('Invalid dealer schedule period boundary')
  if (cadence === 'monthly') cursor.setUTCMonth(cursor.getUTCMonth() + 1)
  else cursor.setUTCDate(cursor.getUTCDate() + 7)
  const next = cursor.toISOString().slice(0, 10)
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  if (next > local) return null
  cursor.setUTCDate(cursor.getUTCDate() - 1)
  return { startDate: start, endDate: cursor.toISOString().slice(0, 10), next }
}

export function dealerReportPacket(raw: unknown, scope: DealerPeriod, cadence: DealerCadence): ReportPacket {
  const r = reportSchema.parse(raw)
  const { clientId, startDate, endDate } = scope
  const { cover } = r.core
  if (r.client.id !== clientId || cover.clientId !== clientId || r.startDate !== startDate
    || r.endDate !== endDate || cover.period.startDate !== startDate || cover.period.endDate !== endDate)
    throw new Error('Dealer or period mismatch')
  const link = (view: string, anchor = '') => {
    const url = new URL('https://reports.xeroflow.io/')
    url.search = new URLSearchParams({ dealer: clientId, from: startDate, to: endDate, view }).toString()
    url.hash = anchor
    return url.href
  }
  const subject = r.client.name + (cadence === 'monthly' ? ' principal summary' : ' account digest') + ' | ' + startDate + ' to ' + endDate
  const rows: unknown[][] = []
  const lines = [subject]
  const currencies = new Set<string>()
  let coveredCents = 0
  let totalWithheld = false
  for (const ch of r.core.channelSummaries) {
    const source = sources.get(ch.key)
    if (!source) continue
    const disputed = ch.key === 'meta' && (cover.metaAccountUnverified || r.core.ownershipNotice || clientId === '4ec4a3ba-c670-4e84-8ff5-7afa8415874d')
    const available = !disputed && ch.available && ch.ownershipStatus !== 'unverified' && !ch.spendWithheldReason
      && (ch.observedDays ?? 0) > 0 && ch.spend != null && /^[A-Z]{3}$/.test(ch.currency ?? '')
    if (available) {
      currencies.add(ch.currency!)
      coveredCents += Math.round(ch.spend! * 100)
    }
    if (disputed || ch.ownershipStatus === 'unverified' || (ch.available && !available)) totalWithheld = true
    const coverage = disputed ? 'Ownership unverified' : (ch.observedDays ?? 0) + '/' + ch.expectedDays + ' days'
    const value = available ? ch.currency + ' ' + ch.spend!.toFixed(2) : 'Unavailable'
    rows.push([ch.label, 'Covered spend', available ? ch.spend : null, available ? ch.currency : '', coverage, link('report')])
    lines.push(ch.label + ': ' + value + ' (' + coverage + ')')
    if (!available || cadence !== 'weekly') continue
    const data = campaignSource.safeParse(r.sources[source])
    if (!data.success) continue
    const selected = data.data.data.rows.map(row => campaign.safeParse(row)).flatMap(result => result.success ? [result.data] : [])
      .filter(row => row.start === startDate && row.end === endDate && !row.spendWithheldReason && row.ownershipStatus !== 'unverified')
    for (const [index, row] of selected.entries()) {
      if (!(row.spend != null && row.spend > 0 && (row.observedDays ?? 0) > 0 && (row.currency ?? row.accountCurrency) === ch.currency)) continue
      const id = row.campaignId ?? row.campaign
      const collision = selected.some((other, i) => i !== index && (other.campaignId ?? other.campaign) === id)
      const href = link('visual', 'dealer-campaign-' + encodeURIComponent(ch.key + '-' + id) + (collision ? ':' + index : ''))
      const clicks = ch.key === 'meta' ? row.allClicks : row.clicks
      let action = 'Confirm the campaign objective and review the recorded spend'
      if (clicks === 0) action = 'Check delivery and targeting: spend with zero recorded clicks'
      else if (clicks != null) action = ch.key === 'meta'
        ? 'Check outbound visits against ' + clicks + ' Meta all-clicks'
        : 'Check landing-page visits against ' + clicks + ' ad clicks'
      rows.push([row.campaign, action, row.spend, ch.currency, row.observedDays + '/' + ch.expectedDays + ' days', href])
      lines.push(action + ' | ' + row.campaign + ' | ' + ch.currency + ' ' + row.spend.toFixed(2) + ' | ' + href)
    }
  }
  if (!totalWithheld && currencies.size === 1) {
    const [currency] = currencies
    rows.push(['Covered channels', 'Covered paid spend', coveredCents / 100, currency, '', link('report')])
    lines.push('Covered paid spend: ' + currency + ' ' + (coveredCents / 100).toFixed(2))
  }
  const firstParty = activity.safeParse(r.sources.firstPartyActivity)
  if (firstParty.success) {
    const { coverage, shopper } = firstParty.data.data
    if (coverage.periodStart === startDate && coverage.periodEnd === endDate && shopper.sessions != null) {
      rows.push(['First-party 360', 'Website sessions', shopper.sessions, '', '', link('report') + '&template=digital-360'])
      lines.push('First-party 360 website sessions: ' + shopper.sessions)
    }
  }
  lines.push(link('report'), link('report') + '&template=digital-360')
  return { subject, text: lines.join('\n'), csv: serializeSafeCsv(['Source', 'Measure or action', 'Value', 'Currency', 'Coverage', 'Report'], rows) }
}
