<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type {
  ClientReportPrintPackData,
  DealerContextPayload,
  Ga4DimensionPayload,
  Ga4EventsPayload,
  Ga4SummaryPayload,
  GbpReportPayload,
  GoogleCampaignRow,
  GoogleDetailResponse,
  MetaReportPayload,
  TikTokReportPayload
} from '~/components/portal/ClientReportPrintPack.vue'
import {
  buildClientReportBackUrl,
  buildCompleteCsvLinks,
  normalizeClientReportPrintQuery
} from '~/utils/clientReportPrint'

definePageMeta({ layout: false, middleware: 'portal-auth' })

const route = useRoute()
const router = useRouter()
const { user } = usePortalAuth()

const filters = computed(() =>
  normalizeClientReportPrintQuery(route.query as Record<string, string | string[] | null | undefined>)
)

const backUrl = computed(() => buildClientReportBackUrl(filters.value))
const csvLinks = computed(() =>
  buildCompleteCsvLinks(filters.value.startDate, filters.value.endDate, filters.value.ga4PropertyId)
)

const apiFetch = $fetch as <T = unknown>(
  request: string,
  options?: { query?: Record<string, unknown> }
) => Promise<T>

const pack = ref<ClientReportPrintPackData | null>(null)
const status = ref<'idle' | 'pending' | 'success' | 'error'>('idle')
const errorMessage = ref<string | null>(null)
const renderedReady = ref(false)
const printing = ref(false)

const canPrint = computed(() => status.value === 'success' && Boolean(pack.value) && renderedReady.value && !printing.value)

useHead(() => ({
  title: `${pack.value?.core.cover.clientName || user.value?.clientName || 'Client'} — Full Monthly Report — ${filters.value.startDate} to ${filters.value.endDate}`,
  meta: [{ name: 'robots', content: 'noindex, nofollow' }]
}))

function extractError(reason: unknown, fallback: string): string {
  if (reason && typeof reason === 'object') {
    const err = reason as { data?: { statusMessage?: string }, statusMessage?: string, message?: string }
    return err.data?.statusMessage || err.statusMessage || err.message || fallback
  }
  return fallback
}

function animationFrame(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()))
}

async function waitForPrintRendering() {
  renderedReady.value = false
  await nextTick()
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise(resolve => setTimeout(resolve, 3000))
    ])
  }
  if (typeof requestAnimationFrame !== 'undefined') {
    await animationFrame()
    await animationFrame()
  }
  renderedReady.value = true
}

let loadSeq = 0

