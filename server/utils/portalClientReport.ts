/**
 * Dealer-scoped Full Client Report helpers.
 *
 * Truthfulness rules:
 * - Never invent websites, auction insight shares, benchmarks, conversion
 *   definitions, or channel mappings.
 * - Explicitly separate verified dealer facts from missing/unsupported evidence
 *   and items Garrix must supply from the existing Looker Studio report.
 * - Preserve inclusive `startDate` and `endDate` ISO query parameters on every
 *   linked channel report route.
 */
import { computeComparisonWindow } from '~~/server/utils/portalGa4Report'

export interface VerifiedWebsiteSource {
  url: string
  source: 'tracking_site' | 'search_authority' | 'measurement_profile' | 'xero_contact'
  sourceLabel: string
}

export interface ClientReportGlossaryItem {
  term: string
  category: 'Paid media' | 'Google Ads' | 'Meta Ads' | 'GA4' | 'Outcomes & coverage'
  definition: string
  formulaOrSource: string
  notes: string
}

export interface BenchmarkPublicationState {
  published: false
  vintage: null
  owner: null
  sourceCitation: null
  statusMessage: string
  legacySeedExclusionNote: string
  requiredFromGarrix: string[]
}

export interface AuctionInsightsPolicy {
  competitorMetricsAvailable: false
  apiLimitation: string
  currentImportStatus: string
  requiredFromGarrix: string[]
}

export interface ConversionActionSummary {
  actionName: string
  category: string
  categoryLabel: string
  externalSource: string
  externalSourceLabel: string
  channels: string[]
  campaignCount: number
  conversions: number
  allConversions: number
  nonPrimaryDelta: number
  isLocalOrGoogleHosted: boolean
  primaryForGoal?: boolean | null
  includeInConversionsMetric?: boolean | null
  configuredRoleLabel?: string
}

export interface OwnImpressionShareRow {
  campaignId: string
  campaignName: string
  channel: string
  impressions: number
  clicks: number
  spend: number | null
  currency: string | null
  searchImpressionShare: number | string | null
  searchBudgetLostImpressionShare: number | string | null
  searchRankLostImpressionShare: number | string | null
}

export interface LookerTemplatePageStatus {
  pageNumber: number
  lookerPage: string
  sectionType: 'on_page' | 'linked_route'
  status: 'ready' | 'partial' | 'blocked_prerequisite' | 'unsupported_api'
  statusLabel: string
  summary: string
  routePath: string | null
  anchor: string | null
}

export const CONVERSION_CATEGORY_LABELS: Record<string, string> = {
  SUBMIT_LEAD_FORM: 'Submit lead form',
  PHONE_CALL_LEAD: 'Phone call lead',
  BOOK_APPOINTMENT: 'Book appointment',
  REQUEST_QUOTE: 'Request quote',
  GET_DIRECTIONS: 'Get directions (local)',
  OUTBOUND_CLICK: 'Outbound click (local)',
  STORE_VISIT: 'Store visit (local)',
  STORE_SALE: 'Store sale (local)',
  CONTACT: 'Contact',
  PAGE_VIEW: 'Page view',
  ENGAGEMENT: 'Engagement',
  PURCHASE: 'Purchase',
  DEFAULT: 'Other / default',
  UNKNOWN: 'Unknown',
  UNSPECIFIED: 'Unspecified'
}

export const EXTERNAL_CONVERSION_SOURCE_LABELS: Record<string, string> = {
  WEBPAGE: 'Website tag',
  GOOGLE_HOSTED: 'Google hosted / Local actions',
  AD_CALL_METRICS: 'Calls from ads',
  WEBSITE_CALL_METRICS: 'Calls from website',
  CLICK_TO_CALL: 'Click to call',
  ANALYTICS: 'Google Analytics (GA4)',
  ANALYTICS_SEARCH_ADS_360: 'GA / SA360',
  UPLOAD: 'Offline / CRM upload',
  UPLOAD_CALLS: 'Offline call upload',
  STORE_VISITS: 'Google Store Visits',
  STORE_SALES_DIRECT_UPLOAD: 'Store Sales upload',
  GOOGLE_ATTRIBUTION: 'Google Attribution',
  UNKNOWN: 'Unknown',
  UNSPECIFIED: 'Unspecified'
}

export const LOCAL_CONVERSION_CATEGORIES = new Set([
  'GET_DIRECTIONS',
  'STORE_VISIT',
  'STORE_SALE',
  'OUTBOUND_CLICK'
])

export const LOCAL_CONVERSION_SOURCES = new Set([
  'GOOGLE_HOSTED',
  'STORE_VISITS',
  'STORE_SALES_DIRECT_UPLOAD'
])

