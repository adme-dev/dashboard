<script setup lang="ts">
import { computed } from 'vue'

interface Channel {
  key: string
  available?: boolean
  conversions?: number | null
  spend?: number | null
  currency?: string | null
  spendWithheldReason?: string | null
  receiptOnlyDays?: number
  observedDays?: number
}

const props = defineProps<{
  channels: Channel[]
  period: { startDate: string, endDate: string, isFullCalendarMonth: boolean }
  crm: number | null
  expectedDays: number
}>()

const labels: Record<string, string> = { google_search: 'Search', google_pmax: 'Performance Max', meta: 'Meta', tiktok: 'TikTok' }
const paid = computed(() => props.channels.filter(ch => ch.available && Object.hasOwn(labels, ch.key)))
const google = computed(() => paid.value.filter(ch => ch.key === 'google_search' || ch.key === 'google_pmax'))
const search = computed(() => google.value.find(ch => ch.key === 'google_search'))
const number = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 })
const count = (value: number | null | undefined) => value == null ? '—' : number.format(value)
const spend = computed(() => {
  const rows = paid.value
  const currency = rows[0]?.currency
  if (!currency || !/^[A-Z]{3}$/.test(currency) || rows.some(ch => ch.spend == null || ch.spendWithheldReason || ch.currency !== currency)) return '—'
  const total = rows.reduce((sum, ch) => sum + Math.round(ch.spend! * 100), 0) / 100
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency, currencyDisplay: 'code' }).format(total)
})
const title = computed(() => props.period.isFullCalendarMonth
  ? new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(props.period.startDate + 'T00:00:00Z')) + ' at a glance'
  : 'Selected period at a glance')
const googleCount = computed(() => google.value.length && google.value.every(ch => ch.conversions != null)
  ? count(google.value.reduce((sum, ch) => sum + ch.conversions!, 0))
  : '—')
</script>

<template>
  <section class="report-glance space-y-2">
    <h2 class="text-lg font-semibold">
      {{ title }}
    </h2>
    <dl class="glance-metrics grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <div>
        <dt>Reported paid media spend</dt>
        <dd>{{ spend }}</dd>
        <small>{{ !paid.length ? 'No paid channel data' : spend === '—' ? 'A single verified currency is required' : paid.map(ch => labels[ch.key]).join(' · ') }}</small>
      </div>
      <div>
        <dt>Google Ads conversions</dt>
        <dd>{{ googleCount }}</dd>
        <small>{{ google.map(ch => labels[ch.key] + ' ' + count(ch.conversions)).join(' · ') }}</small>
      </div>
      <div>
        <dt>Meta-reported conversions</dt>
        <dd>{{ count(paid.find(ch => ch.key === 'meta')?.conversions) }}</dd>
      </div>
      <div>
        <dt>Recorded CRM enquiries</dt>
        <dd>{{ count(crm) }}</dd>
      </div>
    </dl>
    <p class="text-xs text-muted">
      <template v-if="search?.observedDays != null">
        Google Search accounts for {{ search.observedDays + (search.receiptOnlyDays ?? 0) }} of {{ expectedDays }} days<span v-if="search.receiptOnlyDays">, including {{ search.receiptOnlyDays }} confirmed zero-delivery days for a linked account</span>.
      </template>
      Platforms can credit the same enquiry. CRM shows enquiries captured in XeroFlow. The dealership’s total enquiries are unverified.
    </p>
  </section>
</template>

<style scoped>
.glance-metrics > div { border: 1px solid var(--ui-border); border-radius: 0.4rem; padding: 0.65rem; }
dt, small { font-size: 0.75rem; }
dd { font-weight: 650; font-size: 1.25rem; font-variant-numeric: tabular-nums; }
@media print {
  .report-glance { break-inside: avoid; margin: 2mm 0; }
  .glance-metrics { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2mm; }
  .glance-metrics > div { padding: 1.5mm; border-color: #cbd5e1; }
  dt, small, p { font-size: 7pt; }
  dd { font-size: 12pt; }
}
</style>
