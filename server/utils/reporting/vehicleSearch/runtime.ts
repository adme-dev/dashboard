import { createError, getRequestURL, type H3Event } from 'h3'
import { reportingUuid, siteBindingSchema } from './contract'
import type { HostedIntakeMode } from './hosted'

function readBinding(raw: unknown) {
  if (typeof raw === 'string') {
    try {
      return siteBindingSchema.parse(JSON.parse(raw))
    } catch {
      // A malformed or partial binding leaves the pilot closed.
    }
  }
  throw createError({ statusCode: 404, statusMessage: 'Report unavailable' })
}

export function requireLocalVehicleSearchQa(event: H3Event) {
  if (event.context.cloudflare || process.env.NODE_ENV !== 'development'
    || process.env.VEHICLE_SEARCH_QA !== '1') {
    throw createError({ statusCode: 404, statusMessage: 'Report unavailable' })
  }
  return readBinding(process.env.VEHICLE_SEARCH_QA_BINDING)
}

function hostedBinding(event: H3Event) {
  const env = event.context.cloudflare?.env
  if (!env) throw createError({ statusCode: 404, statusMessage: 'Vehicle search unavailable' })
  const appHost = env.VEHICLE_SEARCH_HOSTED_APP_HOST
  const url = getRequestURL(event)
  const grant = reportingUuid.safeParse(env.VEHICLE_SEARCH_HOSTED_GRANT_ID)
  const dbRole = env.VEHICLE_SEARCH_HOSTED_DB_ROLE
  const connectionString = env.VEHICLE_SEARCH_HOSTED_DB?.connectionString
  if (url.protocol !== 'https:' || url.host !== appHost || !grant.success
    || typeof dbRole !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/.test(dbRole)
    || typeof connectionString !== 'string' || !connectionString) {
    throw createError({ statusCode: 404, statusMessage: 'Vehicle search unavailable' })
  }
  return {
    site: readBinding(env.VEHICLE_SEARCH_HOSTED_BINDING), grantId: grant.data,
    appHost: url.host, dbRole, connectionString
  }
}

export function requireHostedVehicleSearchIntake(event: H3Event) {
  const env = event.context.cloudflare?.env
  const mode = env?.VEHICLE_SEARCH_HOSTED_INGEST_MODE
  if (mode !== 'active' && mode !== 'withdrawals_only') {
    throw createError({ statusCode: 404, statusMessage: 'Vehicle search unavailable' })
  }
  const gate = hostedBinding(event)
  const secret = env.VEHICLE_SEARCH_HOSTED_HMAC_SECRET
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
    throw createError({ statusCode: 404, statusMessage: 'Vehicle search unavailable' })
  }
  return { ...gate, mode: mode as HostedIntakeMode, secret }
}

export function resolveVehicleSearchReadGate(event: H3Event) {
  if (event.context.cloudflare) {
    const env = event.context.cloudflare.env
    if (env?.VEHICLE_SEARCH_HOSTED_READ !== '1') {
      throw createError({ statusCode: 404, statusMessage: 'Report unavailable' })
    }
    return { ...hostedBinding(event), environment: 'internal' as const, readers: env.VEHICLE_SEARCH_HOSTED_READER_IDS }
  }
  return {
    environment: 'qa' as const,
    readers: process.env.VEHICLE_SEARCH_QA_READER_IDS,
    site: requireLocalVehicleSearchQa(event)
  }
}

export function requireVehicleSearchGrant(readers: unknown, actor: string) {
  const identity = reportingUuid.safeParse(actor)
  const allowed = typeof readers === 'string'
    ? readers.split(',').map(id => reportingUuid.safeParse(id.trim()))
    : []
  if (!identity.success || !allowed.some(id => id.success && id.data === identity.data)) {
    throw createError({ statusCode: 403, statusMessage: 'Vehicle search report permission required' })
  }
}
