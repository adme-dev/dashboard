import { createError } from 'h3'
import type { z } from 'zod'
import {
  vehicleSearchTimeZone, type OpenAiAdsMetrics, type VehicleSearchMetrics,
  type VehicleSearchReport, type VehicleSearchSource
} from '../../../../shared/reporting/vehicleSearch'
import { dayMs, type reportWindowSchema, type SearchSiteBinding } from './contract'
import type { OpenAiAdsScope } from './openAiExport'
import { sitePredicate, siteValues, type SearchDatabase } from './store'

type Window = z.infer<typeof reportWindowSchema>
type SearchCounts = Omit<VehicleSearchMetrics, 'vehicleOpenRate' | 'zeroResultRate'>
type SourceTime = string | Date | null
type ReportRow = SearchCounts & {
  search_as_of: SourceTime
  search_verified_at: SourceTime
  outcome_as_of: SourceTime
  outcome_verified_at: SourceTime
  accepted_enquiries: number
  ads_as_of: SourceTime
  provider_due_at: string | Date
  ads: OpenAiAdsMetrics | null
}

function unavailable(reason: string): VehicleSearchSource<never> {
  return { status: 'unavailable', freshness: 'unknown', coverage: 'unverified', asOf: null, reason, metrics: null }
}

function projectSource<T>(asOf: SourceTime, verifiedAt: SourceTime, metrics: T, reason: string, empty: boolean): VehicleSearchSource<T> {
  if (verifiedAt) {
    const verifiedMs = new Date(verifiedAt).getTime()
    const observedMs = asOf ? new Date(asOf).getTime() : verifiedMs
    return {
      status: 'available', freshness: 'current', coverage: 'authoritative',
      asOf: new Date(Math.max(verifiedMs, observedMs)).toISOString(),
      reason: empty ? 'no_events' : null, metrics
    }
  }
  if (!asOf) return unavailable('coverage_unverified')
  return { status: 'partial', freshness: 'unknown', coverage: 'observed', asOf: new Date(asOf).toISOString(), reason, metrics }
}

function projectSearch(row: ReportRow): VehicleSearchMetrics {
  const { completedSearches, failedSearches, zeroResultSearches, vehicleOpens, comparisons,
    searchesWithVehicleOpens, durationSampleCount, p50DurationMs, p95DurationMs } = row
  const verified = Boolean(row.search_verified_at)
  const count = (value: number | null) => value || (verified ? 0 : null)
  return {
    completedSearches: count(completedSearches), failedSearches: count(failedSearches),
    zeroResultSearches: count(zeroResultSearches), vehicleOpens: count(vehicleOpens),
    comparisons: count(comparisons), searchesWithVehicleOpens: count(searchesWithVehicleOpens),
    durationSampleCount: count(durationSampleCount),
    p50DurationMs: verified ? p50DurationMs : null, p95DurationMs: verified ? p95DurationMs : null,
    vehicleOpenRate: verified && completedSearches ? (searchesWithVehicleOpens ?? 0) / completedSearches : null,
    zeroResultRate: verified && completedSearches ? (zeroResultSearches ?? 0) / completedSearches : null
  }
}