async function loadPrintPack() {
  const reqId = ++loadSeq
  status.value = 'pending'
  errorMessage.value = null
  renderedReady.value = false

  const { startDate, endDate, ga4PropertyId } = filters.value
  const dates = { startDate, endDate }
  const ga4Query = ga4PropertyId ? { ...dates, propertyId: ga4PropertyId } : dates

  try {
    const core = await apiFetch<ClientReportPrintPackData['core']>('/api/portal/analytics/client-report', {
      query: dates
    })
    if (reqId !== loadSeq) return

    // Fetch all dealer-scoped walkthrough channel reports in parallel; partial failures degrade cleanly.
    const [
      dealerContextRes,
      googlePmaxRes,
      googleSearchRes,
      metaRes,
      ga4AllRes,
      gbpRes,
      tiktokRes
    ] = await Promise.allSettled([
      apiFetch<DealerContextPayload>('/api/portal/analytics/dealer-report-context', { query: dates }),
      apiFetch<{ rows: GoogleCampaignRow[] }>('/api/portal/analytics/google-campaign-report', {
        query: { ...dates, channel: 'PERFORMANCE_MAX' }
      }),
      apiFetch<{ rows: GoogleCampaignRow[] }>('/api/portal/analytics/google-campaign-report', {
        query: { ...dates, channel: 'SEARCH' }
      }),
      apiFetch<MetaReportPayload>('/api/portal/analytics/meta-campaign-report', { query: dates }),
      apiFetch<Ga4SummaryPayload>('/api/portal/analytics/ga4-report', { query: { ...ga4Query, scope: 'all' } }),
      apiFetch<GbpReportPayload>('/api/portal/analytics/gbp-report', { query: dates }),
      apiFetch<TikTokReportPayload>('/api/portal/analytics/tiktok-campaign-report', { query: dates })
    ])
    if (reqId !== loadSeq) return

    const sectionErrors: Record<string, string> = {}
    function unwrap<T>(res: PromiseSettledResult<T>, key: string, fallback: string): T | null {
      if (res.status === 'fulfilled') return res.value
      sectionErrors[key] = extractError(res.reason, fallback)
      return null
    }

    const dealerContext = unwrap(dealerContextRes, 'dealerContext', 'Dealer outcomes unavailable')
    const googlePmax = unwrap(googlePmaxRes, 'googlePmax', 'Performance Max report unavailable')
    const googleSearch = unwrap(googleSearchRes, 'googleSearch', 'Search report unavailable')
    const meta = unwrap(metaRes, 'meta', 'Meta Ads report unavailable')
    const ga4All = unwrap(ga4AllRes, 'ga4All', 'GA4 report unavailable')
    const gbp = unwrap(gbpRes, 'gbp', 'Google Business Profile report unavailable')
    const tiktok = unwrap(tiktokRes, 'tiktok', 'TikTok report unavailable')

    // Fetch live Search detail (ad groups & keywords — deliberately NOT searchTerms!) and Paid Search GA4 detail only when applicable.
    const hasSearchRows = Boolean(
      googleSearch?.rows.some(r => r.level === 'Total' && r.period === 'Selected' && r.observedDays > 0)
    )
    const hasGa4 = Boolean(ga4All?.mapped)

    const [adGroupsRes, keywordsRes, ga4PaidRes, ga4PaidPagesRes, ga4EventsRes] = await Promise.allSettled([
      hasSearchRows
        ? apiFetch<GoogleDetailResponse>('/api/portal/analytics/google-campaign-detail', {
            query: { ...dates, channel: 'SEARCH', detail: 'adGroups' }
          })
        : Promise.resolve(null),
      hasSearchRows
        ? apiFetch<GoogleDetailResponse>('/api/portal/analytics/google-campaign-detail', {
            query: { ...dates, channel: 'SEARCH', detail: 'keywords' }
          })
        : Promise.resolve(null),
      hasGa4
        ? apiFetch<Ga4SummaryPayload>('/api/portal/analytics/ga4-report', {
            query: { ...ga4Query, scope: 'paid_search' }
          })
        : Promise.resolve(null),
      hasGa4
        ? apiFetch<Ga4DimensionPayload>('/api/portal/analytics/ga4-dimensions', {
            query: { ...ga4Query, scope: 'paid_search', dimension: 'pagePath', page: 1, pageSize: 20 }
          })
        : Promise.resolve(null),
      hasGa4
        ? apiFetch<Ga4EventsPayload>('/api/portal/analytics/ga4-events', {
            query: { ...ga4Query, scope: 'all' }
          })
        : Promise.resolve(null)
    ])
    if (reqId !== loadSeq) return

    const googleSearchAdGroups = unwrap(adGroupsRes, 'googleSearchAdGroups', 'Live Search ad groups unavailable')
    const googleSearchKeywords = unwrap(keywordsRes, 'googleSearchKeywords', 'Live Search keywords unavailable')
    const ga4PaidSearch = unwrap(ga4PaidRes, 'ga4PaidSearch', 'Paid Search GA4 summary unavailable')
    const ga4PaidSearchPages = unwrap(ga4PaidPagesRes, 'ga4PaidSearchPages', 'Paid Search GA4 page paths unavailable')
    const ga4Events = unwrap(ga4EventsRes, 'ga4Events', 'GA4 event definitions unavailable')

    pack.value = {
      generatedAt: new Date().toISOString(),
      startDate,
      endDate,
      csvLinks: csvLinks.value,
      core,
      dealerContext,
      googlePmax,
      googleSearch,
      googleSearchAdGroups,
      googleSearchKeywords,
      meta,
      ga4All,
      ga4PaidSearch,
      ga4PaidSearchPages,
      ga4Events,
      gbp,
      tiktok,
      sectionErrors
    }
    status.value = 'success'
    await waitForPrintRendering()
  } catch (err) {
    if (reqId !== loadSeq) return
    pack.value = null
    errorMessage.value = extractError(err, 'The complete monthly report could not be loaded.')
    status.value = 'error'
  }
}

