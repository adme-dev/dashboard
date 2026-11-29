<script setup lang="ts">
const props = defineProps<{ startDate: string, endDate: string }>()

const reportUrl = '/api/portal/analytics/gbp-report'
const searchTermsUrl = '/api/portal/analytics/gbp-search-terms'
const storedLevels = ['Total', 'Location', 'Day'] as const
const selectedLocation = ref<string>('all')

const query = computed(() => ({
  startDate: props.startDate,
  endDate: props.endDate,
  ...(selectedLocation.value !== 'all' ? { locationId: selectedLocation.value } : {})
}))

function exportUrl(level: typeof storedLevels[number]) {
  return reportUrl + '?' + new URLSearchParams({ ...query.value, level, format: 'csv' })
}

const searchTermsExportUrl = computed(() =>
  searchTermsUrl + '?' + new URLSearchParams({ ...query.value, format: 'csv' })
)

const { user } = usePortalAuth()
const printing = ref(false)

async function printReport() {
  printing.value = true
  await nextTick()
  const reset = () => {
    window.removeEventListener('afterprint', reset)
    printing.value = false
  }
  window.addEventListener('afterprint', reset, { once: true })
  window.print()
  setTimeout(reset, 2000)
}

interface GbpRow {
  period: string
  start: string
  end: string
  level: 'Total' | 'Location' | 'Day'
  locationId: string | null
  locationName: string | null
  day: string | null
  observedDays: number
  syncedAt: string | null
  searchDesktopImpressions: number | null
  searchMobileImpressions: number | null
  mapsDesktopImpressions: number | null
  mapsMobileImpressions: number | null
  totalImpressions: number | null
  websiteClicks: number | null
  callClicks: number | null
  directionRequests: number | null
  messages: number | null
  bookings: number | null
}

interface LocationSummary {
  socialAccountId: string
  locationId: string | null
  name: string
  address: string | null
  accountName: string | null
  isActive: boolean
  healthy: boolean
  lastError: string | null
  reviewRequired: boolean
  reviewReason: string | null
  hasRefreshToken: boolean
}

interface ReportResponse {
  rows: GbpRow[]
  locations: LocationSummary[]
  context: {
    performanceEnabled: boolean
    activeLocations: number
    healthyLocations: number
    reviewRequiredLocations: number
    selectedLocationId: string | null
    today: string
    timezone: string
    latestSync: {
      status: string
      reasonCode: string | null
      rowsUpserted: number
      requestedStartDate: string
      requestedEndDate: string
      providerFetchedAt: string | null
      completedAt: string
    } | null
    messagesAvailability: {
      status: 'reported' | 'deprecated_or_unavailable' | 'no_data'
      note: string
    }
  }
  unavailableMetrics: Array<{
    metric: string
    status: string
    reason: string
  }>
}

interface SearchTermsResponse {
  available: boolean
  reasonCode: string | null
  startMonth: string
  endMonth: string
  incomplete: boolean
  rows: Array<{
    locationId: string
    locationName: string
    startMonth: string
    endMonth: string
    keyword: string
    status: 'exact' | 'suppressed_below_threshold'
    impressions: number | null
    threshold: number | null
  }>
  notes: string[]
}

const { data, status, error, refresh } = await useFetch<ReportResponse>(reportUrl, { query })
const activeTab = ref<'Location' | 'Day' | 'searchTerms'>('Location')

const shouldLoadSearchTerms = computed(() => activeTab.value === 'searchTerms')
const {
  data: searchTermsData,
  status: searchTermsStatus,
  error: searchTermsError,
  execute: fetchSearchTerms
} = useFetch<SearchTermsResponse>(searchTermsUrl, {
  query,
  immediate: false,
  lazy: true,
  watch: false
})

watch([shouldLoadSearchTerms, query], ([load]) => {
  if (load) void fetchSearchTerms()
}, { immediate: true })

const numberFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
const numeric = (value: number | null | undefined) => value == null ? '—' : numberFmt.format(value)
const { fmtPercent } = useAnalytics()

