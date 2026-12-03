import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { buildClientCondition } from '~~/server/utils/analyticsMetrics'
import { queryRows } from '~~/server/utils/db'
import { GOOGLE_CREDENTIAL_PROFILE_JOIN, GOOGLE_CREDENTIAL_PROFILE_SELECT } from '~~/server/utils/googleCredentialProfiles'
import { resolveGoogleReportAccountAuth, type GoogleAiMaxConnectionRow } from '~~/server/utils/googleAiMaxConnections'
import { executeGoogleAdsQuery } from '~~/server/utils/googleAds/query'
import { resolveGoogleAdsRuntimeConfig } from '~~/server/utils/spendSync'

/**
 * GET /api/portal/analytics/google-call-metrics
 *
 * Phone calls from the dealer's Google Ads campaigns, read live as
 * metrics.phone_calls (campaign grain, every channel type).
 *
 * Why not only call_view: call_view returns record-level rows for some
 * accounts but none at all for others (e.g. Performance Max-only dealers whose
 * "Calls from ads" conversions are non-zero), so a dealer report built only on
 * the stored call_view rows showed "Not available" for dealers that receive
 * calls. metrics.phone_calls is Google's aggregate count of calls from call
 * assets / call ads and is reported for every campaign type.
 * https://developers.google.com/google-ads/api/fields/v23/metrics#metrics.phone_calls
 *
 * Scoped exactly like google-campaign-detail: only campaign IDs attributed to
 * this client in each stored month are read. `complete` is false when any mapped
 * source or campaign window could not be read; the report shows the count only
 * when it is complete, so a partial count is never presented as the total.
 */

const filters = z.object({ startDate: z.iso.date(), endDate: z.iso.date() })
  .refine(q => q.startDate <= q.endDate && Date.parse(q.endDate) - Date.parse(q.startDate) <= 366 * 86400000)

interface ScopedConnection extends GoogleAiMaxConnectionRow {
  windows: { start: string, end: string, ids: string[] | null, missingIds?: boolean }[]
  status: string | null
}

interface CallRow {
  campaign: { id: string | number }
  metrics?: { phoneCalls?: number | string }
}

export interface GoogleCallMetricsResponse {
  /** Calls from Google Ads campaigns read in the period; null when no Google Ads source is mapped. */
  calls: number | null
  /** Campaigns read and contributing to the count. */
  campaigns: number
  complete: boolean
}

export function mergeScopeWindows(windows: ScopedConnection['windows']): { windows: { start: string, end: string, ids: string[] }[], incomplete: boolean } {
  let incomplete = false
  const usable = windows.filter((w) => {
    if (w.missingIds) incomplete = true
    if (w.ids?.length) return true
    incomplete = true
    return false
  }).map((w) => {
    const ids = [...(w.ids as string[])]
    if (!ids.every(id => typeof id === 'string' && /^\d+$/.test(id))) throw new Error('Invalid campaign scope')
    return { start: w.start, end: w.end, ids: ids.sort() }
  }).sort((a, b) => a.start.localeCompare(b.start))
  // GAQL has no OR across disjoint scopes: merge adjacent months with identical campaigns.
  const merged: { start: string, end: string, ids: string[] }[] = []
  for (const w of usable) {
    const last = merged.at(-1)
    if (last && Date.parse(w.start) - Date.parse(last.end) === 86400000 && last.ids.join(',') === w.ids.join(',')) last.end = w.end
    else merged.push(w)
  }
  return { windows: merged, incomplete }
}

export default defineEventHandler(async (event): Promise<GoogleCallMetricsResponse> => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  const input = filters.safeParse(getQuery(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: 'Invalid report dates' })
  const { startDate, endDate } = input.data
  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  const sources = await queryRows<ScopedConnection>(`
    WITH months AS (
      SELECT ms.connection_id, ms.period, bool_or(ms.campaign_id IS NULL) AS missing_ids,
             array_agg(DISTINCT ms.campaign_id) FILTER (WHERE ms.campaign_id IS NOT NULL) AS ids
      FROM media_spend ms WHERE ms.platform = 'google_ads'
        AND ms.period BETWEEN left($1,7) AND left($2,7) AND ${buildClientCondition(3)}
      GROUP BY ms.connection_id, ms.period
    ), scopes AS (
      SELECT connection_id, jsonb_agg(jsonb_build_object(
        'ids', ids, 'missingIds', missing_ids, 'start', greatest($1::date, (period || '-01')::date)::text,
        'end', least($2::date, ((period || '-01')::date + interval '1 month - 1 day')::date)::text)) AS windows
      FROM months GROUP BY connection_id
    )
    SELECT sc.id, sc.account_id, sc.account_name, sc.metadata, sc.status, sc.access_token,
      sc.refresh_token, sc.token_expires_at, scopes.windows, ${GOOGLE_CREDENTIAL_PROFILE_SELECT}
    FROM scopes LEFT JOIN social_connections sc ON sc.id = scopes.connection_id AND sc.platform = 'google'
    ${GOOGLE_CREDENTIAL_PROFILE_JOIN}
  `, [startDate, endDate, client.clientId])

  if (!sources.length) return { calls: null, campaigns: 0, complete: true }

  const config = resolveGoogleAdsRuntimeConfig(undefined, event)
  let calls = 0
  let complete = true
  const campaignIds = new Set<string>()
  for (const source of sources) {
    if (source.status !== 'active' || !source.account_id) {
      complete = false
      continue
    }
    const { windows, incomplete } = mergeScopeWindows(source.windows ?? [])
    if (incomplete) complete = false
    if (!windows.length) continue
    try {
      const auth = await resolveGoogleReportAccountAuth(source, config)
      for (const w of windows) {
        const result = await executeGoogleAdsQuery<CallRow>({
          auth: { ...auth, developerToken: config.googleDeveloperToken },
          customerId: source.account_id,
          maxRows: 10000,
          retries: 1,
          query: `SELECT campaign.id, metrics.phone_calls FROM campaign
            WHERE campaign.id IN (${w.ids.join(',')}) AND segments.date BETWEEN '${w.start}' AND '${w.end}'`
        })
        if (result.more) throw new Error('Call metrics exceed response limit')
        for (const row of result.rows) {
          const id = String(row.campaign.id)
          if (!w.ids.includes(id)) throw new Error('Campaign outside report scope')
          const value = Number(row.metrics?.phoneCalls ?? 0)
          if (Number.isFinite(value) && value > 0) {
            calls += value
            campaignIds.add(id)
          }
        }
      }
    } catch (error) {
      console.warn('[google-call-metrics] read failed', { connectionId: source.id, message: error instanceof Error ? error.message : String(error) })
      complete = false
    }
  }
  return { calls, campaigns: campaignIds.size, complete }
})
