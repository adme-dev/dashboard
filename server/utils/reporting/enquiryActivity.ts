import { z } from 'zod'
import { queryRowsFresh } from '~~/server/utils/db'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '~~/server/utils/leads/portalAnalytics'
import { isPersonaIdentityEnabled } from '~~/server/utils/persona/feature'

export const enquiryKeys = {
  enquiryWeekday: z.coerce.number().int().min(1).max(7).optional(),
  enquiryHour: z.coerce.number().int().min(0).max(23).optional(),
  enquiryModel: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9 ()/-]{0,79}$/).optional()
}

export interface EnquiryFilters { enquiryWeekday?: number, enquiryHour?: number, enquiryModel?: string }

export const enquiryCohortSql = `
WITH periods AS (
  SELECT 'current' AS period, $2::date AS first, $3::date AS last
  UNION ALL SELECT 'previous', $2::date - ($3::date - $2::date + 1), $2::date - 1
), receipts AS (
  SELECT (LEAST((SELECT min(created_at) FROM leads WHERE client_id=$1 AND deleted_at IS NULL),
                 (SELECT min(last_receipt_at) FROM lead_connectors WHERE client_id=$1 AND authority='canonical'))
          AT TIME ZONE $4)::date AS since
), catalog AS (
  SELECT DISTINCT lower(trim(coalesce(nullif(attributes->>'vehicle_model',''),attributes->>'model'))) AS model
  FROM crm_products WHERE client_id=$1 AND deleted_at IS NULL
), scoped AS (
  SELECT p.period,l.id,(l.submitted_at AT TIME ZONE $4)::date AS day,l.source,l.status,
    (l.created_at AT TIME ZONE $4)::date AS created_day,
    extract(isodow FROM l.submitted_at AT TIME ZONE $4)::int AS weekday,
    extract(hour FROM l.submitted_at AT TIME ZONE $4)::int AS hour,
    CASE WHEN l.contacted_at >= l.submitted_at THEN extract(epoch FROM l.contacted_at-l.submitted_at)/60 END AS response,
    ARRAY(SELECT DISTINCT c.model FROM catalog c WHERE c.model IS NOT NULL AND length(c.model) BETWEEN 1 AND 80 AND
      (c.model=lower(trim(l.field_data->>'vehicle_model')) OR EXISTS (
        SELECT 1 FROM crm_lead_product_interests i LEFT JOIN crm_products pr ON pr.client_id=i.client_id AND pr.id=i.product_id AND pr.deleted_at IS NULL
        WHERE i.client_id=l.client_id AND i.lead_id=l.id AND c.model IN
          (lower(trim(i.inquiry_snapshot->>'vehicle_model')), lower(trim(coalesce(pr.attributes->>'vehicle_model',pr.attributes->>'model'))))
      ))) AS models,
    ARRAY(SELECT DISTINCT opt FROM unnest(ARRAY['lower_running_costs','performance','technology','environmental_benefits','sustainability','reduced_emissions','driving_experience']) opt
      WHERE lower(l.field_data->>'what_interests_you_most_about_going_electric')=opt
      UNION SELECT DISTINCT pr.product_type FROM crm_lead_product_interests i
        JOIN crm_products pr ON pr.client_id=i.client_id AND pr.id=i.product_id AND pr.deleted_at IS NULL
        WHERE i.client_id=l.client_id AND i.lead_id=l.id AND pr.product_type IN ('vehicle','accessory','service','parts','finance','insurance')) AS interests
  FROM periods p JOIN leads l ON l.client_id=$1 AND l.deleted_at IS NULL
    AND l.submitted_at >= (p.first::timestamp AT TIME ZONE $4)
    AND l.submitted_at < ((p.last+1)::timestamp AT TIME ZONE $4)
    AND ${PORTAL_VISIBLE_LEADS_EXISTS}
), filtered AS (
  SELECT * FROM scoped WHERE ($5::int IS NULL OR weekday=$5) AND ($6::int IS NULL OR hour=$6)
  AND ($7::text IS NULL OR $7=ANY(models) OR ($7='unknown' AND cardinality(models)=0))
)`

