<script setup lang="ts">
import { parseDate, type CalendarDate, type DateValue } from '@internationalized/date'

import { normalizeClientReportPrintQuery } from '~/utils/clientReportPrint'

definePageMeta({ layout: 'portal', middleware: 'portal-auth' })

const route = useRoute()
const router = useRouter()

const now = new Date()
function formatDateISO(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function queryValue(value: unknown): string | undefined {
  return Array.isArray(value) ? value[0] : typeof value === 'string' ? value : undefined
}

const initialPeriod = normalizeClientReportPrintQuery(route.query, now)
const startDate = ref(initialPeriod.startDate)
const endDate = ref(initialPeriod.endDate)
const initialGa4Scope = computed<'all' | 'paid_search'>(() =>
  queryValue(route.query.scope) === 'paid_search' ? 'paid_search' : 'all'
)
const fullReportUrl = computed(() =>
  `/portal/analytics/report?${new URLSearchParams({ startDate: startDate.value, endDate: endDate.value }).toString()}`
)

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

watch([startDate, endDate], () => {
  const nextQuery = {
    ...route.query,
    startDate: startDate.value,
    endDate: endDate.value
  }
  if (queryValue(route.query.startDate) !== startDate.value || queryValue(route.query.endDate) !== endDate.value) {
    router.replace({ query: nextQuery })
  }
})

watch(
  () => [route.query.startDate, route.query.endDate],
  () => {
    const period = normalizeClientReportPrintQuery(route.query, now)
    startDate.value = period.startDate
    endDate.value = period.endDate
  }
)
</script>

<template>
  <div class="w-full space-y-6 p-4 sm:p-6">
    <header class="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between print:hidden">
      <div class="flex items-start gap-3">
        <UButton
          :to="fullReportUrl"
          variant="ghost"
          color="neutral"
          icon="i-lucide-arrow-left"
          size="sm"
          aria-label="Back to full client report"
        />
        <div>
          <h1 class="text-2xl font-bold text-default">
            Website + GA4
          </h1>
          <p class="mt-1 text-sm text-muted">
            GA4 traffic, Paid Search page views, event definitions, funnel and first-party website activity.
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
      </div>
    </header>

    <PortalGa4Report
      :start-date="startDate"
      :end-date="endDate"
      :initial-scope="initialGa4Scope"
    />

    <PortalPersonaInsights
      :start-date="startDate"
      :end-date="endDate"
    />

    <PortalFunnelChart
      :start-date="startDate"
      :end-date="endDate"
    />

    <UCard>
      <PortalTrackingAnalyticsSection
        :start-date="startDate"
        :end-date="endDate"
      />
    </UCard>
  </div>
</template>
