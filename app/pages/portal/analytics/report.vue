<script setup lang="ts">
import { parseDate, type CalendarDate, type DateValue } from '@internationalized/date'
import { buildClientReportPrintUrl, normalizeClientReportPrintQuery } from '~/utils/clientReportPrint'
import { buildClientReportFirstPage, type FirstPageKeywordDetail } from '~/utils/clientReportFirstPage'
import { buildFirstPartyViewModel, type FirstPartyActivityReport } from '~/utils/clientReportFirstParty'

definePageMeta({ layout: 'portal', middleware: 'portal-auth' })

const route = useRoute()
const router = useRouter()
const { user: portalUser } = usePortalAuth()
// Staff viewing through agency portal access can share a per-client link; clients cannot.
const reportLinkClientId = computed(() => portalUser.value?.agencyAccess ? portalUser.value.clientId : null)

const now = new Date()
function formatDateISO(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function queryValue(value: unknown): string | undefined {
  return Array.isArray(value) ? value[0] : typeof value === 'string' ? value : undefined
}

const initialPeriod = normalizeClientReportPrintQuery(route.query, now)
const startDate = ref(initialPeriod.startDate)
const endDate = ref(initialPeriod.endDate)

function toCalendarDate(iso: string): DateValue | null {
  if (!iso) return null
  try {
    return parseDate(iso.length > 10 ? iso.slice(0, 10) : iso)
  } catch {
    return null
  }
}

const dateFormatter = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
function formatDate(iso: string): string {
  const cd = toCalendarDate(iso)
  if (!cd) return ''
  return dateFormatter.format(new Date((cd as CalendarDate).year, (cd as CalendarDate).month - 1, (cd as CalendarDate).day))
}

const startDateModel = computed({
  get: () => toCalendarDate(startDate.value),
  set: (v) => {
    if (!v) return
    const next = v.toString()
    startDate.value = next
    if (next > endDate.value) endDate.value = next
  }
})

const endDateModel = computed({
  get: () => toCalendarDate(endDate.value),
  set: (v) => {
    if (!v) return
    const next = v.toString()
    endDate.value = next
    if (next < startDate.value) startDate.value = next
  }
})

const datePresets = [
  { label: 'Last month', value: 'last-month' },
  { label: '7 days', value: '7d' },
  { label: '30 days', value: '30d' },
  { label: '90 days', value: '90d' }
] as const

function setPreset(preset: typeof datePresets[number]['value']) {
  const today = new Date()
  if (preset === 'last-month') {
    const first = new Date(today.getFullYear(), today.getMonth() - 1, 1)
    const last = new Date(today.getFullYear(), today.getMonth(), 0)
    startDate.value = formatDateISO(first)
    endDate.value = formatDateISO(last)
    return
  }
  const start = new Date(today)
  start.setDate(today.getDate() - (preset === '7d' ? 7 : preset === '90d' ? 90 : 30))
  startDate.value = formatDateISO(start)
  endDate.value = formatDateISO(today)
}

watch([startDate, endDate], () => {
  if (queryValue(route.query.startDate) !== startDate.value || queryValue(route.query.endDate) !== endDate.value) {
    router.replace({
      query: {
        ...route.query,
        startDate: startDate.value,
        endDate: endDate.value
      }
    })
  }
})

watch(
  () => [route.query.startDate, route.query.endDate],
  () => {
    const period = normalizeClientReportPrintQuery(route.query, now)
    startDate.value = period.startDate
    endDate.value = period.endDate
  }
)

interface ClientReportResponse {
  cover: {
    clientId: string
    clientName: string
    clientLogo: string | null
    industry: string | null
    reportingTimezone: string
    currency: string | null
    currencies?: string[]
    currencyStatus?: 'single' | 'mixed' | 'unknown' | 'none'
    currencyNote: string | null
    today: string
    provisional: boolean
    websites: Array<{ url: string, source: string, sourceLabel: string }>
    period: {
      startDate: string
      endDate: string
      prevStart: string
      prevEnd: string
      isFullCalendarMonth: boolean
    }
    expectedDays: number
    crmLeadsSelected: number
    ga4MappedProperties: number
    ga4PropertyNames: string[]
    metaAccountUnverified?: boolean
  }
  links: {
    report: string
    overview: string
    googleAds: string
    metaAds: string
    ga4: string
    paidSearchGa4: string
    googleBusinessProfile: string
    tiktok: string
  }
  channelSummaries: Array<{
    key: string
    label: string
    route: string
    available: boolean
    observedDays: number
    expectedDays: number
    spend: number | null
    currency: string | null
    currencies?: string[]
    spendWithheldReason: string | null
    impressions: number | null
    clicks: number | null
    conversions: number | null
    latestSyncedAt: string | null
    deliveryDates?: string[]
    statusNote: string
  }>
  templatePages: Array<{
    pageNumber: number
    lookerPage: string
    sectionType: 'on_page' | 'linked_route'
    status: 'ready' | 'partial' | 'blocked_prerequisite' | 'unsupported_api'
    statusLabel: string
    summary: string
    routePath: string | null
    anchor: string | null
  }>
  auctionInsights: {
    competitorMetricsAvailable: false
    apiLimitation: string
    currentImportStatus: string
    requiredFromGarrix: string[]
    ownImpressionShareStatus: 'live' | 'no_mapped_campaigns' | 'partial' | 'unavailable'
    ownImpressionShareNotice: string | null
    ownImpressionShare: Array<{
      campaignId: string
      campaignName: string
      channel: string
      impressions: number
      clicks: number
      spend: number
      currency: string | null
      searchImpressionShare: number | string | null
      searchBudgetLostImpressionShare: number | string | null
      searchRankLostImpressionShare: number | string | null
    }>
  }
  benchmarks: {
    published: boolean
    vintage: string | null
    owner: string | null
    sourceCitation: string | null
    statusMessage: string
    legacySeedExclusionNote: string
    requiredFromGarrix: string[]
  }
  glossary: Array<{
    term: string
    category: string
    definition: string
    formulaOrSource: string
    notes: string
  }>
  conversionDefinitions: {
    liveStatus: 'live' | 'no_mapped_campaigns' | 'partial' | 'unavailable'
    incomplete: boolean
    notice: string | null
    actions: Array<{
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
    }>
    serverRouting: Array<{
      platform: string
      enabled: boolean
      healthStatus: string | null
      canonicalEventName: string | null
      providerEventName: string | null
      mappingActive: boolean | null
    }>
    requiredFromGarrix: string[]
  }
}

const reportEndpoint = '/api/portal/analytics/client-report'
const query = computed(() => ({ startDate: startDate.value, endDate: endDate.value }))

const { data, status, error, refresh } = await useFetch<ClientReportResponse>(reportEndpoint, { query })

// Live Search keywords feed the opening page's retail takeaway. Loaded after the
// report (client-side) so a slow or failed Google read never blocks the page.
const searchDelivered = computed(() => Boolean(data.value?.channelSummaries.some(ch => ch.key === 'google_search' && ch.available)))
const keywordQuery = computed(() => ({ startDate: startDate.value, endDate: endDate.value, channel: 'SEARCH', detail: 'keywords' }))
const { data: searchKeywords, status: keywordStatus, execute: loadKeywords } = useFetch<FirstPageKeywordDetail>('/api/portal/analytics/google-campaign-detail', {
  query: keywordQuery,
  server: false,
  immediate: false,
  watch: false
})
watch([searchDelivered, keywordQuery], ([delivered]) => {
  if (!import.meta.client) return
  if (delivered) void loadKeywords()
  else searchKeywords.value = undefined
}, { immediate: true })

// Website shoppers & attribution loads after the report, client-side, so a slow
// event scan never delays the rest of the page. Keyed by the selected period.
const activityQuery = computed(() => ({ startDate: startDate.value, endDate: endDate.value }))
const { data: firstPartyActivity, status: firstPartyStatus, error: firstPartyError, refresh: refreshFirstParty } = useFetch<FirstPartyActivityReport>('/api/portal/analytics/first-party-activity', {
  query: activityQuery,
  server: false,
  lazy: true
})
const firstPartyModel = computed(() => {
  const report = firstPartyActivity.value
  // Never show a previous period's figures while the new period loads.
  if (!report || firstPartyStatus.value === 'pending') return null
  if (report.coverage.periodStart !== startDate.value || report.coverage.periodEnd !== endDate.value) return null
  return buildFirstPartyViewModel(report)
})

const metaActions = computed(() => data.value?.channelSummaries.some(ch => ch.key === 'meta' && ch.available)
  ? '/api/portal/analytics/meta-campaign-detail'
  : null)
const { data: metaDetail } = useAsyncData('client-report-meta-actions', async () => metaActions.value
  ? $fetch<{ startDate: string, endDate: string, leadSplit: { onsite: number, website: number } | null }>(metaActions.value, { query: { ...query.value, detail: 'actions' } })
  : null, { server: false, watch: [metaActions, query] })

const firstPage = computed(() => {
  if (!data.value) return null
  const d = data.value
  return buildClientReportFirstPage({
    clientName: d.cover.clientName,
    timezone: d.cover.reportingTimezone,
    period: d.cover.period,
    expectedDays: d.cover.expectedDays,
    shopper: firstPartyModel.value ? firstPartyActivity.value?.shopper : null,
    metaLeadSplit: metaDetail.value?.startDate === startDate.value && metaDetail.value?.endDate === endDate.value ? metaDetail.value.leadSplit : null,
    provisional: d.cover.provisional,
    crmEnquiries: d.cover.crmLeadsSelected,
    ga4MappedProperties: d.cover.ga4MappedProperties,
    metaAccountUnverified: d.cover.metaAccountUnverified === true,
    channels: d.channelSummaries,
    conversionDefinitions: d.conversionDefinitions,
    ownImpressionShare: d.auctionInsights.ownImpressionShare,
    // Never show a takeaway from a previous period's keywords while the new read loads.
    searchKeywords: searchDelivered.value && keywordStatus.value === 'success' ? searchKeywords.value : null
  })
})

function csvUrl(section: 'summary' | 'conversionActions' | 'glossary') {
  return `${reportEndpoint}?${new URLSearchParams({
    startDate: startDate.value,
    endDate: endDate.value,
    section,
    format: 'csv'
  }).toString()}`
}

const quickChannelLinks = computed(() => {
  const qs = `startDate=${encodeURIComponent(startDate.value)}&endDate=${encodeURIComponent(endDate.value)}`
  const available = new Set(data.value?.channelSummaries.filter(ch => ch.available).map(ch => ch.key))
  return [
    { available: available.has('google_pmax') || available.has('google_search'), label: 'Google Ads', to: data.value?.links.googleAds || `/portal/analytics/google_ads?${qs}`, icon: 'i-lucide-chrome' },
    { available: available.has('meta'), label: 'Meta Ads', to: data.value?.links.metaAds || `/portal/analytics/meta?${qs}`, icon: 'i-lucide-facebook' },
    { available: available.has('ga4'), label: 'GA4', to: data.value?.links.ga4 || `/portal/analytics/website?${qs}`, icon: 'i-lucide-globe' },
    { available: available.has('ga4'), label: 'Paid Search GA4', to: data.value?.links.paidSearchGa4 || `/portal/analytics/website?${qs}&scope=paid_search`, icon: 'i-lucide-search' },
    { available: available.has('gbp'), label: 'Google Business Profile', to: data.value?.links.googleBusinessProfile || `/portal/analytics/google-business-profile?${qs}`, icon: 'i-lucide-map-pin' },
    { available: available.has('tiktok'), label: 'TikTok Ads', to: data.value?.links.tiktok || `/portal/analytics/tiktok?${qs}`, icon: 'i-lucide-music' }
  ].filter(link => link.available)
})

const fullPrintUrl = computed(() => buildClientReportPrintUrl({
  startDate: startDate.value,
  endDate: endDate.value
}))
const visualPrintUrl = computed(() => buildClientReportPrintUrl({
  startDate: startDate.value,
  endDate: endDate.value,
  view: 'visual'
}))
</script>

<template>
  <div class="w-full space-y-6 p-4 sm:p-6">
    <p class="hidden print:block text-xs text-muted border-b border-default pb-2">
      Summary report index printed directly. For the complete monthly client PDF including detailed Google Ads, Meta, GA4, GBP and TikTok breakdowns, open Print / Save PDF ({{ fullPrintUrl }}).
    </p>
    <!-- Top bar & date controls -->
    <header class="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between print:hidden">
      <div class="flex items-start gap-3">
        <UButton
          :to="data?.links.overview || `/portal/analytics?startDate=${startDate}&endDate=${endDate}&metric=leads`"
          variant="ghost"
          color="neutral"
          icon="i-lucide-arrow-left"
          size="sm"
          aria-label="Back to analytics overview"
        />
        <div>
          <h1 class="text-2xl font-bold text-default">
            Full Client Report
          </h1>
          <p class="mt-1 text-sm text-muted">
            Monthly summary, channel detail, website shoppers &amp; attribution, Auction Insights, Benchmarks &amp; Glossary, and Google Ads conversion definitions for this dealer.
          </p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <UPopover>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-calendar"
            aria-label="Start date"
            class="w-36 justify-start font-normal"
          >
            {{ formatDate(startDate) || 'Start date' }}
          </UButton>
          <template #content>
            <UCalendar v-model="startDateModel" class="p-2" />
          </template>
        </UPopover>
        <span class="text-sm text-muted">to</span>
        <UPopover>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-calendar"
            aria-label="End date"
            class="w-36 justify-start font-normal"
          >
            {{ formatDate(endDate) || 'End date' }}
          </UButton>
          <template #content>
            <UCalendar v-model="endDateModel" class="p-2" />
          </template>
        </UPopover>
        <div class="flex items-center gap-1">
          <UButton
            v-for="preset in datePresets"
            :key="preset.value"
            :label="preset.label"
            size="xs"
            variant="ghost"
            color="neutral"
            @click="setPreset(preset.value)"
          />
        </div>
        <ClientsClientReportLinkButton
          v-if="reportLinkClientId"
          :client-id="reportLinkClientId"
          :current-range="{ startDate, endDate }"
        />
        <UButton
          :to="fullPrintUrl"
          label="Print / Save PDF"
          icon="i-lucide-printer"
          variant="outline"
          color="neutral"
          size="sm"
          :disabled="status !== 'success' || !data"
        />
        <UButton
          :to="visualPrintUrl"
          label="Visual report"
          icon="i-lucide-chart-column"
          variant="outline"
          color="neutral"
          size="sm"
          :disabled="status !== 'success' || !data"
        />
      </div>
    </header>

    <!-- Date-preserving channel navigation strip -->
    <nav aria-label="Dealer channel reports" class="flex flex-wrap items-center gap-2 rounded-lg border border-default bg-elevated/30 p-3 print:hidden">
      <span class="text-xs font-medium text-muted mr-1">Channel views ({{ startDate }} – {{ endDate }}):</span>
      <UButton
        v-for="item in quickChannelLinks"
        :key="item.label"
        :to="item.to"
        :label="item.label"
        :icon="item.icon"
        variant="outline"
        color="neutral"
        size="xs"
      />
    </nav>

    <!-- Loading / Error -->
    <div v-if="status === 'pending' && !data" class="space-y-4">
      <USkeleton class="h-44 w-full rounded-lg" />
      <USkeleton class="h-40 w-full rounded-lg" />
      <USkeleton class="h-48 w-full rounded-lg" />
    </div>

    <UAlert
      v-else-if="error"
      color="warning"
      variant="subtle"
      title="Client report could not be loaded"
      :description="error.statusMessage || 'Try refreshing the report.'"
    >
      <template #actions>
        <UButton
          label="Retry"
          variant="outline"
          size="xs"
          @click="refresh()"
        />
      </template>
    </UAlert>

    <template v-else-if="data">
      <PortalClientReportFirstPage
        v-if="firstPage"
        :model="firstPage"
        :logo="data.cover.clientLogo"
        :websites="data.cover.websites.map(w => w.url)"
        :insight-pending="searchDelivered && (keywordStatus === 'pending' || keywordStatus === 'idle')"
      />

      <PortalClientReportCover
        :cover="data.cover"
        :channel-summaries="data.channelSummaries.filter(ch => ch.available)"
        :template-pages="data.templatePages.filter(item => item.pageNumber === 1 || item.pageNumber >= 8 || (item.status === 'ready') || (item.pageNumber === 5 && searchDelivered))"
        :overview-route="data.links.overview"
        :summary-csv-url="csvUrl('summary')"
      />

      <PortalClientReportFirstPartyActivity
        v-if="firstPartyModel"
        :model="firstPartyModel"
        :start-date="startDate"
        :end-date="endDate"
      />
      <UAlert
        v-else-if="firstPartyError"
        color="neutral"
        variant="subtle"
        icon="i-lucide-circle-alert"
        title="Website shoppers & campaign attribution could not be loaded"
        description="The rest of this report is unaffected."
      >
        <template #actions>
          <UButton
            label="Retry"
            variant="outline"
            size="xs"
            @click="refreshFirstParty()"
          />
        </template>
      </UAlert>
      <USkeleton v-else class="h-72 w-full rounded-lg" />

      <PortalClientReportAuctionInsights
        v-if="searchDelivered"
        :data="data.auctionInsights"
        :google-ads-route="data.links.googleAds"
        :start-date="startDate"
        :end-date="endDate"
      />

      <PortalClientReportBenchmarksGlossary
        :benchmarks="data.benchmarks"
        :glossary="data.glossary"
        :glossary-csv-url="csvUrl('glossary')"
      />

      <PortalClientReportConversionDefinitions
        :data="data.conversionDefinitions"
        :start-date="startDate"
        :end-date="endDate"
        :csv-url="csvUrl('conversionActions')"
        :google-ads-route="data.links.googleAds"
      />
    </template>
  </div>
</template>

<style>
@media print {
  @page { size: A4 landscape; margin: 12mm; }
  body:has(.client-report-print-target) :not(:has(.client-report-print-target), .client-report-print-target, .client-report-print-target *) {
    display: none !important;
  }
  body:has(.client-report-print-target), body :has(.client-report-print-target) {
    display: block !important;
    position: static !important;
    height: auto !important;
    max-height: none !important;
    overflow: visible !important;
    width: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    background: white !important;
  }
  .client-report-print-target { font-size: 9pt; }
  .client-report-print-target button { display: none !important; }
  .client-report-print-target section { break-inside: avoid; border-color: #ccd3d8 !important; }
  .client-report-print-target, .client-report-print-target * {
    color: #18212a !important;
    background-color: transparent !important;
    border-color: #ccd3d8 !important;
  }
  .client-report-print-target table { table-layout: fixed; font-size: 8pt; width: 100%; }
  .client-report-print-target :is(th, td) {
    padding: 4pt 2pt !important;
    white-space: normal !important;
    overflow-wrap: anywhere;
    font-size: 8pt;
  }
  .client-report-print-target tr { break-inside: avoid; }
}
</style>