export async function loadVehicleSearchReport(db: SearchDatabase, site: SearchSiteBinding, window: Window, now = Date.now(), environment: VehicleSearchReport['environment'] = 'qa', adsScope: OpenAiAdsScope | null = null, hostedScopeId?: string): Promise<VehicleSearchReport> {
  if (environment === 'internal' && !hostedScopeId) throw createError({ statusCode: 404, statusMessage: 'Report unavailable' })
  if (window.siteId !== site.siteId) throw createError({ statusCode: 403, statusMessage: 'Vehicle search report permission required' })
  const { rows: [report] } = await db.query(`
    WITH bound_site AS (
      SELECT s.id, s.client_id FROM tracking_sites s
      JOIN agency_clients c ON c.id=s.client_id WHERE ${sitePredicate} AND (($10='qa') = (current_database() = 'vehicle_search_qa'))
    ), bounds AS (
      SELECT $4::date::timestamp AT TIME ZONE $6 AS start_at,
             $5::date::timestamp AT TIME ZONE $6 AS end_at,
             ($5::date + 3)::timestamp AT TIME ZONE $6 AS provider_due_at
    ), bound_receipt_link AS (
      SELECT link.* FROM driveagent_bridge_links link JOIN bound_site s
        ON link.client_id=s.client_id AND link.tracking_site_id=s.id
      WHERE link.domain=$7 AND link.driveagent_dealer_id=$8 AND link.driveagent_dealer_code=$9
        AND link.outbound_owner='driveagent'
    ), coverage AS (
      SELECT max(v.verified_at) FILTER (WHERE v.source='search') AS search_verified_at,
        max(v.verified_at) FILTER (WHERE v.source='outcomes' AND EXISTS (SELECT 1 FROM bound_receipt_link)) AS outcome_verified_at
      FROM vehicle_search_coverage v JOIN bound_site s ON s.id=v.site_id AND s.client_id=v.client_id
      CROSS JOIN bounds b
      WHERE v.dealer_id=$8 AND v.hostname=$7 AND v.environment=$10 AND v.from_date=$4 AND v.to_date=$5
        AND v.covered_through>=b.end_at AND v.verified_at<=$14::timestamptz
    ), events AS (
      SELECT e.* FROM vehicle_search_events e
      JOIN bound_site s ON s.id=e.site_id CROSS JOIN bounds b
      WHERE e.environment=$10 AND e.scope_id=$15 AND e.occurred_at >= b.start_at AND e.occurred_at < b.end_at AND e.occurred_at <= $14::timestamptz
    ), cohort AS (
      SELECT e.* FROM events e
      WHERE e.event_type IN ('search_completed', 'search_failed')
        OR EXISTS (SELECT 1 FROM events completed WHERE completed.search_id=e.search_id
          AND completed.event_type='search_completed' AND completed.occurred_at<=e.occurred_at)
    ), opens AS (
      SELECT DISTINCT search_id FROM cohort WHERE event_type='vehicle_opened'
    ), search_counts AS (
      SELECT max(received_at) AS search_as_of,
        count(*) FILTER (WHERE event_type='search_completed')::int AS "completedSearches",
        count(*) FILTER (WHERE event_type='search_failed' AND NOT EXISTS (
          SELECT 1 FROM vehicle_search_events success WHERE success.site_id=e.site_id
            AND success.environment=e.environment AND success.scope_id=e.scope_id AND success.search_id=e.search_id AND success.event_type='search_completed'
        ))::int AS "failedSearches",
        count(*) FILTER (WHERE event_type='search_completed' AND result_count=0)::int AS "zeroResultSearches",
        count(*) FILTER (WHERE event_type='vehicle_opened')::int AS "vehicleOpens",
        count(*) FILTER (WHERE event_type='comparison_viewed')::int AS comparisons,
        count(*) FILTER (WHERE event_type='search_completed' AND o.search_id IS NOT NULL)::int AS "searchesWithVehicleOpens",
        count(duration_ms)::int AS "durationSampleCount",
        percentile_disc(0.5) WITHIN GROUP (ORDER BY duration_ms) AS "p50DurationMs",
        percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_ms) AS "p95DurationMs"
      FROM cohort e LEFT JOIN opens o USING (search_id)
    ), outcomes AS (
      SELECT max(r.received_at) AS outcome_as_of, count(DISTINCT l.id)::int AS accepted_enquiries
      FROM bound_site s CROSS JOIN bounds b
      JOIN bound_receipt_link link ON link.client_id=s.client_id AND link.tracking_site_id=s.id
      JOIN leads l ON l.client_id=s.client_id AND l.source='driveagent'
        AND l.deleted_at IS NULL AND l.is_test IS NOT TRUE AND l.source_lead_id LIKE ('driveagent:' || $8::uuid::text || ':%')
        AND l.submitted_at >= b.start_at AND l.submitted_at < b.end_at AND l.submitted_at <= $14::timestamptz
      JOIN driveagent_bridge_receipts r ON r.client_id=s.client_id AND r.kind='enquiry' AND r.received_at >= link.created_at
        AND r.enquiry_digest=encode(sha256(convert_to(split_part(l.source_lead_id, ':', 3), 'UTF8')), 'hex')
    )
    SELECT sc.*, outcomes.*, coverage.*, b.provider_due_at, a.exported_at AS ads_as_of, a.metrics AS ads
    FROM bound_site s CROSS JOIN search_counts sc CROSS JOIN outcomes CROSS JOIN coverage CROSS JOIN bounds b
    LEFT JOIN vehicle_search_openai_ads_exports a ON a.site_id=s.id AND a.environment=$10 AND a.from_date=$4 AND a.to_date=$5
      AND a.account_id=$11 AND a.campaign_id=$12 AND a.currency=$13 AND a.exported_at<=$14::timestamptz
  `, [
    ...siteValues(site), window.from, window.to, vehicleSearchTimeZone, site.hostname, site.dealerId,
    site.dealerCode, environment, adsScope?.accountId ?? null, adsScope?.campaignId ?? null,
    adsScope?.currency ?? null, new Date(now).toISOString(), hostedScopeId ?? site.siteId
  ])
  if (!report) throw createError({ statusCode: 404, statusMessage: 'Report unavailable' })
  const row = report as ReportRow
  const ads: VehicleSearchSource<OpenAiAdsMetrics> = row.ads && row.ads_as_of
    ? {
        status: 'partial',
        freshness: now - new Date(row.ads_as_of).getTime() > 7 * dayMs
          ? 'stale'
          : new Date(row.ads_as_of).getTime() < new Date(row.provider_due_at).getTime() ? 'delayed' : 'current',
        coverage: 'observed',
        reason: 'billing_and_paid_receipt_unverified',
        asOf: new Date(row.ads_as_of).toISOString(),
        metrics: { ...row.ads, tax: null }
      }
    : unavailable(adsScope ? 'coverage_unverified' : 'account_unverified')
  return {
    schemaVersion: 1, siteId: site.siteId, timeZone: vehicleSearchTimeZone, environment,
    from: window.from, to: window.to,
    locations: { verifiedViewingSite: null, paidAudienceGeography: null, localEnquiryGeography: null },
    sources: {
      search: projectSource(row.search_as_of, row.search_verified_at, projectSearch(row), 'observed_events_only',
        !row.completedSearches && !row.failedSearches && !row.vehicleOpens && !row.comparisons),
      referrals: unavailable('coverage_unverified'),
      products: unavailable('account_unverified'),
      ads,
      outcomes: projectSource(row.outcome_as_of, row.outcome_verified_at,
        { acceptedEnquiries: row.accepted_enquiries, qualifiedEnquiries: null }, 'observed_receipts_only', !row.accepted_enquiries),
      apiUsage: unavailable('project_unverified')
    }
  }
}
