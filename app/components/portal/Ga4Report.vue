<script setup lang="ts">
import type { Ga4DimensionKey } from './Ga4DimensionDetail.vue'

interface PublicGa4Property {
  propertyId: string
  displayName: string
  connectionStatus: string
  accountName: string | null
  dimensionSyncedAt: string | null
  lastSyncRunAt: string | null
  lastSyncSuccessAt: string | null
  lastSyncError: string | null
  timeZone?: string | null
  currencyCode?: string | null
}

interface Ga4PeriodSummaryRow {
  period: 'Selected' | 'Previous period'
  start: string
  end: string
  observedDays: number
  expectedDays: number
  missingDateRanges: string[]
  periodUniqueUsers: number | null
  periodUniqueUsersSource: string
  newUsers: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null
  avgSessionDuration: number | null
  screenPageViews: number | null
  keyEvents: number | null
  metricsSource: 'live_ga4' | 'stored_daily_channel' | 'no_data'
  latestChannelSyncAt: string | null
}

interface Ga4ChannelRow {
  channel: string
  observedDays: number | null
  periodUniqueUsers: number | null
  newUsers: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null
  avgSessionDuration: number | null
  screenPageViews: number | null
  keyEvents: number | null
  source: 'live_ga4' | 'stored_daily_channel'
}

interface Ga4DailyRow {
  day: string
  sessions: number
  dailyUsersSum: number
  newUsers: number
  engagedSessions: number
  engagementRate: number | null
  avgSessionDuration: number | null
  keyEvents: number
  syncedAt: string | null
}

interface Ga4ReportResponse {
  mapped: boolean
  scope: 'all' | 'paid_search'
  startDate: string
  endDate: string
  prevStart: string
  prevEnd: string
  isFullCalendarMonth: boolean
  timezone: string
  today: string
  provisional: boolean
  selectedPropertyId: string | null
  isMultiPropertyRollup: boolean
  properties: PublicGa4Property[]
  liveMetricsStatus: 'live' | 'multi_property_rollup' | 'inactive_connection' | 'unmapped' | 'unavailable'
  liveMetricsNotice: string | null
  prerequisites: string[]
  historyBounds: {
    minDate: string | null
    maxDate: string | null
    latestSyncedAt: string | null
  }
  totals: Ga4PeriodSummaryRow[]
  channels: Ga4ChannelRow[]
  daily: {
    selected: Ga4DailyRow[]
    previous: Ga4DailyRow[]
  }
}

const ALL_PROPERTIES_SENTINEL = '__all__'

const props = defineProps<{
  startDate: string
  endDate: string
  initialScope?: 'all' | 'paid_search'
}>()

const { user } = usePortalAuth()

const scopes = {
  all: 'Google Analytics 4',
  paid_search: 'Paid Search GA4'
} as const

type ScopeKey = keyof typeof scopes
type DetailTab = 'Channel' | 'Day' | 'events' | Ga4DimensionKey
type TrendMetricKey = 'sessions' | 'engagedSessions' | 'keyEvents' | 'dailyUsersSum'

const scope = ref<ScopeKey>(props.initialScope === 'paid_search' ? 'paid_search' : 'all')
const selectedProperty = ref<string>(ALL_PROPERTIES_SENTINEL)
const activeTab = ref<DetailTab>(scope.value === 'paid_search' ? 'pagePath' : 'Channel')

watch(() => props.initialScope, (next) => {
  if (next === 'all' || next === 'paid_search') {
    scope.value = next
  }
})
const trendMetric = ref<TrendMetricKey>('sessions')
const subDetailReady = ref(true)

function selectScope(next: ScopeKey) {
  scope.value = next
}

function selectTrendMetric(next: TrendMetricKey) {
  trendMetric.value = next
}

function selectTab(next: DetailTab) {
  activeTab.value = next
}

function fetchErrorMessage(err: { data?: unknown, statusMessage?: string } | null | undefined, fallback: string): string {
  const payload = err?.data as { statusMessage?: string } | null | undefined
  return payload?.statusMessage || err?.statusMessage || fallback
}

const activePropertyId = computed(() => {
  if (selectedProperty.value === ALL_PROPERTIES_SENTINEL) return undefined
  if ((data.value?.properties.length ?? 0) <= 1) return undefined
  return selectedProperty.value
})

