import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

const utc = z.union([z.iso.datetime({ precision: 3 }), z.iso.datetime({ precision: 0 })])
export const reportingUuid = z.string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  .transform(value => value.toLowerCase())
const hostname = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
export const siteBindingSchema = z.strictObject({
  siteId: reportingUuid, clientId: reportingUuid, dealerId: reportingUuid, hostname,
  dealerCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  clientName: z.string().trim().min(1).max(100)
}).refine(value => new Set([value.siteId, value.clientId, value.dealerId]).size === 3)
export type SearchSiteBinding = z.infer<typeof siteBindingSchema>

function eventSchema<T extends z.ZodRawShape>(scope: T) {
  const base = z.strictObject({
    ...scope,
    version: z.literal(1),
    dealer_id: reportingUuid,
    hostname,
    source: z.literal('driveagent_search'),
    purpose: z.literal('analytics'),
    event_id: reportingUuid,
    search_id: reportingUuid,
    occurred_at: utc
  })
  const analytics = base.extend({ consent: z.strictObject({ analytics: z.literal(true), decided_at: utc }) })
  return z.discriminatedUnion('type', [
    analytics.extend({ type: z.literal('search_completed'), result_count: z.number().int().min(0).max(1_000_000),
      duration_ms: z.number().int().min(0).max(300_000) }),
    analytics.extend({ type: z.literal('search_failed') }),
    analytics.extend({ type: z.literal('vehicle_opened'), listing_ref: reportingUuid }),
    analytics.extend({ type: z.literal('comparison_viewed') }),
    base.extend({ type: z.literal('analytics_withdrawn') })
  ])
}

export const searchEventSchema = eventSchema({ environment: z.literal('qa') })
export const hostedSearchEventSchema = eventSchema({ environment: z.literal('internal'), site_id: reportingUuid, client_id: reportingUuid })
export type QaSearchEvent = z.infer<typeof searchEventSchema>
export type HostedSearchEvent = z.infer<typeof hostedSearchEventSchema>
export type SearchEvent = QaSearchEvent | HostedSearchEvent
export type AcceptedEventStatus = 'accepted' | 'duplicate' | 'suppressed' | 'withdrawn'

export const dayMs = 86_400_000
export const reportWindowSchema = z.strictObject({
  siteId: reportingUuid, from: z.iso.date(), to: z.iso.date()
}).refine(({ from, to }) => from < to && Date.parse(to) - Date.parse(from) <= 366 * dayMs)

export function shiftDay(date: string, days: number) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10)
}

export function inclusiveVehicleSearchWindow(from: string, endDate: string) {
  if (!z.iso.date().safeParse(from).success || !z.iso.date().safeParse(endDate).success
    || endDate < from || Date.parse(endDate) - Date.parse(from) >= 366 * dayMs) return null
  const to = shiftDay(endDate, 1)
  return z.iso.date().safeParse(to).success ? { from, to } : null
}

export function validSearchEventTime(event: SearchEvent, now = Date.now()) {
  const occurred = Date.parse(event.occurred_at)
  if (occurred > now) return false
  if (event.type === 'analytics_withdrawn') return true
  return occurred >= now - 7 * dayMs && Date.parse(event.consent.decided_at) <= occurred
}

export function authenticateSearchEvent(secret: string, stamp: string, signature: string, body: Uint8Array, now = Date.now(), environment: SearchEvent['environment'] = 'qa') {
  if (!/^\d{10}$/.test(stamp) || Math.abs(now / 1000 - Number(stamp)) > 300 || !/^v1=[a-f0-9]{64}$/.test(signature)) return false
  const prefix = environment === 'internal' ? 'vehicle-search.internal.v1.' : 'vehicle-search.v1.'
  const mac = createHmac('sha256', secret).update(prefix + stamp + '.').update(body).digest()
  return timingSafeEqual(mac, Buffer.from(signature.slice(3), 'hex'))
}

export function signHostedSearchReceipt(secret: string, event: HostedSearchEvent, body: Uint8Array, status: AcceptedEventStatus) {
  const body_sha256 = createHash('sha256').update(body).digest('hex')
  const signed = ['vehicle-search.internal.receipt.v1', event.site_id, event.event_id, body_sha256, status].join('.')
  const signature = 'v1=' + createHmac('sha256', secret).update(signed).digest('hex')
  return {
    signature,
    receipt: { version: 1, environment: 'internal', site_id: event.site_id, event_id: event.event_id, body_sha256, status }
  }
}