const locationOptions = computed(() => [
  { label: 'All verified locations', value: 'all' },
  ...(data.value?.locations || [])
    .filter(l => l.isActive && l.locationId)
    .map(l => ({ label: l.name, value: l.locationId! }))
])

const totals = computed(() => (data.value?.rows || []).filter(r => r.level === 'Total'))
const selected = computed(() => totals.value.find(r => r.period === 'Selected'))
const previous = computed(() => totals.value.find(r => r.period === 'Previous period'))
const reportContext = computed(() => data.value?.context ?? null)

const metricColumns = [
  { accessorKey: 'searchDesktop', header: 'Search (Desktop)' },
  { accessorKey: 'searchMobile', header: 'Search (Mobile)' },
  { accessorKey: 'mapsDesktop', header: 'Maps (Desktop)' },
  { accessorKey: 'mapsMobile', header: 'Maps (Mobile)' },
  { accessorKey: 'websiteClicks', header: 'Website clicks' },
  { accessorKey: 'callClicks', header: 'Calls' },
  { accessorKey: 'directionRequests', header: 'Directions' },
  { accessorKey: 'messages', header: 'Messages' }
]

function displayRow(row: GbpRow, label: string) {
  return {
    label,
    searchDesktop: numeric(row.searchDesktopImpressions),
    searchMobile: numeric(row.searchMobileImpressions),
    mapsDesktop: numeric(row.mapsDesktopImpressions),
    mapsMobile: numeric(row.mapsMobileImpressions),
    websiteClicks: numeric(row.websiteClicks),
    callClicks: numeric(row.callClicks),
    directionRequests: numeric(row.directionRequests),
    messages: numeric(row.messages)
  }
}

const summaryRows = computed(() => {
  const periods = totals.value.map(r => displayRow(r, `${r.period} · ${r.start} – ${r.end}`))
  if (!selected.value || !previous.value) return periods
  type MetricKey = 'searchDesktopImpressions' | 'searchMobileImpressions' | 'mapsDesktopImpressions' | 'mapsMobileImpressions' | 'websiteClicks' | 'callClicks' | 'directionRequests' | 'messages'
  const delta = (key: MetricKey) => {
    const a = selected.value![key]
    const b = previous.value![key]
    if (a == null || b == null || b === 0) return '—'
    const change = (100 * (a - b)) / b
    return (change > 0 ? '+' : '') + fmtPercent(change)
  }
  return [
    ...periods,
    {
      label: 'Relative change',
      searchDesktop: delta('searchDesktopImpressions'),
      searchMobile: delta('searchMobileImpressions'),
      mapsDesktop: delta('mapsDesktopImpressions'),
      mapsMobile: delta('mapsMobileImpressions'),
      websiteClicks: delta('websiteClicks'),
      callClicks: delta('callClicks'),
      directionRequests: delta('directionRequests'),
      messages: delta('messages')
    }
  ]
})

function missingRanges(period: GbpRow) {
  const days = new Set((data.value?.rows || []).filter(r => r.period === period.period && r.level === 'Day').map(r => r.day))
  const ranges: { first: string, last: string }[] = []
  let gap = false
  for (let t = Date.parse(period.start); t <= Date.parse(period.end); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10)
    if (days.has(day)) {
      gap = false
    } else if (gap) {
      ranges[ranges.length - 1]!.last = day
    } else {
      ranges.push({ first: day, last: day })
      gap = true
    }
  }
  return ranges.map(r => r.first === r.last ? r.first : `${r.first} – ${r.last}`)
}

type TrendMetricKey = 'totalImpressions' | 'websiteClicks' | 'callClicks' | 'directionRequests'
const trendMetric = ref<TrendMetricKey>('totalImpressions')

function selectTrendMetric(next: TrendMetricKey) {
  trendMetric.value = next
}

function selectTab(next: 'Location' | 'Day' | 'searchTerms') {
  activeTab.value = next
}

