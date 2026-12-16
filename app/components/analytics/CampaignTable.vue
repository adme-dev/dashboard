<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'

const props = withDefaults(defineProps<{
  startDate: string
  endDate: string
  platforms?: string[]
  clientId?: string | null
  apiBase?: string
  hideColumns?: string[]
  showLeadColumns?: boolean
  leadLinkBase?: string
  columnsStorageKey?: string
  runningOnly?: boolean
}>(), {
  apiBase: '/api/agency/analytics',
  hideColumns: () => [],
  showLeadColumns: false,
  leadLinkBase: '',
  columnsStorageKey: 'analytics:campaign-cols',
  runningOnly: false
})

const { fmtCurrency, fmtCompact, fmtPercent, getPlatformIcon, getPlatformLabel } = useAnalytics()

const search = ref('')
const sortBy = ref('spend')
const sortDir = ref<'desc' | 'asc'>('desc')
const page = ref(1)
const pageSize = 20
const expandedId = ref<string | null>(null)

interface CampaignRow {
  campaignId: string | null
  rowKey?: string
  mediaSpendId: string
  campaignName: string
  platform: string
  campaignStatus?: string | null
  campaignType?: string | null
  clientId?: string | null
  clientName?: string | null
  spend: number
  budget: number
  budgetRolling?: boolean
  impressions: number
  clicks: number
  conversions: number
  revenue: number
  cpc: number | null
  cpm: number | null
  ctr: number | null
  roas: number | null
  costPerConversion: number | null
  conversionRate: number | null
  leadCount?: number
  nativeLeadCount?: number
  costPerLead?: number | null
  reach?: number | null
  costPerResult?: number | null
  resultType?: string | null
  bidStrategy?: string | null
  budgetType?: string | null
  endDate?: string | null
  health?: unknown
  deepLinkUrl?: string | null
}

interface CampaignsResponse {
  campaigns: CampaignRow[]
  total: number
}

// Client-side cache to avoid re-fetching on collapse/re-expand
const cache = reactive<Map<string, {
  breakdowns?: Record<string, unknown[]>
  creatives?: unknown[]
  aiSummary?: string | null
  extraMetrics?: Record<string, unknown> | null
}>>(new Map())

function campaignIdentity(row: CampaignRow): string {
  return String(row.rowKey || row.mediaSpendId || row.campaignId || `${row.platform}:${row.campaignName}`)
}

function toggleExpand(row: CampaignRow) {
  const id = campaignIdentity(row)
  expandedId.value = expandedId.value === id ? null : id
}

function getCacheEntry(mediaSpendId: string) {
  return cache.get(mediaSpendId)
}

function onBreakdownsLoaded(mediaSpendId: string, payload: { breakdowns: Record<string, unknown[]>, extraMetrics: Record<string, unknown> | null }) {
  // Spread into new object so reactive Map detects the change
  cache.set(mediaSpendId, { ...(cache.get(mediaSpendId) || {}), breakdowns: payload.breakdowns, extraMetrics: payload.extraMetrics })
}

function onCreativesLoaded(mediaSpendId: string, creatives: unknown[]) {
  cache.set(mediaSpendId, { ...(cache.get(mediaSpendId) || {}), creatives })
}

function onAiSummaryLoaded(mediaSpendId: string, summary: string | null) {
  cache.set(mediaSpendId, { ...(cache.get(mediaSpendId) || {}), aiSummary: summary })
}

function statusColor(status: string | null): 'success' | 'warning' | 'error' | 'info' | 'neutral' {
  if (!status) return 'neutral'
  const s = status.toUpperCase()
  if (s === 'ACTIVE' || s === 'ENABLED' || s === 'DELIVERING') return 'success'
  if (s === 'PAUSED' || s === 'LIMITED' || s === 'CAMPAIGN_PAUSED' || s === 'ADSET_PAUSED') return 'warning'
  if (s === 'DRAFT' || s === 'NOT_DELIVERING' || s === 'PENDING_REVIEW' || s === 'IN_PROCESS' || s === 'WITH_ISSUES' || s === 'PENDING_BILLING_INFO') return 'info'
  if (s === 'DELETED' || s === 'ARCHIVED' || s === 'REMOVED' || s === 'DISAPPROVED') return 'error'
  return 'neutral'
}

