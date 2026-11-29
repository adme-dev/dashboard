// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, ref, Suspense, watch } from 'vue'

import GoogleCampaignDetail from '~~/app/components/portal/GoogleCampaignDetail.vue'
import GoogleCampaignReport from '~~/app/components/portal/GoogleCampaignReport.vue'

interface FetchCall {
  url: string
  query: Record<string, string>
}

const fetchCalls: FetchCall[] = []
const detailState = {
  data: ref<Record<string, unknown> | null>(null),
  status: ref<'idle' | 'pending' | 'success' | 'error'>('success'),
  error: ref<Record<string, unknown> | null>(null)
}
const reportState = {
  data: ref<Record<string, unknown> | null>(null),
  status: ref<'idle' | 'pending' | 'success' | 'error'>('success'),
  error: ref<Record<string, unknown> | null>(null)
}
const contextState = {
  data: ref<Record<string, unknown> | null>(null),
  status: ref<'idle' | 'pending' | 'success' | 'error'>('success'),
  error: ref<Record<string, unknown> | null>(null),
  refresh: vi.fn()
}

function installNuxtGlobals() {
  Object.assign(globalThis, {
    ref,
    computed,
    watch,
    nextTick,
    usePortalAuth: () => ({ user: ref({ clientName: 'Knox GWM Haval' }) }),
    useAnalytics: () => ({
      fmtCurrency: (value: number, decimals = 2) =>
        new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value),
      fmtPercent: (value: number) => `${value.toFixed(2)}%`
    }),
    useLazyFetch: (url: string, options?: { query?: { value: Record<string, string> } }) => {
      fetchCalls.push({ url, query: { ...(options?.query?.value || {}) } })
      return contextState
    },
    useFetch: (url: string, options?: { query?: { value: Record<string, string> } }) => {
      fetchCalls.push({ url, query: { ...(options?.query?.value || {}) } })
      if (url.includes('google-campaign-detail')) return Promise.resolve(detailState)
      return Promise.resolve(reportState)
    }
  })
}

const stubs = {
  UButton: defineComponent({
    props: { label: String, to: String, disabled: Boolean, ariaPressed: Boolean },
    emits: ['click'],
    template: `<a v-if="to" :href="to">{{ label }}</a><button v-else :disabled="disabled" :aria-pressed="ariaPressed" @click="$emit('click')">{{ label }}</button>`
  }),
  UAlert: defineComponent({
    props: { title: String, description: String },
    template: `<div role="alert"><strong>{{ title }}</strong><span>{{ description }}</span><slot name="actions" /></div>`
  }),
  UTable: defineComponent({
    props: { columns: Array, data: Array, empty: String },
    template: `<table><thead><tr><th v-for="col in columns" :key="col.accessorKey">{{ col.header }}</th></tr></thead><tbody><tr v-if="!data || !data.length"><td>{{ empty }}</td></tr><tr v-for="(row, idx) in data" :key="idx"><td v-for="col in columns" :key="col.accessorKey">{{ row[col.accessorKey] }}</td></tr></tbody></table>`
  }),
  UPagination: defineComponent({
    props: { page: Number, total: Number, itemsPerPage: Number },
    emits: ['update:page'],
    template: `<nav data-testid="pagination"><button data-testid="next-page" @click="$emit('update:page', (page || 1) + 1)">Next</button></nav>`
  }),
  AnalyticsTrendChart: defineComponent({
    props: { data: Array, metric: String, resolution: String, scaleMax: Number },
    template: `<div data-testid="trend-chart" />`
  })
}

async function mountAsync(renderFn: () => ReturnType<typeof h>, extraComponents: Record<string, unknown> = {}) {
  const host = document.createElement('div')
  const app = createApp({
    render: () => h(Suspense, null, { default: renderFn })
  })
  Object.entries({ ...stubs, ...extraComponents }).forEach(([name, component]) => app.component(name, component as never))
  app.mount(host)
  await nextTick()
  await Promise.resolve()
  await nextTick()
  return { app, host }
}