const ALL_GA4_SENTINEL = '__all__'
const ga4PropertyOptions = computed(() => {
  const list = pack.value?.ga4All?.properties || []
  if (list.length <= 1) return []
  return [
    { label: `All ${list.length} GA4 properties (stored rollup)`, value: ALL_GA4_SENTINEL },
    ...list.map(p => ({ label: `${p.displayName} (${p.propertyId})`, value: p.propertyId }))
  ]
})

const selectedGa4Property = computed({
  get: () => filters.value.ga4PropertyId || ALL_GA4_SENTINEL,
  set: (value: string) => {
    const nextQuery: Record<string, string> = {
      startDate: filters.value.startDate,
      endDate: filters.value.endDate
    }
    if (value && value !== ALL_GA4_SENTINEL) nextQuery.ga4PropertyId = value
    router.replace({ query: nextQuery })
  }
})

const csvMenuItems = computed<DropdownMenuItem[][]>(() => {
  const links = csvLinks.value
  return [
    [
      { label: 'Full Report Summary CSV', icon: 'i-lucide-file-spreadsheet', to: links.reportSummary, target: '_blank' },
      { label: 'Conversion Actions CSV', icon: 'i-lucide-target', to: links.conversionActions, target: '_blank' },
      { label: 'Metric Glossary CSV', icon: 'i-lucide-book-open', to: links.glossary, target: '_blank' }
    ],
    [
      { label: 'Google PMax Campaigns CSV', icon: 'i-lucide-download', to: links.googlePmaxCampaigns, target: '_blank' },
      { label: 'Google Search Campaigns CSV', icon: 'i-lucide-download', to: links.googleSearchCampaigns, target: '_blank' },
      { label: 'Search Ad Groups CSV', icon: 'i-lucide-download', to: links.googleSearchAdGroups, target: '_blank' },
      { label: 'Search Keywords CSV', icon: 'i-lucide-download', to: links.googleSearchKeywords, target: '_blank' },
      { label: 'Search Terms CSV (full, omitted from PDF)', icon: 'i-lucide-download', to: links.googleSearchTerms, target: '_blank' }
    ],
    [
      { label: 'Meta Campaigns CSV', icon: 'i-lucide-download', to: links.metaCampaigns, target: '_blank' },
      { label: 'GA4 Totals CSV', icon: 'i-lucide-download', to: links.ga4Totals, target: '_blank' },
      { label: 'Paid Search GA4 Page Paths CSV', icon: 'i-lucide-download', to: links.paidSearchPages, target: '_blank' },
      { label: 'GA4 Events & Definitions CSV', icon: 'i-lucide-download', to: links.ga4Events, target: '_blank' },
      { label: 'GBP Locations CSV', icon: 'i-lucide-download', to: links.gbpLocations, target: '_blank' },
      { label: 'TikTok Campaigns CSV', icon: 'i-lucide-download', to: links.tiktokCampaigns, target: '_blank' }
    ]
  ]
})

function triggerPrint() {
  if (!canPrint.value) return
  printing.value = true
  window.print()
  printing.value = false
}

