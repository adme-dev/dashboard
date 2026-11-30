<script setup lang="ts">
const props = defineProps<{
  detail: 'account' | 'campaign' | 'adset' | 'ad' | 'placement' | 'actions'
  startDate: string
  endDate: string
  printing?: boolean
}>()

interface DetailResponse {
  detail: string
  incomplete?: boolean
  liveDetailUnavailable?: boolean
  source?: string
  currency?: string | null
  currencies?: string[]
  attributionNote?: string
  unavailableFields?: Array<{ field: string, reason: string }>
  coverageNotes?: string[]
  columns: string[]
  rows: (number | string | null)[][]
}

const query = computed(() => ({
  detail: props.detail,
  startDate: props.startDate,
  endDate: props.endDate
}))
const validRange = computed(() =>
  /^\d{4}-\d{2}-\d{2}$/.test(props.startDate)
  && /^\d{4}-\d{2}-\d{2}$/.test(props.endDate)
  && props.startDate <= props.endDate
)
const url = '/api/portal/analytics/meta-campaign-detail'
const exportUrl = computed(() => url + '?' + new URLSearchParams({ ...query.value, format: 'csv' }))

const { data, status, error, refresh } = await useFetch<DetailResponse>(url, {
  query,
  lazy: true,
  immediate: validRange.value,
  watch: false
})

watch(query, () => {
  if (validRange.value) refresh()
})

const emit = defineEmits<{ ready: [boolean] }>()
watch([status, data, validRange], () => {
  emit('ready', validRange.value && status.value === 'success' && !!data.value && !data.value.incomplete)
}, { immediate: true })

const page = ref(1)
const pageSize = 25
const showAllRows = ref(false)

watch([() => props.detail, () => props.startDate, () => props.endDate], () => {
  page.value = 1
  showAllRows.value = false
})

const formatter = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const decimal = new Intl.NumberFormat('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const currencyHeaders = new Set([
  'Spend',
  'CPC (all clicks)',
  'CPC (link clicks)',
  'CPM',
  'Meta CPL',
  'Action value'
])
const percentHeaders = new Set(['All-click CTR (%)', 'Link CTR (%)'])
const numericHeaders = new Set([
  'Spend',
  'Impressions',
  'Period reach',
  'Frequency',
  'All clicks',
  'Link clicks',
  'All-click CTR (%)',
  'Link CTR (%)',
  'CPC (all clicks)',
  'CPC (link clicks)',
  'CPM',
  'Landing page views',
  '3s video views',
  'ThruPlay',
  'Meta leads',
  'Meta CPL',
  'Default attribution',
  '7d click',
  '1d view',
  'Action value'
])
const textEntityHeaders = new Set(['Campaign', 'Ad set', 'Ad', 'Platform', 'Placement', 'Action', 'Action type'])
const currencyColumnIndex = computed(() => (data.value?.columns || []).indexOf('Currency'))

// Detect columns whose value is identical on every row (e.g. Start date, End date,
// Account, Currency for single-account contiguous windows) so A4 landscape print
// can display them once in the caption instead of squeezing 20+ metric columns.
const uniformScope = computed(() => {
  const cols = data.value?.columns || []
  const rawRows = data.value?.rows || []
  if (!rawRows.length) return { hiddenInPrint: new Set<string>(), summary: '' }

  const candidates = ['Start date', 'End date', 'Account', 'Currency']
  const singleValues = new Map<string, string>()
  for (const name of candidates) {
    const idx = cols.indexOf(name)
    if (idx < 0) continue
    const distinct = new Set<string>()
    for (const row of rawRows) {
      distinct.add(row[idx] == null ? '' : String(row[idx]))
    }
    if (distinct.size === 1) {
      const val = distinct.values().next().value
      if (typeof val === 'string' && val) singleValues.set(name, val)
    }
  }

  const hiddenInPrint = new Set<string>()
  const parts: string[] = []
  if (singleValues.has('Start date') && singleValues.has('End date')) {
    hiddenInPrint.add('Start date')
    hiddenInPrint.add('End date')
    parts.push(`Window: ${singleValues.get('Start date')} – ${singleValues.get('End date')}`)
  }
  if (props.detail !== 'account' && singleValues.has('Account')) {
    hiddenInPrint.add('Account')
    parts.push(`Account: ${singleValues.get('Account')}`)
  }
  if (singleValues.has('Currency')) {
    hiddenInPrint.add('Currency')
    parts.push(`Currency: ${singleValues.get('Currency')}`)
  }

  return { hiddenInPrint, summary: parts.join(' · ') }
})