const apiQuery = computed(() => {
  const q: Record<string, string> = {
    startDate: props.startDate,
    endDate: props.endDate,
    sortBy: sortBy.value,
    sortDir: sortDir.value,
    limit: String(pageSize),
    offset: String((page.value - 1) * pageSize)
  }
  if (props.platforms?.length) q.platform = props.platforms.join(',')
  if (props.clientId) q.clientId = props.clientId
  if (search.value.trim()) q.search = search.value.trim()
  if (props.runningOnly) q.runningOnly = 'true'
  return q
})

const agencyExportUrl = computed(() => {
  if (props.apiBase !== '/api/agency/analytics') return null
  const query = new URLSearchParams(apiQuery.value)
  query.delete('limit')
  query.delete('offset')
  return `/api/agency/analytics/export?${query.toString()}`
})

const apiFetch = $fetch as <T = unknown>(request: string, options?: { query?: Record<string, unknown> }) => Promise<T>
const data = ref<CampaignsResponse | null>(null)
const status = ref<'idle' | 'pending' | 'success' | 'error'>('idle')

async function refreshCampaigns() {
  status.value = 'pending'
  try {
    data.value = await apiFetch<CampaignsResponse>(`${props.apiBase}/campaigns`, { query: apiQuery.value })
    status.value = 'success'
  } catch {
    data.value = null
    status.value = 'error'
  }
}

watch(apiQuery, () => {
  refreshCampaigns()
}, { immediate: true })

const campaigns = computed(() => data.value?.campaigns || [])
const total = computed(() => data.value?.total || 0)
const totalPages = computed(() => Math.ceil(total.value / pageSize))

function toggleSort(key: string) {
  if (sortBy.value === key) {
    sortDir.value = sortDir.value === 'desc' ? 'asc' : 'desc'
  } else {
    sortBy.value = key
    sortDir.value = 'desc'
  }
  page.value = 1
}

function sortKeyForColumn(key: string): string {
  if (key === 'campaignName') return 'campaign_name'
  if (key === 'leadCount') return 'lead_count'
  if (key === 'costPerLead') return 'cost_per_lead'
  if (key === 'costPerResult') return 'cost_per_result'
  if (key === 'endDate') return 'end_date'
  if (key === 'health') return 'health_score'
  return key
}

// ── Column definitions ────────────────────────────────────────────
const allColumns = [
  { key: 'campaignName', label: 'Campaign', sortable: true },
  { key: 'delivery', label: 'Delivery', sortable: false },
  { key: 'health', label: 'Health', sortable: true },
  { key: 'spend', label: 'Spend', sortable: true },
  { key: 'budget', label: 'Budget', sortable: true },
  { key: 'variance', label: 'Variance', sortable: false },
  { key: 'results', label: 'Results', sortable: false },
  { key: 'costPerResult', label: 'Cost / result', sortable: true },
  { key: 'impressions', label: 'Impr.', sortable: true },
  { key: 'reach', label: 'Reach', sortable: true },
  { key: 'clicks', label: 'Clicks', sortable: true },
  { key: 'ctr', label: 'CTR', sortable: true },
  { key: 'cpc', label: 'CPC', sortable: true },
  { key: 'conversions', label: 'Conv.', sortable: true },
  { key: 'leadCount', label: 'Leads', sortable: true },
  { key: 'costPerLead', label: 'Cost / Lead', sortable: true },
  { key: 'bidStrategy', label: 'Bid strategy', sortable: false },
  { key: 'endDate', label: 'Ends', sortable: true }
]

// Columns shown today by default (new Meta columns are opt-in / via preset)
const DEFAULT_VISIBLE = ['campaignName', 'spend', 'budget', 'variance', 'impressions', 'clicks', 'ctr', 'cpc', 'conversions', 'leadCount', 'costPerLead']
// "Meta Ads view" preset mirrors Ads Manager
const META_PRESET = ['campaignName', 'delivery', 'health', 'results', 'costPerResult', 'budget', 'spend', 'impressions', 'reach', 'endDate', 'bidStrategy']

const visibleKeys = ref<string[]>([...DEFAULT_VISIBLE])

// Read the persisted column set, filtered to keys that still exist. Returns null when
// there's nothing usable saved (corrupt, empty, or all-unknown), so we keep the defaults.
function loadSavedKeys(): string[] | null {
  try {
    const saved = localStorage.getItem(props.columnsStorageKey)
    if (saved) {
      const parsed = JSON.parse(saved)
      if (Array.isArray(parsed)) {
        const known = new Set(allColumns.map(c => c.key))
        const cleaned = parsed.filter((k): k is string => typeof k === 'string' && known.has(k))
        if (cleaned.length) return cleaned
      }
    }
  } catch { /* ignore corrupt storage */ }
  return null
}

