import { z } from 'zod'
import { vehicleSearchTimeZone, type OpenAiAdsMetrics } from '../../../../shared/reporting/vehicleSearch'
import { reportWindowSchema, reportingUuid, type SearchSiteBinding } from './contract'
import { hasQaSite, type SearchDatabase } from './store'

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const amount = z.string().regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/)
const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)

// Normalized, unsegmented Ads Manager cumulative export. Provenance and
// conversion settings are taken from the approved export's operator manifest.
export type OpenAiAdsScope = { accountId: string, campaignId: string, currency: string }

export function readOpenAiAdsScope(env: Record<string, unknown>): OpenAiAdsScope | null {
  const result = z.object({
    accountId: identifier, campaignId: identifier,
    currency: z.string().refine(value => Intl.supportedValuesOf('currency').includes(value))
  }).safeParse({
    accountId: env.VEHICLE_SEARCH_OPENAI_ADS_ACCOUNT_ID,
    campaignId: env.VEHICLE_SEARCH_OPENAI_ADS_CAMPAIGN_ID,
    currency: env.VEHICLE_SEARCH_OPENAI_ADS_CURRENCY
  })
  return result.success ? result.data : null
}

export const adsExportSchema = z.strictObject({
  version: z.literal(1),
  source: z.literal('openai_ads_manager_export'),
  siteId: reportingUuid,
  hostname: z.string().min(1).max(253),
  accountId: identifier,
  campaignId: identifier,
  from: z.iso.date(),
  to: z.iso.date(),
  exportedAt: z.iso.datetime(),
  timeZone: z.literal(vehicleSearchTimeZone),
  currency: z.string().refine(value => Intl.supportedValuesOf('currency').includes(value)),
  impressions: count,
  clicks: count,
  spend: amount,
  conversions: count.nullable(),
  clickThroughConversions: count.nullable(),
  viewThroughConversions: count.nullable(),
  clickWindowDays: z.union([z.literal(7), z.literal(14), z.literal(30)]),
  viewWindowDays: z.union([z.literal(0), z.literal(1)]),
  attributionTimeBasis: z.enum(['ad_event_time', 'conversion_time'])
}).superRefine((row, ctx) => {
  const { siteId, from, to, clicks, impressions, conversions, clickThroughConversions, viewThroughConversions, viewWindowDays } = row
  const components = [clickThroughConversions, viewThroughConversions].filter(value => value !== null)
  if (!reportWindowSchema.safeParse({ siteId, from, to }).success
    || clicks > impressions || (viewWindowDays === 0 && !!viewThroughConversions)
    || (conversions !== null && (components.some(count => count > conversions)
      || (components.length === 2 && components[0]! + components[1]! !== conversions)))) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent reporting scope or totals' })
  }
})

type AdsExport = z.infer<typeof adsExportSchema>

export function projectOpenAiAdsExport(row: AdsExport): OpenAiAdsMetrics {
  return {
    impressions: row.impressions,
    clicks: row.clicks,
    grossCampaignSpend: row.spend,
    currency: row.currency,
    clickThroughRate: null,
    conversions: row.conversions,
    clickThroughConversions: row.clickThroughConversions,
    viewThroughConversions: row.viewThroughConversions,
    clickWindowDays: row.clickWindowDays,
    viewWindowDays: row.viewWindowDays,
    attributionTimeBasis: row.attributionTimeBasis,
    providerTimeZone: row.timeZone,
    promotionalCreditsApplied: null,
    tax: null,
    netBilledCost: null,
    costPerConfirmedPaidEnquiry: null
  }
}

export async function storeOpenAiAdsExport(db: SearchDatabase, site: SearchSiteBinding, row: AdsExport) {
  if (row.siteId !== site.siteId || row.hostname !== site.hostname) return 'unavailable'
  if (!await hasQaSite(db, site)) return 'unavailable'
  const { rows } = await db.query(`INSERT INTO vehicle_search_openai_ads_exports
    (site_id, environment, from_date, to_date, exported_at, metrics, account_id, campaign_id, currency)
    VALUES ($1,'qa',$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (site_id, environment, from_date, to_date, account_id, campaign_id, currency) DO UPDATE
    SET exported_at=EXCLUDED.exported_at, metrics=EXCLUDED.metrics, received_at=now()
    WHERE vehicle_search_openai_ads_exports.exported_at < EXCLUDED.exported_at RETURNING 1`,
  [site.siteId, row.from, row.to, row.exportedAt, JSON.stringify(projectOpenAiAdsExport(row)), row.accountId, row.campaignId, row.currency])
  return rows.length ? 'accepted' : 'not_newer'
}
