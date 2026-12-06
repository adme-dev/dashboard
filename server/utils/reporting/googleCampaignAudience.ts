import type { H3Event } from 'h3'
import { queryOneFresh } from '~~/server/utils/db'
import { resolveGoogleAdsRuntimeConfig } from '~~/server/utils/spendSync'
import { GOOGLE_CREDENTIAL_PROFILE_JOIN, GOOGLE_CREDENTIAL_PROFILE_SELECT } from '~~/server/utils/googleCredentialProfiles'
import { resolveGoogleReportAccountAuth, type GoogleAiMaxConnectionRow } from '~~/server/utils/googleAiMaxConnections'
import { executeGoogleAdsQuery } from '~~/server/utils/googleAds/query'
import type { CampaignRequest } from './campaignEvidence'

type Delivery = {
  campaign?: { id?: string }, customer?: { id?: string, currencyCode?: string },
  segments?: Record<string, string>, metrics?: { impressions?: string, clicks?: string, costMicros?: string }
}
type Query = <T>(query: string) => Promise<{ rows: T[], more: number }>
const unavailable = { status: 'unavailable', rows: [] }
const dimensions = {
  city: ['user_location_view', 'segments.geo_target_city', 'geoTargetCity'],
  postcode: ['user_location_view', 'segments.geo_target_postal_code', 'geoTargetPostalCode'],
  placementDevice: ['campaign', 'segments.ad_network_type, segments.device', 'adNetworkType'],
} as const

export async function googleAudienceDimension(q: CampaignRequest, key: keyof typeof dimensions, query: Query) {
  const [resource, segments, dimension] = dimensions[key]
  const result = await query<Delivery>(`SELECT customer.id, customer.currency_code, campaign.id, ${segments},
    metrics.impressions, metrics.clicks, metrics.cost_micros FROM ${resource}
    WHERE campaign.id = ${q.campaignId} AND segments.date BETWEEN '${q.startDate}' AND '${q.endDate}'`)
  if (!result.rows.length || result.more || !result.rows.every(r =>
    r.campaign?.id === q.campaignId && r.customer?.id === q.accountId)) return unavailable

  // user_location_view can split one city across country/targeting-status resource rows.
  // Sum additive metrics only. A missing component leaves that measure unknown.
  type Group = { value: string | null, device: string | null, currency: string | null,
    impressions: number | null, clicks: number | null, micros: number | null }
  const groups = new Map<string, Group>()
  function add(total: number | null, raw?: string) {
    if (total == null || raw == null || !/^\d+$/.test(String(raw))) return null
    const sum = total + Number(raw)
    return Number.isSafeInteger(sum) ? sum : null
  }
  for (const row of result.rows) {
    const value = row.segments?.[dimension] ?? null
    const device = row.segments?.device ?? null
    const currency = row.customer?.currencyCode?.match(/^[A-Z]{3}$/)?.[0] ?? null
    const identity = JSON.stringify([value, device, currency])
    const group = groups.get(identity) ?? { value, device, currency, impressions: 0, clicks: 0, micros: 0 }
    group.impressions = add(group.impressions, row.metrics?.impressions)
    group.clicks = add(group.clicks, row.metrics?.clicks)
    group.micros = add(group.micros, row.metrics?.costMicros)
    groups.set(identity, group)
  }
  const visible = [...groups.values()].filter(r => (r.impressions ?? 0) >= 10)
  const names = new Map<string, string>()
  if (key !== 'placementDevice') {
    const resources = [...new Set(visible.map(r => r.value).filter((v): v is string =>
      typeof v === 'string' && /^geoTargetConstants\/\d+$/.test(v)))]
    if (resources.length) {
      const labels = await query<{ geoTargetConstant?: { resourceName: string, canonicalName: string } }>(
        `SELECT geo_target_constant.resource_name, geo_target_constant.canonical_name FROM geo_target_constant
         WHERE geo_target_constant.resource_name IN (${resources.map(r => `'${r}'`).join(',')})`
      )
      for (const { geoTargetConstant: geo } of labels.rows) {
        if (geo && resources.includes(geo.resourceName)) names.set(geo.resourceName, geo.canonicalName)
      }
    }
  }
  return {
    status: visible.length === groups.size ? 'observed' : visible.length ? 'partial' : 'withheld',
    source: `google_ads_${resource}`, asOf: new Date().toISOString(),
    rows: visible.map(r => ({
      ...(key === 'placementDevice' ? { network: r.value, device: r.device }
        : { [key]: r.value ? names.get(r.value) ?? null : null, locationId: r.value }),
      currency: r.currency, spend: r.currency && r.micros != null ? r.micros / 1e6 : null,
      impressions: r.impressions, clicks: r.clicks,
    })),

  }
}

export async function googleCampaignAudience(event: H3Event, q: CampaignRequest, connection: string) {
  const source = await queryOneFresh<GoogleAiMaxConnectionRow>(`
    SELECT sc.id, sc.account_id, sc.account_name, sc.metadata, sc.access_token, sc.refresh_token, sc.token_expires_at,
      ${GOOGLE_CREDENTIAL_PROFILE_SELECT} FROM social_connections sc ${GOOGLE_CREDENTIAL_PROFILE_JOIN}
    WHERE sc.id=$1 AND sc.account_id=$2 AND sc.platform='google' AND sc.attribution_hold IS NOT TRUE AND sc.status='active'
  `, [connection, q.accountId])
  if (!source) return unavailable
  const config = resolveGoogleAdsRuntimeConfig(undefined, event)
  const auth = { ...await resolveGoogleReportAccountAuth(source, config), developerToken: config.googleDeveloperToken }
  const query: Query = sql => executeGoogleAdsQuery({ auth, customerId: q.accountId, query: sql, maxRows: 500, retries: 0 })
  const keys = ['city', 'postcode', 'placementDevice'] as const
  const entries = await Promise.all(keys.map(async key =>
    [key, await googleAudienceDimension(q, key, query).catch(() => unavailable)]))
  return { audience: Object.fromEntries(entries) }
}