export function labelConversionCategory(raw?: string | null): string {
  if (!raw) return 'Unspecified'
  return CONVERSION_CATEGORY_LABELS[raw] || raw.replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase())
}

export interface ExternalConversionSourceMeta {
  actionType?: string | null
  actionOrigin?: string | null
  actionName?: string | null
}

export function labelExternalConversionSource(raw?: string | null, meta?: ExternalConversionSourceMeta): string {
  if (raw && raw !== 'UNKNOWN' && raw !== 'UNSPECIFIED') {
    return EXTERNAL_CONVERSION_SOURCE_LABELS[raw] || raw.replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase())
  }
  const type = String(meta?.actionType || '').toUpperCase()
  const origin = String(meta?.actionOrigin || '').toUpperCase()
  if (type.startsWith('GOOGLE_ANALYTICS_4') || origin === 'GOOGLE_ANALYTICS') return 'Google Analytics (GA4)'
  if (type === 'WEBPAGE') return 'Website tag'
  if (type === 'UPLOAD_CLICKS') return 'Offline / CRM upload'
  if (type === 'UPLOAD_CALLS') return 'Offline call upload'
  if (type === 'AD_CALL') return 'Calls from ads'
  if (type === 'GOOGLE_HOSTED' || origin === 'GOOGLE_HOSTED') return 'Google hosted / Local actions'
  if (meta?.actionName && /\bGA4\b/i.test(meta.actionName)) return 'Google Analytics (GA4)'
  if (!raw) return 'Unspecified'
  return EXTERNAL_CONVERSION_SOURCE_LABELS[raw] || raw.replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase())
}

export function labelConfiguredConversionRole(input: {
  primaryForGoal?: boolean | null
  includeInConversionsMetric?: boolean | null
  conversions: number
  allConversions: number
}): string {
  if (input.primaryForGoal === true || input.includeInConversionsMetric === true) {
    if (input.conversions === 0 && input.allConversions > 0) {
      return 'Primary (All conv. only)'
    }
    return 'Primary'
  }
  if (input.primaryForGoal === false || input.includeInConversionsMetric === false) {
    return 'Secondary'
  }
  return 'Not verified'
}

export function isLocalOrGoogleHostedAction(category?: string | null, externalSource?: string | null): boolean {
  return (Boolean(category) && LOCAL_CONVERSION_CATEGORIES.has(category!))
    || (Boolean(externalSource) && LOCAL_CONVERSION_SOURCES.has(externalSource!))
}

/** Normalize raw hostname/origin/website values into deduplicated display URLs with provenance. */
export function buildVerifiedWebsites(sources: {
  trackingOrigins?: string[] | null
  searchAuthorityHosts?: string[] | null
  measurementHosts?: string[] | null
  xeroWebsites?: string[] | null
}): VerifiedWebsiteSource[] {
  const seen = new Set<string>()
  const out: VerifiedWebsiteSource[] = []

  const add = (
    rawList: string[] | null | undefined,
    source: VerifiedWebsiteSource['source'],
    sourceLabel: string
  ) => {
    for (const raw of rawList || []) {
      const trimmed = String(raw || '').trim()
      if (!trimmed) continue
      const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
      try {
        const parsed = new URL(withScheme)
        const canonicalHost = parsed.hostname.toLowerCase().replace(/^www\./, '')
        if (!canonicalHost || seen.has(canonicalHost)) continue
        seen.add(canonicalHost)
        out.push({
          url: `${parsed.protocol}//${parsed.hostname}`,
          source,
          sourceLabel
        })
      } catch {
        // Ignore malformed non-URL values rather than guessing.
      }
    }
  }

  add(sources.trackingOrigins, 'tracking_site', 'Active first-party tracking site')
  add(sources.searchAuthorityHosts, 'search_authority', 'Search Authority canonical site')
  add(sources.measurementHosts, 'measurement_profile', 'Measurement profile hostname')
  add(sources.xeroWebsites, 'xero_contact', 'Xero client record')
  return out
}

export function buildBenchmarkPublicationState(): BenchmarkPublicationState {
  return {
    published: false,
    vintage: null,
    owner: null,
    sourceCitation: null,
    statusMessage: 'Verified Australian automotive benchmarks are unavailable for this report.',
    legacySeedExclusionNote: 'Generic global seed averages from older internal migrations are intentionally excluded because they lack Australian automotive campaign-type segmentation, publication vintage, and cited sources.',
    requiredFromGarrix: [
      'Confirm the Australian automotive benchmark values by campaign type (Performance Max, Search, Meta, etc.) from the existing Looker Studio report.',
      'Supply the exact benchmark vintage (publication date/quarter), cited source(s), and benchmark owner.',
      'Confirm metric definitions (CTR, CPC, conversion rate, CPA) and permitted client-facing attribution wording.'
    ]
  }
}

