import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { expect, it } from 'vitest'
import Header from '~~/app/components/portal/ClientReportGlance.vue'

const period = { startDate: '2026-02-01', endDate: '2026-02-28', isFullCalendarMonth: true }
const rows = [
  { key: 'google_search', spend: 2537.35, conversions: 7, observedDays: 23, receiptOnlyDays: 5 },
  { key: 'google_pmax', spend: 380.84, conversions: 10 },
  { key: 'meta', spend: 3951.60, conversions: 95 }
].map(ch => ({ ...ch, currency: 'AUD', available: true }))

function render(channels = rows, fullMonth = true) {
  return renderToString(createSSRApp({ render: () => h(Header, { channels, period: { ...period, isFullCalendarMonth: fullMonth }, expectedDays: 28, crm: 0 }) }))
}

it('prints February spend, separate attribution, zero CRM and scoped coverage', async () => {
  const html = await render()
  for (const value of ['February 2026 at a glance', '6,869.79', '>17<', '>95<', '>0<', '28 of 28 days', '5 confirmed zero-delivery days for a linked account']) expect(html).toContain(value)
})

it('withholds mixed or unknown currency and preserves observed zero conversions', async () => {
  for (const currency of ['USD', '']) {
    const html = await render([rows[0]!, { ...rows[2]!, currency, conversions: 0 }])
    expect(html).toContain('A single verified currency is required')
    expect(html).not.toContain('6,869.79')
    expect(html).toMatch(/Meta-reported conversions<\/dt><dd[^>]*>0</)
  }
})

it('labels custom windows and missing sources', async () => {
  const html = await render([], false)
  expect(html).toContain('Selected period at a glance')
  expect(html).toContain('No paid channel data')
  expect(html).toMatch(/Meta-reported conversions<\/dt><dd[^>]*>—</)
})
