<script setup lang="ts">
type GoogleDetailType = 'actions' | 'adGroups' | 'keywords' | 'searchTerms' | 'devices' | 'networks' | 'impressionShare'

const props = defineProps<{
  channel: 'PERFORMANCE_MAX' | 'SEARCH'
  detail: GoogleDetailType
  startDate: string
  endDate: string
}>()
const query = computed(() => ({ channel: props.channel, detail: props.detail, startDate: props.startDate, endDate: props.endDate }))
const url = '/api/portal/analytics/google-campaign-detail'

function fetchErrorMessage(err: { data?: unknown, statusMessage?: string } | null | undefined): string | undefined {
  const payload = err?.data as { statusMessage?: string } | null | undefined
  return payload?.statusMessage || err?.statusMessage
}
const exportUrl = computed(() => url + '?' + new URLSearchParams({ ...query.value, format: 'csv' }))
const { data, status, error } = await useFetch<{
  incomplete?: boolean
  columns: string[]
  rows: (number | string | null)[][]
  notes?: string[]
}>(url, { query, lazy: true })
const emit = defineEmits<{ ready: [boolean] }>()
watch([status, data], () => emit('ready', status.value === 'success' && !!data.value && !data.value.incomplete), { immediate: true })
const columns = computed(() => data.value?.columns.map((header, index) => ({ accessorKey: 'c' + index, header })) || [])
const formatter = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const currency = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' })
function formatCell(value: string | number | null, header?: string) {
  if (typeof value !== 'number') return value ?? '—'
  if (['Spend', 'Avg. CPC', 'Cost / conversion'].includes(header || '')) return currency.format(value)
  return formatter.format(value) + (header?.endsWith('(%)') ? '%' : '')
}
const rows = computed(() => data.value?.rows.map(row => Object.fromEntries(row.map((value, index) =>
  ['c' + index, formatCell(value, data.value?.columns[index])]))) || [])
const pageSize = 100
const page = ref(1)
watch(query, () => {
  page.value = 1
})
const pagedRows = computed(() => {
  if (rows.value.length <= pageSize) return rows.value
  const start = (page.value - 1) * pageSize
  return rows.value.slice(start, start + pageSize)
})
const pageRangeLabel = computed(() => {
  if (rows.value.length <= pageSize) return ''
  const start = (page.value - 1) * pageSize + 1
  const end = Math.min(rows.value.length, page.value * pageSize)
  return `Showing ${formatter.format(start)}–${formatter.format(end)} of ${formatter.format(rows.value.length)} rows. Export detail CSV includes all ${formatter.format(rows.value.length)} rows.`
})
</script>

<template>
  <p v-if="status === 'pending'" class="text-sm text-muted" role="status">
    Loading Google Ads detail…
  </p>
  <UAlert
    v-else-if="error"
    color="warning"
    title="Google Ads detail unavailable"
    :description="fetchErrorMessage(error)"
  />
  <div v-else-if="data" class="space-y-2">
    <p class="text-xs text-muted">
      Source: live Google Ads. Attribution may have changed since the campaign records were synced.
    </p>
    <p v-for="note in data.notes" :key="note" class="text-xs text-muted">
      {{ note }}
    </p>
    <UAlert v-if="data.incomplete" color="warning" title="Some historical campaign detail is unavailable" />
    <div class="flex flex-wrap items-center justify-between gap-2">
      <UButton
        v-if="!data.incomplete"
        :to="exportUrl"
        external
        label="Export detail CSV"
        icon="i-lucide-download"
        variant="outline"
        color="neutral"
        size="sm"
        class="print:hidden"
      />
      <p v-if="pageRangeLabel" class="text-xs text-muted">
        {{ pageRangeLabel }}
      </p>
    </div>
    <UTable :columns="columns" :data="pagedRows" empty="No reported detail for this selection." />
    <div v-if="rows.length > pageSize" class="flex justify-end print:hidden">
      <UPagination
        v-model:page="page"
        :total="rows.length"
        :items-per-page="pageSize"
        size="sm"
      />
    </div>
  </div>
</template>
