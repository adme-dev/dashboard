<script setup lang="ts">
const props = defineProps<{
  detail: 'account' | 'campaign' | 'adgroup' | 'ad' | 'actions'
  startDate: string
  endDate: string
}>()

const url = '/api/portal/analytics/tiktok-campaign-detail'

function fetchErrorMessage(err: { data?: unknown, statusMessage?: string } | null | undefined): string | undefined {
  const payload = err?.data as { statusMessage?: string } | null | undefined
  return payload?.statusMessage || err?.statusMessage
}
const query = computed(() => ({
  detail: props.detail,
  startDate: props.startDate,
  endDate: props.endDate
}))

const exportUrl = computed(() => url + '?' + new URLSearchParams({ ...query.value, format: 'csv' }))

interface DetailResponse {
  incomplete?: boolean
  columns: string[]
  rows: (number | string | null)[][]
  notes?: string[]
}

const { data, status, error } = await useFetch<DetailResponse>(url, { query, lazy: true })
const emit = defineEmits<{ ready: [boolean] }>()

watch([status, data], () => {
  emit('ready', status.value === 'success' && !!data.value && !data.value.incomplete)
}, { immediate: true })

const columns = computed(() =>
  (data.value?.columns || []).map((header, index) => ({ accessorKey: 'c' + index, header }))
)

const formatter = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const currency = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' })
const currencyHeaders = new Set([
  'Spend',
  'Avg. CPC',
  'CPM',
  'Cost / SubmitForm',
  'Cost / Contact',
  'Cost / conversion',
  'Cost / action'
])

function formatCell(value: string | number | null, header?: string) {
  if (typeof value !== 'number') return value ?? '—'
  if (currencyHeaders.has(header || '')) return currency.format(value)
  return formatter.format(value) + (header === 'CTR (%)' ? '%' : '')
}

const rows = computed(() => (data.value?.rows || []).map(row =>
  Object.fromEntries(row.map((value, index) => ['c' + index, formatCell(value, data.value?.columns[index])]))
))
</script>

<template>
  <p v-if="status === 'pending'" class="text-sm text-muted" role="status">
    Loading live TikTok Ads detail…
  </p>
  <UAlert
    v-else-if="error"
    color="warning"
    title="TikTok Ads detail unavailable"
    :description="fetchErrorMessage(error)"
  />
  <div v-else-if="data" class="space-y-2">
    <p class="text-xs text-muted">
      Source: live TikTok Marketing API v1.3. Period-unique reach is queried directly and never summed across days or shared accounts.
    </p>
    <UAlert
      v-if="data.incomplete"
      color="warning"
      title="Some TikTok campaign detail is unavailable"
      description="Complete CSV export is paused when an advertiser is disconnected, unmapped or truncated."
    />
    <p v-for="note in data.notes" :key="note" class="text-xs text-muted">
      {{ note }}
    </p>
    <UButton
      v-if="!data.incomplete && data.rows.length > 0"
      :to="exportUrl"
      external
      label="Export detail CSV"
      icon="i-lucide-download"
      variant="outline"
      color="neutral"
      size="sm"
      class="print:hidden"
    />
    <UTable :columns="columns" :data="rows" empty="No live TikTok Ads detail reported for this selection." />
  </div>
</template>
