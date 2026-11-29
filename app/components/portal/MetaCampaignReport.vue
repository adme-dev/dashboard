<script setup lang="ts">
const props = defineProps<{ startDate: string, endDate: string }>()

const url = '/api/portal/analytics/meta-campaign-report'
const storedLevels = ['Total', 'Account', 'Campaign', 'Day'] as const
const query = computed(() => ({ startDate: props.startDate, endDate: props.endDate }))
const validRange = computed(() =>
  /^\d{4}-\d{2}-\d{2}$/.test(props.startDate)
  && /^\d{4}-\d{2}-\d{2}$/.test(props.endDate)
  && props.startDate <= props.endDate
)

function exportUrl(level: typeof storedLevels[number]) {
  return url + '?' + new URLSearchParams({ ...query.value, level, format: 'csv' })
}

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

interface StoredRow {
  period: string
  start: string
  end: string
  level: 'Total' | 'Account' | 'Campaign' | 'Day'
  accountId: string | null
  accountName: string | null
  accountStatus: string | null
  accountCurrency: string | null
  campaignId: string | null
  campaign: string | null
  day: string | null
  syncedAt: string | null
  observedDays: number
  spend: number | null
  impressions: number | null
  allClicks: number | null
  metaConversions: number | null
  allCpc: number | null
  allCtr: number | null
  cpm: number | null
  costPerMetaConversion: number | null
}

interface MetaReportContext {
  metaCrmLeadsSelected: number
  metaCrmLeadsPrevious: number
  allCrmLeadsSelected: number
  today: string
  timezone: string
  earliestMetaConversionDate: string | null
  activeMetaAccounts: number
  inactiveMetaAccounts: number
  currencies: string[]
  receipts: { start: string, end: string }[]
}

interface UnavailableField {
  field: string
  reason: string
}

interface ReportResponse {
  rows: StoredRow[]
  context: MetaReportContext
  currency: string | null
  currencies: string[]
  unavailableFields: UnavailableField[]
}

const { data, status, error, refresh } = await useFetch<ReportResponse>(url, {
  query,
  immediate: validRange.value,
  watch: false
})

watch(query, () => {
  if (validRange.value) refresh()
})

const { fmtPercent } = useAnalytics()

