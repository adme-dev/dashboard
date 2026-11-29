<script setup lang="ts">
const props = defineProps<{ channel: 'PERFORMANCE_MAX' | 'SEARCH', detail: 'actions' | 'adGroups' | 'keywords', startDate: string, endDate: string }>()
const query = computed(() => ({ channel: props.channel, detail: props.detail, startDate: props.startDate, endDate: props.endDate }))
const url = '/api/portal/analytics/google-campaign-detail'
const exportUrl = computed(() => url + '?' + new URLSearchParams({ ...query.value, format: 'csv' }))
const { data, status, error } = await useFetch<{ incomplete?: boolean, columns: string[], rows: (number | string | null)[][] }>(url, { query, lazy: true })
const emit = defineEmits<{ ready: [boolean] }>()
watch([status, data], () => emit('ready', status.value === 'success' && !!data.value && !data.value.incomplete), { immediate: true })
const columns = computed(() => data.value?.columns.map((header, index) => ({ accessorKey: 'c' + index, header })) || [])
const formatter = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const currency = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' })
function formatCell(value: string | number | null, header?: string) {
  if (typeof value !== 'number') return value ?? '—'
  if (['Spend', 'Avg. CPC', 'Cost / conversion'].includes(header || '')) return currency.format(value)
  return formatter.format(value) + (header === 'CTR (%)' ? '%' : '')
}
const rows = computed(() => data.value?.rows.map(row => Object.fromEntries(row.map((value, index) =>
  ['c' + index, formatCell(value, data.value?.columns[index])]))) || [])
</script>

<template>
  <p v-if="status === 'pending'" class="text-sm text-muted" role="status">
    Loading Google Ads detail…
  </p>
  <UAlert
    v-else-if="error"
    color="warning"
    title="Google Ads detail unavailable"
    :description="error.data?.statusMessage || error.statusMessage"
  />
  <div v-else-if="data" class="space-y-2">
    <p class="text-xs text-muted">
      Source: live Google Ads. Attribution may have changed since the campaign records were synced.
    </p>
    <UAlert v-if="data.incomplete" color="warning" title="Some historical campaign detail is unavailable" />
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
    <UTable :columns="columns" :data="rows" empty="No reported detail for this selection." />
  </div>
</template>
