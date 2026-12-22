export const vehicleSearchTimeZone = 'Australia/Melbourne'

export type VehicleSearchSource<T> = {
  status: 'available' | 'partial' | 'unavailable'
  freshness: 'current' | 'delayed' | 'stale' | 'unknown'
  coverage: 'authoritative' | 'observed' | 'unverified'
  asOf: string | null
  metrics: T | null
  reason: string | null
}

export type VehicleSearchMetrics = {
  completedSearches: number | null
  failedSearches: number | null
  zeroResultSearches: number | null
  vehicleOpens: number | null
  comparisons: number | null
  searchesWithVehicleOpens: number | null
  vehicleOpenRate: number | null
  zeroResultRate: number | null
  durationSampleCount: number | null
  p50DurationMs: number | null
  p95DurationMs: number | null
}

export type OpenAiAdsMetrics = {
  impressions: number
  clicks: number
  grossCampaignSpend: string
  currency: string
  clickThroughRate: number | null
  conversions: number | null
  clickThroughConversions: number | null
  viewThroughConversions: number | null
  clickWindowDays: 7 | 14 | 30
  viewWindowDays: 0 | 1
  attributionTimeBasis: 'ad_event_time' | 'conversion_time'
  providerTimeZone: string
  promotionalCreditsApplied: string | null
  tax: string | null
  netBilledCost: string | null
  costPerConfirmedPaidEnquiry: string | null
}

export type VehicleSearchReport = {
  schemaVersion: 1
  siteId: string
  environment: 'qa' | 'internal'
  timeZone: typeof vehicleSearchTimeZone
  from: string
  to: string
  locations: {
    verifiedViewingSite: { locationId: string, label: string } | null
    paidAudienceGeography: { label: string, impressions: number }[] | null
    localEnquiryGeography: { label: string, acceptedEnquiries: number }[] | null
  }
  sources: {
    search: VehicleSearchSource<VehicleSearchMetrics>
    referrals: VehicleSearchSource<{ chatgptReferralArrivals: number, paidClickEvidenceArrivals: number, unattributedArrivals: number }>
    products: VehicleSearchSource<{ productAdImpressions: number, productAdClicks: number }>
    ads: VehicleSearchSource<OpenAiAdsMetrics>
    outcomes: VehicleSearchSource<{ acceptedEnquiries: number, qualifiedEnquiries: number | null }>
    apiUsage: VehicleSearchSource<{ modelRequests: number, inputTokens: number, outputTokens: number }>
  }
}

export const vehicleSearchPermissionDenied = 'VEHICLE_SEARCH_PERMISSION_DENIED'
export const vehicleSearchAuthExpired = 'VEHICLE_SEARCH_AUTH_EXPIRED'

export function vehicleSearchMcpAccessError(httpStatus: number, reason?: string) {
  const denied = [vehicleSearchPermissionDenied, 'REPORT_DIRECTORY_PERMISSION_DENIED', 'forbidden', 'not_reviewed', 'capability_required',
    'insufficient_scope', 'no_client_assignments', 'role_policy_mismatch', 'permission_required']
  if (httpStatus === 401 || (reason === vehicleSearchAuthExpired || reason === 'REPORT_DIRECTORY_AUTH_EXPIRED')) {
    return {
      error: vehicleSearchAuthExpired,
      message: 'Reconnect to XeroFlow to read this report.',
      upstreamStatus: 401,
      retryable: false
    }
  }
  if (httpStatus === 403 || denied.includes(reason ?? '')) {
    return {
      error: vehicleSearchPermissionDenied,
      message: 'Vehicle search report permission required.',
      upstreamStatus: 403,
      retryable: false
    }
  }
  return null
}