watch(filters, () => {
  void loadPrintPack()
}, { deep: true })

onMounted(() => {
  void loadPrintPack()
})
</script>

<template>
  <div class="client-report-print-page">
    <div class="client-report-print-toolbar print:hidden">
      <div>
        <p class="text-sm font-semibold text-default">
          Complete Monthly Client Report · PDF preview
        </p>
        <p class="text-xs text-muted">
          A4 landscape · {{ filters.startDate }} to {{ filters.endDate }} · includes connected channel breakdowns; full unbounded tables via CSV
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <USelectMenu
          v-if="ga4PropertyOptions.length"
          v-model="selectedGa4Property"
          :items="ga4PropertyOptions"
          value-key="value"
          size="sm"
          class="w-64"
        />
        <UDropdownMenu :items="csvMenuItems">
          <UButton
            label="Complete CSVs"
            icon="i-lucide-download"
            trailing-icon="i-lucide-chevron-down"
            color="neutral"
            variant="outline"
            size="sm"
          />
        </UDropdownMenu>
        <UButton
          :to="backUrl"
          icon="i-lucide-arrow-left"
          label="Back to report"
          color="neutral"
          variant="outline"
          size="sm"
        />
        <UButton
          icon="i-lucide-printer"
          :label="canPrint ? 'Print / Save PDF' : 'Preparing report…'"
          :disabled="!canPrint"
          :loading="status === 'pending' || (status === 'success' && !renderedReady)"
          size="sm"
          @click="triggerPrint"
        />
      </div>
    </div>

    <main v-if="status === 'pending' || status === 'idle'" class="client-report-print-state print:hidden">
      <UIcon name="i-lucide-loader-circle" class="size-8 animate-spin text-primary" />
      <div>
        <h1 class="text-lg font-semibold text-default">
          Preparing complete monthly client report
        </h1>
        <p class="mt-1 text-sm text-muted">
          Loading dealer cover, outcomes, Google Ads (Performance Max &amp; Search), Meta Ads, GA4, GBP, TikTok, Auction Insights, conversion definitions and glossary…
        </p>
      </div>
    </main>

    <main v-else-if="status === 'error'" class="client-report-print-state print:hidden">
      <UAlert
        color="error"
        icon="i-lucide-circle-alert"
        title="The complete printable report could not be prepared"
        :description="errorMessage || 'Retry or return to the interactive client report.'"
      />
      <div class="flex gap-2">
        <UButton label="Retry" icon="i-lucide-refresh-cw" @click="loadPrintPack()" />
        <UButton
          :to="backUrl"
          label="Back to report"
          color="neutral"
          variant="outline"
        />
      </div>
    </main>

    <PortalClientReportPrintPack
      v-else-if="pack"
      :pack="pack"
    />
  </div>
</template>

<style>
.client-report-print-page {
  min-height: 100vh;
  padding: 20px;
  background: #eef1f5;
  color-scheme: light;
}

.client-report-print-toolbar {
  position: sticky;
  z-index: 10;
  top: 12px;
  display: flex;
  flex-wrap: wrap;
  width: min(100%, 1080px);
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  margin: 0 auto 20px;
  border: 1px solid #cbd5e1;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 8px 24px rgb(15 23 42 / 10%);
}

.client-report-print-state {
  display: flex;
  flex-direction: column;
  width: min(100%, 760px);
  min-height: 240px;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 16px;
  padding: 32px;
  margin: 48px auto;
  border: 1px solid #cbd5e1;
  border-radius: 12px;
  background: #ffffff;
}

@media print {
  html:has(.client-report-print-page),
  body:has(.client-report-print-page) {
    background: white;
    color-scheme: light;
  }

  .client-report-print-toolbar,
  .client-report-print-state {
    display: none !important;
  }

  .client-report-print-page {
    min-height: 0;
    padding: 0;
    background: #ffffff;
  }
}
</style>
