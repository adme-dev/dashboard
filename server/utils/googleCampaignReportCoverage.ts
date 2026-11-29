// Arguments are SQL placeholders supplied by the reporting endpoints.
export function previousReportStartSql(start: string, end: string) {
  return `CASE WHEN ${start}::date = date_trunc('month', ${end}::date)::date
            AND ${end}::date = (date_trunc('month', ${end}::date) + interval '1 month - 1 day')::date
            THEN (${start}::date - interval '1 month')::date
            ELSE ${start}::date - (${end}::date - ${start}::date + 1) END`
}

export function confirmedGoogleDeliverySql(client: string, start: string, end: string) {
  return `SELECT DISTINCT greatest(r.first_day, ${start})::text AS start,
             least(r.last_day, ${end})::text AS "end"
           FROM reporting_zero_delivery_receipts r
              JOIN social_connections sc ON sc.id = r.connection_id AND sc.client_id = r.client_id
                AND sc.account_id = r.account_id AND sc.platform = 'google'
              WHERE r.client_id = ${client} AND r.first_day <= ${end} AND r.last_day >= ${start}
                AND NOT EXISTS (SELECT 1 FROM media_spend ms JOIN daily_spend ds ON ds.media_spend_id = ms.id
                  WHERE ms.connection_id = r.connection_id AND ds.spend_date BETWEEN r.first_day AND r.last_day
                    AND (ds.spend > 0 OR ds.clicks > 0 OR ds.impressions > 0))`
}
