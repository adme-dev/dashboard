import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { requireClientAuth } from '~~/server/utils/clientAuth'
import { queryOne } from '~~/server/utils/db'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'
import { resolveClientTimezone, WINDOW_SQL } from '~~/server/utils/tracking/analytics-window'
import { NOISE_SQL } from '~~/server/utils/tracking/analytics-sql'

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
    receipts: { account: string, start: string, end: string }[]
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
    )
    SELECT (SELECT COUNT(*)::int FROM leads l WHERE l.client_id = $1 AND l.deleted_at IS NULL
              AND ${PORTAL_VISIBLE_LEADS_EXISTS}
              AND l.submitted_at >= ($2::timestamp AT TIME ZONE $4)
              AND l.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE $4)) AS leads,
           (SELECT NULLIF(COUNT(*), 0)::int FROM google_ads_calls WHERE client_id = $1
              AND started_at >= ($2::timestamp AT TIME ZONE $4)
              AND started_at < (($3::date + 1)::timestamp AT TIME ZONE $4)) AS calls,
           (SELECT NULLIF(COUNT(*), 0)::int FROM sessions) AS journeys,
           (NOW() AT TIME ZONE $4)::date::text AS today, $4::text AS timezone,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('account', r.account_id,
              'start', greatest(r.first_day, $2::date)::text, 'end', least(r.last_day, $3::date)::text)
              ORDER BY r.first_day) FROM reporting_zero_delivery_receipts r
              JOIN social_connections sc ON sc.id = r.connection_id AND sc.client_id = r.client_id
                AND sc.account_id = r.account_id AND sc.platform = 'google'
              WHERE r.client_id = $1 AND r.first_day <= $3::date AND r.last_day >= $2::date
                AND NOT EXISTS (SELECT 1 FROM media_spend ms JOIN daily_spend ds ON ds.media_spend_id = ms.id
                  WHERE ms.connection_id = r.connection_id AND ds.spend_date BETWEEN r.first_day AND r.last_day
                    AND (ds.spend > 0 OR ds.clicks > 0 OR ds.impressions > 0))), '[]'::jsonb) AS receipts
  `, [client.clientId, startDate, endDate, timezone])
})
