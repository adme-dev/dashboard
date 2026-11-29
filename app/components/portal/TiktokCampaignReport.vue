<script setup lang="ts">
const props = defineProps<{ startDate: string, endDate: string }>()

const url = '/api/portal/analytics/tiktok-campaign-report'
const storedLevels = ['Total', 'Account', 'Campaign', 'Day'] as const
const query = computed(() => ({ startDate: props.startDate, endDate: props.endDate }))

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
  campaignId: string | null
  campaign: string | null
  day: string | null
  syncedAt: string | null
  observedDays: number
  spend: number | null
  impressions: number | null
  clicks: number | null
  conversions: number | null
  cpc: number | null
  ctr: number | null
  cpm: number | null
  cpa: number | null
}

interface ReportResponse {
  rows: StoredRow[]
  context: {
    tiktokCrmLeadsSelected: number
    tiktokCrmLeadsPrevious: number
    allCrmLeadsSelected: number
    today: string
    timezone: string
    activeTikTokAccounts: number
    inactiveTikTokAccounts: number
    receipts: { start: string, end: string }[]
  }
  unavailableFields: Array<{ field: string, reason: string }>
}

const { data, status, error, refresh } = await useFetch<ReportResponse>(url, { query })
const { fmtCurrency, fmtPercent } = useAnalytics()

const number = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const numeric = (value: number | null | undefined) => value == null ? '—' : number.format(value)
const money = (value: number | null | undefined) => value == null ? '—' : fmtCurrency(value, 2)

const storedMetricColumns = [
  { accessorKey: 'spend', header: 'Spend' },
  { accessorKey: 'impressions', header: 'Impressions' },
  { accessorKey: 'clicks', header: 'Clicks' },
  { accessorKey: 'cpc', header: 'Avg. CPC' },
  { accessorKey: 'ctr', header: 'CTR' },
  { accessorKey: 'cpm', header: 'CPM' },
  { accessorKey: 'conversions', header: 'TikTok conversions' },
  { accessorKey: 'cpa', header: 'Cost / conversion' }
]

const summaryColumns = [
  { accessorKey: 'label', header: 'Reporting period' },
  ...storedMetricColumns,
  { accessorKey: 'tiktokCrmLeads', header: 'TikTok CRM leads' },
  { accessorKey: 'tiktokCrmCpl', header: 'TikTok CRM CPL' }
]

function displayStoredRow(row: StoredRow, label: string, crmLeads?: number | null) {
  const crmCpl = row.spend != null && crmLeads != null && crmLeads > 0 ? row.spend / crmLeads : null
  return {
    label,
    spend: money(row.spend),
    impressions: numeric(row.impressions),
    clicks: numeric(row.clicks),
    cpc: money(row.cpc),
    ctr: row.ctr == null ? '—' : fmtPercent(row.ctr),
    cpm: money(row.cpm),
    conversions: numeric(row.conversions),
    cpa: money(row.cpa),
    tiktokCrmLeads: crmLeads == null ? '—' : numeric(crmLeads),
    tiktokCrmCpl: money(crmCpl)
  }
}

const reportContext = computed(() => data.value?.context ?? null)
const totals = computed(() => (data.value?.rows || []).filter(r => r.level === 'Total'))
const selected = computed(() => totals.value.find(r => r.period === 'Selected'))
const previous = computed(() => totals.value.find(r => r.period === 'Previous period'))

const summaryRows = computed(() => {
  const ctx = reportContext.value
  const periods = totals.value.map(r => displayStoredRow(
    r,
    `${r.period} · ${r.start} – ${r.end}`,
    r.period === 'Selected' ? ctx?.tiktokCrmLeadsSelected : ctx?.tiktokCrmLeadsPrevious
  ))
  if (!selected.value || !previous.value) return periods
  type MetricKey = 'spend' | 'impressions' | 'clicks' | 'cpc' | 'ctr' | 'cpm' | 'conversions' | 'cpa'
  const delta = (key: MetricKey) => {
    const a = selected.value![key]
    const b = previous.value![key]
    if (a == null || b == null || b === 0) return '—'
    const change = (100 * (a - b)) / b
    return (change > 0 ? '+' : '') + fmtPercent(change)
  }
  const crmDelta = () => {
    if (!ctx || ctx.tiktokCrmLeadsPrevious === 0) return '—'
    const change = (100 * (ctx.tiktokCrmLeadsSelected - ctx.tiktokCrmLeadsPrevious)) / ctx.tiktokCrmLeadsPrevious
    return (change > 0 ? '+' : '') + fmtPercent(change)
  }
  return [
    ...periods,
    {
      label: 'Relative change',
      spend: delta('spend'),
      impressions: delta('impressions'),
      clicks: delta('clicks'),
      cpc: delta('cpc'),
      ctr: delta('ctr'),
      cpm: delta('cpm'),
      conversions: delta('conversions'),
      cpa: delta('cpa'),
      tiktokCrmLeads: crmDelta(),
      tiktokCrmCpl: '—'
    }
  ]
})

