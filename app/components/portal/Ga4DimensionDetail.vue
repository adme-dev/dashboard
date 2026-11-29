<script setup lang="ts">
export type Ga4DimensionKey = 'pagePath' | 'sourceMedium' | 'campaign' | 'landingPage' | 'device' | 'country'

interface PropertyOption {
  propertyId: string
  displayName: string
}

interface DimensionRow {
  rank: number
  dimensionValue: string
  screenPageViews: number | null
  periodUniqueUsers: number | null
  newUsers: number | null
  sessions: number | null
  engagedSessions: number | null
  engagementRate: number | null
  avgSessionDuration: number | null
  keyEvents: number | null
  observedDays: number | null
}

interface DimensionResponse {
  mapped: boolean
  dimension: Ga4DimensionKey
  dimensionLabel: string
  scope: 'all' | 'paid_search'
  startDate: string
  endDate: string
  source: 'live_ga4' | 'stored_ga4_daily_dimension' | 'select_single_property' | 'unmapped' | 'unavailable'
  requiresSingleProperty: boolean
  incomplete: boolean
  truncated: boolean
  totalRows: number
  matchedRows: number
  page: number
  pageSize: number
  totalPages: number
  notice: string | null
  prerequisites: string[]
  properties: PropertyOption[]
  rows: DimensionRow[]
}

const props = defineProps<{
  startDate: string
  endDate: string
  scope: 'all' | 'paid_search'
  dimension: Ga4DimensionKey
  propertyId?: string | null
}>()

const emit = defineEmits<{
  ready: [boolean]
  selectProperty: [string]
}>()

const searchInput = ref('')
const debouncedSearch = ref('')
const page = ref(1)
const pageSize = ref(25)

let searchTimer: ReturnType<typeof setTimeout> | null = null
watch(searchInput, (value) => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    debouncedSearch.value = value.trim()
    page.value = 1
  }, 250)
})

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})

watch([() => props.startDate, () => props.endDate, () => props.scope, () => props.dimension, () => props.propertyId, pageSize], () => {
  page.value = 1
})

const pageSizeOptions = [
  { label: '10 / page', value: 10 },
  { label: '25 / page', value: 25 },
  { label: '50 / page', value: 50 },
  { label: '100 / page', value: 100 }
]

const endpoint = '/api/portal/analytics/ga4-dimensions'

function fetchErrorMessage(err: { data?: unknown, statusMessage?: string } | null | undefined, fallback: string): string {
  const payload = err?.data as { statusMessage?: string } | null | undefined
  return payload?.statusMessage || err?.statusMessage || fallback
}

const query = computed(() => {
  const params: Record<string, string | number> = {
    startDate: props.startDate,
    endDate: props.endDate,
    scope: props.scope,
    dimension: props.dimension,
    page: page.value,
    pageSize: pageSize.value
  }
  if (props.propertyId) params.propertyId = props.propertyId
  if (debouncedSearch.value) params.search = debouncedSearch.value
  return params
})

const exportUrl = computed(() => {
  const params = new URLSearchParams({
    startDate: props.startDate,
    endDate: props.endDate,
    scope: props.scope,
    dimension: props.dimension,
    format: 'csv'
  })
  if (props.propertyId) params.set('propertyId', props.propertyId)
  if (debouncedSearch.value) params.set('search', debouncedSearch.value)
  return `${endpoint}?${params.toString()}`
})

const { data, status, error, refresh } = await useFetch<DimensionResponse>(endpoint, {
  query,
  lazy: true
})

watch([status, data], () => {
  const ready = status.value === 'success'
    && Boolean(data.value)
    && !data.value?.requiresSingleProperty
    && data.value?.source !== 'unavailable'
  emit('ready', ready)
}, { immediate: true })

const numberFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })

function fmtCount(value: number | null): string {
  return value == null ? '—' : intFmt.format(Math.round(value))
}

function fmtKeyEvents(value: number | null): string {
  return value == null ? '—' : numberFmt.format(value)
}

function fmtRate(value: number | null): string {
  return value == null ? '—' : `${value.toFixed(1)}%`
}

function fmtDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const total = Math.round(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`
}

const isPagePath = computed(() => props.dimension === 'pagePath')

const columns = computed(() => {
  const label = data.value?.dimensionLabel || (isPagePath.value ? 'Page path' : 'Dimension')
  if (isPagePath.value) {
    return [
      { accessorKey: 'rank', header: '#' },
      { accessorKey: 'dimensionValue', header: label },
      { accessorKey: 'screenPageViews', header: 'Views' },
      { accessorKey: 'periodUniqueUsers', header: 'Period-unique users' },
      { accessorKey: 'sessions', header: 'Sessions' },
      { accessorKey: 'engagedSessions', header: 'Engaged sessions' },
      { accessorKey: 'engagementRate', header: 'Engagement rate' },
      { accessorKey: 'avgSessionDuration', header: 'Avg. duration' },
      { accessorKey: 'keyEvents', header: 'Key events' }
    ]
  }
  return [
    { accessorKey: 'rank', header: '#' },
    { accessorKey: 'dimensionValue', header: label },
    { accessorKey: 'sessions', header: 'Sessions' },
    { accessorKey: 'periodUniqueUsers', header: 'Period-unique users' },
    { accessorKey: 'newUsers', header: 'New users' },
    { accessorKey: 'engagedSessions', header: 'Engaged sessions' },
    { accessorKey: 'engagementRate', header: 'Engagement rate' },
    { accessorKey: 'avgSessionDuration', header: 'Avg. duration' },
    { accessorKey: 'screenPageViews', header: 'Views' },
    { accessorKey: 'keyEvents', header: 'Key events' }
  ]
})

const tableRows = computed(() =>
  (data.value?.rows || []).map(row => ({
    rank: row.rank,
    dimensionValue: row.dimensionValue,
    screenPageViews: fmtCount(row.screenPageViews),
    periodUniqueUsers: fmtCount(row.periodUniqueUsers),
    newUsers: fmtCount(row.newUsers),
    sessions: fmtCount(row.sessions),
    engagedSessions: fmtCount(row.engagedSessions),
    engagementRate: fmtRate(row.engagementRate),
    avgSessionDuration: fmtDuration(row.avgSessionDuration),
    keyEvents: fmtKeyEvents(row.keyEvents)
  }))
)

const canExportCsv = computed(() =>
  Boolean(data.value?.mapped)
  && !data.value?.requiresSingleProperty
  && data.value?.source !== 'unavailable'
  && !(data.value?.incomplete && (isPagePath.value || props.scope === 'paid_search'))
)

const sourceBadge = computed(() => {
  switch (data.value?.source) {
    case 'live_ga4':
      return { label: 'Live GA4 Data API', color: 'success' as const }
    case 'stored_ga4_daily_dimension':
      return { label: 'Stored daily GA4', color: 'neutral' as const }
    case 'select_single_property':
      return { label: 'Select property', color: 'warning' as const }
    default:
      return { label: 'Unavailable', color: 'warning' as const }
  }
})

const rangeSummary = computed(() => {
  if (!data.value || !data.value.matchedRows) return null
  const start = (data.value.page - 1) * data.value.pageSize + 1
  const end = Math.min(data.value.matchedRows, start + data.value.rows.length - 1)
  return `Showing ${start}–${end} of ${intFmt.format(data.value.matchedRows)} matched rows`
    + (data.value.totalRows > data.value.matchedRows && !debouncedSearch.value
      ? ` (${intFmt.format(data.value.totalRows)} total in GA4)`
      : '')
})
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2 print:hidden">
      <div class="flex flex-wrap items-center gap-2">
        <UInput
          v-model="searchInput"
          :placeholder="isPagePath ? 'Filter page paths…' : 'Filter rows…'"
          icon="i-lucide-search"
          size="sm"
          class="w-60"
        />
        <USelectMenu
          v-model="pageSize"
          :items="pageSizeOptions"
          value-key="value"
          size="sm"
          class="w-28"
        />
        <UBadge
          v-if="data"
          :color="sourceBadge.color"
          variant="subtle"
          size="sm"
        >
          {{ sourceBadge.label }}
        </UBadge>
      </div>

      <div class="flex items-center gap-2">
        <UButton
          v-if="canExportCsv"
          :to="exportUrl"
          external
          label="Export dimension CSV"
          icon="i-lucide-download"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          icon="i-lucide-refresh-cw"
          variant="ghost"
          color="neutral"
          size="sm"
          aria-label="Refresh dimension rows"
          :loading="status === 'pending'"
          @click="refresh()"
        />
      </div>
    </div>

    <div v-if="status === 'pending' && !data" class="space-y-2">
      <USkeleton v-for="i in 5" :key="i" class="h-10 w-full rounded" />
    </div>

    <UAlert
      v-else-if="error"
      color="warning"
      variant="subtle"
      title="GA4 dimension detail unavailable"
      :description="fetchErrorMessage(error, 'Try again or check the GA4 connection.')"
    />

    <template v-else-if="data">
      <UAlert
        v-if="data.requiresSingleProperty"
        color="info"
        variant="subtle"
        title="Select a single GA4 property"
        :description="data.notice || undefined"
      >
        <template #actions>
          <div class="flex flex-wrap gap-2 mt-2">
            <UButton
              v-for="prop in data.properties"
              :key="prop.propertyId"
              :label="prop.displayName"
              size="xs"
              variant="outline"
              color="neutral"
              @click="emit('selectProperty', prop.propertyId)"
            />
          </div>
        </template>
      </UAlert>

      <UAlert
        v-else-if="data.source === 'unavailable'"
        color="warning"
        variant="subtle"
        title="Live GA4 detail unavailable"
        :description="data.notice || undefined"
      />

      <template v-else>
        <p v-if="data.notice" class="text-xs text-muted">
          {{ data.notice }}
        </p>

        <UTable
          :columns="columns"
          :data="tableRows"
          :loading="status === 'pending'"
          :empty="scope === 'paid_search'
            ? 'No Paid Search GA4 rows recorded for this selection.'
            : 'No GA4 dimension rows recorded for this selection.'"
        />

        <div
          v-if="data.matchedRows > 0"
          class="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-muted"
        >
          <span>{{ rangeSummary }}</span>
          <UPagination
            v-if="data.totalPages > 1"
            v-model:page="page"
            :total="data.matchedRows"
            :items-per-page="pageSize"
            size="sm"
            class="print:hidden"
          />
        </div>
      </template>
    </template>
  </div>
</template>