// Hydrate from localStorage after mount (client-only lifecycle) — keeps SSR markup matching
// the default column set, then applies the saved preference without a hydration mismatch.
onMounted(() => {
  const saved = loadSavedKeys()
  if (saved) visibleKeys.value = saved
})

watch(visibleKeys, (v) => {
  if (import.meta.client) {
    try { localStorage.setItem(props.columnsStorageKey, JSON.stringify(v)) } catch { /* ignore */ }
  }
}, { deep: true })

function isLeadCol(key: string): boolean {
  return key === 'leadCount' || key === 'costPerLead'
}

function isVisible(key: string): boolean {
  if (key === 'campaignName') return true
  if (props.hideColumns.includes(key)) return false
  if (isLeadCol(key) && !props.showLeadColumns) return false
  return visibleKeys.value.includes(key)
}

function toggleColumn(key: string) {
  if (visibleKeys.value.includes(key)) {
    visibleKeys.value = visibleKeys.value.filter(k => k !== key)
  } else {
    visibleKeys.value = [...visibleKeys.value, key]
  }
}

function applyMetaPreset() {
  visibleKeys.value = META_PRESET.filter(k => !props.hideColumns.includes(k))
}

// Columns to render in the header — preserves allColumns order
const visibleColumns = computed(() => allColumns.filter(c => isVisible(c.key)))

// Column picker dropdown items (array of one group = DropdownMenuItem[][])
const columnPickerItems = computed<DropdownMenuItem[][]>(() => [[
  ...allColumns
    .filter(c => c.key !== 'campaignName' && !(isLeadCol(c.key) && !props.showLeadColumns) && !props.hideColumns.includes(c.key))
    .map(c => ({
      label: c.label,
      icon: visibleKeys.value.includes(c.key) ? 'i-lucide-check' : 'i-lucide-minus',
      onSelect: () => { toggleColumn(c.key) }
    }))
]])

function leadSourceForPlatform(platform: string): string | null {
  if (platform === 'google_ads') return 'google'
  if (platform === 'meta') return 'meta'
  return null
}

function leadLinkForCampaign(row: CampaignRow): string {
  if (!props.leadLinkBase) return ''
  const params = new URLSearchParams({
    from: props.startDate,
    to: props.endDate,
    campaign: String(row.campaignName || '')
  })
  if (row.campaignId) params.set('campaignId', String(row.campaignId))
  const clientId = props.clientId || row.clientId
  if (clientId) params.set('client_id', String(clientId))
  const source = leadSourceForPlatform(row.platform)
  if (source) params.set('source', source)
  return `${props.leadLinkBase}?${params.toString()}`
}

function hasLeads(row: CampaignRow): boolean {
  return Number(row.nativeLeadCount ?? row.leadCount ?? 0) > 0
}

// Reset page on search change
watch(search, () => {
  page.value = 1
})
</script>