function missingRanges(period: StoredRow) {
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

type TrendMetricKey = 'spend' | 'clicks' | 'impressions'
const trendMetric = ref<TrendMetricKey>('spend')

function selectTrendMetric(next: TrendMetricKey) {
  trendMetric.value = next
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

type DetailTab = 'Account' | 'Campaign' | 'Day' | 'liveAccount' | 'liveCampaign' | 'liveAdgroup' | 'liveAd' | 'liveActions'
const detailTab = ref<DetailTab>('Campaign')
const liveDetailReady = ref(false)

function selectDetailTab(next: DetailTab) {
  detailTab.value = next
}

watch([detailTab, query], () => {
  liveDetailReady.value = false
})

const liveDetailType = computed<'account' | 'campaign' | 'adgroup' | 'ad' | 'actions' | null>(() => {
  if (detailTab.value === 'liveAccount') return 'account'
  if (detailTab.value === 'liveCampaign') return 'campaign'
  if (detailTab.value === 'liveAdgroup') return 'adgroup'
  if (detailTab.value === 'liveAd') return 'ad'
  if (detailTab.value === 'liveActions') return 'actions'
  return null
})

const storedDetailRows = computed(() => (data.value?.rows || [])
  .filter(r => r.level === detailTab.value && r.period === 'Selected')
  .map(r => displayStoredRow(r, r.campaign || r.accountName || r.day || 'Unnamed TikTok campaign')))

const printReady = computed(() =>
  status.value === 'success' && (!liveDetailType.value || liveDetailReady.value)
)
</script>

<template>
  <section :class="{ 'tiktok-report-print-target': printing }" class="space-y-4 rounded-lg border border-default p-4 sm:p-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="space-y-1">
        <h2 class="text-lg font-semibold">
          TikTok Ads report
        </h2>
        <p class="text-xs text-muted">
          Dealer-scoped TikTok advertiser, campaign, ad group, ad and daily metrics with period-unique reach, video views and SubmitForm/Contact actions.
        </p>
      </div>
      <div class="flex flex-wrap gap-2 print:hidden">
        <UButton
          v-for="level in storedLevels"
          :key="level"
          :to="exportUrl(level)"
          external
          :label="({ Total: 'Totals CSV', Account: 'Advertiser CSV', Campaign: 'Campaign CSV', Day: 'Daily CSV' })[level]"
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
      {{ user?.clientName }} · TikTok Ads · {{ startDate }} – {{ endDate }}
    </h3>

    <p v-if="status === 'pending'" class="text-sm text-muted" role="status">
      Loading TikTok Ads report…
    </p>

    <UAlert
      v-else-if="error"
      color="warning"
      title="TikTok Ads report unavailable"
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
        v-if="reportContext && reportContext.activeTikTokAccounts === 0"
        color="info"
        variant="subtle"
        title="No active TikTok advertiser account is connected for this dealer"
        description="Connect and map the dealer's TikTok Ads advertiser via OAuth and run TikTok spend sync before verifying spend, reach, video views, SubmitForm or Contact metrics."
      />
      <UAlert
        v-else-if="reportContext && reportContext.inactiveTikTokAccounts > 0"
        color="warning"
        variant="subtle"
        :title="`${reportContext.inactiveTikTokAccounts} linked TikTok advertiser connection(s) are disconnected`"
        description="Live TikTok breakdown exports will remain incomplete until disconnected accounts are re-authenticated."
      />

      <!-- Summary table -->
      <UTable :columns="summaryColumns" :data="summaryRows" />

      <!-- Coverage & provenance -->
      <div class="space-y-1 text-xs text-muted">
        <p v-for="r in totals" :key="r.period">
          {{ r.period }} · {{ r.observedDays }} day(s) with stored TikTok rows between {{ r.start }} and {{ r.end }}.
        </p>
        <p v-if="selected?.syncedAt">
          Latest campaign record synced {{ new Date(selected.syncedAt).toLocaleString('en-AU', { timeZone: reportContext?.timezone || 'Australia/Brisbane', timeZoneName: 'short' }) }}.
        </p>
        <template v-for="r in totals" :key="'gap-' + r.period">
          <p v-if="missingRanges(r).length">
            {{ r.period }} dates without stored TikTok rows: {{ missingRanges(r).join(', ') }}.
          </p>
        </template>
        <p v-for="receipt in reportContext?.receipts" :key="receipt.start + receipt.end">
          TikTok confirmed zero spend, clicks and impressions for a linked advertiser account from {{ receipt.start }} to {{ receipt.end }}.
        </p>
        <p v-if="reportContext && endDate >= reportContext.today && startDate <= reportContext.today">
          Today’s figures are provisional.
        </p>
        <p>
          TikTok-reported conversions (including SubmitForm/Contact) and portal-visible non-test CRM leads are reported separately; they can overlap for the same customer.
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
              { key: 'spend', label: 'Spend' },
              { key: 'clicks', label: 'Clicks' },
              { key: 'impressions', label: 'Impressions' }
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
              :metric="trendMetric"
              resolution="day"
              :scale-max="sharedMax"
            />
          </div>
        </div>
      </div>

      <!-- Grain & live breakdown selector -->
      <div class="flex flex-wrap gap-2 print:hidden">
        <UButton
          v-for="tab in [
            { key: 'Account', label: 'Stored advertisers' },
            { key: 'Campaign', label: 'Stored campaigns' },
            { key: 'Day', label: 'By day' },
            { key: 'liveAccount', label: 'Live advertiser (reach)' },
            { key: 'liveCampaign', label: 'Live campaigns' },
            { key: 'liveAdgroup', label: 'Ad groups' },
            { key: 'liveAd', label: 'Ads' },
            { key: 'liveActions', label: 'SubmitForm / Contact actions' }
          ] as const"
          :key="tab.key"
          :label="tab.label"
          :aria-pressed="detailTab === tab.key"
          :variant="detailTab === tab.key ? 'soft' : 'ghost'"
          size="sm"
          @click="selectDetailTab(tab.key)"
        />
      </div>

      <PortalTiktokCampaignDetail
        v-if="liveDetailType"
        :detail="liveDetailType"
        :start-date="startDate"
        :end-date="endDate"
        @ready="liveDetailReady = $event"
      />
      <UTable
        v-else
        :columns="[{ accessorKey: 'label', header: detailTab }, ...storedMetricColumns]"
        :data="storedDetailRows"
        empty="No stored TikTok Ads rows for this reporting period."
      />

      <!-- Unavailable stored fields disclosure -->
      <div class="rounded-md border border-default bg-elevated/20 p-3 space-y-2">
        <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">
          Stored vs live TikTok metric availability
        </h3>
        <ul class="space-y-1 text-xs text-muted">
          <li v-for="item in data.unavailableFields" :key="item.field">
            <span class="font-medium text-default">{{ item.field }}:</span> {{ item.reason }}
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

<style>
@media print {
  body:has(.tiktok-report-print-target) :not(:has(.tiktok-report-print-target), .tiktok-report-print-target, .tiktok-report-print-target *) {
    display: none !important;
  }
  body:has(.tiktok-report-print-target), body :has(.tiktok-report-print-target) {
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
  .tiktok-report-print-target { border: none; font-size: 9pt; }
  .tiktok-report-print-target button { display: none !important; }
  .tiktok-report-print-target, .tiktok-report-print-target * {
    color: #18212a !important;
    background-color: transparent !important;
    border-color: #ccd3d8 !important;
  }
  .tiktok-report-print-target table { table-layout: fixed; font-size: 8pt; width: 100%; }
  .tiktok-report-print-target :is(th, td) {
    padding: 4pt 2pt !important;
    white-space: normal !important;
    overflow-wrap: anywhere;
    font-size: 8pt;
  }
  .tiktok-report-print-target tr { break-inside: avoid; }
}
</style>
