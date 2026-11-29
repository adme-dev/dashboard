<script setup lang="ts">
const props = defineProps<{ startDate: string, endDate: string }>()
const channels = { PERFORMANCE_MAX: 'Performance Max', SEARCH: 'Search' } as const
const channel = ref<keyof typeof channels>('PERFORMANCE_MAX')
const query = computed(() => ({ channel: channel.value, startDate: props.startDate, endDate: props.endDate }))
const url = '/api/portal/analytics/google-campaign-report'
const levels = ['Total', 'Campaign', 'Day'] as const
function exportUrl(level: typeof levels[number]) {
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
interface Context {
  receipts: { start: string, end: string }[]
  leads: number
  calls: number | null
  journeys: number | null
  today: string
  timezone: string
}
const dates = computed(() => ({ startDate: props.startDate, endDate: props.endDate }))
const { data: context, status: contextStatus, error: contextError, refresh: refreshContext } = useLazyFetch<Context>('/api/portal/analytics/dealer-report-context', { query: dates })
interface Row {
  period: string
  start: string
  end: string
  level: string
  campaign: string | null
  day: string | null
  syncedAt: string | null
  observedDays: number
  currency: string | null
  spend: number | null
  clicks: number | null
  impressions: number | null
  cpc: number | null
  ctr: number | null
  conversions: number | null
  cpa: number | null
}
const { data, status, error } = await useFetch<{ rows: Row[] }>(url, { query })
const { fmtPercent } = useAnalytics()
const number = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const numeric = (value: number | null) => value == null ? '—' : number.format(value)
const money = (value: number | null, currency: string | null) => value == null || !currency
  ? '—'
  : new Intl.NumberFormat('en-AU', { style: 'currency', currency, currencyDisplay: 'code' }).format(value)
const columns = [
  { accessorKey: 'spend', header: 'Spend' },
  { accessorKey: 'impressions', header: 'Impressions' },
  { accessorKey: 'clicks', header: 'Clicks' },
  { accessorKey: 'cpc', header: 'Avg. CPC' },
  { accessorKey: 'ctr', header: 'CTR' },
  { accessorKey: 'conversions', header: 'Conversions' },
  { accessorKey: 'cpa', header: 'Cost / conversion' }
]
function display(row: Row, label: string) {
  return {
    label, spend: money(row.spend, row.currency), impressions: numeric(row.impressions), clicks: numeric(row.clicks),
    cpc: money(row.cpc, row.currency), ctr: row.ctr == null ? '—' : fmtPercent(row.ctr),
    conversions: numeric(row.conversions), cpa: money(row.cpa, row.currency)
  }
}
const totals = computed(() => (data.value?.rows || []).filter(r => r.level === 'Total'))
const selected = computed(() => totals.value.find(r => r.period === 'Selected'))
const summary = computed(() => {
  const periods = totals.value.map(r => display(r, r.period + ' · ' + r.start + ' – ' + r.end))
  const current = selected.value
  const previous = totals.value.find(r => r.period === 'Previous period')
  if (!current || !previous) return periods
  function delta(key: keyof Pick<Row, 'spend' | 'impressions' | 'clicks' | 'cpc' | 'ctr' | 'conversions' | 'cpa'>) {
    if (['spend', 'cpa', 'cpc'].includes(key) && current!.currency !== previous!.currency) return '—'
    const a = current![key], b = previous![key]
    if (a == null || b == null || b === 0) return '—'
    const change = 100 * (a - b) / b
    return (change > 0 ? '+' : '') + fmtPercent(change)
  }
  return [...periods, { label: 'Relative change', spend: delta('spend'), impressions: delta('impressions'),
    clicks: delta('clicks'), cpc: delta('cpc'), ctr: delta('ctr'), conversions: delta('conversions'), cpa: delta('cpa') }]
})
function missingRanges(period: Row) {
  const days = new Set(data.value?.rows.filter(r => r.period === period.period && r.level === 'Day').map(r => r.day))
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
const trendMetric = ref<'clicks' | 'impressions'>('clicks')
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
const liveDetailReady = ref(false)
type LiveDetail = 'actions' | 'adGroups' | 'keywords' | 'searchTerms' | 'devices' | 'networks' | 'impressionShare'
type DetailTab = 'Campaign' | 'Day' | LiveDetail
const detail = ref<DetailTab>('Campaign')
const detailLabels: Record<DetailTab, string> = {
  Campaign: 'Campaigns',
  Day: 'Daily figures',
  actions: 'Conversion actions',
  adGroups: 'Ad groups',
  keywords: 'Keywords',
  searchTerms: 'Search terms',
  devices: 'Device',
  networks: 'Network',
  impressionShare: 'Impression share'
}
const activeLiveDetail = computed<LiveDetail | null>(() =>
  detail.value === 'Campaign' || detail.value === 'Day' ? null : detail.value)
function selectChannel(next: keyof typeof channels) {
  if (next !== 'SEARCH' && (detail.value === 'adGroups' || detail.value === 'keywords')) {
    detail.value = 'Campaign'
  }
  channel.value = next
}
function selectTrendMetric(next: 'clicks' | 'impressions') {
  trendMetric.value = next
}
function selectDetail(next: DetailTab) {
  detail.value = next
}
watch([detail, channel, dates], () => {
  liveDetailReady.value = false
})
watch(channel, (next) => {
  if (next !== 'SEARCH' && (detail.value === 'adGroups' || detail.value === 'keywords')) {
    detail.value = 'Campaign'
  }
})
const detailRows = computed(() => (data.value?.rows || [])
  .filter(r => r.level === detail.value && r.period === 'Selected')
  .map(r => display(r, r.campaign || r.day || 'Unnamed campaign')))
</script>

<template>
  <section :class="{ 'google-report-print-target': printing }" class="space-y-4 rounded-lg border border-default p-4 sm:p-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">
        Google Ads campaign report
      </h2>
      <div class="flex flex-wrap gap-2 print:hidden">
        <UButton
          v-for="level in levels"
          :key="level"
          :to="exportUrl(level)"
          external
          :label="({ Total: 'Totals CSV', Campaign: 'Campaign CSV', Day: 'Daily CSV' })[level]"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          label="Print / Save PDF"
          icon="i-lucide-printer"
          variant="outline"
          size="sm"
          :disabled="status !== 'success' || contextStatus !== 'success' || (!!activeLiveDetail && !liveDetailReady)"
          @click="printReport"
        />
      </div>
    </div>
    <h3 class="hidden print:block">
      {{ user?.clientName }} · {{ channels[channel] }} · {{ startDate }} – {{ endDate }}
    </h3>
    <div class="flex gap-2 print:hidden">
      <UButton
        v-for="(label, key) in channels"
        :key="key"
        :label="label"
        :aria-pressed="channel === key"
        :variant="channel === key ? 'solid' : 'outline'"
        size="sm"
        @click="selectChannel(key)"
      />
    </div>
    <p v-if="status === 'pending'" class="text-sm text-muted" role="status">
      Loading report…
    </p>
    <UAlert
      v-else-if="error"
      color="warning"
      title="Campaign report unavailable"
      :description="error.statusMessage || 'Try the report again.'"
    />
    <template v-else>
      <UTable :columns="[{ accessorKey: 'label', header: 'Reporting period' }, ...columns]" :data="summary" />
      <p v-for="r in totals" :key="r.period" class="text-xs text-muted">
        {{ r.period }} · {{ r.observedDays }} days with reported activity between {{ r.start }} and {{ r.end }}.
      </p>
      <div class="space-y-1 text-sm text-muted">
        <p v-if="selected?.syncedAt">
          Latest campaign record synced {{ new Date(selected.syncedAt).toLocaleString('en-AU', { timeZone: context?.timezone || 'Australia/Brisbane', timeZoneName: 'short' }) }}.
        </p>
        <template v-for="r in totals" :key="r.period">
          <p v-if="missingRanges(r).length">
            {{ r.period }} dates without stored campaign rows: {{ missingRanges(r).join(', ') }}.
          </p>
        </template>
        <p v-for="receipt in context?.receipts" :key="receipt.start + receipt.end">
          Google confirmed zero spend, clicks and impressions for a linked Google Ads account from {{ receipt.start }} to {{ receipt.end }}.
        </p>
        <p v-if="context && endDate >= context.today && startDate <= context.today">
          Today’s figures are provisional.
        </p>
      </div>
      <h3 class="font-medium">
        Dealer outcomes
      </h3>
      <UAlert v-if="contextError" color="warning" title="Dealer outcomes and coverage evidence could not be loaded">
        <template #actions>
          <UButton label="Retry" variant="outline" @click="refreshContext()" />
        </template>
      </UAlert>
      <dl class="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt>Google-attributed conversions · {{ channels[channel] }}</dt><dd>{{ numeric(selected?.conversions ?? null) }}</dd></div>
        <div><dt>Non-test CRM enquiries visible in the portal · all channels</dt><dd>{{ context ? numeric(context.leads) : 'Unavailable' }}</dd></div>
        <div><dt>Recorded calls · Google Ads call reporting, all campaigns</dt><dd>{{ context?.calls ?? 'No verified count' }}</dd></div>
        <div v-if="context?.journeys != null">
          <dt>Tracked sessions with a vehicle view followed by a form submission · all channels</dt><dd>{{ numeric(context.journeys) }}</dd>
        </div>
      </dl>
      <p class="text-xs text-muted">
        These measures can describe the same enquiry. Each uses its own source and scope.
      </p>
      <div v-if="trends.length" class="space-y-2 print:break-inside-avoid">
        <div class="flex items-center gap-2">
          <h3 class="font-medium">
            Daily trend <span class="hidden print:inline">· {{ trendMetric }}</span>
          </h3>
          <UButton
            label="Clicks"
            size="xs"
            :variant="trendMetric === 'clicks' ? 'soft' : 'ghost'"
            :aria-pressed="trendMetric === 'clicks'"
            @click="selectTrendMetric('clicks')"
          />
          <UButton
            label="Impressions"
            size="xs"
            :variant="trendMetric === 'impressions' ? 'soft' : 'ghost'"
            :aria-pressed="trendMetric === 'impressions'"
            @click="selectTrendMetric('impressions')"
          />
        </div>
        <div class="grid gap-4 lg:grid-cols-2">
          <div v-for="trend in trends" :key="trend.period.period" class="min-w-0">
            <p class="text-xs text-muted">
              {{ trend.period.start }} – {{ trend.period.end }}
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
      <div class="flex flex-wrap gap-2 print:hidden">
        <UButton
          label="By campaign"
          :aria-pressed="detail === 'Campaign'"
          variant="link"
          @click="selectDetail('Campaign')"
        />
        <UButton
          label="By day"
          :aria-pressed="detail === 'Day'"
          variant="link"
          @click="selectDetail('Day')"
        />
        <UButton
          label="Conversion actions"
          :aria-pressed="detail === 'actions'"
          variant="link"
          @click="selectDetail('actions')"
        />
        <template v-if="channel === 'SEARCH'">
          <UButton
            label="Ad groups"
            :aria-pressed="detail === 'adGroups'"
            variant="link"
            @click="selectDetail('adGroups')"
          />
          <UButton
            label="Keywords"
            :aria-pressed="detail === 'keywords'"
            variant="link"
            @click="selectDetail('keywords')"
          />
        </template>
        <UButton
          label="Search terms"
          :aria-pressed="detail === 'searchTerms'"
          variant="link"
          @click="selectDetail('searchTerms')"
        />
        <UButton
          label="Device"
          :aria-pressed="detail === 'devices'"
          variant="link"
          @click="selectDetail('devices')"
        />
        <UButton
          label="Network"
          :aria-pressed="detail === 'networks'"
          variant="link"
          @click="selectDetail('networks')"
        />
        <UButton
          label="Impression share"
          :aria-pressed="detail === 'impressionShare'"
          variant="link"
          @click="selectDetail('impressionShare')"
        />
      </div>
      <h3 class="hidden print:block">
        {{ detailLabels[detail] }}
      </h3>
      <PortalGoogleCampaignDetail
        v-if="activeLiveDetail"
        :channel="channel"
        :detail="activeLiveDetail"
        :start-date="startDate"
        :end-date="endDate"
        @ready="liveDetailReady = $event"
      />
      <UTable
        v-else
        :columns="[{ accessorKey: 'label', header: detail }, ...columns]"
        :data="detailRows"
        empty="No campaign data for this reporting period."
      />
    </template>
  </section>
</template>

<style>
@media print {
  body:has(.google-report-print-target) :not(:has(.google-report-print-target), .google-report-print-target, .google-report-print-target *) {
    display: none !important;
  }
  body:has(.google-report-print-target), body :has(.google-report-print-target) {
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
  .google-report-print-target { border: none; font-size: 9pt; }
  .google-report-print-target button { display: none !important; }
  .google-report-print-target, .google-report-print-target * {
    color: #18212a !important;
    background-color: transparent !important;
    border-color: #ccd3d8 !important;
  }
  .google-report-print-target table { table-layout: fixed; font-size: 8pt; width: 100%; }
  .google-report-print-target :is(th, td) {
    padding: 4pt 2pt !important;
    white-space: normal !important;
    overflow-wrap: anywhere;
    font-size: 8pt;
  }
  .google-report-print-target :is(th, td):first-child { width: 22%; }
  .google-report-print-target :is(th, td) * { white-space: normal !important; }
  .google-report-print-target .overflow-auto { overflow: visible; }
  .google-report-print-target tr { break-inside: avoid; }
}
</style>