const number = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const decimal = new Intl.NumberFormat('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const numeric = (value: number | null | undefined) => value == null ? '—' : number.format(value)
function money(value: number | null | undefined, rowCurrency?: string | null) {
  if (value == null) return '—'
  const code = rowCurrency && /^[A-Z]{3}$/.test(rowCurrency) ? rowCurrency : data.value?.currency || null
  if (!code) return decimal.format(value)
  try {
    return new Intl.NumberFormat('en-AU', { style: 'currency', currency: code }).format(value)
  } catch {
    return `${code} ${decimal.format(value)}`
  }
}

const storedMetricColumns = [
  { accessorKey: 'spend', header: 'Spend' },
  { accessorKey: 'impressions', header: 'Impressions' },
  { accessorKey: 'allClicks', header: 'All clicks' },
  { accessorKey: 'allCpc', header: 'Avg. CPC (all clicks)' },
  { accessorKey: 'allCtr', header: 'All-click CTR' },
  { accessorKey: 'cpm', header: 'CPM' },
  { accessorKey: 'metaConversions', header: 'Meta conversions' },
  { accessorKey: 'costPerMetaConversion', header: 'Cost / Meta conv.' }
]

const summaryColumns = [
  { accessorKey: 'label', header: 'Reporting period' },
  ...storedMetricColumns,
  { accessorKey: 'metaCrmLeads', header: 'Meta CRM leads' },
  { accessorKey: 'metaCrmCpl', header: 'Meta CRM CPL' }
]

function displayStoredRow(row: StoredRow, label: string, crmLeads?: number | null) {
  const crmCpl = row.spend != null && crmLeads != null && crmLeads > 0 ? row.spend / crmLeads : null
  const ccy = row.accountCurrency
  return {
    label,
    accountName: row.accountName || 'Unlinked Meta account',
    accountCurrency: ccy || data.value?.currency || '—',
    spend: money(row.spend, ccy),
    impressions: numeric(row.impressions),
    allClicks: numeric(row.allClicks),
    allCpc: money(row.allCpc, ccy),
    allCtr: row.allCtr == null ? '—' : fmtPercent(row.allCtr),
    cpm: money(row.cpm, ccy),
    metaConversions: numeric(row.metaConversions),
    costPerMetaConversion: money(row.costPerMetaConversion, ccy),
    metaCrmLeads: crmLeads == null ? '—' : numeric(crmLeads),
    metaCrmCpl: money(crmCpl, ccy)
  }
}

const reportContext = computed(() => data.value?.context ?? null)
const totals = computed(() => (data.value?.rows || []).filter(r => r.level === 'Total'))
const selected = computed(() => totals.value.find(r => r.period === 'Selected'))
const previous = computed(() => totals.value.find(r => r.period === 'Previous period'))

const selectedMetaCrmCpl = computed(() => {
  const spend = selected.value?.spend
  const leads = reportContext.value?.metaCrmLeadsSelected ?? 0
  return spend != null && leads > 0 ? spend / leads : null
})

const summary = computed(() => {
  const ctx = reportContext.value
  const periods = totals.value.map(r =>
    displayStoredRow(
      r,
      r.period + ' · ' + r.start + ' – ' + r.end,
      ctx ? (r.period === 'Selected' ? ctx.metaCrmLeadsSelected : ctx.metaCrmLeadsPrevious) : null
    )
  )
  const current = selected.value
  const prev = previous.value
  if (!current || !prev) return periods

  function deltaValue(a: number | null | undefined, b: number | null | undefined) {
    if (a == null || b == null || b === 0) return '—'
    const change = 100 * (a - b) / b
    return (change > 0 ? '+' : '') + fmtPercent(change)
  }

  const curLeads = ctx?.metaCrmLeadsSelected ?? null
  const prevLeads = ctx?.metaCrmLeadsPrevious ?? null
  const curCpl = current.spend != null && curLeads != null && curLeads > 0 ? current.spend / curLeads : null
  const prevCpl = prev.spend != null && prevLeads != null && prevLeads > 0 ? prev.spend / prevLeads : null

  return [
    ...periods,
    {
      label: 'Relative change',
      spend: deltaValue(current.spend, prev.spend),
      impressions: deltaValue(current.impressions, prev.impressions),
      allClicks: deltaValue(current.allClicks, prev.allClicks),
      allCpc: deltaValue(current.allCpc, prev.allCpc),
      allCtr: deltaValue(current.allCtr, prev.allCtr),
      cpm: deltaValue(current.cpm, prev.cpm),
      metaConversions: deltaValue(current.metaConversions, prev.metaConversions),
      costPerMetaConversion: deltaValue(current.costPerMetaConversion, prev.costPerMetaConversion),
      metaCrmLeads: deltaValue(curLeads, prevLeads),
      metaCrmCpl: deltaValue(curCpl, prevCpl)
    }
  ]
})

function missingRanges(period: StoredRow) {
  const days = new Set<string | null>()
  for (const row of data.value?.rows || []) {
    if (row.period === period.period && row.level === 'Day') {
      days.add(row.day)
    }
  }
  const ranges: { first: string, last: string }[] = []
  let gap = false
  for (let t = Date.parse(period.start); t <= Date.parse(period.end); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10)
    if (days.has(day)) gap = false
    else if (gap) ranges[ranges.length - 1]!.last = day
    else {
      ranges.push({ first: day, last: day })
      gap = true
    }
  }
  return ranges.map(r => r.first === r.last ? r.first : r.first + ' – ' + r.last)
}

const trendMetric = ref<'clicks' | 'impressions' | 'spend'>('clicks')
const trends = computed(() => totals.value.filter(r => r.observedDays > 0).map((period) => {
  const daily = new Map<string | null, StoredRow>()
  for (const row of data.value?.rows || []) {
    if (row.level === 'Day' && row.period === period.period) {
      daily.set(row.day, row)
    }
  }
  const points = []
  for (let t = Date.parse(period.start); t <= Date.parse(period.end); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10)
    const row = daily.get(date)
    const value = !row
      ? null
      : trendMetric.value === 'clicks'
        ? row.allClicks
        : trendMetric.value === 'impressions'
          ? row.impressions
          : row.spend
    points.push({ date, value: value ?? null, byPlatform: {} })
  }
  return { period, points }
}))

