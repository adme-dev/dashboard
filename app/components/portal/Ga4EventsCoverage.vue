<script setup lang="ts">
interface PropertyOption {
  propertyId: string
  displayName: string
}

interface EventRow {
  eventName: string
  isConfiguredKeyEvent: boolean | null
  countingMethod: string | null
  isCustomKeyEvent: boolean | null
  coverageStatus: 'configured_and_observed' | 'configured_zero_observed' | 'observed_not_key_event' | 'observed_definition_unknown'
  categoryMatch: 'vehicle_enquiry' | 'finance' | 'phone_click' | 'form_submit' | null
  eventCount: number
  keyEvents: number | null
  periodUniqueUsers: number | null
  eventValue: number
  observedDays: number | null
}

interface CategoryCoverage {
  key: 'vehicle_enquiry' | 'finance' | 'phone_click' | 'form_submit'
  label: string
  matchedEventNames: string[]
  configuredKeyEventNames: string[]
  observedEventCount: number
  observedKeyEvents: number | null
  status: 'configured_and_observed' | 'observed_unconfigured' | 'configured_not_observed' | 'none_matched'
}

interface EventsResponse {
  mapped: boolean
  scope: 'all' | 'paid_search'
  startDate: string
  endDate: string
  definitionsStatus: 'live_admin_api' | 'select_single_property' | 'inactive_connection' | 'unmapped' | 'unavailable'
  observedSource: 'live_ga4' | 'stored_ga4_daily_event' | 'select_single_property' | 'unmapped' | 'unavailable'
  requiresSingleProperty: boolean
  truncated: boolean
  notice: string | null
  prerequisites: string[]
  properties: PropertyOption[]
  summary: {
    configuredKeyEventsCount: number
    configuredAndObservedCount: number
    configuredZeroObservedCount: number
    observedEventsCount: number
  }
  categories: CategoryCoverage[]
  events: EventRow[]
}

const props = defineProps<{
  startDate: string
  endDate: string
  scope: 'all' | 'paid_search'
  propertyId?: string | null
}>()

const emit = defineEmits<{
  ready: [boolean]
  selectProperty: [string]
}>()

const endpoint = '/api/portal/analytics/ga4-events'

function fetchErrorMessage(err: { data?: unknown, statusMessage?: string } | null | undefined, fallback: string): string {
  const payload = err?.data as { statusMessage?: string } | null | undefined
  return payload?.statusMessage || err?.statusMessage || fallback
}
const filterMode = ref<'all' | 'key_events' | 'observed' | 'configured_zero'>('all')
const search = ref('')

const query = computed(() => {
  const params: Record<string, string> = {
    startDate: props.startDate,
    endDate: props.endDate,
    scope: props.scope
  }
  if (props.propertyId) params.propertyId = props.propertyId
  return params
})

const exportUrl = computed(() => {
  const params = new URLSearchParams({ ...query.value, format: 'csv' })
  return `${endpoint}?${params.toString()}`
})

const { data, status, error, refresh } = await useFetch<EventsResponse>(endpoint, {
  query,
  lazy: true
})

watch([status, data], () => {
  emit('ready', status.value === 'success' && Boolean(data.value) && !data.value?.requiresSingleProperty)
}, { immediate: true })

const filterOptions = [
  { label: 'All events', value: 'all' },
  { label: 'Configured key events', value: 'key_events' },
  { label: 'Observed in period', value: 'observed' },
  { label: 'Configured, 0 observed', value: 'configured_zero' }
]

const numberFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })

const filteredEvents = computed(() => {
  const rows = data.value?.events || []
  const q = search.value.trim().toLowerCase()
  return rows.filter((row) => {
    if (filterMode.value === 'key_events' && row.isConfiguredKeyEvent !== true) return false
    if (filterMode.value === 'observed' && row.eventCount <= 0) return false
    if (filterMode.value === 'configured_zero' && row.coverageStatus !== 'configured_zero_observed') return false
    if (q && !row.eventName.toLowerCase().includes(q)) return false
    return true
  })
})

function coverageLabel(row: EventRow): string {
  switch (row.coverageStatus) {
    case 'configured_and_observed':
      return 'Key event · observed'
    case 'configured_zero_observed':
      return 'Key event · 0 in period'
    case 'observed_not_key_event':
      return 'Standard / custom event'
    default:
      return 'Observed · definition unavailable'
  }
}

function countingMethodLabel(method: string | null): string {
  if (!method) return '—'
  if (method === 'ONCE_PER_EVENT') return 'Once per event'
  if (method === 'ONCE_PER_SESSION') return 'Once per session'
  return method
}

function categoryStatusBadge(statusValue: CategoryCoverage['status']) {
  switch (statusValue) {
    case 'configured_and_observed':
      return { label: 'Key event active', color: 'success' as const }
    case 'observed_unconfigured':
      return { label: 'Observed (not key event)', color: 'warning' as const }
    case 'configured_not_observed':
      return { label: 'Configured, 0 in period', color: 'warning' as const }
    default:
      return { label: 'None matched', color: 'neutral' as const }
  }
}