beforeEach(() => {
  fetchCalls.length = 0
  installNuxtGlobals()
  detailState.status.value = 'success'
  detailState.error.value = null
  detailState.data.value = {
    incomplete: false,
    columns: [
      'Start date', 'End date', 'Campaign', 'Device',
      'Spend', 'Impressions', 'Clicks', 'Interactions', 'Avg. CPC', 'CTR (%)', 'Conversions', 'Conv. rate (%)', 'Cost / conversion',
      'Search impr. share (%)', 'Budget lost IS (%)', 'Rank lost IS (%)'
    ],
    rows: [[
      '2026-10-01', '2026-10-31', 'Search Brand', 'Mobile',
      150, 1000, 100, 100, 1.5, 10, 4.5, 4.5, 33.33,
      '< 10%', 12.5, null
    ]],
    notes: ['Conversion rate uses Google Ads interactions and remains blank when interactions are zero.']
  }
  reportState.status.value = 'success'
  reportState.error.value = null
  reportState.data.value = {
    rows: [
      {
        period: 'Selected', start: '2026-10-01', end: '2026-10-31', level: 'Total',
        campaign: null, day: null, syncedAt: '2026-11-01T00:00:00Z', observedDays: 31,
        spend: 1000, clicks: 500, impressions: 10000, cpc: 2, ctr: 5, conversions: 20, cpa: 50
      },
      {
        period: 'Selected', start: '2026-10-01', end: '2026-10-31', level: 'Campaign',
        campaign: 'Search Brand', day: null, syncedAt: '2026-11-01T00:00:00Z', observedDays: 31,
        spend: 1000, clicks: 500, impressions: 10000, cpc: 2, ctr: 5, conversions: 20, cpa: 50
      }
    ]
  }
  contextState.status.value = 'success'
  contextState.error.value = null
  contextState.data.value = {
    receipts: [], leads: 15, calls: 6, journeys: null, today: '2026-11-29', timezone: 'Australia/Melbourne'
  }
})

describe('GoogleCampaignDetail', () => {
  it('formats currency, percentages, impression-share sentinels, fractional conversions, nulls, notes and CSV link', async () => {
    const readyEvents: boolean[] = []
    const { app, host } = await mountAsync(() =>
      h(GoogleCampaignDetail, {
        channel: 'SEARCH',
        detail: 'devices',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        onReady: (value: boolean) => readyEvents.push(value)
      })
    )
    try {
      const cells = Array.from(host.querySelectorAll('tbody td')).map(td => td.textContent)
      expect(cells).toEqual([
        '2026-10-01', '2026-10-31', 'Search Brand', 'Mobile',
        '$150.00', '1,000', '100', '100', '$1.50', '10%', '4.5', '4.5%', '$33.33',
        '< 10%', '12.5%', '—'
      ])
      expect(host.textContent).toContain('Conversion rate uses Google Ads interactions')
      const link = host.querySelector('a')
      expect(link?.getAttribute('href')).toBe(
        '/api/portal/analytics/google-campaign-detail?channel=SEARCH&detail=devices&startDate=2026-10-01&endDate=2026-10-31&format=csv'
      )
      expect(readyEvents.at(-1)).toBe(true)
    } finally {
      app.unmount()
    }
  })

  it('hides CSV export and emits ready=false when live detail is incomplete', async () => {
    detailState.data.value = { incomplete: true, columns: ['Campaign'], rows: [], notes: [] }
    const readyEvents: boolean[] = []
    const { app, host } = await mountAsync(() =>
      h(GoogleCampaignDetail, {
        channel: 'PERFORMANCE_MAX',
        detail: 'impressionShare',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        onReady: (value: boolean) => readyEvents.push(value)
      })
    )
    try {
      expect(host.querySelector('a')).toBeNull()
      expect(host.textContent).toContain('Some historical campaign detail is unavailable')
      expect(readyEvents.at(-1)).toBe(false)
    } finally {
      app.unmount()
    }
  })

  it('paginates large detail responses (such as PMax search terms) while keeping full CSV export', async () => {
    detailState.data.value = {
      incomplete: false,
      columns: ['Start date', 'End date', 'Campaign', 'Search term', 'Spend'],
      rows: Array.from({ length: 125 }, (_, i) => ['2026-10-01', '2026-10-31', 'PMax', `term-${i + 1}`, 125 - i]),
      notes: []
    }
    const { app, host } = await mountAsync(() =>
      h(GoogleCampaignDetail, {
        channel: 'PERFORMANCE_MAX',
        detail: 'searchTerms',
        startDate: '2026-10-01',
        endDate: '2026-10-31'
      })
    )
    try {
      expect(host.querySelectorAll('tbody tr')).toHaveLength(100)
      expect(host.textContent).toContain('Showing 1–100 of 125 rows. Export detail CSV includes all 125 rows.')
      host.querySelector<HTMLButtonElement>('[data-testid="next-page"]')!.click()
      await nextTick()
      expect(host.querySelectorAll('tbody tr')).toHaveLength(25)
      expect(host.textContent).toContain('Showing 101–125 of 125 rows. Export detail CSV includes all 125 rows.')
    } finally {
      app.unmount()
    }
  })
})