const shortPrintHeader: Record<string, string> = {
  'Period reach': 'Reach',
  'Frequency': 'Freq.',
  'All-click CTR (%)': 'All CTR',
  'Link CTR (%)': 'Link CTR',
  'CPC (all clicks)': 'All CPC',
  'CPC (link clicks)': 'Link CPC',
  'Landing page views': 'LPV',
  '3s video views': '3s views',
  'Meta leads': 'Leads',
  'Meta CPL': 'CPL',
  'Default attribution': 'Default',
  'Action value': 'Value'
}

const columns = computed(() =>
  (data.value?.columns || []).map((header, index) => {
    const hideInPrint = uniformScope.value.hiddenInPrint.has(header)
    const isNumeric = numericHeaders.has(header)
    const isTextEntity = textEntityHeaders.has(header)
    const hideClass = hideInPrint ? 'print:hidden' : ''
    const alignClass = isNumeric ? 'text-right tabular-nums whitespace-nowrap' : ''
    const entityClass = isTextEntity ? 'meta-print-wrap' : 'whitespace-nowrap'
    return {
      accessorKey: 'c' + index,
      header: props.printing && shortPrintHeader[header] ? shortPrintHeader[header] : header,
      meta: {
        class: {
          th: [hideClass, isNumeric ? 'text-right' : 'text-left', 'px-2 py-2 text-xs'].filter(Boolean).join(' '),
          td: [hideClass, alignClass, entityClass, 'px-2 py-1.5 text-xs'].filter(Boolean).join(' ')
        }
      }
    }
  })
)

function formatMoney(value: number, rowCurrency: string | null): string {
  const code = rowCurrency && /^[A-Z]{3}$/.test(rowCurrency) ? rowCurrency : data.value?.currency || null
  if (!code) return decimal.format(value)
  try {
    return new Intl.NumberFormat('en-AU', { style: 'currency', currency: code }).format(value)
  } catch {
    return `${code} ${decimal.format(value)}`
  }
}

function formatCell(value: string | number | null, header?: string, rowCurrency?: string | null): string {
  if (typeof value !== 'number') return value ?? '—'
  if (currencyHeaders.has(header || '')) return formatMoney(value, rowCurrency ?? null)
  if (percentHeaders.has(header || '')) return formatter.format(value) + '%'
  return formatter.format(value)
}

const allRows = computed(() =>
  (data.value?.rows || []).map((row) => {
    const rawCurrency = currencyColumnIndex.value >= 0 ? row[currencyColumnIndex.value] : null
    const rowCurrency = typeof rawCurrency === 'string' ? rawCurrency : null
    return Object.fromEntries(row.map((value, index) => ['c' + index, formatCell(value, data.value?.columns[index], rowCurrency)]))
  })
)

