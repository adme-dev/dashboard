<script setup lang="ts">
interface VerifiedWebsite {
  url: string
  source: string
  sourceLabel: string
}

interface CoverData {
  clientId: string
  clientName: string
  clientLogo: string | null
  industry: string | null
  reportingTimezone: string
  currency: string | null
  currencies?: string[]
  currencyStatus?: 'single' | 'mixed' | 'unknown' | 'none'
  currencyNote: string | null
  today: string
  provisional: boolean
  websites: VerifiedWebsite[]
  period: {
    startDate: string
    endDate: string
    prevStart: string
    prevEnd: string
    isFullCalendarMonth: boolean
  }
  expectedDays: number
  crmLeadsSelected: number
  ga4MappedProperties: number
  ga4PropertyNames: string[]
}

interface ChannelSummary {
  key: string
  label: string
  route: string
  available: boolean
  observedDays: number
  expectedDays: number
  spend: number | null
  currency: string | null
  currencies?: string[]
  spendWithheldReason: string | null
  impressions: number | null
  clicks: number | null
  conversions: number | null
  latestSyncedAt: string | null
  statusNote: string
}

interface TemplatePage {
  pageNumber: number
  lookerPage: string
  sectionType: 'on_page' | 'linked_route'
  status: 'ready' | 'partial' | 'blocked_prerequisite' | 'unsupported_api'
  statusLabel: string
  summary: string
  routePath: string | null
  anchor: string | null
}

defineProps<{
  cover: CoverData
  channelSummaries: ChannelSummary[]
  templatePages: TemplatePage[]
  overviewRoute: string
  summaryCsvUrl: string
}>()

const intFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
const decFmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })

function statusBadgeColor(status: TemplatePage['status']): 'success' | 'warning' | 'neutral' | 'error' {
  switch (status) {
    case 'ready': return 'success'
    case 'partial': return 'warning'
    case 'blocked_prerequisite': return 'warning'
    case 'unsupported_api': return 'neutral'
  }
}

function fmtSync(iso: string | null, tz: string): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-AU', { timeZone: tz, timeZoneName: 'short' })
}
</script>