function fetchErrorMessage(err: { data?: unknown, statusMessage?: string } | null | undefined): string | undefined {
  const payload = err?.data as { statusMessage?: string } | null | undefined
  return payload?.statusMessage || err?.statusMessage
}
const trends = computed(() => totals.value.filter(r => r.observedDays > 0).map((period) => {
  const daily = new Map((data.value?.rows || []).filter(r => r.level === 'Day' && r.period === period.period).map(r => [r.day, r]))
  const points = []
  for (let t = Date.parse(period.start); t <= Date.parse(period.end); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10)
    points.push({ date, value: daily.get(date)?.[trendMetric.value] ?? null, byPlatform: {} })
  }
  return { period, points }
}))
const sharedMax = computed(() => Math.max(0, ...trends.value.flatMap(t => t.points.map(p => p.value ?? 0))))

const detailRows = computed(() => (data.value?.rows || [])
  .filter(r => r.level === activeTab.value && r.period === 'Selected')
  .map(r => displayRow(r, r.locationName || r.day || 'Unidentified location')))

const searchTermColumns = [
  { accessorKey: 'locationName', header: 'Location' },
  { accessorKey: 'months', header: 'Months' },
  { accessorKey: 'keyword', header: 'Search term' },
  { accessorKey: 'status', header: 'Visibility' },
  { accessorKey: 'impressions', header: 'Impressions' },
  { accessorKey: 'threshold', header: 'Threshold bound' }
]

const searchTermTableRows = computed(() => (searchTermsData.value?.rows || []).map(row => ({
  locationName: row.locationName,
  months: row.startMonth === row.endMonth ? row.startMonth : `${row.startMonth} – ${row.endMonth}`,
  keyword: row.keyword,
  status: row.status === 'exact' ? 'Exact' : 'Suppressed (< threshold)',
  impressions: numeric(row.impressions),
  threshold: row.threshold == null ? '—' : `< ${numberFmt.format(row.threshold)}`
})))

const printReady = computed(() =>
  status.value === 'success'
  && (activeTab.value !== 'searchTerms' || searchTermsStatus.value === 'success')
)
</script>

