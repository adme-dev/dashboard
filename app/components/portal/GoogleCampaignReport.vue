<script setup lang="ts">
const props = defineProps<{ startDate: string, endDate: string }>()
const channels = { PERFORMANCE_MAX: 'Performance Max', SEARCH: 'Search' } as const
const channel = ref<keyof typeof channels>('PERFORMANCE_MAX')
const query = computed(() => ({ channel: channel.value, startDate: props.startDate, endDate: props.endDate }))
const url = '/api/portal/analytics/google-campaign-report'
const exportUrl = computed(() => url + '?' + new URLSearchParams({ ...query.value, format: 'csv' }))
interface Row {
  period: string
  start: string
  end: string
  level: string
  campaign: string | null
  day: string | null
  observedDays: number
  spend: number | null
  clicks: number | null
  impressions: number | null
  cpc: number | null
  ctr: number | null
  conversions: number | null
  cpa: number | null
}
const { data, status, error } = await useFetch<{ rows: Row[] }>(url, { query })
const { fmtCurrency, fmtPercent } = useAnalytics()
const number = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const numeric = (value: number | null) => value == null ? '—' : number.format(value)
const money = (value: number | null) => value == null ? '—' : fmtCurrency(value, 2)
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
    label, spend: money(row.spend), impressions: numeric(row.impressions), clicks: numeric(row.clicks),
    cpc: money(row.cpc), ctr: row.ctr == null ? '—' : fmtPercent(row.ctr),
    conversions: numeric(row.conversions), cpa: money(row.cpa)
  }
}
const totals = computed(() => (data.value?.rows || []).filter(r => r.level === 'Total'))
const summary = computed(() => totals.value.map(r => display(r, r.start + ' – ' + r.end)))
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
const detail = ref<'Campaign' | 'Day' | 'actions' | 'adGroups' | 'keywords'>('Campaign')
watch(channel, () => {
  detail.value = 'Campaign'
})
const detailRows = computed(() => (data.value?.rows || [])
  .filter(r => r.level === detail.value && r.period === 'Selected')
  .map(r => display(r, r.campaign || r.day || 'Unnamed campaign')))
</script>

<template>
  <section class="space-y-4 rounded-lg border border-default p-4 sm:p-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">
        Google Ads campaign report
      </h2>
      <UButton
        :to="exportUrl"
        external
        label="Export report CSV"
        icon="i-lucide-download"
        variant="outline"
        color="neutral"
        size="sm"
        class="print:hidden"
      />
    </div>
    <h3 class="hidden print:block">
      {{ channels[channel] }}
    </h3>
    <div class="flex gap-2 print:hidden">
      <UButton
        v-for="(label, key) in channels"
        :key="key"
        :label="label"
        :aria-pressed="channel === key"
        :variant="channel === key ? 'solid' : 'outline'"
        size="sm"
        @click="channel = key"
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
      <div v-if="trends.length" class="space-y-2">
        <div class="flex items-center gap-2">
          <h3 class="font-medium">
            Daily trend
          </h3>
          <UButton
            label="Clicks"
            size="xs"
            :variant="trendMetric === 'clicks' ? 'soft' : 'ghost'"
            :aria-pressed="trendMetric === 'clicks'"
            @click="trendMetric = 'clicks'"
          />
          <UButton
            label="Impressions"
            size="xs"
            :variant="trendMetric === 'impressions' ? 'soft' : 'ghost'"
            :aria-pressed="trendMetric === 'impressions'"
            @click="trendMetric = 'impressions'"
          />
        </div>
        <div class="grid gap-4 lg:grid-cols-2">
          <div v-for="trend in trends" :key="trend.period.period" class="min-w-0">
            <p class="text-xs text-muted">
              {{ trend.period.start }} – {{ trend.period.end }}
            </p>
            <AnalyticsTrendChart :data="trend.points" :metric="trendMetric" resolution="day" />
          </div>
        </div>
      </div>
      <div class="flex flex-wrap gap-2 print:hidden">
        <UButton
          label="By campaign"
          :aria-pressed="detail === 'Campaign'"
          variant="link"
          @click="detail = 'Campaign'"
        />
        <UButton
          label="By day"
          :aria-pressed="detail === 'Day'"
          variant="link"
          @click="detail = 'Day'"
        />
        <UButton
          label="Conversion actions"
          :aria-pressed="detail === 'actions'"
          variant="link"
          @click="detail = 'actions'"
        />
        <template v-if="channel === 'SEARCH'">
          <UButton
            label="Ad groups"
            :aria-pressed="detail === 'adGroups'"
            variant="link"
            @click="detail = 'adGroups'"
          />
          <UButton
            label="Keywords"
            :aria-pressed="detail === 'keywords'"
            variant="link"
            @click="detail = 'keywords'"
          />
        </template>
      </div>
      <PortalGoogleCampaignDetail
        v-if="detail === 'actions' || detail === 'adGroups' || detail === 'keywords'"
        :channel="channel"
        :detail="detail"
        :start-date="startDate"
        :end-date="endDate"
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
