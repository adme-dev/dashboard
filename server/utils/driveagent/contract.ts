import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { EU_COUNTRY_CODES, snapshotConsent } from '../tracking/consent'

export const ownerSchema = z.enum(['driveagent', 'xeroflow'])
export const domainSchema = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
export const codeSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/)
const identifier = z.string().regex(/^[\w.:-]{1,128}$/)
const tag = z.string().regex(/^[\w .+~:/%-]{1,256}$/)
const attribution = z.object({
  gclid: tag.optional(), gbraid: tag.optional(), wbraid: tag.optional(),
  fbclid: tag.optional(), fbc: tag.optional(), fbp: tag.optional(), ttclid: tag.optional(),
  utm_source: tag.optional(), utm_medium: tag.optional(), utm_campaign: tag.optional(),
  utm_content: tag.optional(), utm_term: tag.optional(), ga_client_id: identifier.optional()
}).strict()
const base = z.object({
  version: z.literal(1), dealer_id: z.string().uuid(), dealer_code: codeSchema,
  domain: domainSchema, outbound_owner: ownerSchema, event_id: identifier,
  occurred_at: z.string().datetime({ offset: true }), session_id: identifier.optional(),
  attribution: attribution.default({}),
  country: z.string().regex(/^[A-Z]{2}$/).nullable(),
  consent: z.object({
    tracking: z.boolean(), analytics: z.boolean(), marketing: z.boolean(),
    updatedAt: z.string().datetime({ offset: true })
  }).strict().nullable()
})
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/)
export const messageSchema = z.discriminatedUnion('kind', [
  base.extend({
    kind: z.literal('event'), anonymous_id: identifier,
    event: z.enum(['page_view', 'vehicle_view', 'vehicle_list_view', 'search', 'filter_change', 'phone_click', 'chat_start', 'vehicle_comparison', 'form_start'])
  }).strict(),
  base.extend({
    kind: z.literal('enquiry'), enquiry_id: z.string().uuid(),
    anonymous_id: identifier.optional(), email_hmac: fingerprint.optional(), phone_hmac: fingerprint.optional()
  }).strict()
])
export type BridgeMessage = z.infer<typeof messageSchema>

export function bridgeConsent(message: Pick<BridgeMessage, 'consent' | 'country'>) {
  return snapshotConsent({
    consentCookieValue: message.consent ? JSON.stringify(message.consent) : null,
    cfIpCountry: message.consent || message.country === 'AU' || EU_COUNTRY_CODES.has(message.country ?? '') ? message.country : null
  })
}

export function authenticateBridge(secret: unknown, timestamp: string, signature: string, body: Buffer, now = Date.now()) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32
    || !/^\d{10}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300
    || !/^v1=[a-f0-9]{64}$/.test(signature)) return false
  const mac = createHmac('sha256', secret).update('driveagent-bridge.v1.' + timestamp + '.').update(body).digest()
  return timingSafeEqual(mac, Buffer.from(signature.slice(3), 'hex'))
}