const reportEndpoint = '/api/portal/analytics/ga4-report'

const reportQuery = computed(() => {
  const params: Record<string, string> = {
    startDate: props.startDate,
    endDate: props.endDate,
    scope: scope.value
  }
  if (activePropertyId.value) params.propertyId = activePropertyId.value
  return params
})

const { data, status, error, refresh } = await useFetch<Ga4ReportResponse>(reportEndpoint, {
  query: reportQuery
})

// Reset selection if mapped property list changes and no longer contains the chosen ID.
watch(
  () => data.value?.properties,
  (properties) => {
    if (!properties?.length || properties.length <= 1) {
      selectedProperty.value = ALL_PROPERTIES_SENTINEL
      return
    }
    if (
      selectedProperty.value !== ALL_PROPERTIES_SENTINEL
      && !properties.some(p => p.propertyId === selectedProperty.value)
    ) {
      selectedProperty.value = ALL_PROPERTIES_SENTINEL
    }
  },
  { immediate: true }
)

// Switch default tab cleanly between All Traffic (Channels) and Paid Search (Page paths & views).
watch(scope, (nextScope) => {
  if (nextScope === 'paid_search') {
    activeTab.value = 'pagePath'
  } else if (activeTab.value === 'pagePath') {
    activeTab.value = 'Channel'
  }
})

watch([activeTab, scope, selectedProperty, () => props.startDate, () => props.endDate], () => {
  subDetailReady.value = activeTab.value === 'Channel' || activeTab.value === 'Day'
})

const propertyOptions = computed(() => {
  const propsList = data.value?.properties || []
  if (propsList.length <= 1) return []
  return [
    { label: `All ${propsList.length} mapped properties (stored rollup)`, value: ALL_PROPERTIES_SENTINEL },
    ...propsList.map(p => ({
      label: `${p.displayName} (${p.propertyId})`,
      value: p.propertyId
    }))
  ]
})

const selectedPropertyRecord = computed(() => {
  const list = data.value?.properties || []
  if (!list.length) return null
  if (list.length === 1) return list[0]!
  if (selectedProperty.value === ALL_PROPERTIES_SENTINEL) return null
  return list.find(p => p.propertyId === selectedProperty.value) || null
})

function exportUrl(level: 'Total' | 'Channel' | 'Day') {
  const params = new URLSearchParams({
    ...reportQuery.value,
    level,
    format: 'csv'
  })
  return `${reportEndpoint}?${params.toString()}`
}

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

const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
const decimalFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })

function fmtInt(value: number | null | undefined): string {
  return value == null ? '—' : intFmt.format(Math.round(value))
}

function fmtDecimal(value: number | null | undefined): string {
  return value == null ? '—' : decimalFmt.format(value)
}

function fmtPct(value: number | null | undefined): string {
  return value == null ? '—' : `${value.toFixed(1)}%`
}