<template>
  <section :class="{ 'gbp-report-print-target': printing }" class="space-y-4 rounded-lg border border-default p-4 sm:p-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="space-y-1">
        <h2 class="text-lg font-semibold">
          Google Business Profile report
        </h2>
        <p class="text-xs text-muted">
          Dealer-scoped location visibility, Search/Maps device split, clicks, calls, directions and monthly search terms.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2 print:hidden">
        <USelectMenu
          v-if="locationOptions.length > 2"
          v-model="selectedLocation"
          :items="locationOptions"
          value-key="value"
          size="sm"
          class="w-56"
        />
        <UButton
          v-for="level in storedLevels"
          :key="level"
          :to="exportUrl(level)"
          external
          :label="({ Total: 'Totals CSV', Location: 'Location CSV', Day: 'Daily CSV' })[level]"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          label="Print / Save PDF"
          icon="i-lucide-printer"
          variant="outline"
          size="sm"
          :disabled="!printReady"
          @click="printReport"
        />
      </div>
    </div>

    <h3 class="hidden print:block font-semibold">
      {{ user?.clientName }} · Google Business Profile · {{ startDate }} – {{ endDate }}
    </h3>

    <p v-if="status === 'pending'" class="text-sm text-muted" role="status">
      Loading Google Business Profile report…
    </p>

    <UAlert
      v-else-if="error"
      color="warning"
      title="Google Business Profile report unavailable"
      :description="error.statusMessage || 'Try loading the report again.'"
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
      <UAlert
        v-if="!reportContext?.performanceEnabled"
        color="warning"
        variant="subtle"
        title="GBP Performance API sync is not enabled in this environment"
        description="Connected locations are inventoried below, but stored daily GBP metrics and live monthly search terms require GOOGLE_BUSINESS_PERFORMANCE_ENABLED=true and verified Business Profile Performance API access."
      />
      <UAlert
        v-else-if="reportContext.activeLocations === 0"
        color="info"
        variant="subtle"
        title="No Google Business Profile location is linked to this dealer"
        description="Verify the dealer's Business Profile location mapping before comparing Search, Maps, calls, website clicks or directions."
      />
      <UAlert
        v-else-if="reportContext.reviewRequiredLocations > 0"
        color="warning"
        variant="subtle"
        :title="`${reportContext.reviewRequiredLocations} location mapping(s) flagged for review`"
        description="Confirm each location belongs to this dealer before signing off GBP figures."
      />

      <!-- Connected locations strip -->
      <div v-if="data.locations.length" class="space-y-2">
        <h3 class="text-sm font-medium text-default">
          Verified dealer locations ({{ reportContext?.activeLocations ?? 0 }} active)
        </h3>
        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <div
            v-for="loc in data.locations"
            :key="loc.socialAccountId"
            class="rounded-md border border-default bg-elevated/30 p-3 text-xs space-y-1"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium text-default truncate">{{ loc.name }}</span>
              <UBadge
                :color="loc.healthy && !loc.reviewRequired ? 'success' : 'warning'"
                variant="subtle"
                size="xs"
              >
                {{ !loc.isActive ? 'Inactive' : loc.reviewRequired ? 'Review needed' : loc.healthy ? 'Active' : 'Check connection' }}
              </UBadge>
            </div>
            <p v-if="loc.address" class="text-muted">
              {{ loc.address }}
            </p>
            <p class="text-muted">
              Location ID: {{ loc.locationId || 'Missing' }}
            </p>
            <p v-if="loc.lastError" class="text-warning">
              {{ loc.lastError }}
            </p>
          </div>
        </div>
      </div>

      <!-- Summary comparison table -->
      <UTable
        :columns="[{ accessorKey: 'label', header: 'Reporting period' }, ...metricColumns]"
        :data="summaryRows"
      />

      <!-- Coverage & provenance -->
      <div class="space-y-1 text-xs text-muted">
        <p v-for="r in totals" :key="r.period">
          {{ r.period }} · {{ r.observedDays }} day(s) with stored GBP metrics between {{ r.start }} and {{ r.end }}.
        </p>
        <p v-if="reportContext?.latestSync">
          Latest GBP sync: {{ reportContext.latestSync.status }}
          ({{ reportContext.latestSync.rowsUpserted }} rows, window {{ reportContext.latestSync.requestedStartDate }} – {{ reportContext.latestSync.requestedEndDate }}).
        </p>
        <p v-else-if="reportContext?.activeLocations">
          No GBP performance sync runs have been recorded yet for this dealer.
        </p>
        <template v-for="r in totals" :key="'gap-' + r.period">
          <p v-if="missingRanges(r).length">
            {{ r.period }} dates without stored GBP rows: {{ missingRanges(r).join(', ') }}.
          </p>
        </template>
        <p v-if="reportContext?.messagesAvailability">
          Messages availability: {{ reportContext.messagesAvailability.note }}
        </p>
      </div>

      <!-- Daily trend -->
      <div v-if="trends.length" class="space-y-2 print:break-inside-avoid">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="font-medium">
            Daily trend <span class="hidden print:inline">· {{ trendMetric }}</span>
          </h3>
          <UButton
            v-for="item in [
              { key: 'totalImpressions', label: 'Impressions' },
              { key: 'websiteClicks', label: 'Website clicks' },
              { key: 'callClicks', label: 'Calls' },
              { key: 'directionRequests', label: 'Directions' }
            ] as const"
            :key="item.key"
            :label="item.label"
            size="xs"
            :variant="trendMetric === item.key ? 'soft' : 'ghost'"
            :aria-pressed="trendMetric === item.key"
            @click="selectTrendMetric(item.key)"
          />
        </div>
        <div class="grid gap-4 lg:grid-cols-2">
          <div v-for="trend in trends" :key="trend.period.period" class="min-w-0">
            <p class="text-xs text-muted">
              {{ trend.period.start }} – {{ trend.period.end }}
            </p>
            <AnalyticsTrendChart
              :data="trend.points"
              metric="impressions"
              resolution="day"
              :scale-max="sharedMax"
            />
          </div>
        </div>
      </div>

      <!-- Breakdown tabs -->
      <div class="flex flex-wrap items-center gap-2 print:hidden">
        <UButton
          label="By location"
          :aria-pressed="activeTab === 'Location'"
          :variant="activeTab === 'Location' ? 'soft' : 'ghost'"
          size="sm"
          @click="selectTab('Location')"
        />
        <UButton
          label="By day"
          :aria-pressed="activeTab === 'Day'"
          :variant="activeTab === 'Day' ? 'soft' : 'ghost'"
          size="sm"
          @click="selectTab('Day')"
        />
        <UButton
          label="Monthly search terms"
          :aria-pressed="activeTab === 'searchTerms'"
          :variant="activeTab === 'searchTerms' ? 'soft' : 'ghost'"
          size="sm"
          @click="selectTab('searchTerms')"
        />
      </div>

      <!-- Monthly Search Terms panel -->
      <div v-if="activeTab === 'searchTerms'" class="space-y-3">
        <p v-if="searchTermsStatus === 'pending'" class="text-sm text-muted" role="status">
          Loading monthly GBP search terms…
        </p>
        <UAlert
          v-else-if="searchTermsError"
          color="warning"
          title="Monthly search terms unavailable"
          :description="fetchErrorMessage(searchTermsError)"
        />
        <template v-else-if="searchTermsData">
          <UAlert
            v-if="!searchTermsData.available"
            color="info"
            variant="subtle"
            title="Monthly search terms unavailable"
            :description="searchTermsData.notes.join(' ')"
          />
          <template v-else>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-xs text-muted">
                Source: live Google Business Profile Performance API (monthly grain {{ searchTermsData.startMonth }} – {{ searchTermsData.endMonth }}).
              </p>
              <UButton
                v-if="!searchTermsData.incomplete"
                :to="searchTermsExportUrl"
                external
                label="Search terms CSV"
                icon="i-lucide-download"
                variant="outline"
                color="neutral"
                size="sm"
                class="print:hidden"
              />
            </div>
            <UAlert
              v-if="searchTermsData.incomplete"
              color="warning"
              title="Some locations or pages could not be retrieved completely"
              description="Complete CSV export is paused until all connected locations respond without truncation."
            />
            <p v-for="note in searchTermsData.notes" :key="note" class="text-xs text-muted">
              {{ note }}
            </p>
            <UTable
              :columns="searchTermColumns"
              :data="searchTermTableRows"
              empty="No monthly search terms reported for this selection."
            />
          </template>
        </template>
      </div>

      <UTable
        v-else
        :columns="[{ accessorKey: 'label', header: activeTab }, ...metricColumns]"
        :data="detailRows"
        empty="No stored GBP daily metrics for this reporting period."
      />

      <!-- Unsupported & suppressed metrics disclosure -->
      <div class="rounded-md border border-default bg-elevated/20 p-3 space-y-2">
        <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">
          Unsupported, deprecated and suppressed GBP metrics
        </h3>
        <ul class="space-y-1 text-xs text-muted">
          <li v-for="item in data.unavailableMetrics" :key="item.metric">
            <span class="font-medium text-default">{{ item.metric }}:</span> {{ item.reason }}
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

<style>
@media print {
  body:has(.gbp-report-print-target) :not(:has(.gbp-report-print-target), .gbp-report-print-target, .gbp-report-print-target *) {
    display: none !important;
  }
  body:has(.gbp-report-print-target), body :has(.gbp-report-print-target) {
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
  .gbp-report-print-target { border: none; font-size: 9pt; }
  .gbp-report-print-target button { display: none !important; }
  .gbp-report-print-target, .gbp-report-print-target * {
    color: #18212a !important;
    background-color: transparent !important;
    border-color: #ccd3d8 !important;
  }
  .gbp-report-print-target table { table-layout: fixed; font-size: 8pt; width: 100%; }
  .gbp-report-print-target :is(th, td) {
    padding: 4pt 2pt !important;
    white-space: normal !important;
    overflow-wrap: anywhere;
    font-size: 8pt;
  }
  .gbp-report-print-target tr { break-inside: avoid; }
}
</style>