export function buildAuctionInsightsPolicy(): AuctionInsightsPolicy {
  return {
    competitorMetricsAvailable: false,
    apiLimitation: 'The Google Ads API (GAQL) does not expose competitor Auction Insights metrics (competitor domain impression share, overlap rate, position-above rate, top-of-page rate, absolute top-of-page rate, or outranking share).',
    currentImportStatus: 'No dealer-scoped Auction Insights import dataset exists in XeroFlow. Competitor auction shares are never estimated or invented; this section shows the dealer’s own Google Ads Search Impression Share metrics where active campaigns exist.',
    requiredFromGarrix: [
      'Confirm the exact contents of the October, November and December Auction Insights panels in the Looker Studio template.',
      'Confirm how those panels were populated (Google Ads UI CSV export, manual screenshot, or third-party connector) and update cadence.',
      'Confirm the approved reproduction method (e.g. dealer-scoped Google Ads UI CSV upload vs own impression-share reporting).'
    ]
  }
}

export const CONVERSION_DEFINITIONS_REQUIRED_FROM_GARRIX: string[] = [
  'Recover the full explanatory copy from the existing Looker Studio "About Google Ads All Conversions" / "Google Ads – Local Conversions" page.',
  'Confirm which Google Ads conversion actions are primary ("Include in Conversions") versus secondary or local actions for each dealer’s monthly sign-off.'
]