<template>
  <section id="cover" class="space-y-5 rounded-lg border border-default p-4 sm:p-6">
    <!-- Cover identity header -->
    <div class="flex flex-wrap items-start justify-between gap-4 border-b border-default pb-4">
      <div class="flex items-start gap-3">
        <UAvatar
          v-if="cover.clientLogo"
          :src="cover.clientLogo"
          :alt="cover.clientName"
          size="lg"
          class="shrink-0"
        />
        <div v-else class="w-11 h-11 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
          <UIcon name="i-lucide-building-2" class="w-5 h-5 text-primary" />
        </div>
        <div>
          <p class="text-xs font-medium uppercase tracking-wider text-muted">
            Client Performance Report · Cover
          </p>
          <h2 class="text-xl font-bold text-default mt-0.5">
            {{ cover.clientName }}
          </h2>
          <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <template v-if="cover.websites.length">
              <span v-for="site in cover.websites" :key="site.url" class="inline-flex items-center gap-1">
                <UIcon name="i-lucide-globe" class="w-3.5 h-3.5" />
                <span class="font-medium text-default">{{ site.url }}</span>
                <span>({{ site.sourceLabel }})</span>
              </span>
            </template>
            <span v-else class="inline-flex items-center gap-1 text-warning">
              <UIcon name="i-lucide-globe" class="w-3.5 h-3.5" />
              Website not recorded in XeroFlow for this dealer
            </span>
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 print:hidden">
        <UButton
          :to="overviewRoute"
          label="Cross-channel overview"
          icon="i-lucide-bar-chart-4"
          variant="outline"
          color="neutral"
          size="sm"
        />
        <UButton
          :to="summaryCsvUrl"
          external
          label="Summary CSV"
          icon="i-lucide-download"
          variant="outline"
          color="neutral"
          size="sm"
        />
      </div>
    </div>

    <!-- Period & identity metadata strip -->
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="rounded-lg border border-default bg-elevated/30 p-3">
        <p class="text-xs text-muted">
          Selected reporting period
        </p>
        <p class="mt-1 text-sm font-semibold tabular-nums text-default">
          {{ cover.period.startDate }} – {{ cover.period.endDate }}
        </p>
        <p class="text-[11px] text-muted mt-0.5">
          {{ cover.expectedDays }} calendar days · {{ cover.period.isFullCalendarMonth ? 'Full calendar month' : 'Custom date window' }}
        </p>
      </div>
      <div class="rounded-lg border border-default bg-elevated/30 p-3">
        <p class="text-xs text-muted">
          Comparison period
        </p>
        <p class="mt-1 text-sm font-semibold tabular-nums text-default">
          {{ cover.period.prevStart }} – {{ cover.period.prevEnd }}
        </p>
        <p class="text-[11px] text-muted mt-0.5">
          {{ cover.period.isFullCalendarMonth ? 'Prior full calendar month' : 'Immediately preceding equal window' }}
        </p>
      </div>
      <div class="rounded-lg border border-default bg-elevated/30 p-3">
        <p class="text-xs text-muted">
          Reporting timezone &amp; currency
        </p>
        <p class="mt-1 text-sm font-semibold text-default">
          {{ cover.reportingTimezone }}<template v-if="cover.currency">
            · {{ cover.currency }}
          </template>
        </p>
        <p class="text-[11px] text-muted mt-0.5">
          <span v-if="cover.currencyNote" class="block">{{ cover.currencyNote }}</span>
          {{ cover.provisional ? 'Includes today (provisional figures)' : `Closed dates relative to ${cover.today}` }}
        </p>
      </div>
      <div class="rounded-lg border border-default bg-elevated/30 p-3">
        <p class="text-xs text-muted">
          Portal-visible CRM enquiries
        </p>
        <p class="mt-1 text-sm font-semibold tabular-nums text-default">
          {{ intFmt.format(cover.crmLeadsSelected) }} non-test leads
        </p>
        <p class="text-[11px] text-muted mt-0.5">
          All channels · separate from platform conversions
        </p>
      </div>
    </div>

    <UAlert
      v-if="cover.provisional"
      color="info"
      variant="subtle"
      title="Provisional reporting period"
      description="The selected period includes today in the dealer’s reporting timezone. Ad platforms and GA4 can restate recent activity."
    />

    <!-- Connected channel reports (all 5 Garrix sources + date-preserving links) -->
    <div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-default">
          Channel &amp; source reports
        </h3>
        <p class="text-xs text-muted">
          Every link preserves the selected dates ({{ cover.period.startDate }} to {{ cover.period.endDate }}).
        </p>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        <div
          v-for="ch in channelSummaries"
          :key="ch.key"
          class="rounded-lg border border-default p-3 flex flex-col justify-between gap-2"
        >
          <div class="space-y-1">
            <div class="flex items-start justify-between gap-2">
              <p class="text-sm font-medium text-default">
                {{ ch.label }}
              </p>
              <UBadge :color="ch.available ? 'success' : 'neutral'" variant="subtle" size="xs">
                {{ ch.available ? 'Data available' : 'Check setup' }}
              </UBadge>
            </div>
            <p class="text-xs text-muted">
              {{ ch.statusNote }}
            </p>
            <p v-if="ch.spendWithheldReason" class="text-xs text-warning">
              {{ ch.spendWithheldReason }}
            </p>
            <div v-if="ch.spend != null || ch.clicks != null" class="flex flex-wrap gap-x-3 gap-y-0.5 pt-1 text-xs tabular-nums text-default">
              <span v-if="ch.spend != null && ch.currency">Spend {{ ch.currency }} {{ ch.spend.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</span>
              <span v-if="ch.impressions != null">{{ intFmt.format(ch.impressions) }} impr.</span>
              <span v-if="ch.clicks != null">{{ intFmt.format(ch.clicks) }} clicks</span>
              <span v-if="ch.conversions != null">{{ decFmt.format(ch.conversions) }} conv.</span>
            </div>
            <p v-if="ch.latestSyncedAt" class="text-[11px] text-muted">
              Synced {{ fmtSync(ch.latestSyncedAt, cover.reportingTimezone) }}
            </p>
          </div>
          <div class="pt-1 print:hidden">
            <UButton
              :to="ch.route"
              label="Open channel report"
              trailing-icon="i-lucide-arrow-right"
              variant="soft"
              color="neutral"
              size="xs"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Nine-page Looker Studio template inventory -->
    <div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-default">
          Report contents
        </h3>
        <p class="text-xs text-muted">
          Open a section to see its figures and data coverage for this period.
        </p>
      </div>
      <div class="divide-y divide-default rounded-lg border border-default">
        <div
          v-for="item in templatePages"
          :key="item.pageNumber"
          class="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm"
        >
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs font-mono text-muted">0{{ item.pageNumber }}</span>
              <span class="font-medium text-default">{{ item.lookerPage }}</span>
              <UBadge :color="statusBadgeColor(item.status)" variant="subtle" size="xs">
                {{ item.statusLabel }}
              </UBadge>
            </div>
            <p class="text-xs text-muted mt-0.5">
              {{ item.summary }}
            </p>
          </div>
          <div class="print:hidden shrink-0">
            <UButton
              v-if="item.routePath"
              :to="item.routePath"
              label="Open"
              trailing-icon="i-lucide-arrow-right"
              variant="outline"
              color="neutral"
              size="xs"
            />
            <UButton
              v-else-if="item.anchor"
              :to="item.anchor"
              label="Jump to section"
              trailing-icon="i-lucide-arrow-down"
              variant="ghost"
              color="neutral"
              size="xs"
            />
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