const columns = [
  { accessorKey: 'eventName', header: 'Event name' },
  { accessorKey: 'keyEvent', header: 'GA4 key event' },
  { accessorKey: 'countingMethod', header: 'Counting' },
  { accessorKey: 'coverage', header: 'Coverage status' },
  { accessorKey: 'eventCount', header: 'Event count' },
  { accessorKey: 'keyEvents', header: 'Key events' },
  { accessorKey: 'periodUniqueUsers', header: 'Period-unique users' },
  { accessorKey: 'observedDays', header: 'Stored days' }
]

const tableRows = computed(() =>
  filteredEvents.value.map(row => ({
    eventName: row.eventName,
    keyEvent: row.isConfiguredKeyEvent == null ? 'Unknown' : row.isConfiguredKeyEvent ? 'Yes' : 'No',
    countingMethod: countingMethodLabel(row.countingMethod),
    coverage: coverageLabel(row),
    eventCount: intFmt.format(Math.round(row.eventCount)),
    keyEvents: row.keyEvents == null ? '—' : numberFmt.format(row.keyEvents),
    periodUniqueUsers: row.periodUniqueUsers == null ? '—' : intFmt.format(Math.round(row.periodUniqueUsers)),
    observedDays: row.observedDays == null ? '—' : intFmt.format(row.observedDays)
  }))
)

const canExportCsv = computed(() =>
  Boolean(data.value?.mapped)
  && !data.value?.requiresSingleProperty
  && data.value?.observedSource !== 'unavailable'
)
</script>

<template>
  <div class="space-y-4">
    <div v-if="status === 'pending' && !data" class="space-y-3">
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <USkeleton v-for="i in 4" :key="i" class="h-24 rounded-lg" />
      </div>
      <USkeleton class="h-40 w-full rounded-lg" />
    </div>

    <UAlert
      v-else-if="error"
      color="warning"
      variant="subtle"
      title="GA4 event definitions and coverage unavailable"
      :description="fetchErrorMessage(error, 'Try again or verify GA4 access.')"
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

      <template v-else>
        <UAlert
          v-if="data.notice"
          color="warning"
          variant="subtle"
          title="Event definition coverage note"
          :description="data.notice"
        />

        <!-- 4-category dealer conversion coverage -->
        <div class="space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="text-sm font-medium text-default">
              Dealer conversion event coverage
            </h4>
            <p class="text-xs text-muted">
              Categories group GA4 event names conservatively by naming pattern; confirm exact conversion definitions against GA4 Key Events below.
            </p>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div
              v-for="cat in data.categories"
              :key="cat.key"
              class="rounded-lg border border-default bg-elevated/30 p-3 space-y-2"
            >
              <div class="flex items-start justify-between gap-2">
                <p class="text-xs font-semibold text-default">
                  {{ cat.label }}
                </p>
                <UBadge :color="categoryStatusBadge(cat.status).color" variant="subtle" size="xs">
                  {{ categoryStatusBadge(cat.status).label }}
                </UBadge>
              </div>
              <p class="text-lg font-semibold tabular-nums text-default">
                {{ intFmt.format(Math.round(cat.observedEventCount)) }}
                <span class="text-xs font-normal text-muted">events</span>
              </p>
              <p v-if="cat.observedKeyEvents != null" class="text-xs text-muted tabular-nums">
                {{ numberFmt.format(cat.observedKeyEvents) }} GA4 key events
              </p>
              <p v-if="cat.matchedEventNames.length" class="text-[11px] text-muted break-words">
                Matched: {{ cat.matchedEventNames.slice(0, 4).join(', ') }}<span v-if="cat.matchedEventNames.length > 4"> +{{ cat.matchedEventNames.length - 4 }} more</span>
              </p>
              <p v-else class="text-[11px] text-muted">
                No matching event names observed or configured in this period.
              </p>
            </div>
          </div>
        </div>

        <!-- Definition summary & filters -->
        <div class="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <div class="flex flex-wrap items-center gap-2">
            <UInput
              v-model="search"
              placeholder="Filter event names…"
              icon="i-lucide-search"
              size="sm"
              class="w-56"
            />
            <USelectMenu
              v-model="filterMode"
              :items="filterOptions"
              value-key="value"
              size="sm"
              class="w-48"
            />
            <UBadge
              v-if="data.definitionsStatus === 'live_admin_api'"
              color="success"
              variant="subtle"
              size="sm"
            >
              {{ data.summary.configuredKeyEventsCount }} GA4 key event definitions ({{ data.summary.configuredAndObservedCount }} observed)
            </UBadge>
          </div>

          <div class="flex items-center gap-2">
            <UButton
              v-if="canExportCsv"
              :to="exportUrl"
              external
              label="Export events CSV"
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
              aria-label="Refresh GA4 events"
              :loading="status === 'pending'"
              @click="refresh()"
            />
          </div>
        </div>

        <UTable
          :columns="columns"
          :data="tableRows"
          :loading="status === 'pending'"
          empty="No GA4 events match the current filter."
        />
      </template>
    </template>
  </div>
</template>