<template>
  <div>
    <!-- Header with search -->
    <div class="flex items-center gap-3 mb-3">
      <h3 class="text-sm font-semibold text-default">
        Top Campaigns
      </h3>
      <span class="text-xs text-muted">{{ total }} total</span>
      <div class="flex items-center gap-2 ml-auto">
        <div class="w-56">
          <UInput
            v-model="search"
            placeholder="Search campaigns..."
            icon="i-lucide-search"
            size="sm"
          />
        </div>
        <UButton
          v-if="agencyExportUrl"
          :to="agencyExportUrl"
          external
          download
          size="sm"
          variant="outline"
          icon="i-lucide-download"
          label="Export campaigns"
        />
        <UButton
          size="sm"
          variant="outline"
          icon="i-lucide-facebook"
          label="Meta Ads view"
          @click="applyMetaPreset"
        />
        <UDropdownMenu
          :items="columnPickerItems"
          :content="{ align: 'end' }"
        >
          <UButton size="sm" variant="ghost" icon="i-lucide-sliders-horizontal" label="Columns" />
        </UDropdownMenu>
      </div>
    </div>

    <!-- Table -->
    <div class="border border-default rounded-lg overflow-hidden">
      <div v-if="status === 'pending'" class="p-4 space-y-3">
        <USkeleton v-for="i in 5" :key="i" class="h-10 w-full rounded" />
      </div>
      <table v-else class="w-full text-sm">
        <thead>
          <tr class="border-b border-default bg-elevated/30">
            <th
              v-for="col in visibleColumns"
              :key="col.key"
              class="px-3 py-2.5 text-left text-xs font-medium text-muted transition-colors"
              :class="[col.key !== 'campaignName' ? 'text-right' : '', col.sortable ? 'cursor-pointer hover:text-default' : '']"
              @click="col.sortable && toggleSort(sortKeyForColumn(col.key))"
            >
              <div class="flex items-center gap-1" :class="col.key !== 'campaignName' ? 'justify-end' : ''">
                {{ col.label }}
                <UIcon
                  v-if="col.sortable && sortBy === sortKeyForColumn(col.key)"
                  :name="sortDir === 'desc' ? 'i-lucide-chevron-down' : 'i-lucide-chevron-up'"
                  class="w-3 h-3"
                />
              </div>
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="row in campaigns" :key="campaignIdentity(row)">
            <tr
              class="border-b border-default/50 hover:bg-elevated/30 transition-colors cursor-pointer"
              @click="toggleExpand(row)"
            >
              <!-- 1. campaignName — always visible, never gated -->
              <td class="px-3 py-2.5 max-w-[280px]">
                <div class="flex items-center gap-2">
                  <UIcon
                    :name="expandedId === campaignIdentity(row) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                    class="w-3.5 h-3.5 text-muted shrink-0"
                  />
                  <UIcon :name="getPlatformIcon(row.platform)" class="w-4 h-4 text-muted shrink-0" />
                  <span class="truncate font-medium" :title="row.campaignName">{{ row.campaignName }}</span>
                  <!-- Inline status badge when the dedicated Delivery column is hidden (preserves default view) -->
                  <UBadge
                    v-if="!isVisible('delivery') && row.campaignStatus && row.campaignStatus !== 'UNKNOWN'"
                    variant="subtle"
                    :color="statusColor(row.campaignStatus)"
                    size="xs"
                  >
                    {{ row.campaignStatus }}
                  </UBadge>
                </div>
                <p v-if="row.clientName" class="text-xs text-muted mt-0.5 pl-[3.25rem]">
                  {{ row.clientName }}
                </p>
              </td>

              <!-- 2. delivery -->
              <td v-if="isVisible('delivery')" class="px-3 py-2.5 text-right">
                <UBadge
                  v-if="row.campaignStatus && row.campaignStatus !== 'UNKNOWN'"
                  variant="subtle"
                  :color="statusColor(row.campaignStatus)"
                  size="xs"
                >
                  {{ row.campaignStatus }}
                </UBadge>
                <span v-else class="text-muted">-</span>
              </td>

              <!-- 3. health -->
              <td v-if="isVisible('health')" class="px-3 py-2.5 text-right">
                <UTooltip v-if="row.health && (row.health as any).verdict !== 'no-target'" :text="((row.health as any).reasons || []).join(' · ') || healthLabel((row.health as any).verdict)">
                  <UBadge variant="subtle" :color="healthColor((row.health as any).verdict)" size="xs">
                    <span v-if="(row.health as any).score != null" class="tabular-nums mr-1">{{ (row.health as any).score }}</span>{{ healthLabel((row.health as any).verdict) }}
                  </UBadge>
                </UTooltip>
                <span v-else class="text-muted text-xs">{{ row.health ? healthLabel((row.health as any).verdict) : '-' }}</span>
              </td>

              <!-- 4. spend -->
              <td v-if="isVisible('spend')" class="px-3 py-2.5 text-right tabular-nums font-medium">
                {{ fmtCurrency(row.spend) }}
              </td>

              <!-- 4. budget -->
              <td v-if="isVisible('budget')" class="px-3 py-2.5 text-right tabular-nums text-muted">
                <div class="flex items-center gap-1 justify-end">
                  <UIcon
                    v-if="row.budgetRolling"
                    name="i-lucide-repeat"
                    class="w-3 h-3 text-primary shrink-0"
                    title="Rolling budget"
                  />
                  {{ (row.budget ?? 0) > 0 ? fmtCurrency(row.budget) : '-' }}
                </div>
              </td>

              <!-- 5. variance -->
              <td v-if="isVisible('variance')" class="px-3 py-2.5 text-right tabular-nums">
                <template v-if="(row.budget ?? 0) > 0">
                  <span :class="(row.budget - row.spend) >= 0 ? 'text-green-500' : 'text-red-500'">
                    {{ fmtCurrency(row.budget - row.spend) }}
                  </span>
                </template>
                <span v-else class="text-muted">-</span>
              </td>

              <!-- 6. results -->
              <td v-if="isVisible('results')" class="px-3 py-2.5 text-right tabular-nums">
                <div class="flex flex-col items-end leading-tight">
                  <span class="font-medium">{{ fmtCompact(row.conversions) }}</span>
                  <span v-if="row.resultType" class="text-[10px] text-muted">{{ row.resultType }}</span>
                </div>
              </td>

              <!-- 7. costPerResult -->
              <td v-if="isVisible('costPerResult')" class="px-3 py-2.5 text-right tabular-nums">
                {{ row.costPerResult != null ? fmtCurrency(row.costPerResult, 2) : '-' }}
              </td>

              <!-- 8. impressions -->
              <td v-if="isVisible('impressions')" class="px-3 py-2.5 text-right tabular-nums">
                {{ fmtCompact(row.impressions) }}
              </td>

              <!-- 9. reach -->
              <td v-if="isVisible('reach')" class="px-3 py-2.5 text-right tabular-nums">
                {{ row.reach ? fmtCompact(row.reach) : '-' }}
              </td>

              <!-- 10. clicks -->
              <td v-if="isVisible('clicks')" class="px-3 py-2.5 text-right tabular-nums">
                {{ fmtCompact(row.clicks) }}
              </td>

              <!-- 11. ctr -->
              <td v-if="isVisible('ctr')" class="px-3 py-2.5 text-right tabular-nums">
                {{ fmtPercent(row.ctr) }}
              </td>

              <!-- 12. cpc -->
              <td v-if="isVisible('cpc')" class="px-3 py-2.5 text-right tabular-nums">
                {{ fmtCurrency(row.cpc, 2) }}
              </td>

              <!-- 13. conversions -->
              <td v-if="isVisible('conversions')" class="px-3 py-2.5 text-right tabular-nums">
                {{ fmtCompact(row.conversions) }}
              </td>

              <!-- 14. leadCount -->
              <td v-if="isVisible('leadCount')" class="px-3 py-2.5 text-right tabular-nums">
                {{ fmtCompact(row.leadCount || 0) }}
              </td>

              <!-- 15. costPerLead -->
              <td v-if="isVisible('costPerLead')" class="px-3 py-2.5 text-right tabular-nums">
                {{ row.costPerLead != null ? fmtCurrency(row.costPerLead, 2) : '-' }}
              </td>

              <!-- 16. bidStrategy -->
              <td v-if="isVisible('bidStrategy')" class="px-3 py-2.5 text-right text-muted">
                {{ bidStrategyLabel(row.bidStrategy) }}
              </td>

              <!-- 17. endDate -->
              <td v-if="isVisible('endDate')" class="px-3 py-2.5 text-right tabular-nums">
                <template v-if="row.endDate">
                  <div class="flex flex-col items-end leading-tight">
                    <span>{{ endDateInfo(row.endDate).label }}</span>
                    <span
                      v-if="endDateInfo(row.endDate).hint"
                      class="text-[10px] font-medium"
                      :class="endDateInfo(row.endDate).tone === 'error' ? 'text-error' : 'text-warning'"
                    >{{ endDateInfo(row.endDate).hint }}</span>
                  </div>
                </template>
                <span v-else class="text-muted">-</span>
              </td>
            </tr>

            <!-- Expanded detail row (full-width) -->
            <tr v-if="expandedId === campaignIdentity(row)" class="bg-elevated/20">
              <td :colspan="visibleColumns.length" class="px-6 py-4">
                <!-- Header with campaign name + deep link -->
                <div class="flex items-center gap-3 mb-4">
                  <UIcon :name="getPlatformIcon(row.platform)" class="w-5 h-5 text-muted shrink-0" />
                  <h3 class="text-sm font-semibold text-default truncate">
                    {{ row.campaignName }}
                  </h3>
                  <div v-if="safePublicUrl(row.deepLinkUrl)" class="shrink-0 ml-auto flex items-center gap-2">
                    <span v-if="row.campaignStatus && ['DRAFT', 'PENDING_REVIEW', 'IN_PROCESS'].includes(row.campaignStatus.toUpperCase())" class="text-[10px] text-warning flex items-center gap-1">
                      <UIcon name="i-lucide-triangle-alert" class="w-3 h-3" />
                      Campaign pending setup
                    </span>
                    <a
                      :href="safePublicUrl(row.deepLinkUrl)"
                      target="_blank"
                      rel="noopener"
                      @click.stop
                    >
                      <UButton
                        size="xs"
                        variant="outline"
                        icon="i-lucide-external-link"
                        :label="`Open in ${getPlatformLabel(row.platform)}`"
                      />
                    </a>
                  </div>
                  <UButton
                    v-if="showLeadColumns && leadLinkBase && hasLeads(row)"
                    :to="leadLinkForCampaign(row)"
                    size="xs"
                    variant="outline"
                    icon="i-lucide-inbox"
                    label="View platform leads"
                    class="shrink-0"
                    @click.stop
                  />
                  <UButton
                    size="xs"
                    variant="ghost"
                    icon="i-lucide-x"
                    class="shrink-0"
                    :class="{ 'ml-auto': !row.deepLinkUrl && !(showLeadColumns && leadLinkBase && hasLeads(row)) }"
                    @click.stop="expandedId = null"
                  />
                </div>

                <!-- KPI row -->
                <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 mb-4">
                  <div
                    v-for="metric in [
                      { label: 'CPM', value: row.cpm != null ? fmtCurrency(row.cpm, 2) : '-', icon: 'i-lucide-eye' },
                      { label: 'Cost / Conv.', value: row.costPerConversion != null ? fmtCurrency(row.costPerConversion, 2) : '-', icon: 'i-lucide-receipt' },
                      { label: 'Conv. Rate', value: row.conversionRate != null ? fmtPercent(row.conversionRate) : '-', icon: 'i-lucide-funnel' },
                      { label: 'ROAS', value: row.roas != null ? row.roas.toFixed(2) + 'x' : '-', icon: 'i-lucide-trending-up' },
                      { label: 'Revenue', value: row.revenue > 0 ? fmtCurrency(row.revenue) : '-', icon: 'i-lucide-dollar-sign' },
                      { label: 'Reach', value: row.reach ? fmtCompact(row.reach) : '-', icon: 'i-lucide-users' },
                      { label: 'Cost / result', value: row.costPerResult != null ? fmtCurrency(row.costPerResult, 2) : '-', icon: 'i-lucide-target' },
                      ...(showLeadColumns ? [
                        { label: 'Leads', value: fmtCompact(row.leadCount || 0), icon: 'i-lucide-inbox' },
                        { label: 'Cost / Lead', value: row.costPerLead != null ? fmtCurrency(row.costPerLead, 2) : '-', icon: 'i-lucide-user-round-check' }
                      ] : [])
                    ]"
                    :key="metric.label"
                    class="flex items-center gap-2"
                  >
                    <div class="w-6 h-6 rounded bg-elevated flex items-center justify-center shrink-0">
                      <UIcon :name="metric.icon" class="w-3 h-3 text-muted" />
                    </div>
                    <div>
                      <p class="text-[10px] text-muted font-medium leading-none mb-0.5">
                        {{ metric.label }}
                      </p>
                      <p class="text-sm font-bold tabular-nums text-default leading-none">
                        {{ metric.value }}
                      </p>
                    </div>
                  </div>
                </div>

                <!-- Health score reasons -->
                <div v-if="row.health && (row.health as any).reasons && (row.health as any).reasons.length" class="mb-4 flex flex-wrap items-center gap-2">
                  <UBadge variant="subtle" :color="healthColor((row.health as any).verdict)" size="sm">
                    Health {{ (row.health as any).score != null ? (row.health as any).score : '' }} · {{ healthLabel((row.health as any).verdict) }}
                  </UBadge>
                  <span v-for="(reason, i) in (row.health as any).reasons" :key="i" class="text-xs text-muted">{{ reason }}{{ i < (row.health as any).reasons.length - 1 ? ' ·' : '' }}</span>
                </div>

                <!-- Extra Metrics Row -->
                <AnalyticsExtraMetricsRow
                  v-if="getCacheEntry(row.mediaSpendId)?.extraMetrics"
                  :metrics="getCacheEntry(row.mediaSpendId)!.extraMetrics!"
                  :platform="row.platform"
                  :clicks="row.clicks"
                  class="mb-4"
                />

                <PortalPersonaInsights
                  v-if="row.campaignId && (apiBase.startsWith('/api/portal') || row.clientId || clientId)"
                  class="mb-4"
                  :api-base="apiBase"
                  :client-id="row.clientId || clientId"
                  :start-date="startDate"
                  :end-date="endDate"
                  :platform="row.platform"
                  :campaign-id="row.campaignId"
                  :spend="row.spend"
                />

                <!-- Breakdowns section -->
                <div v-if="row.mediaSpendId" class="mb-4">
                  <AnalyticsBreakdownSection
                    :media-spend-id="row.mediaSpendId"
                    :platform="row.platform"
                    :api-base="apiBase"
                    :initial-data="getCacheEntry(row.mediaSpendId)?.breakdowns"
                    :initial-extra-metrics="getCacheEntry(row.mediaSpendId)?.extraMetrics"
                    @loaded="(p: { breakdowns: Record<string, unknown[]>; extraMetrics: Record<string, unknown> | null }) => onBreakdownsLoaded(row.mediaSpendId, p)"
                  />
                </div>

                <!-- Ad Creatives -->
                <div v-if="row.mediaSpendId" class="mb-4">
                  <AnalyticsCampaignCreatives
                    :media-spend-id="row.mediaSpendId"
                    :platform="row.platform"
                    :api-base="apiBase"
                    :initial-data="getCacheEntry(row.mediaSpendId)?.creatives"
                    @loaded="(c: unknown[]) => onCreativesLoaded(row.mediaSpendId, c)"
                  />
                </div>

                <!-- AI Summary -->
                <div v-if="row.mediaSpendId">
                  <AnalyticsAiSummaryCard
                    :media-spend-id="row.mediaSpendId"
                    :campaign-name="row.campaignName"
                    :platform="getPlatformLabel(row.platform)"
                    :breakdowns="getCacheEntry(row.mediaSpendId)?.breakdowns"
                    :api-base="apiBase"
                    :initial-summary="getCacheEntry(row.mediaSpendId)?.aiSummary"
                    @loaded="(s: string | null) => onAiSummaryLoaded(row.mediaSpendId, s)"
                  />
                </div>

                <!-- Campaign meta -->
                <div class="flex items-center gap-4 mt-4 pt-3 border-t border-default/50 text-xs text-muted">
                  <span class="flex items-center gap-1">
                    <UIcon :name="getPlatformIcon(row.platform)" class="w-3.5 h-3.5" />
                    {{ getPlatformLabel(row.platform) }}
                  </span>
                  <span v-if="row.campaignType">Type: {{ row.campaignType }}</span>
                  <span v-if="row.campaignStatus && row.campaignStatus !== 'UNKNOWN'">Status: {{ row.campaignStatus }}</span>
                  <span v-if="row.clientName">Client: {{ row.clientName }}</span>
                  <span v-if="row.bidStrategy">Bid: {{ bidStrategyLabel(row.bidStrategy) }}</span>
                  <span v-if="row.budgetType">Budget type: {{ budgetTypeLabel(row.budgetType) }}</span>
                  <span v-if="row.endDate" class="flex items-center gap-1">
                    Ends: {{ endDateInfo(row.endDate).label }}
                    <span
                      v-if="endDateInfo(row.endDate).hint"
                      class="font-medium"
                      :class="endDateInfo(row.endDate).tone === 'error' ? 'text-error' : 'text-warning'"
                    >({{ endDateInfo(row.endDate).hint }})</span>
                  </span>
                </div>
              </td>
            </tr>
          </template>
          <tr v-if="!campaigns.length">
            <td :colspan="visibleColumns.length" class="px-3 py-8 text-center text-muted">
              {{ search ? 'No campaigns matching search' : 'No campaign data for selected period' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Pagination -->
    <div v-if="totalPages > 1" class="flex items-center justify-between mt-3">
      <p class="text-xs text-muted">
        Showing {{ (page - 1) * pageSize + 1 }}–{{ Math.min(page * pageSize, total) }} of {{ total }}
      </p>
      <UPagination
        v-model:page="page"
        :total="total"
        :items-per-page="pageSize"
        size="sm"
      />
    </div>
  </div>
</template>