const sharedMax = computed(() =>
  Math.max(0, ...trends.value.flatMap(t => t.points.map(p => p.value ?? 0)))
)

type DetailTab = 'Account' | 'Campaign' | 'Day' | 'liveAccount' | 'liveCampaign' | 'adset' | 'ad' | 'placement' | 'actions'
const activeTab = ref<DetailTab>('Campaign')
const liveDetailReady = ref(false)
const storedPage = ref(1)
const storedPageSize = 31

const liveDetailMap: Partial<Record<DetailTab, 'account' | 'campaign' | 'adset' | 'ad' | 'placement' | 'actions'>> = {
  liveAccount: 'account',
  liveCampaign: 'campaign',
  adset: 'adset',
  ad: 'ad',
  placement: 'placement',
  actions: 'actions'
}

const activeLiveDetail = computed(() => liveDetailMap[activeTab.value] ?? null)

watch([activeTab, query], () => {
  liveDetailReady.value = false
  storedPage.value = 1
})

const storedDetailRows = computed(() => {
  if (activeLiveDetail.value) return []
  return (data.value?.rows || [])
    .filter(r => r.level === activeTab.value && r.period === 'Selected')
    .map(r => displayStoredRow(
      r,
      activeTab.value === 'Account'
        ? (r.accountName || 'Unlinked Meta account')
        : activeTab.value === 'Campaign'
          ? (r.campaign || 'Unnamed campaign')
          : (r.day || 'Unknown date')
    ))
})

const needsStoredPagination = computed(() => !printing.value && storedDetailRows.value.length > storedPageSize)
const visibleStoredRows = computed(() => {
  if (!needsStoredPagination.value) return storedDetailRows.value
  const start = (storedPage.value - 1) * storedPageSize
  return storedDetailRows.value.slice(start, start + storedPageSize)
})

const storedDetailColumns = computed(() => {
  if (activeTab.value === 'Campaign') {
    return [
      { accessorKey: 'accountName', header: 'Account' },
      { accessorKey: 'label', header: 'Campaign' },
      ...storedMetricColumns
    ]
  }
  return [
    { accessorKey: 'label', header: activeTab.value === 'Account' ? 'Account' : 'Day' },
    ...storedMetricColumns
  ]
})

const tabLabels: Record<DetailTab, string> = {
  Account: 'Accounts (stored)',
  Campaign: 'Campaigns (stored)',
  Day: 'Daily figures (stored)',
  liveAccount: 'Accounts (live Meta)',
  liveCampaign: 'Campaigns (live Meta)',
  adset: 'Ad sets (live Meta)',
  ad: 'Ads (live Meta)',
  placement: 'Placements (live Meta)',
  actions: 'Actions & attribution (live Meta)'
}