export const enquiryActivitySql = `${enquiryCohortSql}, buckets AS (
  SELECT f.period,b.dim,b.key,count(DISTINCT f.id)::int AS n
  FROM filtered f CROSS JOIN LATERAL (
    VALUES ('daily',day::text),('recordCreatedDaily',created_day::text),('weekday',weekday::text),('hour',hour::text),
      ('weekdayHour',weekday::text||':'||hour::text),('channel',source),('outcome',status)
    UNION ALL SELECT 'model',unnest(CASE WHEN cardinality(models)=0 THEN ARRAY['unknown'] ELSE models END)
    UNION ALL SELECT 'interest',unnest(CASE WHEN cardinality(interests)=0 THEN ARRAY['unknown'] ELSE interests END)
  ) b(dim,key) GROUP BY 1,2,3
), summary AS (
  SELECT period,count(*)::int AS total,count(response)::int AS responded,round(avg(response),1)::float AS minutes FROM filtered GROUP BY period
)
SELECT p.period,p.first::text AS "startDate",p.last::text AS "endDate",r.since::text AS "firstReceiptDate",
  CASE WHEN r.since IS NULL OR p.first>(now() AT TIME ZONE $4)::date THEN 'unavailable' WHEN r.since>p.last AND NOT EXISTS(SELECT 1 FROM scoped s WHERE s.period=p.period) THEN 'before_intake' WHEN r.since>p.first OR p.last>=(now() AT TIME ZONE $4)::date THEN 'partial' ELSE 'available' END AS coverage,
  coalesce(s.total,0) AS total,coalesce(s.responded,0) AS responded,s.minutes,
  coalesce((SELECT jsonb_agg(jsonb_build_object('dimension',dim,'key',key,'count',n) ORDER BY dim,key)
    FROM buckets b WHERE b.period=p.period),'[]') AS groups
FROM periods p CROSS JOIN receipts r LEFT JOIN summary s USING(period)
`
type Group = { dimension: string, key: string, count: number }
interface Row { period: string, startDate: string, endDate: string, firstReceiptDate: string | null, coverage: string, total: number, responded: number, minutes: number | null, groups: Group[] }
export function projectEnquiryPeriod(row: Row) {
  const available = row.coverage === 'available' || row.coverage === 'partial'
  const buckets: Record<string, { key: string, count: number }[]> = Object.fromEntries(
    ['daily', 'recordCreatedDaily', 'weekday', 'hour', 'weekdayHour', 'channel', 'outcome', 'model', 'interest'].map(k => [k, []]))
  for (const group of row.groups) buckets[group.dimension].push({ key: group.key, count: group.count })
  return { startDate: row.startDate, endDate: row.endDate, coverage: row.coverage, firstReceiptDate: row.firstReceiptDate,
    total: available ? row.total : null, response: { observed: available ? row.responded : null, averageMinutes: available ? row.minutes : null }, buckets }
}

export async function matchingEnquiryProfiles(clientId: string, startDate: string, endDate: string, timezone: string, filters: EnquiryFilters) {
  return queryRowsFresh<{ id: string }>(
    `${enquiryCohortSql} SELECT DISTINCT p.id, p.last_seen_at FROM filtered f
      JOIN crm_lead_identity_links i ON i.client_id=$1 AND i.lead_id=f.id
      JOIN crm_identity_profiles p ON p.client_id=i.client_id AND p.id=i.profile_id
      WHERE f.period='current' ORDER BY p.last_seen_at DESC,p.id LIMIT 251`,
    [clientId, startDate, endDate, timezone, filters.enquiryWeekday ?? null, filters.enquiryHour ?? null, filters.enquiryModel ?? null])
}

export async function getEnquiryActivity(clientId: string, startDate: string, endDate: string, timezone: string, fullCrm: boolean, filters: EnquiryFilters) {
  const [rows, enabled] = await Promise.all([
    queryRowsFresh<Row>(enquiryActivitySql, [clientId, startDate, endDate, timezone, filters.enquiryWeekday ?? null, filters.enquiryHour ?? null, filters.enquiryModel ?? null]),
    fullCrm ? isPersonaIdentityEnabled(clientId) : false
  ])
  const periods = Object.fromEntries(rows.map(row => [row.period, projectEnquiryPeriod(row)]))
  const linkQuery = new URLSearchParams({ startDate, endDate, destination: 'enquiryProfiles' })
  for (const [key, value] of Object.entries(filters)) if (value !== undefined) linkQuery.set(key, String(value))
  return { clientId, startDate, endDate, timezone, asOf: new Date().toISOString(), filters,
    current: periods.current, previous: periods.previous,
    source: 'portal_visible_crm_enquiries', timeBasis: 'submitted_at', comparison: 'preceding_equal_local_days',
    denominator: 'Distinct accepted enquiries in the filtered period. Each enquiry can appear once per recorded model or interest. Unknown includes unverified or unmapped values.',
    customer360: { available: enabled, scope: 'matching_enquiry_profiles', href: enabled ? `/agency/clients/${clientId}/report?${linkQuery}` : null, matchingRecordsAvailable: enabled } }
}