const totalRows = computed(() => allRows.value.length)
const needsPagination = computed(() => !props.printing && !showAllRows.value && totalRows.value > pageSize)
const visibleRows = computed(() => {
  if (!needsPagination.value) return allRows.value
  const start = (page.value - 1) * pageSize
  return allRows.value.slice(start, start + pageSize)
})
const pageRangeLabel = computed(() => {
  if (!totalRows.value) return ''
  if (!needsPagination.value) return `Showing all ${totalRows.value} rows`
  const start = (page.value - 1) * pageSize + 1
  const end = Math.min(page.value * pageSize, totalRows.value)
  return `Showing ${start}–${end} of ${totalRows.value} rows`
})

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const record = err as { data?: { statusMessage?: unknown }, statusMessage?: unknown, message?: unknown }
    if (typeof record.data?.statusMessage === 'string' && record.data.statusMessage) return record.data.statusMessage
    if (typeof record.statusMessage === 'string' && record.statusMessage) return record.statusMessage
    if (typeof record.message === 'string' && record.message) return record.message
  }
  return fallback
}

function retryDetail(): void {
  void refresh()
}

function toggleShowAll(): void {
  showAllRows.value = !showAllRows.value
  page.value = 1
}
</script>

<template>
  <UAlert
    v-if="!validRange"
    color="warning"
    variant="subtle"
    title="Select a valid date range"
    description="End date must be on or after start date."
  />
  <p v-else-if="status === 'pending'" class="text-sm text-muted" role="status">
    Loading live Meta Ads detail…
  </p>
  <UAlert
    v-else-if="error"
    color="warning"
    title="Meta Ads live detail unavailable"
    :description="errorMessage(error, 'Check the Meta connection or try a shorter date range.')"
  >
    <template #actions>
      <UButton
        label="Retry"
        variant="outline"
        size="xs"
        @click="retryDetail"
      />
    </template>
  </UAlert>
  <div v-else-if="data" class="space-y-3">
    <p class="text-xs text-muted">
      Source: live Meta Marketing API (v25.0). {{ data.attributionNote }}
    </p>
    <p v-if="uniformScope.summary" class="hidden print:block text-xs font-medium">
      {{ uniformScope.summary }}
    </p>

    <UAlert
      v-if="data.incomplete"
      color="warning"
      variant="subtle"
      :title="data.liveDetailUnavailable ? 'Live Meta breakdowns are unavailable for this period' : 'Some Meta campaign detail is incomplete or disconnected'"
      :description="data.coverageNotes?.join(' ') || 'Complete CSV export is disabled while account connections or campaign mappings are incomplete.'"
    />

    <UAlert
      v-else-if="data.coverageNotes?.length"
      color="neutral"
      variant="subtle"
      title="Scope and coverage notes"
      :description="data.coverageNotes.join(' ')"
    />

    <UAlert
      v-if="data.unavailableFields?.length"
      color="warning"
      variant="subtle"
      title="Unavailable Meta fields for this selection"
      :description="data.unavailableFields.map(item => `${item.field}: ${item.reason}`).join(' ')"
    />

    <div class="flex flex-wrap items-center justify-between gap-2 print:hidden">
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          v-if="!data.incomplete"
          :to="exportUrl"
          external
          label="Export live detail CSV"
          icon="i-lucide-download"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <span v-if="totalRows > 0" class="text-xs text-muted">
          {{ pageRangeLabel }} · Scroll horizontally for all {{ data.columns.length }} columns
        </span>
      </div>
      <div v-if="totalRows > pageSize" class="flex items-center gap-2">
        <UButton
          :label="showAllRows ? 'Paginate (25/page)' : `Show all ${totalRows}`"
          variant="ghost"
          color="neutral"
          size="xs"
          @click="toggleShowAll"
        />
      </div>
    </div>

    <div class="meta-detail-table overflow-x-auto">
      <UTable
        :columns="columns"
        :data="visibleRows"
        :empty="data.liveDetailUnavailable ? 'Live Meta detail is unavailable for this selection. This is not zero delivery.' : 'No reported Meta detail for this selection.'"
      />
    </div>

    <div v-if="needsPagination" class="flex items-center justify-between gap-3 pt-1 print:hidden">
      <span class="text-xs text-muted">{{ pageRangeLabel }}</span>
      <UPagination
        v-model:page="page"
        :total="totalRows"
        :items-per-page="pageSize"
        size="sm"
      />
    </div>
  </div>
</template>
