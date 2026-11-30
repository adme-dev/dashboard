import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, createSSRApp, h, onBeforeUnmount, onMounted, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import PersonaInsights from '~~/app/components/portal/PersonaInsights.vue'

const metrics = {
  totalPersonas: 288, returningPersonas: 40, confirmedLeads: 120, websiteMatchedLeads: 0, crmLinkedPersonas: 280,
  productIntentPersonas: 30, attributedLeads: 60, conflictPersonas: 0, returningRate: 13.9, websiteMatchRate: 0,
  crmMatchRate: 97.2, attributionCoverage: 50
}

const slot = (tag: string) => ({ setup: (_: unknown, { slots }: { slots: Record<string, () => unknown> }) => () => h(tag, {}, [slots.header?.(), slots.default?.()]) })
const stubs = {
  UCard: slot('div'),
  UBadge: slot('span'),
  UButton: { props: ['to'], setup: (props: { to?: string }, { slots }: { slots: Record<string, () => unknown> }) => () => h('a', { href: props.to }, slots.default?.()) },
  UIcon: { render: () => h('i') },
  UAlert: { props: ['title'], setup: (props: { title?: string }) => () => h('div', props.title) },
  USkeleton: { render: () => h('div') }
}

async function render(payload: unknown, props: Record<string, unknown> = {}) {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('onBeforeUnmount', onBeforeUnmount)
  vi.stubGlobal('useRoute', () => ({ path: '/portal' }))
  vi.stubGlobal('useFetch', () => ({ data: ref(payload), status: ref('success'), error: ref(null), refresh: vi.fn() }))
  const app = createSSRApp({ render: () => h(PersonaInsights, props) })
  for (const [name, component] of Object.entries(stubs)) app.component(name, component)
  return renderToString(app)
}

afterEach(() => vi.unstubAllGlobals())

describe('Customer 360 card scope and access', () => {
  it('shows "not switched on" on the landing page instead of zero when the dealer lacks Customer 360', async () => {
    const html = await render({ enabled: false, generatedAt: '2026-11-30T04:00:00Z', metrics: null, sourceMix: [], lifecycleMix: [] }, { showWhenUnavailable: true })
    expect(html).toContain('Customer 360 is not switched on for this dealership')
    expect(html).toContain('not the same as zero')
    expect(html).not.toContain('Personas &amp; audiences')
  })

  it('stays hidden elsewhere when not switched on, so the notice is never duplicated', async () => {
    const html = await render({ enabled: false, generatedAt: '2026-11-30T04:00:00Z', metrics: null, sourceMix: [], lifecycleMix: [] })
    expect(html).not.toContain('Customer 360')
  })

  it('labels the landing card as the lifetime pool and the analytics card as period activity, with a dated drilldown link', async () => {
    const payload = { enabled: true, generatedAt: '2026-11-30T04:00:00Z', metrics, sourceMix: [], lifecycleMix: [] }
    const lifetime = await render(payload, { showWhenUnavailable: true })
    expect(lifetime).toContain('Lifetime pool')
    expect(lifetime).toContain('Profiles (lifetime)')
    expect(lifetime).toContain('href="/portal/analytics/audiences"')
    const period = await render(payload, { startDate: '2026-11-01', endDate: '2026-11-30' })
    expect(period).toContain('This period: profiles linked to enquiries received 1 Nov 2026 – 30 Nov 2026')
    expect(period).toContain('Profiles this period')
    expect(period).toContain('href="/portal/analytics/audiences?startDate=2026-11-01&amp;endDate=2026-11-30"')
  })
})