const conversionCoverageNote = computed(() => {
  const ctx = reportContext.value
  if (!ctx) return null
  const selectedConversions = selected.value?.metaConversions ?? 0
  if (!ctx.earliestMetaConversionDate) {
    return 'No stored Meta conversions are recorded for this dealer yet. Historical Meta conversion resync coverage is not established; check the live Actions & attribution tab for current provider actions.'
  }
  if (props.startDate < ctx.earliestMetaConversionDate) {
    return `Stored Meta conversions are recorded from ${ctx.earliestMetaConversionDate} onward. Earlier dates in this range may predate historical conversion coverage.`
  }
  if ((selected.value?.observedDays ?? 0) > 0 && selectedConversions === 0) {
    return `Stored Meta daily conversions total 0 for this period (earliest recorded Meta conversion date: ${ctx.earliestMetaConversionDate}). Check the live Actions & attribution tab to inspect provider action types.`
  }
  return `Earliest stored Meta conversion date for this dealer: ${ctx.earliestMetaConversionDate}.`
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

function retryReport(): void {
  void refresh()
}

function setTrendMetric(metric: 'clicks' | 'impressions' | 'spend'): void {
  trendMetric.value = metric
}

function setActiveTab(tab: DetailTab): void {
  activeTab.value = tab
}

function setLiveDetailReady(ready: boolean): void {
  liveDetailReady.value = ready
}
</script>

<template>
  <section :class="{ 'meta-report-print-target': printing }" class="space-y-4 rounded-lg border border-default p-4 sm:p-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold">
          Meta Ads client report
        </h2>
        <p class="text-xs text-muted print:hidden">
          {{ user?.clientName || 'Dealer' }} · {{ startDate }} – {{ endDate }}<template v-if="data?.currencies?.length === 1">
            · {{ data.currencies[0] }}
          </template> · Stored daily summary plus dealer-scoped live Meta breakdowns.
        </p>
      </div>
      <div class="flex flex-wrap gap-2 print:hidden">
        <UButton
          v-for="level in storedLevels"
          :key="level"
          :to="exportUrl(level)"
          external
          :disabled="!validRange"
          :label="({ Total: 'Totals CSV', Account: 'Account CSV', Campaign: 'Campaign CSV', Day: 'Daily CSV' })[level]"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          label="Print / Save PDF"
          icon="i-lucide-printer"
          variant="outline"
          size="sm"
          :disabled="!validRange || status !== 'success' || (activeLiveDetail != null && !liveDetailReady)"
          @click="printReport"
        />
      </div>
    </div>

    <h3 class="hidden print:block font-medium">
      {{ user?.clientName }} · Meta Ads · {{ startDate }} – {{ endDate }}<template v-if="data?.currencies?.length === 1">
        · {{ data.currencies[0] }}
      </template>
    </h3>

    <UAlert
      v-if="!validRange"
      color="warning"
      variant="subtle"
      title="Select a valid date range"
      description="End date must be on or after start date."
    />
    <p v-else-if="status === 'pending'" class="text-sm text-muted" role="status">
      Loading Meta report…
    </p>
    <UAlert
      v-else-if="error"
      color="warning"
      title="Meta client report unavailable"
      :description="errorMessage(error, 'Try the report again.')"
    >
      <template #actions>
        <UButton
          label="Retry"
          variant="outline"
          size="xs"
          @click="retryReport"
        />
      </template>
    </UAlert>

    <template v-else>
      <div class="meta-summary-table overflow-x-auto">
        <UTable :columns="summaryColumns" :data="summary" />
      </div>

      <p v-for="r in totals" :key="r.period" class="text-xs text-muted">
        {{ r.period }} · {{ r.observedDays }} days with stored Meta activity between {{ r.start }} and {{ r.end }}.
      </p>

      <div class="space-y-1 text-sm text-muted">
        <p v-if="selected?.syncedAt">
          Latest Meta campaign record synced {{ new Date(selected.syncedAt).toLocaleString('en-AU', { timeZone: reportContext?.timezone || 'Australia/Brisbane', timeZoneName: 'short' }) }}.
        </p>
        <p v-if="data?.currencies?.length === 1">
          Account currency: {{ data.currencies[0] }}<span v-if="data.currencies[0] !== 'AUD'"> (non-AUD account currency)</span>.
        </p>
        <p v-else-if="data?.currencies && data.currencies.length > 1">
          Multiple Meta account currencies detected ({{ data.currencies.join(', ') }}); combined spend rollups are withheld.
        </p>
        <p v-if="reportContext && reportContext.activeMetaAccounts === 0 && reportContext.inactiveMetaAccounts === 0">
          No Meta ad account connection is currently linked to this dealer.
        </p>
        <p v-else-if="reportContext && reportContext.inactiveMetaAccounts > 0">
          {{ reportContext.inactiveMetaAccounts }} linked Meta ad account connection(s) are inactive or expired; reconnect to restore live Meta detail and syncs.
        </p>
        <template v-for="r in totals" :key="r.period">
          <p v-if="missingRanges(r).length">
            {{ r.period }} dates without stored Meta campaign rows: {{ missingRanges(r).join(', ') }}.
          </p>
        </template>
        <p v-for="receipt in reportContext?.receipts" :key="receipt.start + receipt.end">
          Meta confirmed zero spend, clicks and impressions for a linked Meta ad account from {{ receipt.start }} to {{ receipt.end }}.
        </p>
        <p v-if="reportContext && endDate >= reportContext.today && startDate <= reportContext.today">
          Today’s figures are provisional.
        </p>
        <p v-if="conversionCoverageNote">
          {{ conversionCoverageNote }}
        </p>
      </div>

      <UAlert
        v-if="data?.unavailableFields?.length"
        color="neutral"
        variant="subtle"
        title="Stored daily scope versus live Meta detail"
        :description="data.unavailableFields.map(item => `${item.field}: ${item.reason}`).join(' ')"
      />

      <div class="space-y-2">
        <h3 class="font-medium">
          Dealer outcomes (kept separate by source)
        </h3>
        <dl class="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div class="rounded-md border border-default bg-elevated/30 p-3">
            <dt class="text-xs text-muted">
              Meta-reported conversions · stored daily totals
            </dt>
            <dd class="mt-1 text-base font-semibold tabular-nums">
              {{ numeric(selected?.metaConversions ?? null) }}
            </dd>
          </div>
          <div class="rounded-md border border-default bg-elevated/30 p-3">
            <dt class="text-xs text-muted">
              XeroFlow Meta CRM leads · portal-visible non-test
            </dt>
            <dd class="mt-1 text-base font-semibold tabular-nums">
              {{ reportContext ? numeric(reportContext.metaCrmLeadsSelected) : 'Unavailable' }}
            </dd>
          </div>
          <div class="rounded-md border border-default bg-elevated/30 p-3">
            <dt class="text-xs text-muted">
              Cost / XeroFlow Meta CRM lead
            </dt>
            <dd class="mt-1 text-base font-semibold tabular-nums">
              {{ money(selectedMetaCrmCpl) }}
            </dd>
          </div>
          <div class="rounded-md border border-default bg-elevated/30 p-3">
            <dt class="text-xs text-muted">
              All portal-visible non-test CRM enquiries · all channels
            </dt>
            <dd class="mt-1 text-base font-semibold tabular-nums">
              {{ reportContext ? numeric(reportContext.allCrmLeadsSelected) : 'Unavailable' }}
            </dd>
          </div>
        </dl>
        <p class="text-xs text-muted">
          Meta-reported conversions and XeroFlow CRM leads can describe the same enquiry and are never merged. Open the live Actions &amp; attribution tab to inspect Meta lead actions by attribution window.
        </p>
      </div>

      <div v-if="trends.length" class="space-y-2 print:break-inside-avoid">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="font-medium">
            Daily trend <span class="hidden print:inline">· {{ trendMetric === 'clicks' ? 'All clicks' : trendMetric }}</span>
          </h3>
          <UButton
            label="All clicks"
            size="xs"
            :variant="trendMetric === 'clicks' ? 'soft' : 'ghost'"
            :aria-pressed="trendMetric === 'clicks'"
            @click="setTrendMetric('clicks')"
          />
          <UButton
            label="Impressions"
            size="xs"
            :variant="trendMetric === 'impressions' ? 'soft' : 'ghost'"
            :aria-pressed="trendMetric === 'impressions'"
            @click="setTrendMetric('impressions')"
          />
          <UButton
            label="Spend"
            size="xs"
            :variant="trendMetric === 'spend' ? 'soft' : 'ghost'"
            :aria-pressed="trendMetric === 'spend'"
            @click="setTrendMetric('spend')"
          />
        </div>
        <div class="grid gap-4 lg:grid-cols-2">
          <div v-for="trend in trends" :key="trend.period.period" class="min-w-0">
            <p class="text-xs text-muted">
              {{ trend.period.period }} · {{ trend.period.start }} – {{ trend.period.end }}
            </p>
            <AnalyticsTrendChart
              :data="trend.points"
              :metric="trendMetric"
              resolution="day"
              :scale-max="sharedMax"
            />
          </div>
        </div>
      </div>

      <div class="space-y-2 print:hidden">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-medium text-muted">Stored daily:</span>
          <UButton
            label="By account"
            size="sm"
            :variant="activeTab === 'Account' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'Account'"
            @click="setActiveTab('Account')"
          />
          <UButton
            label="By campaign"
            size="sm"
            :variant="activeTab === 'Campaign' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'Campaign'"
            @click="setActiveTab('Campaign')"
          />
          <UButton
            label="By day"
            size="sm"
            :variant="activeTab === 'Day' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'Day'"
            @click="setActiveTab('Day')"
          />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-medium text-muted">Live Meta (link clicks, reach, video &amp; actions):</span>
          <UButton
            label="Accounts"
            size="sm"
            :variant="activeTab === 'liveAccount' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'liveAccount'"
            @click="setActiveTab('liveAccount')"
          />
          <UButton
            label="Campaigns"
            size="sm"
            :variant="activeTab === 'liveCampaign' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'liveCampaign'"
            @click="setActiveTab('liveCampaign')"
          />
          <UButton
            label="Ad sets"
            size="sm"
            :variant="activeTab === 'adset' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'adset'"
            @click="setActiveTab('adset')"
          />
          <UButton
            label="Ads"
            size="sm"
            :variant="activeTab === 'ad' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'ad'"
            @click="setActiveTab('ad')"
          />
          <UButton
            label="Placements"
            size="sm"
            :variant="activeTab === 'placement' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'placement'"
            @click="setActiveTab('placement')"
          />
          <UButton
            label="Actions & attribution"
            size="sm"
            :variant="activeTab === 'actions' ? 'soft' : 'ghost'"
            :aria-pressed="activeTab === 'actions'"
            @click="setActiveTab('actions')"
          />
        </div>
      </div>

      <h3 class="hidden print:block font-medium">
        {{ tabLabels[activeTab] }}
      </h3>

      <PortalMetaCampaignDetail
        v-if="activeLiveDetail"
        :detail="activeLiveDetail"
        :start-date="startDate"
        :end-date="endDate"
        :printing="printing"
        @ready="setLiveDetailReady"
      />
      <div v-else class="space-y-2">
        <div class="meta-stored-table overflow-x-auto">
          <UTable
            :columns="storedDetailColumns"
            :data="visibleStoredRows"
            empty="No stored Meta campaign data for this reporting period."
          />
        </div>
        <div v-if="needsStoredPagination" class="flex items-center justify-between gap-3 pt-1 print:hidden">
          <span class="text-xs text-muted">
            Showing {{ (storedPage - 1) * storedPageSize + 1 }}–{{ Math.min(storedPage * storedPageSize, storedDetailRows.length) }} of {{ storedDetailRows.length }} rows
          </span>
          <UPagination
            v-model:page="storedPage"
            :total="storedDetailRows.length"
            :items-per-page="storedPageSize"
            size="sm"
          />
        </div>
      </div>
    </template>
  </section>
</template>

<style>
@media print {
  body:has(.meta-report-print-target) :not(:has(.meta-report-print-target), .meta-report-print-target, .meta-report-print-target *) {
    display: none !important;
  }
  body:has(.meta-report-print-target), body :has(.meta-report-print-target) {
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
  .meta-report-print-target { border: none; font-size: 8.5pt; }
  .meta-report-print-target button { display: none !important; }
  .meta-report-print-target, .meta-report-print-target * {
    color: #18212a !important;
    background-color: transparent !important;
    border-color: #ccd3d8 !important;
  }
  .meta-report-print-target .meta-summary-table table,
  .meta-report-print-target .meta-stored-table table {
    table-layout: fixed;
    font-size: 7.5pt;
    width: 100%;
  }
  .meta-report-print-target .meta-summary-table :is(th, td),
  .meta-report-print-target .meta-stored-table :is(th, td) {
    padding: 3pt 2pt !important;
    white-space: normal !important;
    overflow-wrap: anywhere;
    font-size: 7.5pt;
  }
  .meta-report-print-target .meta-summary-table :is(th, td):first-child { width: 18%; }
  .meta-report-print-target .meta-detail-table table {
    table-layout: auto;
    font-size: 6pt;
    width: 100%;
    border-collapse: collapse;
  }
  .meta-report-print-target .meta-detail-table :is(th, td) {
    padding: 2.5pt 2pt !important;
    font-size: 6pt;
    line-height: 1.25;
    vertical-align: top;
  }
  .meta-report-print-target .meta-detail-table th {
    white-space: normal !important;
    word-break: normal;
  }
  .meta-report-print-target .meta-detail-table td.meta-print-wrap {
    white-space: normal !important;
    overflow-wrap: anywhere;
    max-width: 110pt;
  }
  .meta-report-print-target .meta-detail-table td:not(.meta-print-wrap) {
    white-space: nowrap !important;
  }
  .meta-report-print-target .overflow-auto,
  .meta-report-print-target .overflow-x-auto { overflow: visible !important; }
  .meta-report-print-target tr { break-inside: avoid; }
}
</style>
