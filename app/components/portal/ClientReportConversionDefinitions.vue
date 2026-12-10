<script setup lang="ts">
interface ConversionActionSummary {
  actionName: string
  category: string
  categoryLabel: string
  externalSource: string
  externalSourceLabel: string
  channels: string[]
  campaignCount: number
  conversions: number
  allConversions: number
  nonPrimaryDelta: number
  isLocalOrGoogleHosted: boolean
  primaryForGoal?: boolean | null
  includeInConversionsMetric?: boolean | null
  configuredRoleLabel?: string
}

interface ServerRoutingRow {
  platform: string
  enabled: boolean
  healthStatus: string | null
  canonicalEventName: string | null
  providerEventName: string | null
  mappingActive: boolean | null
}

interface ConversionDefinitionsData {
  liveStatus: 'live' | 'no_mapped_campaigns' | 'partial' | 'unavailable'
  incomplete: boolean
  notice: string | null
  actions: ConversionActionSummary[]
  serverRouting: ServerRoutingRow[]
  requiredFromGarrix: string[]
}

const props = defineProps<{
  data: ConversionDefinitionsData
  startDate: string
  endDate: string
  csvUrl: string
  googleAdsRoute: string
}>()

const decFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })

const actionColumns = [
  { accessorKey: 'actionName', header: 'Conversion action' },
  { accessorKey: 'categoryLabel', header: 'Category' },
  { accessorKey: 'externalSourceLabel', header: 'Data source' },
  { accessorKey: 'configuredRoleLabel', header: 'Goal role' },
  { accessorKey: 'localFlag', header: 'Local / Google hosted' },
  { accessorKey: 'channels', header: 'Channels' },
  { accessorKey: 'campaignCount', header: 'Campaigns' },
  { accessorKey: 'conversions', header: 'Primary conversions' },
  { accessorKey: 'allConversions', header: 'All conversions' },
  { accessorKey: 'nonPrimaryDelta', header: 'Secondary / local delta' }
]

const actionRows = computed(() =>
  props.data.actions.map(a => ({
    actionName: a.actionName,
    categoryLabel: a.categoryLabel,
    externalSourceLabel: a.externalSourceLabel,
    configuredRoleLabel: a.configuredRoleLabel || '—',
    localFlag: a.isLocalOrGoogleHosted ? 'Yes (Local / Google hosted)' : 'No',
    channels: a.channels.join(', '),
    campaignCount: intFmt.format(a.campaignCount),
    conversions: decFmt.format(a.conversions),
    allConversions: decFmt.format(a.allConversions),
    nonPrimaryDelta: decFmt.format(a.nonPrimaryDelta)
  }))
)

const routingColumns = [
  { accessorKey: 'platform', header: 'Destination platform' },
  { accessorKey: 'destinationState', header: 'Destination state' },
  { accessorKey: 'canonicalEventName', header: 'Canonical event' },
  { accessorKey: 'providerEventName', header: 'Provider event name' },
  { accessorKey: 'mappingState', header: 'Mapping status' }
]

const routingRows = computed(() =>
  props.data.serverRouting.map(r => ({
    platform: r.platform,
    destinationState: `${r.enabled ? 'Enabled' : 'Disabled'}${r.healthStatus ? ` · ${r.healthStatus}` : ''}`,
    canonicalEventName: r.canonicalEventName || '—',
    providerEventName: r.providerEventName || '—',
    mappingState: r.mappingActive == null ? '—' : r.mappingActive ? 'Active' : 'Inactive'
  }))
)

const canExportCsv = computed(() =>
  props.data.liveStatus === 'live' && !props.data.incomplete
)
</script>

<template>
  <section id="conversion-actions" class="space-y-4 rounded-lg border border-default p-4 sm:p-6">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-lg font-semibold text-default">
            About Google Ads All Conversions &amp; Local Conversions
          </h2>
          <UBadge
            :color="data.liveStatus === 'live' ? 'success' : 'warning'"
            variant="subtle"
            size="sm"
          >
            {{ data.liveStatus === 'live'
              ? `${data.actions.length} observed actions`
              : data.liveStatus === 'partial'
                ? 'Partial Google Ads scope'
                : 'Live Google Ads unavailable' }}
          </UBadge>
        </div>
        <p class="mt-1 text-xs text-muted">
          Observed Google Ads conversion actions across this dealer’s mapped campaigns for {{ startDate }} – {{ endDate }}.
        </p>
      </div>

      <div class="flex flex-wrap gap-2 print:hidden">
        <UButton
          v-if="canExportCsv"
          :to="csvUrl"
          external
          label="Conversion actions CSV"
          icon="i-lucide-download"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          :to="googleAdsRoute"
          label="Open Google Ads report"
          trailing-icon="i-lucide-arrow-right"
          variant="outline"
          color="neutral"
          size="sm"
        />
      </div>
    </div>

    <!-- Standard Google Ads factual explanation -->
    <div class="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
      <div class="rounded-lg border border-default bg-elevated/30 p-3 space-y-1">
        <p class="font-semibold text-default">
          Conversions (Primary)
        </p>
        <p class="text-muted">
          Counts actions marked “Include in Conversions” in Google Ads and used by Smart Bidding. Data-driven attribution can produce fractional totals, and newly added multi-source API actions can report in All Conversions only during Google’s 14-day trial window.
        </p>
      </div>
      <div class="rounded-lg border border-default bg-elevated/30 p-3 space-y-1">
        <p class="font-semibold text-default">
          All Conversions
        </p>
        <p class="text-muted">
          Includes Primary Conversions plus Secondary (observation-only) actions and Google-hosted Local Actions. Usually higher than Primary Conversions and CRM enquiries.
        </p>
      </div>
      <div class="rounded-lg border border-default bg-elevated/30 p-3 space-y-1">
        <p class="font-semibold text-default">
          Google Ads Local Conversions
        </p>
        <p class="text-muted">
          Google-hosted local engagement actions (such as Get Directions, Click-to-Call, Store Visits and local Website Visits) tracked via linked Business Profile locations.
        </p>
      </div>
    </div>

    <UAlert
      v-if="data.notice"
      color="warning"
      variant="subtle"
      title="Google Ads conversion-action coverage note"
      :description="data.notice"
    />

    <UTable
      :columns="actionColumns"
      :data="actionRows"
      empty="No Google Ads conversion actions were observed on this dealer’s mapped campaigns during the selected period."
    />

    <!-- Dealer's configured XeroFlow server-side conversion routing (if present) -->
    <div v-if="routingRows.length" class="space-y-2 pt-2">
      <h3 class="text-sm font-semibold text-default">
        Configured XeroFlow server-side conversion routing
      </h3>
      <p class="text-xs text-muted">
        Active server-side conversion destinations and canonical event mappings configured for this dealer in XeroFlow.
      </p>
      <UTable :columns="routingColumns" :data="routingRows" />
    </div>
  </section>
</template>
