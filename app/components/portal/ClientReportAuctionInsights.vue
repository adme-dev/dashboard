<script setup lang="ts">
interface OwnImpressionShareRow {
  campaignId: string
  campaignName: string
  channel: string
  impressions: number
  clicks: number
  spend: number | null
  currency: string | null
  searchImpressionShare: number | string | null
  searchBudgetLostImpressionShare: number | string | null
  searchRankLostImpressionShare: number | string | null
}

interface AuctionInsightsData {
  competitorMetricsAvailable: false
  apiLimitation: string
  currentImportStatus: string
  requiredFromGarrix: string[]
  ownImpressionShareStatus: 'live' | 'no_mapped_campaigns' | 'partial' | 'unavailable'
  ownImpressionShareNotice: string | null
  ownImpressionShare: OwnImpressionShareRow[]
}

const props = defineProps<{
  data: AuctionInsightsData
  googleAdsRoute: string
  startDate: string
  endDate: string
}>()

const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })

function fmtShare(value: number | string | null): string {
  if (value == null) return '—'
  if (typeof value === 'string') return value
  return `${value.toFixed(1)}%`
}

const columns = [
  { accessorKey: 'campaignName', header: 'Campaign' },
  { accessorKey: 'channel', header: 'Channel' },
  { accessorKey: 'spend', header: 'Spend' },
  { accessorKey: 'impressions', header: 'Impressions' },
  { accessorKey: 'clicks', header: 'Clicks' },
  { accessorKey: 'searchImpressionShare', header: 'Own Search impr. share' },
  { accessorKey: 'searchBudgetLostImpressionShare', header: 'Lost IS (budget)' },
  { accessorKey: 'searchRankLostImpressionShare', header: 'Lost IS (rank)' }
]

const rows = computed(() =>
  props.data.ownImpressionShare.filter(r => r.channel.toLowerCase() === 'search').map(r => ({
    campaignName: r.campaignName,
    channel: r.channel,
    spend: r.currency && r.spend != null ? `${r.currency} ${r.spend.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—',
    impressions: intFmt.format(Math.round(r.impressions)),
    clicks: intFmt.format(Math.round(r.clicks)),
    searchImpressionShare: fmtShare(r.searchImpressionShare),
    searchBudgetLostImpressionShare: fmtShare(r.searchBudgetLostImpressionShare),
    searchRankLostImpressionShare: fmtShare(r.searchRankLostImpressionShare)
  }))
)
</script>

<template>
  <section id="auction-insights" class="space-y-4 rounded-lg border border-default p-4 sm:p-6">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-lg font-semibold text-default">
            Auction Insights
          </h2>
          <UBadge color="neutral" variant="subtle" size="sm">
            Competitor shares not exposed by Google Ads API
          </UBadge>
        </div>
        <p class="mt-1 text-xs text-muted">
          Reporting period: {{ startDate }} – {{ endDate }}. Competitor auction shares are never invented or estimated.
        </p>
      </div>
      <UButton
        :to="googleAdsRoute"
        label="Open live Google Ads detail"
        trailing-icon="i-lucide-arrow-right"
        variant="outline"
        color="neutral"
        size="sm"
        class="print:hidden"
      />
    </div>

    <UAlert
      color="warning"
      variant="subtle"
      title="Competitor Auction Insights require an approved non-API source"
    >
      <template #description>
        <p class="text-sm">
          {{ data.apiLimitation }}
        </p>
        <p class="mt-1.5 text-xs">
          {{ data.currentImportStatus }}
        </p>
      </template>
    </UAlert>

    <!-- Dealer's own Search Impression Share (real Google Ads API evidence) -->
    <div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-default">
          Dealer’s own Google Ads Search Impression Share
        </h3>
        <UBadge
          :color="data.ownImpressionShareStatus === 'live' ? 'success' : 'neutral'"
          variant="subtle"
          size="xs"
        >
          {{ data.ownImpressionShareStatus === 'live'
            ? 'Live Google Ads'
            : data.ownImpressionShareStatus === 'partial'
              ? 'Partial Google Ads scope'
              : 'Unavailable for selection' }}
        </UBadge>
      </div>

      <p v-if="data.ownImpressionShareNotice" class="text-xs text-muted">
        {{ data.ownImpressionShareNotice }}
      </p>

      <UTable
        v-if="rows.length"
        :columns="columns"
        :data="rows"
      />
      <p v-else class="text-xs text-muted">
        No Search or Performance Max campaign impression-share rows were returned for this dealer in {{ startDate }} – {{ endDate }}.
      </p>
      <p class="text-[11px] text-muted">
        Google reports impression share below 10% as “&lt; 10%”, lost share above 90% as “&gt; 90%”, and omits Performance Max Search Impression Share where eligibility thresholds are not met. Values spanning disjoint campaign-mapping periods remain blank rather than averaged.
      </p>
    </div>
  </section>
</template>