export const CLIENT_REPORT_GLOSSARY: ClientReportGlossaryItem[] = [
  {
    term: 'Spend',
    category: 'Paid media',
    definition: 'Advertising spend for the dealer’s mapped accounts in the reported currency.',
    formulaOrSource: 'Stored daily_spend rows synced from ad platforms',
    notes: 'Missing days stay blank rather than displaying zero unless confirmed by a zero-delivery receipt.'
  },
  {
    term: 'Impressions',
    category: 'Paid media',
    definition: 'Number of times an advertisement was displayed on screen.',
    formulaOrSource: 'Platform-reported daily impressions',
    notes: 'Additive across days and campaigns.'
  },
  {
    term: 'Clicks & All Clicks',
    category: 'Paid media',
    definition: 'Clicks on an ad unit. On Meta Ads, All Clicks includes engagement clicks (likes, comments, shares) whereas Link Clicks measures outbound destination clicks.',
    formulaOrSource: 'Google Ads clicks; Meta Ads all clicks vs link clicks',
    notes: 'Meta Ads reports keep all-click metrics and link-click metrics clearly labelled.'
  },
  {
    term: 'CTR (Click-Through Rate)',
    category: 'Paid media',
    definition: 'Percentage of ad impressions that resulted in a click.',
    formulaOrSource: '(Clicks / Impressions) × 100',
    notes: 'Remains blank when impressions are zero.'
  },
  {
    term: 'Avg. CPC (Cost per Click)',
    category: 'Paid media',
    definition: 'Average advertising cost paid for each click.',
    formulaOrSource: 'Spend / Clicks',
    notes: 'Remains blank when clicks are zero.'
  },
  {
    term: 'CPM (Cost per 1,000 Impressions)',
    category: 'Paid media',
    definition: 'Average advertising cost per one thousand ad impressions.',
    formulaOrSource: '(Spend / Impressions) × 1,000',
    notes: 'Remains blank when impressions are zero.'
  },
  {
    term: 'Conversions (Google Ads Primary)',
    category: 'Google Ads',
    definition: 'Conversions counted from actions marked "Include in Conversions" in Google Ads (used for Smart Bidding optimisation). Fractional values occur under data-driven attribution.',
    formulaOrSource: 'Google Ads metrics.conversions',
    notes: 'Preserves fractional values rather than rounding to whole integers.'
  },
  {
    term: 'All Conversions (incl. Local Conversions)',
    category: 'Google Ads',
    definition: 'Includes Primary Conversions plus Secondary actions and Google-hosted Local Actions (such as Directions, Calls from Business Profile/ads, Store Visits, and Website Visits).',
    formulaOrSource: 'Google Ads metrics.all_conversions',
    notes: 'Because local actions and secondary events are included, All Conversions is typically higher than primary Conversions and CRM enquiries.'
  },
  {
    term: 'Conversion Rate (Google Ads)',
    category: 'Google Ads',
    definition: 'Percentage of ad interactions that led to a primary Google Ads conversion.',
    formulaOrSource: 'Google Ads metrics.conversions_from_interactions_rate (Conversions / Interactions)',
    notes: 'Uses interactions (not just clicks) on formats like Performance Max; omitted at conversion-action grain where no interaction denominator exists.'
  },
  {
    term: 'Cost per Conversion (CPA)',
    category: 'Google Ads',
    definition: 'Average advertising spend per primary conversion.',
    formulaOrSource: 'Spend / Conversions',
    notes: 'Remains blank when conversions are zero.'
  },
  {
    term: 'Search Impression Share & Lost IS',
    category: 'Google Ads',
    definition: 'Share of eligible Google Search impressions the dealer’s ads received, alongside share lost due to daily budget (Budget Lost IS) or Ad Rank/bid/quality (Rank Lost IS).',
    formulaOrSource: 'Google Ads metrics.search_impression_share / search_budget_lost_impression_share / search_rank_lost_impression_share',
    notes: 'Google reports impression share below 10% as "< 10%" and lost share above 90% as "> 90%". Distinct from competitor Auction Insights.'
  },
  {
    term: 'Reach & Frequency (Meta Ads)',
    category: 'Meta Ads',
    definition: 'Reach is the number of unique people who saw an ad at least once in the selected period; Frequency is average impressions per reached person.',
    formulaOrSource: 'Live Meta Ads period aggregate (not summed across days)',
    notes: 'Daily reach cannot be summed into period reach because the same person sees ads on multiple days.'
  },
  {
    term: 'Period-Unique Users (GA4)',
    category: 'GA4',
    definition: 'Deduplicated users who visited the dealer’s website during the selected reporting period.',
    formulaOrSource: 'Live GA4 Data API totalUsers period aggregate (single property, no date dimension)',
    notes: 'Never calculated by summing daily user rows. Requires selecting a single GA4 property when a group has multiple properties.'
  },
  {
    term: 'Sessions, Engaged Sessions & Engagement Rate (GA4)',
    category: 'GA4',
    definition: 'A session is a website visit. An engaged session lasted longer than 10 seconds, triggered a key event, or viewed 2+ pages. Engagement Rate is engaged sessions divided by total sessions.',
    formulaOrSource: 'GA4 sessions, engagedSessions, engagementRate',
    notes: 'Paid Search GA4 filters sessions to sessionDefaultChannelGroup = "Paid Search".'
  },
  {
    term: 'GA4 Key Events & Page Views',
    category: 'GA4',
    definition: 'Key Events are website events marked as conversions in GA4 Admin; Page Views (screenPageViews) count total page loads including repeat views of a path.',
    formulaOrSource: 'GA4 Data API keyEvents / screenPageViews + GA4 Admin keyEvents definitions',
    notes: 'Configured GA4 key events and CRM leads measure different stages and will not match 1:1.'
  },
  {
    term: 'Non-Test CRM Enquiries, Recorded Calls & Journeys',
    category: 'Outcomes & coverage',
    definition: 'CRM enquiries count portal-visible non-test leads in the dealer’s reporting timezone; Recorded Calls count Google Ads call rows converted to the dealer’s window; Journeys count tracked sessions where a vehicle view preceded a form submit.',
    formulaOrSource: 'XeroFlow leads table, google_ads_calls, first-party tracking_events',
    notes: 'These measures can describe the same customer enquiry across different systems and must not be added together into a single deduplicated total without a verified matching rule.'
  },
  {
    term: 'Missing Data vs Confirmed Zero Delivery',
    category: 'Outcomes & coverage',
    definition: 'Dates with no stored sync rows remain blank/null unless verified by a provider zero-delivery receipt.',
    formulaOrSource: 'Observed day counts + reporting_zero_delivery_receipts',
    notes: 'Prevents sync gaps or unmapped accounts from being misread as zero campaign performance.'
  }
]

/** Build an internal portal analytics route preserving inclusive ISO startDate & endDate. */
export function buildDatePreservingRoute(
  path: string,
  startDate: string,
  endDate: string,
  extraQuery?: Record<string, string | undefined>
): string {
  const params = new URLSearchParams({ startDate, endDate })
  if (extraQuery) {
    for (const [k, v] of Object.entries(extraQuery)) {
      if (v) params.set(k, v)
    }
  }
  return `${path}?${params.toString()}`
}

export function formatPeriodLabel(startDate: string, endDate: string): {
  startDate: string
  endDate: string
  prevStart: string
  prevEnd: string
  isFullCalendarMonth: boolean
} {
  const comp = computeComparisonWindow(startDate, endDate)
  return {
    startDate,
    endDate,
    ...comp
  }
}
