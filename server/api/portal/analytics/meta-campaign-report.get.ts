import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryOne, queryRows, queryRowsFresh } from '~~/server/utils/db'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'
import { resolveClientTimezone } from '~~/server/utils/tracking/analytics-window'
import { previousReportStartSql } from '~~/server/utils/googleCampaignReportCoverage'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'
import { paidCampaignGrantSql, readPaidCampaignGrant } from '~~/server/utils/reporting/paidCampaignGrant'
import {
  confirmedMetaDeliverySql,
  normalizeCurrencyCode,
  STORED_META_UNAVAILABLE_FIELDS,
  type MetaUnavailableField
} from '~~/server/utils/metaClientReport'

const filters = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  level: z.enum(['Total', 'Account', 'Campaign', 'Day']).default('Total'),
  format: z.enum(['json', 'csv']).default('json')
}).refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

export interface MetaStoredReportRow {
  period: 'Selected' | 'Previous period'
  start: string
  end: string
  level: 'Total' | 'Account' | 'Campaign' | 'Day'
  accountId: string | null
  accountName: string | null
  accountStatus: string | null
  accountCurrency: string | null
  campaignId: string | null
  campaign: string | null
  day: string | null
  spend: number | null
  impressions: number | null
  allClicks: number | null
  metaConversions: number | null
  allCpc: number | null
  allCtr: number | null
  cpm: number | null
  costPerMetaConversion: number | null
  syncedAt: string | null
  observedDays: number
}

