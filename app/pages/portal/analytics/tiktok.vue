<script setup lang="ts">
import { parseDate, type CalendarDate, type DateValue } from '@internationalized/date'

definePageMeta({ layout: 'portal', middleware: 'portal-auth' })

const platform = 'tiktok'
const { fmtCurrency, fmtCompact, fmtPercent, getPlatformLabel, getPlatformIcon } = useAnalytics()

const route = useRoute()
const router = useRouter()
const { user } = usePortalAuth()
const colorMode = useColorMode()

const printing = ref(false)
async function exportPdf() {
  printing.value = true
  const prev = colorMode.preference
  const restore = () => {
    colorMode.preference = prev
    printing.value = false
    window.removeEventListener('afterprint', restore)
  }
  window.addEventListener('afterprint', restore)
  colorMode.preference = 'light'
  await nextTick()
  await new Promise(resolve => setTimeout(resolve, 400))
  window.print()
  setTimeout(restore, 2000)
}

const now = new Date()
const thirtyDaysAgo = new Date(now)
thirtyDaysAgo.setDate(now.getDate() - 30)

function formatDateISO(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function queryValue(value: unknown): string | undefined {
  return Array.isArray(value) ? value[0] : typeof value === 'string' ? value : undefined
}

function validDate(value: unknown, fallback: string): string {
  const candidate = queryValue(value)
  return candidate && /^\d{4}-\d{2}-\d{2}$/.test(candidate) ? candidate : fallback
}

const initialStart = validDate(route.query.startDate, formatDateISO(thirtyDaysAgo))
const initialEnd = validDate(route.query.endDate, formatDateISO(now))
const startDate = ref(initialStart <= initialEnd ? initialStart : initialEnd)
const endDate = ref(initialStart <= initialEnd ? initialEnd : initialStart)

function toCalendarDate(iso: string): DateValue | null {
  if (!iso) return null
  try {
    return parseDate(iso.length > 10 ? iso.slice(0, 10) : iso)
  } catch {
    return null
  }
}

const dateFormatter = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
function formatDate(iso: string): string {
  const cd = toCalendarDate(iso)
  if (!cd) return ''
  return dateFormatter.format(new Date((cd as CalendarDate).year, (cd as CalendarDate).month - 1, (cd as CalendarDate).day))
}

const startDateModel = computed({
  get: () => toCalendarDate(startDate.value),
  set: (v) => {
    if (!v) return
    const next = v.toString()
    startDate.value = next
    if (next > endDate.value) endDate.value = next
  }
})

const endDateModel = computed({
  get: () => toCalendarDate(endDate.value),
  set: (v) => {
    if (!v) return
    const next = v.toString()
    endDate.value = next
    if (next < startDate.value) startDate.value = next
  }
})

const datePresets = [
  { label: 'Last month', value: 'last-month' },
  { label: '7 days', value: '7d' },
  { label: '30 days', value: '30d' },
  { label: '90 days', value: '90d' }
] as const

function setPreset(preset: typeof datePresets[number]['value']) {
  const today = new Date()
  if (preset === 'last-month') {
    const first = new Date(today.getFullYear(), today.getMonth() - 1, 1)
    const last = new Date(today.getFullYear(), today.getMonth(), 0)
    startDate.value = formatDateISO(first)
    endDate.value = formatDateISO(last)
    return
  }
  const start = new Date(today)
  start.setDate(today.getDate() - (preset === '7d' ? 7 : preset === '90d' ? 90 : 30))
  startDate.value = formatDateISO(start)
  endDate.value = formatDateISO(today)
}

interface AnalyticsOverview {
  provisional?: boolean
  coverageNotes?: string[]
  totals: {
    spend: number | null
    impressions: number | null
    clicks: number | null
    conversions: number | null
    revenue: number | null
    cpc: number | null
    cpm: number | null
    ctr: number | null
    roas: number | null
    leads?: number
    costPerLead?: number | null
  }
}

interface TrendResponse {
  dataPoints: Array<{
    date: string
    value: number | null
    byPlatform: Record<string, number | null>
  }>
  resolution?: 'day' | 'week' | 'month'
}

const apiQuery = computed(() => ({
  startDate: startDate.value,
  endDate: endDate.value,
  platform
}))

const exportUrl = computed(() => {
  const params = new URLSearchParams(apiQuery.value)
  return `/api/portal/analytics/export?${params.toString()}`
})

const apiFetch = $fetch as <T = unknown>(
  request: string,
  options?: { query?: Record<string, unknown> }
) => Promise<T>

type FetchStatus = 'idle' | 'pending' | 'success' | 'error'
const overviewData = ref<AnalyticsOverview | null>(null)
const overviewStatus = ref<FetchStatus>('idle')

async function refreshOverview() {
  overviewStatus.value = 'pending'
  try {
    overviewData.value = await apiFetch<AnalyticsOverview>('/api/portal/analytics/overview', {
      query: apiQuery.value
    })
    overviewStatus.value = 'success'
  } catch {
    overviewStatus.value = 'error'
  }
}

const overview = computed(() => overviewData.value)
const totals = computed(() => overview.value?.totals || null)

const allowedTrendMetrics = new Set(['spend', 'impressions', 'clicks', 'leads', 'cpc', 'ctr', 'costPerLead'])
const initialMetric = queryValue(route.query.metric)
const trendMetric = ref(initialMetric && allowedTrendMetrics.has(initialMetric) ? initialMetric : 'spend')
const trendQuery = computed(() => ({
  ...apiQuery.value,
  metric: trendMetric.value,
  groupBy: 'day'
}))
const trendData = ref<TrendResponse | null>(null)
const trendStatus = ref<FetchStatus>('idle')

async function refreshTrend() {
  trendStatus.value = 'pending'
  try {
    trendData.value = await apiFetch<TrendResponse>('/api/portal/analytics/trends', {
      query: trendQuery.value
    })
    trendStatus.value = 'success'
  } catch {
    trendStatus.value = 'error'
  }
}

const trendPoints = computed(() => trendData.value?.dataPoints || [])
const trendResolution = computed(() => trendData.value?.resolution || (trendPoints.value.length > 0 && trendPoints.value.every(p => p.date.length === 7) ? 'month' : undefined))

watch(apiQuery, () => {
  void refreshOverview()
})

watch(trendQuery, () => {
  void refreshTrend()
})

watch([startDate, endDate, trendMetric], () => {
  const preservedQuery: Record<string, string> = {}
  for (const [key, value] of Object.entries(route.query)) {
    if (typeof value === 'string') preservedQuery[key] = value
  }
  preservedQuery.startDate = startDate.value
  preservedQuery.endDate = endDate.value
  preservedQuery.metric = trendMetric.value

  const current = new URLSearchParams(route.query as Record<string, string>).toString()
  const next = new URLSearchParams(preservedQuery).toString()
  if (current !== next) {
    router.replace({ query: preservedQuery })
  }
})

watch(
  () => [route.query.startDate, route.query.endDate, route.query.metric],
  () => {
    const nextStart = validDate(route.query.startDate, formatDateISO(thirtyDaysAgo))
    const nextEnd = validDate(route.query.endDate, formatDateISO(now))
    startDate.value = nextStart <= nextEnd ? nextStart : nextEnd
    endDate.value = nextStart <= nextEnd ? nextEnd : nextStart
    const metric = queryValue(route.query.metric)
    if (metric && allowedTrendMetrics.has(metric)) {
      trendMetric.value = metric
    } else if (route.query.metric) {
      trendMetric.value = 'spend'
    }
  }
)

const metricOptions = [
  { label: 'Spend', value: 'spend' },
  { label: 'Impressions', value: 'impressions' },
  { label: 'Clicks', value: 'clicks' },
  { label: 'Leads', value: 'leads' },
  { label: 'CPC', value: 'cpc' },
  { label: 'CTR', value: 'ctr' },
  { label: 'Cost / Lead', value: 'costPerLead' }
]

const loading = computed(() => overviewStatus.value === 'pending')

await Promise.all([refreshOverview(), refreshTrend()])
</script>

<template>
  <div class="w-full space-y-6 p-4 sm:p-6">
    <!-- Print-only report header -->
    <div class="hidden print:block mb-4 pb-3 border-b border-default">
      <div class="flex items-baseline justify-between">
        <h1 class="text-xl font-bold">
          {{ user?.clientName || 'Client' }} — {{ getPlatformLabel(platform) }} Performance
        </h1>
        <span class="text-sm">{{ startDate }} – {{ endDate }}</span>
      </div>
      <p class="text-xs mt-1">
        Generated {{ new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }) }} · XeroFlow Client Portal
      </p>
    </div>

    <!-- Header & Date Controls -->
    <header class="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between print:hidden">
      <div class="flex items-start gap-3">
        <UButton
          to="/portal/analytics"
          variant="ghost"
          color="neutral"
          icon="i-lucide-arrow-left"
          size="sm"
          aria-label="Back to analytics overview"
        />
        <UIcon :name="getPlatformIcon(platform)" class="w-5 h-5 mt-1 text-muted" />
        <div>
          <h1 class="text-2xl font-bold text-default">
            {{ getPlatformLabel(platform) }}
          </h1>
          <p class="mt-1 text-sm text-muted">
            Dealer-scoped TikTok advertiser, campaign, ad group, ad and daily reporting.
          </p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <UPopover>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-calendar"
            aria-label="Start date"
            class="w-36 justify-start font-normal"
          >
            {{ formatDate(startDate) || 'Start date' }}
          </UButton>
          <template #content>
            <UCalendar v-model="startDateModel" class="p-2" />
          </template>
        </UPopover>
        <span class="text-sm text-muted">to</span>
        <UPopover>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-calendar"
            aria-label="End date"
            class="w-36 justify-start font-normal"
          >
            {{ formatDate(endDate) || 'End date' }}
          </UButton>
          <template #content>
            <UCalendar v-model="endDateModel" class="p-2" />
          </template>
        </UPopover>
        <div class="flex items-center gap-1">
          <UButton
            v-for="preset in datePresets"
            :key="preset.value"
            :label="preset.label"
            size="xs"
            variant="ghost"
            color="neutral"
            @click="setPreset(preset.value)"
          />
        </div>
        <UButton
          :to="exportUrl"
          target="_blank"
          icon="i-lucide-download"
          label="Export CSV"
          size="sm"
          variant="outline"
          color="neutral"
        />
        <UButton
          icon="i-lucide-printer"
          label="Print entire platform page"
          size="sm"
          variant="outline"
          color="neutral"
          :loading="printing"
          @click="exportPdf"
        />
      </div>
    </header>

    <p v-if="!loading && overview?.provisional" class="text-sm text-muted">
      Today’s figures are provisional.
    </p>
    <UAlert
      v-if="!loading && overview?.coverageNotes?.length"
      color="warning"
      variant="subtle"
      title="Paid-media data coverage"
      :description="overview.coverageNotes.join(' ')"
    />

    <PortalTiktokCampaignReport
      :start-date="startDate"
      :end-date="endDate"
    />

    <!-- Preserved Platform KPI Summary -->
    <div v-if="loading" class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
      <USkeleton v-for="i in 6" :key="i" class="h-20 rounded-lg" />
    </div>
    <div v-else-if="totals" class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
      <div
        v-for="kpi in [
          { label: 'Spend', value: fmtCurrency(totals.spend), icon: 'i-lucide-wallet' },
          { label: 'Clicks', value: fmtCompact(totals.clicks), icon: 'i-lucide-mouse-pointer-click' },
          { label: 'Leads', value: fmtCompact(totals.leads || 0), icon: 'i-lucide-inbox' },
          { label: 'CTR', value: fmtPercent(totals.ctr), icon: 'i-lucide-percent' },
          { label: 'CPC', value: fmtCurrency(totals.cpc, 2), icon: 'i-lucide-hand-coins' },
          { label: 'Cost / Lead', value: totals.costPerLead != null ? fmtCurrency(totals.costPerLead, 2) : '-', icon: 'i-lucide-user-round-check' }
        ]"
        :key="kpi.label"
        class="p-4 rounded-lg border border-default bg-elevated/30"
      >
        <div class="flex items-center gap-2 mb-1">
          <UIcon :name="kpi.icon" class="w-4 h-4 text-muted" />
          <span class="text-xs text-muted">{{ kpi.label }}</span>
        </div>
        <p class="text-xl font-bold tabular-nums">
          {{ kpi.value }}
        </p>
      </div>
    </div>

    <!-- Preserved Platform Trend -->
    <div class="border border-default rounded-lg p-4">
      <div class="flex items-center justify-between mb-3">
        <h3 class="text-sm font-semibold">
          Trend
        </h3>
        <USelectMenu
          v-model="trendMetric"
          :items="metricOptions"
          value-key="value"
          size="xs"
          class="w-32"
        />
      </div>
      <AnalyticsTrendChart
        :data="trendPoints"
        :metric="trendMetric"
        :resolution="trendResolution"
        :loading="trendStatus === 'pending'"
      />
    </div>

    <PortalPersonaInsights
      :start-date="startDate"
      :end-date="endDate"
      :platform="platform"
    />

    <!-- Preserved Platform Campaign Table -->
    <AnalyticsCampaignTable
      :start-date="startDate"
      :end-date="endDate"
      :platforms="[platform]"
      api-base="/api/portal/analytics"
      :hide-columns="['budget', 'variance']"
      columns-storage-key="analytics:campaign-cols:portal-platform"
      show-lead-columns
      lead-link-base="/portal/leads"
    />
  </div>
</template>

<style>
@media print {
  @page { size: A4 landscape; margin: 12mm; }
  .grid > *, section, [class*="rounded-lg"] { break-inside: avoid; }
}
</style>
