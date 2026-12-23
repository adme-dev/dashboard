<script setup lang="ts">
import { vehicleSearchTimeZone, type VehicleSearchReport } from '~~/shared/reporting/vehicleSearch'

const route = useRoute()
const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: vehicleSearchTimeZone, day: '2-digit', month: '2-digit', year: 'numeric'
}).format(new Date())

function shift(date: string, by: number) {
  return new Date(Date.parse(date) + by * 86_400_000).toISOString().slice(0, 10)
}

const query = computed(() => ({
  from: typeof route.query.from === 'string' ? route.query.from : shift(today, -7),
  to: typeof route.query.to === 'string' ? route.query.to : today
}))
const { data, status, error } = await useFetch<VehicleSearchReport>('/api/reports/vehicle-search', { query })
const report = computed(() => data.value?.from === query.value.from && data.value.to === query.value.to ? data.value : null)
const sources = {
  search: 'DriveAgent vehicle search',
  referrals: 'ChatGPT referral arrivals',
  products: 'OpenAI product reporting',
  ads: 'OpenAI Ads',
  outcomes: 'Accepted dealer enquiries',
  apiUsage: 'OpenAI API usage'
} as const
const reasons: Record<string, string> = {
  observed_events_only: 'Counts cover the eligible search events received for this period.',
  observed_receipts_only: 'Counts cover matching accepted receipts. Qualification coverage is unavailable.',
  coverage_unverified: 'Coverage for this site and period is unverified.',
  account_unverified: 'No approved provider scope with data for this period.',
  project_unverified: 'No approved site-specific API project usage.',
  no_events: 'The source verified coverage for this period and recorded no eligible events.',
  billing_and_paid_receipt_unverified: 'Billing and confirmed paid-enquiry linkage are unavailable.'
}
const currencyFields = ['grossCampaignSpend', 'promotionalCreditsApplied', 'tax', 'netBilledCost', 'costPerConfirmedPaidEnquiry']
const exportLink = computed(() => '/api/reports/vehicle-search?' + new URLSearchParams({ ...query.value, format: 'json' }))
const authDescription = computed(() => {
  if (error.value?.statusCode === 401) return 'Sign in again to read this report.'
  if (error.value?.statusCode === 403) return 'Your account does not have permission to read this site report.'
  return 'Check the reporting dates or try again later.'
})

function link(days: number) {
  return { query: { from: shift(query.value.from, days), to: shift(query.value.to, days) } }
}

function display(key: string, value: string | number | null, currency?: string) {
  if (value === null) return 'Unavailable'
  if (typeof value === 'number' && key.endsWith('Rate')) return new Intl.NumberFormat('en-AU', { style: 'percent', maximumFractionDigits: 1 }).format(value)
  if (currencyFields.includes(key)) return `${currency} ${value}`
  if (key.endsWith('WindowDays')) return `${value} days`
  if (key.endsWith('Ms')) return `${value} ms`
  return typeof value === 'number' ? value.toLocaleString('en-AU') : value.replaceAll('_', ' ')
}
</script>

<template>
  <UDashboardPanel id="vehicle-search-report" :ui="{ root: 'max-h-svh' }">
    <template #header>
      <UDashboardNavbar title="Vehicle search" />
    </template>

    <template #body>
      <div class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div v-if="report" class="mx-auto max-w-5xl space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <p class="text-sm text-muted">
              {{ report.from }} to {{ shift(report.to, -1) }} · Melbourne · {{ report.environment === 'qa' ? 'Internal QA' : 'Internal pilot' }}
            </p>
            <div class="flex flex-wrap gap-2">
              <UButton
                :to="exportLink"
                external
                color="neutral"
                variant="outline"
                icon="i-lucide-download"
              >
                Download JSON
              </UButton>
              <UButton
                :to="link(-7)"
                color="neutral"
                variant="outline"
                icon="i-lucide-chevron-left"
              >
                Previous week
              </UButton>
              <UButton
                :to="link(7)"
                color="neutral"
                variant="outline"
                trailing-icon="i-lucide-chevron-right"
              >
                Next week
              </UButton>
            </div>
          </div>

          <div class="grid gap-4 md:grid-cols-2">
            <UCard v-for="(title, source) in sources" :key="source">
              <template #header>
                <div class="flex items-start justify-between gap-4">
                  <h2 class="font-semibold">
                    {{ title }}
                  </h2>
                  <UBadge :color="report.sources[source].status === 'available' ? 'success' : 'neutral'" variant="subtle">
                    {{ report.sources[source].status }}
                  </UBadge>
                </div>
              </template>

              <p class="mb-3 text-sm text-muted">
                Coverage {{ report.sources[source].coverage }}
              </p>
              <p v-if="report.sources[source].freshness === 'delayed'" class="mb-3 text-sm text-muted">
                Delayed totals. The provider can still revise these figures.
              </p>
              <p v-else-if="report.sources[source].freshness === 'stale'" class="mb-3 text-sm text-muted">
                Stale totals. The source export is over seven days old.
              </p>
              <p v-if="report.sources[source].reason" class="mb-3 text-sm text-muted">
                {{ reasons[report.sources[source].reason!] || 'Coverage details unavailable.' }}
              </p>
              <dl v-if="report.sources[source].metrics" class="space-y-2">
                <div v-for="(value, key) in report.sources[source].metrics" :key="key" class="flex justify-between gap-4 text-sm">
                  <dt class="first-letter:uppercase">
                    {{ String(key).replace(/([A-Z])/g, ' $1').toLowerCase().replace(/ ms$/, '') }}
                  </dt>
                  <dd class="text-right tabular-nums">
                    {{ display(String(key), value, report.sources.ads.metrics?.currency) }}
                  </dd>
                </div>
              </dl>
              <p v-if="report.sources[source].asOf" class="mt-4 text-xs text-muted">
                As of {{ report.sources[source].asOf }}
              </p>
            </UCard>
          </div>

          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Locations and geography
              </h2>
            </template>
            <dl class="space-y-3 text-sm">
              <div>
                <dt class="font-medium">
                  Verified vehicle viewing site
                </dt>
                <dd class="text-muted">
                  {{ report.locations?.verifiedViewingSite?.label || 'Unavailable' }}
                </dd>
              </div>
              <div>
                <dt class="font-medium">
                  Paid audience geography
                </dt>
                <dd v-if="report.locations?.paidAudienceGeography?.length">
                  <ul class="space-y-1">
                    <li v-for="(region, index) in report.locations.paidAudienceGeography" :key="index">
                      {{ region.label }} · {{ region.impressions.toLocaleString('en-AU') }} impressions
                    </li>
                  </ul>
                </dd>
                <dd v-else class="text-muted">
                  Unavailable
                </dd>
              </div>
              <div>
                <dt class="font-medium">
                  Local enquiry geography
                </dt>
                <dd v-if="report.locations?.localEnquiryGeography?.length">
                  <ul class="space-y-1">
                    <li v-for="(region, index) in report.locations.localEnquiryGeography" :key="index">
                      {{ region.label }} · {{ region.acceptedEnquiries.toLocaleString('en-AU') }} accepted enquiries
                    </li>
                  </ul>
                </dd>
                <dd v-else class="text-muted">
                  Unavailable
                </dd>
              </div>
            </dl>
          </UCard>
        </div>
        <UAlert
          v-else-if="error"
          color="neutral"
          variant="subtle"
          title="Report unavailable"
          :description="authDescription"
        />
        <USkeleton v-else-if="status === 'pending'" class="h-48 w-full max-w-5xl" />
      </div>
    </template>
  </UDashboardPanel>
</template>