interface MetaReportContextRow {
  metaCrmLeadsSelected: number | null
  metaCrmLeadsPrevious: number | null
  allCrmLeadsSelected: number | null
  today: string
  timezone: string
  earliestMetaConversionDate: string | null
  activeMetaAccounts: number
  inactiveMetaAccounts: number
  currencies: string[]
  hasUnknownCurrency: boolean
  receipts: { start: string, end: string }[]
}

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) {
    throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  }

  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Choose a valid date range of up to one year and a supported level' })
  }

  const { startDate, endDate, level, format } = parsed.data
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const grant = await readPaidCampaignGrant(client.clientId, startDate, endDate)

  const rows = await (grant ? queryRowsFresh : queryRows)<MetaStoredReportRow>(`
    WITH windows(period, first_day, last_day) AS (
      VALUES ('Selected', $1::date, $2::date)${grant
        ? ''
        : `,
        ('Previous period',
          ${previousReportStartSql('$1', '$2')}, $1::date - 1)`}
    ), facts AS (
      SELECT ds.id, ds.spend_date, ds.spend, ds.clicks, ds.impressions, ds.conversions,
        ms.campaign_name, ms.campaign_id, ms.connection_id, ms.synced_at,
        COALESCE(ms.campaign_id, 'name:' || COALESCE(ms.campaign_name, '')) AS campaign_key,
        sc.account_id, sc.account_name, sc.status AS account_status,
        CASE
          WHEN NULLIF(UPPER(BTRIM(COALESCE(sc.metadata->>'currency', sc.metadata->>'currencyCode', sc.metadata->>'currency_code'))), '') ~ '^[A-Z]{3}$'
            THEN UPPER(BTRIM(COALESCE(sc.metadata->>'currency', sc.metadata->>'currencyCode', sc.metadata->>'currency_code')))
          ELSE NULL
        END AS account_currency
      FROM media_spend ms
      JOIN daily_spend ds ON ds.media_spend_id = ms.id
      LEFT JOIN social_connections sc ON sc.id = ms.connection_id AND sc.platform = 'meta'
      WHERE ms.platform = 'meta'
        AND ds.spend_date BETWEEN (SELECT MIN(first_day) FROM windows) AND $2::date
        AND ${grant ? paidCampaignGrantSql(3, 1, 2) : buildClientCondition(3)}
    ), grouped AS (
      SELECT w.period, w.first_day::text AS start, w.last_day::text AS "end",
        CASE WHEN GROUPING(f.spend_date) = 0 THEN 'Day'
             WHEN GROUPING(f.campaign_key) = 0 THEN 'Campaign'
             WHEN GROUPING(f.connection_id) = 0 THEN 'Account'
             ELSE 'Total' END AS level,
        CASE WHEN GROUPING(f.connection_id) = 0 THEN MAX(f.account_id) END AS "accountId",
        CASE WHEN GROUPING(f.connection_id) = 0 THEN COALESCE(MAX(f.account_name), MAX(f.account_id), 'Unlinked Meta account') END AS "accountName",
        CASE WHEN GROUPING(f.connection_id) = 0 THEN MAX(f.account_status) END AS "accountStatus",
        CASE WHEN COUNT(f.id) > 0
              AND COUNT(f.id) FILTER (WHERE f.account_currency IS NULL) = 0
              AND COUNT(DISTINCT f.account_currency) = 1
             THEN MIN(f.account_currency) END AS "accountCurrency",
        CASE WHEN GROUPING(f.campaign_key) = 0 THEN MAX(f.campaign_id) END AS "campaignId",
        CASE WHEN GROUPING(f.campaign_key) = 0 THEN (array_agg(f.campaign_name ORDER BY f.spend_date DESC, f.synced_at DESC NULLS LAST))[1] END AS campaign,
        MAX(f.synced_at) AS "syncedAt",
        f.spend_date::text AS day,
        COUNT(DISTINCT f.spend_date)::int AS "observedDays",
        CASE WHEN COUNT(f.id) > 0
              AND COUNT(f.id) FILTER (WHERE f.account_currency IS NULL) = 0
              AND COUNT(DISTINCT f.account_currency) = 1
             THEN SUM(f.spend) END AS spend,
        SUM(f.impressions) AS impressions,
        SUM(f.clicks) AS clicks,
        SUM(f.conversions) AS conversions
      FROM windows w LEFT JOIN facts f ON f.spend_date BETWEEN w.first_day AND w.last_day
      GROUP BY w.period, w.first_day, w.last_day,
        GROUPING SETS ((), (f.spend_date), (f.connection_id), (f.connection_id, f.campaign_key))
      HAVING COUNT(f.id) > 0
        OR (GROUPING(f.connection_id) = 1 AND GROUPING(f.campaign_key) = 1 AND GROUPING(f.spend_date) = 1)
    )
    SELECT period, start, "end", level, "accountId", "accountName", "accountStatus",
      "accountCurrency", "campaignId", campaign, day, "observedDays", "syncedAt",
      spend::float8,
      impressions::float8,
      clicks::float8 AS "allClicks",
      conversions::float8 AS "metaConversions",
      (spend / NULLIF(clicks, 0))::float8 AS "allCpc",
      (100.0 * clicks / NULLIF(impressions, 0))::float8 AS "allCtr",
      (1000.0 * spend / NULLIF(impressions, 0))::float8 AS cpm,
      (spend / NULLIF(conversions, 0))::float8 AS "costPerMetaConversion"
    FROM grouped
    ORDER BY period DESC, level DESC, day, spend DESC NULLS LAST, "accountName", campaign
  `, [startDate, endDate, client.clientId])

  const timezone = await resolveClientTimezone(client.clientId)
  const rawContext = grant
    ? null
    : await queryOne<MetaReportContextRow>(`
    WITH bounds AS (
      SELECT $2::date AS sel_start,
             $3::date AS sel_end,
             ${previousReportStartSql('$2', '$3')} AS prev_start,
             ($2::date - 1) AS prev_end
    ), linked_accounts AS (
      SELECT DISTINCT sc.id, sc.status, sc.token_expires_at,
        CASE
          WHEN NULLIF(UPPER(BTRIM(COALESCE(sc.metadata->>'currency', sc.metadata->>'currencyCode', sc.metadata->>'currency_code'))), '') ~ '^[A-Z]{3}$'
            THEN UPPER(BTRIM(COALESCE(sc.metadata->>'currency', sc.metadata->>'currencyCode', sc.metadata->>'currency_code')))
          ELSE NULL
        END AS currency
      FROM social_connections sc
      WHERE sc.platform = 'meta' AND (
        sc.client_id = $1
        OR EXISTS (
          SELECT 1 FROM ad_account_client_map acm
          JOIN agency_clients ac ON ac.name = acm.xero_client_name
            OR (NULLIF(acm.xero_client_code, '') IS NOT NULL AND ac.xero_contact_id = acm.xero_client_code)
          WHERE ac.id = $1 AND acm.connection_id = sc.id
        )
        OR EXISTS (
          SELECT 1 FROM media_spend ms
          WHERE ms.connection_id = sc.id AND ms.platform = 'meta' AND ${buildClientCondition(1)}
        )
      )
    )
    SELECT
      (SELECT COUNT(*)::int FROM leads l, bounds b
        WHERE l.client_id = $1 AND l.deleted_at IS NULL AND l.source = 'meta'
          AND ${PORTAL_VISIBLE_LEADS_EXISTS}
          AND l.submitted_at >= (b.sel_start::timestamp AT TIME ZONE $4)
          AND l.submitted_at < ((b.sel_end + 1)::timestamp AT TIME ZONE $4)) AS "metaCrmLeadsSelected",
      (SELECT COUNT(*)::int FROM leads l, bounds b
        WHERE l.client_id = $1 AND l.deleted_at IS NULL AND l.source = 'meta'
          AND ${PORTAL_VISIBLE_LEADS_EXISTS}
          AND l.submitted_at >= (b.prev_start::timestamp AT TIME ZONE $4)
          AND l.submitted_at < ((b.prev_end + 1)::timestamp AT TIME ZONE $4)) AS "metaCrmLeadsPrevious",
      (SELECT COUNT(*)::int FROM leads l, bounds b
        WHERE l.client_id = $1 AND l.deleted_at IS NULL
          AND ${PORTAL_VISIBLE_LEADS_EXISTS}
          AND l.submitted_at >= (b.sel_start::timestamp AT TIME ZONE $4)
          AND l.submitted_at < ((b.sel_end + 1)::timestamp AT TIME ZONE $4)) AS "allCrmLeadsSelected",
      (NOW() AT TIME ZONE $4)::date::text AS today,
      $4::text AS timezone,
      (SELECT MIN(ds.spend_date)::text FROM daily_spend ds
        JOIN media_spend ms ON ms.id = ds.media_spend_id
        WHERE ms.platform = 'meta' AND ds.conversions > 0 AND ${buildClientCondition(1)}) AS "earliestMetaConversionDate",
      (SELECT COUNT(*) FILTER (WHERE status = 'active' AND (token_expires_at IS NULL OR token_expires_at > NOW()))::int FROM linked_accounts) AS "activeMetaAccounts",
      (SELECT COUNT(*) FILTER (WHERE status <> 'active' OR (token_expires_at IS NOT NULL AND token_expires_at <= NOW()))::int FROM linked_accounts) AS "inactiveMetaAccounts",
      COALESCE((SELECT ARRAY_AGG(DISTINCT currency ORDER BY currency) FILTER (WHERE currency IS NOT NULL) FROM linked_accounts), ARRAY[]::text[]) AS currencies,
      (
        EXISTS (SELECT 1 FROM linked_accounts WHERE currency IS NULL)
        OR EXISTS (
          SELECT 1
          FROM media_spend ms
          JOIN daily_spend ds ON ds.media_spend_id = ms.id
          LEFT JOIN social_connections sc ON sc.id = ms.connection_id AND sc.platform = 'meta'
          WHERE ms.platform = 'meta'
            AND ds.spend_date BETWEEN (SELECT prev_start FROM bounds) AND (SELECT sel_end FROM bounds)
            AND ${buildClientCondition(1)}
            AND NOT (
              COALESCE(
                NULLIF(UPPER(BTRIM(COALESCE(sc.metadata->>'currency', sc.metadata->>'currencyCode', sc.metadata->>'currency_code'))), ''),
                ''
              ) ~ '^[A-Z]{3}$'
            )
        )
      ) AS "hasUnknownCurrency",
      COALESCE((SELECT jsonb_agg(to_jsonb(receipt) ORDER BY start) FROM (
        ${confirmedMetaDeliverySql('$1', previousReportStartSql('$2', '$3'), '$3::date')}
      ) receipt), '[]'::jsonb) AS receipts
  `, [client.clientId, startDate, endDate, timezone])

  const rowCurrencies = rows
    .map(r => normalizeCurrencyCode(r.accountCurrency))
    .filter((c): c is string => c != null)
  const ctxCurrencies = Array.isArray(rawContext?.currencies)
    ? rawContext.currencies.map(normalizeCurrencyCode).filter((c): c is string => c != null)
    : []
  const distinctCurrencies = [...new Set([...ctxCurrencies, ...rowCurrencies])].sort()
  const hasUnknownCurrency = Boolean(rawContext?.hasUnknownCurrency)
    || (distinctCurrencies.length <= 1 && rows.some(r => r.observedDays > 0 && r.accountCurrency === null))
  const resolvedCurrency = distinctCurrencies.length === 1 && !hasUnknownCurrency
    ? distinctCurrencies[0]
    : null

  const context: MetaReportContextRow = {
    metaCrmLeadsSelected: grant ? null : rawContext?.metaCrmLeadsSelected ?? 0,
    metaCrmLeadsPrevious: grant ? null : rawContext?.metaCrmLeadsPrevious ?? 0,
    allCrmLeadsSelected: grant ? null : rawContext?.allCrmLeadsSelected ?? 0,
    today: rawContext?.today ?? new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
    timezone: rawContext?.timezone ?? timezone,
    earliestMetaConversionDate: rawContext?.earliestMetaConversionDate ?? null,
    activeMetaAccounts: grant ? rows.filter(row => row.level === 'Account' && row.accountStatus === 'active').length : rawContext?.activeMetaAccounts ?? 0,
    inactiveMetaAccounts: rawContext?.inactiveMetaAccounts ?? 0,
    currencies: distinctCurrencies,
    hasUnknownCurrency,
    receipts: Array.isArray(rawContext?.receipts) ? rawContext.receipts : []
  }

  const unavailableFields: MetaUnavailableField[] = [...STORED_META_UNAVAILABLE_FIELDS]
  if (distinctCurrencies.length > 1) {
    unavailableFields.unshift({
      field: 'Combined multi-currency spend totals',
      reason: `Linked Meta accounts use mixed currencies (${distinctCurrencies.join(', ')}); combined monetary rollups are withheld to avoid summing across currencies.`
    })
  } else if (hasUnknownCurrency) {
    unavailableFields.unshift({
      field: 'Unverified account currency totals',
      reason: distinctCurrencies.length === 1
        ? `Linked Meta accounts mix ${distinctCurrencies[0]} with an account missing a currency code; combined monetary rollups are withheld until every account currency is verified.`
        : 'One or more linked Meta accounts are missing a currency code; monetary rollups are withheld until account currencies are verified.'
    })
  }

  if (format === 'csv') {
    setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setResponseHeader(event, 'Content-Disposition', `attachment; filename="meta-${level.toLowerCase()}-${startDate}-${endDate}.csv"`)

    let exported: Partial<MetaStoredReportRow>[] = rows.filter(r =>
      r.level === level && (r.period === 'Selected' || level === 'Total'))

    if (level === 'Day') {
      const observed = new Map(exported.map(row => [row.day, row]))
      exported = []
      for (let t = Date.parse(startDate); t <= Date.parse(endDate); t += 86400000) {
        const day = new Date(t).toISOString().slice(0, 10)
        exported.push(observed.get(day) ?? {
          period: 'Selected',
          level: 'Day',
          start: startDate,
          end: endDate,
          day,
          observedDays: 0
        })
      }
    }

    const headers = [
      'Platform',
      'Period',
      'Start date',
      'End date',
      'Level',
      'Coverage',
      'Account',
      'Currency',
      'Campaign',
      'Day',
      'Observed days',
      'Latest campaign sync',
      'Spend',
      'Impressions',
      'All clicks',
      'Avg. CPC (all clicks)',
      'All-click CTR (%)',
      'CPM',
      'Meta-reported conversions',
      'Cost / Meta conversion',
      ...(level === 'Total' ? ['XeroFlow Meta CRM leads', 'XeroFlow Meta CPL'] : [])
    ]

    return serializeSafeCsv(
      headers,
      exported.map((r) => {
        const coverage = r.observedDays
          ? 'Stored campaign rows'
          : context.receipts.some(p => r.day && r.day >= p.start && r.day <= p.end)
            ? 'No stored rows; linked Meta account confirmed zero delivery'
            : 'No stored campaign rows'
        const crmLeads = level === 'Total'
          ? (r.period === 'Selected' ? context.metaCrmLeadsSelected : context.metaCrmLeadsPrevious)
          : null
        const rowCurrency = normalizeCurrencyCode(r.accountCurrency)
          ?? resolvedCurrency
        const rowSpend = rowCurrency != null ? r.spend : null
        const rowCpc = rowCurrency != null ? r.allCpc : null
        const rowCpm = rowCurrency != null ? r.cpm : null
        const rowCostPerConv = rowCurrency != null ? r.costPerMetaConversion : null
        const crmCpl = level === 'Total' && rowSpend != null && crmLeads != null && crmLeads > 0
          ? rowSpend / crmLeads
          : null

        return [
          'Meta Ads',
          r.period,
          r.start,
          r.end,
          r.level,
          coverage,
          r.accountName,
          rowCurrency,
          r.campaign,
          r.day,
          r.observedDays,
          r.syncedAt ? new Date(r.syncedAt).toISOString() : null,
          rowSpend,
          r.impressions,
          r.allClicks,
          rowCpc,
          r.allCtr,
          rowCpm,
          r.metaConversions,
          rowCostPerConv,
          ...(level === 'Total' ? [crmLeads, crmCpl] : [])
        ]
      })
    )
  }

  return {
    rows,
    context,
    currency: resolvedCurrency,
    currencies: distinctCurrencies,
    hasUnknownCurrency,
    unavailableFields
  }
})