function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const total = Math.round(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`
}

function fmtTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-AU', {
    timeZone: data.value?.timezone || 'Australia/Brisbane',
    timeZoneName: 'short'
  })
}

const summaryColumns = [
  { accessorKey: 'label', header: 'Reporting period' },
  { accessorKey: 'periodUniqueUsers', header: 'Period-unique users' },
  { accessorKey: 'newUsers', header: 'New users' },
  { accessorKey: 'sessions', header: 'Sessions' },
  { accessorKey: 'engagedSessions', header: 'Engaged sessions' },
  { accessorKey: 'engagementRate', header: 'Engagement rate' },
  { accessorKey: 'avgSessionDuration', header: 'Avg. duration' },
  { accessorKey: 'screenPageViews', header: 'Views' },
  { accessorKey: 'keyEvents', header: 'Key events' }
]

const selectedPeriod = computed(() => data.value?.totals?.find(r => r.period === 'Selected') || null)
const previousPeriod = computed(() => data.value?.totals?.find(r => r.period === 'Previous period') || null)

function formatSummaryRow(row: Ga4PeriodSummaryRow) {
  return {
    label: `${row.period} · ${row.start} – ${row.end}`,
    periodUniqueUsers: fmtInt(row.periodUniqueUsers),
    newUsers: fmtInt(row.newUsers),
    sessions: fmtInt(row.sessions),
    engagedSessions: fmtInt(row.engagedSessions),
    engagementRate: fmtPct(row.engagementRate),
    avgSessionDuration: fmtDuration(row.avgSessionDuration),
    screenPageViews: fmtInt(row.screenPageViews),
    keyEvents: fmtDecimal(row.keyEvents)
  }
}

function deltaPct(curr: number | null | undefined, prev: number | null | undefined): string {
  if (curr == null || prev == null || prev === 0) return '—'
  const change = ((curr - prev) / prev) * 100
  return `${change > 0 ? '+' : ''}${change.toFixed(1)}%`
}

const summaryRows = computed(() => {
  const rows = (data.value?.totals || []).map(formatSummaryRow)
  if (!selectedPeriod.value || !previousPeriod.value) return rows
  const c = selectedPeriod.value
  const p = previousPeriod.value
  return [
    ...rows,
    {
      label: 'Relative change',
      periodUniqueUsers: deltaPct(c.periodUniqueUsers, p.periodUniqueUsers),
      newUsers: deltaPct(c.newUsers, p.newUsers),
      sessions: deltaPct(c.sessions, p.sessions),
      engagedSessions: deltaPct(c.engagedSessions, p.engagedSessions),
      engagementRate: deltaPct(c.engagementRate, p.engagementRate),
      avgSessionDuration: deltaPct(c.avgSessionDuration, p.avgSessionDuration),
      screenPageViews: deltaPct(c.screenPageViews, p.screenPageViews),
      keyEvents: deltaPct(c.keyEvents, p.keyEvents)
    }
  ]
})

function enumerateIsoDays(start: string, end: string): string[] {
  const list: string[] = []
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000) {
    list.push(new Date(t).toISOString().slice(0, 10))
  }
  return list
}

const trendMetricLabels: Record<typeof trendMetric.value, string> = {
  sessions: 'Sessions',
  engagedSessions: 'Engaged sessions',
  keyEvents: 'Key events',
  dailyUsersSum: 'Daily users (not unique)'
}

const trendCharts = computed(() => {
  if (!data.value?.totals?.length) return []
  return data.value.totals
    .filter(p => p.observedDays > 0)
    .map((period) => {
      const sourceDaily = period.period === 'Selected'
        ? data.value!.daily.selected
        : data.value!.daily.previous
      const byDay = new Map<string, Ga4DailyRow>(sourceDaily.map(r => [r.day, r]))
      const points = enumerateIsoDays(period.start, period.end).map(date => ({
        date,
        value: byDay.get(date)?.[trendMetric.value] ?? null,
        byPlatform: {}
      }))
      return { period, points }
    })
})

const sharedTrendMax = computed(() =>
  Math.max(0, ...trendCharts.value.flatMap(t => t.points.map(p => p.value ?? 0)))
)

const channelColumns = [
  { accessorKey: 'channel', header: 'Channel group' },
  { accessorKey: 'periodUniqueUsers', header: 'Period-unique users' },
  { accessorKey: 'newUsers', header: 'New users' },
  { accessorKey: 'sessions', header: 'Sessions' },
  { accessorKey: 'engagedSessions', header: 'Engaged sessions' },
  { accessorKey: 'engagementRate', header: 'Engagement rate' },
  { accessorKey: 'avgSessionDuration', header: 'Avg. duration' },
  { accessorKey: 'screenPageViews', header: 'Views' },
  { accessorKey: 'keyEvents', header: 'Key events' }
]

const channelRows = computed(() =>
  (data.value?.channels || []).map(row => ({
    channel: row.channel,
    periodUniqueUsers: fmtInt(row.periodUniqueUsers),
    newUsers: fmtInt(row.newUsers),
    sessions: fmtInt(row.sessions),
    engagedSessions: fmtInt(row.engagedSessions),
    engagementRate: fmtPct(row.engagementRate),
    avgSessionDuration: fmtDuration(row.avgSessionDuration),
    screenPageViews: fmtInt(row.screenPageViews),
    keyEvents: fmtDecimal(row.keyEvents)
  }))
)

const dailyColumns = [
  { accessorKey: 'day', header: 'Day' },
  { accessorKey: 'coverage', header: 'Coverage' },
  { accessorKey: 'sessions', header: 'Sessions' },
  { accessorKey: 'dailyUsersSum', header: 'Daily users (not unique)' },
  { accessorKey: 'newUsers', header: 'New users' },
  { accessorKey: 'engagedSessions', header: 'Engaged sessions' },
  { accessorKey: 'engagementRate', header: 'Engagement rate' },
  { accessorKey: 'avgSessionDuration', header: 'Avg. duration' },
  { accessorKey: 'keyEvents', header: 'Key events' }
]

const dailyRows = computed(() => {
  if (!data.value?.mapped) return []
  const byDay = new Map<string, Ga4DailyRow>((data.value.daily.selected || []).map(r => [r.day, r]))
  return enumerateIsoDays(props.startDate, props.endDate).map((day) => {
    const row = byDay.get(day)
    return {
      day,
      coverage: row ? 'Stored GA4 rows' : 'No stored rows',
      sessions: row ? fmtInt(row.sessions) : '—',
      dailyUsersSum: row ? fmtInt(row.dailyUsersSum) : '—',
      newUsers: row ? fmtInt(row.newUsers) : '—',
      engagedSessions: row ? fmtInt(row.engagedSessions) : '—',
      engagementRate: row ? fmtPct(row.engagementRate) : '—',
      avgSessionDuration: row ? fmtDuration(row.avgSessionDuration) : '—',
      keyEvents: row ? fmtDecimal(row.keyEvents) : '—'
    }
  })
})

const detailTabs = computed<Array<{ key: DetailTab, label: string }>>(() => {
  if (scope.value === 'paid_search') {
    return [
      { key: 'pagePath', label: 'Page paths & views' },
      { key: 'campaign', label: 'Campaigns' },
      { key: 'landingPage', label: 'Landing pages' },
      { key: 'sourceMedium', label: 'Source / Medium' },
      { key: 'device', label: 'Devices' },
      { key: 'events', label: 'Events & definitions' },
      { key: 'Day', label: 'By day' }
    ]
  }
  return [
    { key: 'Channel', label: 'Channels' },
    { key: 'pagePath', label: 'Page paths & views' },
    { key: 'sourceMedium', label: 'Source / Medium' },
    { key: 'campaign', label: 'Campaigns' },
    { key: 'landingPage', label: 'Landing pages' },
    { key: 'device', label: 'Devices' },
    { key: 'country', label: 'Countries' },
    { key: 'events', label: 'Events & definitions' },
    { key: 'Day', label: 'By day' }
  ]
})

const isDimensionTab = computed(() =>
  ['pagePath', 'sourceMedium', 'campaign', 'landingPage', 'device', 'country'].includes(activeTab.value)
)

function handleSelectProperty(propertyId: string) {
  selectedProperty.value = propertyId
}
</script>

<template>
  <section
    :class="{ 'ga4-report-print-target': printing }"
    class="space-y-4 rounded-lg border border-default p-4 sm:p-6"
  >
    <!-- Header + exports -->
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-lg font-semibold text-default">
            {{ scopes[scope] }} client report
          </h2>
          <UBadge
            v-if="selectedPropertyRecord"
            color="neutral"
            variant="subtle"
            size="sm"
          >
            {{ selectedPropertyRecord.displayName }} · {{ selectedPropertyRecord.propertyId }}
          </UBadge>
          <UBadge
            v-else-if="data?.isMultiPropertyRollup"
            color="warning"
            variant="subtle"
            size="sm"
          >
            {{ data.properties.length }} mapped properties
          </UBadge>
        </div>
        <p class="mt-1 text-xs text-muted">
          {{ scope === 'paid_search'
            ? 'Filtered to GA4 sessionDefaultChannelGroup = Paid Search, including ranked paid-search page paths and views.'
            : 'Dealer-scoped GA4 traffic, period-unique users, acquisition dimensions and event definitions.' }}
        </p>
      </div>

      <div v-if="data?.mapped" class="flex flex-wrap gap-2 print:hidden">
        <UButton
          :to="exportUrl('Total')"
          external
          label="Totals CSV"
          icon="i-lucide-download"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          v-if="scope === 'all'"
          :to="exportUrl('Channel')"
          external
          label="Channels CSV"
          icon="i-lucide-download"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          :to="exportUrl('Day')"
          external
          label="Daily CSV"
          icon="i-lucide-download"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          label="Print / Save PDF"
          icon="i-lucide-printer"
          variant="outline"
          color="neutral"
          size="sm"
          :disabled="status !== 'success' || !subDetailReady"
          @click="printReport"
        />
      </div>
    </div>

    <h3 class="hidden print:block text-sm font-semibold">
      {{ user?.clientName }} · {{ scopes[scope] }} · {{ startDate }} – {{ endDate }}
      <span v-if="selectedPropertyRecord"> · {{ selectedPropertyRecord.displayName }} ({{ selectedPropertyRecord.propertyId }})</span>
    </h3>

    <!-- Scope toggle + multi-property selector -->
    <div class="flex flex-wrap items-center justify-between gap-3 print:hidden">
      <div class="flex flex-wrap gap-2">
        <UButton
          v-for="(label, key) in scopes"
          :key="key"
          :label="label"
          :aria-pressed="scope === key"
          :variant="scope === key ? 'solid' : 'outline'"
          :color="scope === key ? 'primary' : 'neutral'"
          size="sm"
          @click="selectScope(key)"
        />
      </div>

      <div v-if="propertyOptions.length" class="flex items-center gap-2">
        <span class="text-xs text-muted">GA4 property</span>
        <USelectMenu
          v-model="selectedProperty"
          :items="propertyOptions"
          value-key="value"
          size="sm"
          class="w-72"
        />
      </div>
    </div>

    <!-- Loading / error / unmapped -->
    <div v-if="status === 'pending' && !data" class="space-y-3">
      <USkeleton class="h-28 w-full rounded-lg" />
      <USkeleton class="h-44 w-full rounded-lg" />
    </div>

    <UAlert
      v-else-if="error"
      color="warning"
      variant="subtle"
      title="GA4 report unavailable"
      :description="fetchErrorMessage(error, 'Try refreshing the report.')"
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

    <UAlert
      v-else-if="data && !data.mapped"
      color="warning"
      variant="subtle"
      title="No GA4 property mapped for this dealer"
    >
      <template #description>
        <p class="text-sm">
          GA4 reporting stays blank until this dealer’s production GA4 property is connected and mapped.
        </p>
        <ul class="mt-2 list-disc pl-5 space-y-1 text-xs">
          <li v-for="step in data.prerequisites" :key="step">
            {{ step }}
          </li>
        </ul>
      </template>
    </UAlert>

    <template v-else-if="data">
      <!-- Live-metrics / multi-property notice -->
      <UAlert
        v-if="data.liveMetricsNotice"
        :color="data.isMultiPropertyRollup ? 'info' : 'warning'"
        variant="subtle"
        :title="data.isMultiPropertyRollup ? 'Multiple GA4 properties mapped' : 'Live GA4 period aggregate unavailable'"
        :description="data.liveMetricsNotice"
      />

      <!-- Period summary comparison table -->
      <UTable :columns="summaryColumns" :data="summaryRows" />

      <!-- Coverage, provenance & freshness details -->
      <div class="space-y-1 text-xs text-muted">
        <p v-for="period in data.totals" :key="period.period">
          {{ period.period }} ({{ period.start }} – {{ period.end }}): {{ period.observedDays }} of {{ period.expectedDays }} days with stored daily GA4 rows.
          <span v-if="period.missingDateRanges.length">
            Dates without stored rows: {{ period.missingDateRanges.join(', ') }}.
          </span>
        </p>
        <p v-if="selectedPeriod?.periodUniqueUsersSource === 'live_ga4_period_aggregate'">
          Period-unique users and views come directly from the GA4 Data API period aggregate (not summed from daily user counts).
        </p>
        <p v-if="selectedPropertyRecord?.timeZone">
          GA4 property timezone: {{ selectedPropertyRecord.timeZone }}<span v-if="selectedPropertyRecord.currencyCode"> · Currency: {{ selectedPropertyRecord.currencyCode }}</span> · Dealer reporting timezone: {{ data.timezone }}.
        </p>
        <p v-if="data.historyBounds.latestSyncedAt || selectedPropertyRecord?.dimensionSyncedAt">
          <span v-if="data.historyBounds.latestSyncedAt">
            Latest stored GA4 channel sync: {{ fmtTimestamp(data.historyBounds.latestSyncedAt) }}.
          </span>
          <span v-if="selectedPropertyRecord?.dimensionSyncedAt">
            Latest stored GA4 dimension sync: {{ fmtTimestamp(selectedPropertyRecord.dimensionSyncedAt) }}.
          </span>
          <span v-if="data.historyBounds.minDate && data.historyBounds.maxDate">
            Stored GA4 history covers {{ data.historyBounds.minDate }} to {{ data.historyBounds.maxDate }}.
          </span>
        </p>
        <p v-if="data.provisional">
          Today’s figures are provisional; GA4 can reprocess recent activity for up to 48 hours.
        </p>
      </div>

      <!-- Daily trend charts (shared Y scale) -->
      <div v-if="trendCharts.length" class="space-y-2 print:break-inside-avoid">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-sm font-medium text-default">
            Daily trend <span class="hidden print:inline">· {{ trendMetricLabels[trendMetric] }}</span>
          </h3>
          <UButton
            v-for="(label, key) in trendMetricLabels"
            :key="key"
            :label="label"
            size="xs"
            :variant="trendMetric === key ? 'soft' : 'ghost'"
            :color="trendMetric === key ? 'primary' : 'neutral'"
            :aria-pressed="trendMetric === key"
            class="print:hidden"
            @click="selectTrendMetric(key)"
          />
        </div>
        <div class="grid gap-4 lg:grid-cols-2">
          <div v-for="chart in trendCharts" :key="chart.period.period" class="min-w-0">
            <p class="text-xs text-muted mb-1">
              {{ chart.period.period }} · {{ chart.period.start }} – {{ chart.period.end }}
            </p>
            <AnalyticsTrendChart
              :data="chart.points"
              :metric="trendMetric"
              resolution="day"
              :scale-max="sharedTrendMax"
            />
          </div>
        </div>
      </div>

      <!-- Detail tabs -->
      <div class="flex flex-wrap gap-1 border-b border-default pb-2 print:hidden">
        <UButton
          v-for="tab in detailTabs"
          :key="tab.key"
          :label="tab.label"
          :aria-pressed="activeTab === tab.key"
          :variant="activeTab === tab.key ? 'soft' : 'ghost'"
          :color="activeTab === tab.key ? 'primary' : 'neutral'"
          size="xs"
          @click="selectTab(tab.key)"
        />
      </div>

      <h3 class="hidden print:block text-sm font-medium">
        {{ detailTabs.find(t => t.key === activeTab)?.label }}
      </h3>

      <!-- Active detail panel -->
      <UTable
        v-if="activeTab === 'Channel'"
        :columns="channelColumns"
        :data="channelRows"
        empty="No GA4 channel rows recorded for this reporting period."
      />

      <UTable
        v-else-if="activeTab === 'Day'"
        :columns="dailyColumns"
        :data="dailyRows"
        empty="No daily GA4 rows recorded for this reporting period."
      />

      <PortalGa4EventsCoverage
        v-else-if="activeTab === 'events'"
        :start-date="startDate"
        :end-date="endDate"
        :scope="scope"
        :property-id="activePropertyId"
        @ready="subDetailReady = $event"
        @select-property="handleSelectProperty"
      />

      <PortalGa4DimensionDetail
        v-else-if="isDimensionTab"
        :start-date="startDate"
        :end-date="endDate"
        :scope="scope"
        :dimension="activeTab as Ga4DimensionKey"
        :property-id="activePropertyId"
        @ready="subDetailReady = $event"
        @select-property="handleSelectProperty"
      />
    </template>
  </section>
</template>

<style>
@media print {
  body:has(.ga4-report-print-target) :not(:has(.ga4-report-print-target), .ga4-report-print-target, .ga4-report-print-target *) {
    display: none !important;
  }
  body:has(.ga4-report-print-target), body :has(.ga4-report-print-target) {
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
  .ga4-report-print-target { border: none; font-size: 9pt; }
  .ga4-report-print-target button { display: none !important; }
  .ga4-report-print-target, .ga4-report-print-target * {
    color: #18212a !important;
    background-color: transparent !important;
    border-color: #ccd3d8 !important;
  }
  .ga4-report-print-target table { table-layout: fixed; font-size: 8pt; width: 100%; }
  .ga4-report-print-target :is(th, td) {
    padding: 4pt 2pt !important;
    white-space: normal !important;
    overflow-wrap: anywhere;
    font-size: 8pt;
  }
  .ga4-report-print-target tr { break-inside: avoid; }
}
</style>
