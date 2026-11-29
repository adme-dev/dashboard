import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryOne } from '~~/server/utils/db'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'
import { resolveClientTimezone, WINDOW_SQL } from '~~/server/utils/tracking/analytics-window'
import { NOISE_SQL } from '~~/server/utils/tracking/analytics-sql'

import { confirmedGoogleDeliverySql, previousReportStartSql } from '~~/server/utils/googleCampaignReportCoverage'

export default defineEventHandler(async (event) => {
  const client = await requireClientAuth(event)
  if (!client.permissions.canViewAnalytics) throw createError({ statusCode: 403, statusMessage: 'Analytics access required' })
  const parsed = z.object({ startDate: z.iso.date(), endDate: z.iso.date() }).safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid report dates' })
  const { startDate, endDate } = parsed.data
  if (startDate > endDate || Date.parse(endDate) - Date.parse(startDate) > 366 * 86400000) {
    throw createError({ statusCode: 400, statusMessage: 'Choose a date range up to one year' })
  }
  const timezone = await resolveClientTimezone(client.clientId)
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  return queryOne<{
    leads: number
    calls: number | null
    journeys: number | null
    today: string
    timezone: string
    receipts: { start: string, end: string }[]
  }>(`
    WITH sessions AS (
      SELECT DISTINCT e.site_id, e.anon_id, e.session_id
      FROM tracking_events e WHERE e.client_id = $1 AND ${WINDOW_SQL} AND ${NOISE_SQL}
        AND e.session_id IS NOT NULL AND e.occurred_at IS NOT NULL AND e.event_name = 'form_submit'
        AND EXISTS (
          SELECT 1 FROM tracking_events v
          WHERE v.site_id = e.site_id AND v.client_id = e.client_id AND v.anon_id = e.anon_id
            AND v.session_id = e.session_id AND v.event_name = 'vehicle_view'
            AND v.occurred_at < e.occurred_at AND ${WINDOW_SQL} AND ${NOISE_SQL}
        )
    ), call_sources AS (
      SELECT sc.id FROM social_connections sc
      WHERE sc.platform = 'google' AND (sc.client_id = $1 OR EXISTS (
        SELECT 1 FROM ad_account_client_map m JOIN agency_clients ac
          ON ac.name = m.xero_client_name OR ac.xero_contact_id = NULLIF(m.xero_client_code, '')
        WHERE ac.id = $1 AND m.connection_id = sc.id))
      UNION SELECT connection_id FROM google_ads_calls WHERE client_id = $1
    )
    SELECT (SELECT COUNT(*)::int FROM leads l WHERE l.client_id = $1 AND l.deleted_at IS NULL
              AND ${PORTAL_VISIBLE_LEADS_EXISTS}
              AND l.submitted_at >= ($2::timestamp AT TIME ZONE $4)
              AND l.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE $4)) AS leads,
           COALESCE((SELECT NULLIF(COUNT(*), 0)::int FROM google_ads_calls
              WHERE client_id = $1 AND customer_timezone IS NOT NULL
                AND started_at AT TIME ZONE customer_timezone >= ($2::timestamp AT TIME ZONE $4)
                AND started_at AT TIME ZONE customer_timezone < (($3::date + 1)::timestamp AT TIME ZONE $4)),
              (SELECT CASE WHEN bool_and(COALESCE(state.current_job_state = 'completed'
                AND state.last_success_at IS NOT NULL AND state.last_error IS NULL AND state.last_row_count > 0
                AND state.covered_start_date <= (($2::timestamp AT TIME ZONE $4) AT TIME ZONE zone.tz)::date
                AND state.covered_end_date >= (((($3::date + 1)::timestamp AT TIME ZONE $4) - interval '1 microsecond') AT TIME ZONE zone.tz)::date, false))
                AND NOT EXISTS (SELECT 1 FROM google_ads_calls WHERE client_id = $1
                  AND customer_timezone IS NULL AND started_at::date BETWEEN $2::date - 1 AND $3::date + 1)
                THEN 0 END FROM call_sources cs LEFT JOIN google_ads_call_sync_state state ON state.connection_id = cs.id
                LEFT JOIN LATERAL (SELECT CASE WHEN COUNT(DISTINCT customer_timezone) = 1 THEN MIN(customer_timezone) END AS tz
                  FROM google_ads_calls WHERE connection_id = cs.id AND client_id = $1) zone ON TRUE)
           ) AS calls,
           (SELECT CASE WHEN COUNT(*) > 0 OR EXISTS (
              SELECT 1 FROM tracking_events e JOIN tracking_sites site ON site.id = e.site_id AND site.client_id = e.client_id
              WHERE e.client_id = $1 AND site.is_active AND ${WINDOW_SQL} AND ${NOISE_SQL}
                AND e.session_id IS NOT NULL AND e.event_name IN ('vehicle_view', 'form_submit') LIMIT 1)
              THEN COUNT(*)::int END FROM sessions) AS journeys,
           (NOW() AT TIME ZONE $4)::date::text AS today, $4::text AS timezone,
           COALESCE((SELECT jsonb_agg(to_jsonb(receipt) ORDER BY start) FROM (
             ${confirmedGoogleDeliverySql('$1', previousReportStartSql('$2', '$3'), '$3::date')}
           ) receipt), '[]'::jsonb) AS receipts
  `, [client.clientId, startDate, endDate, timezone])
})