describe('GoogleCampaignReport', () => {
  it('exposes Search terms, Device, Network and Impression share drilldowns and resets Search-only tabs on channel switch', async () => {
    const mountedDetails: { channel: string, detail: string }[] = []
    const detailProbe = defineComponent({
      props: { channel: String, detail: String, startDate: String, endDate: String },
      emits: ['ready'],
      setup(props, { emit }) {
        watch(() => [props.channel, props.detail], () => {
          mountedDetails.push({ channel: props.channel!, detail: props.detail! })
          emit('ready', true)
        }, { immediate: true })
        return () => h('div', { 'data-testid': 'live-detail' }, `${props.channel}:${props.detail}`)
      }
    })
    const { app, host } = await mountAsync(
      () => h(GoogleCampaignReport, { startDate: '2026-10-01', endDate: '2026-10-31' }),
      { PortalGoogleCampaignDetail: detailProbe }
    )
    try {
      const buttonByLabel = (label: string) =>
        Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === label)

      // Performance Max exposes Search terms, Device, Network, Impression share (not Ad groups/Keywords).
      expect(buttonByLabel('Search terms')).toBeTruthy()
      expect(buttonByLabel('Device')).toBeTruthy()
      expect(buttonByLabel('Network')).toBeTruthy()
      expect(buttonByLabel('Impression share')).toBeTruthy()
      expect(buttonByLabel('Ad groups')).toBeFalsy()
      expect(buttonByLabel('Keywords')).toBeFalsy()

      // Selecting Search terms on Performance Max mounts live detail with PERFORMANCE_MAX.
      buttonByLabel('Search terms')!.click()
      await nextTick()
      expect(host.querySelector('[data-testid="live-detail"]')?.textContent).toBe('PERFORMANCE_MAX:searchTerms')

      // Switching to Search keeps Search terms active and exposes Ad groups and Keywords.
      buttonByLabel('Search')!.click()
      await nextTick()
      expect(host.querySelector('[data-testid="live-detail"]')?.textContent).toBe('SEARCH:searchTerms')
      expect(buttonByLabel('Ad groups')).toBeTruthy()
      expect(buttonByLabel('Keywords')).toBeTruthy()

      // Selecting Device, Network, Impression share mounts each live detail cleanly.
      for (const [label, expected] of [['Device', 'devices'], ['Network', 'networks'], ['Impression share', 'impressionShare']] as const) {
        buttonByLabel(label)!.click()
        await nextTick()
        expect(host.querySelector('[data-testid="live-detail"]')?.textContent).toBe(`SEARCH:${expected}`)
      }

      // Switching from Search -> Performance Max while on Keywords resets to Campaign without querying PMax keywords.
      buttonByLabel('Keywords')!.click()
      await nextTick()
      expect(host.querySelector('[data-testid="live-detail"]')?.textContent).toBe('SEARCH:keywords')

      buttonByLabel('Performance Max')!.click()
      await nextTick()
      expect(host.querySelector('[data-testid="live-detail"]')).toBeNull()
      expect(mountedDetails.some(entry => entry.channel === 'PERFORMANCE_MAX' && entry.detail === 'keywords')).toBe(false)
    } finally {
      app.unmount()
    }
  })
})
