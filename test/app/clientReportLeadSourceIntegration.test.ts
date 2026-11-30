import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildClientReportFirstPage, type FirstPageInput } from '~~/app/utils/clientReportFirstPage'

// Contract between client-report (cover.crmLeadsSelected: null when no lead
// source has ever delivered) and the item-136 first page.
const base: FirstPageInput = {
  clientName: 'Example Motors',
  timezone: 'Australia/Melbourne',
  period: { startDate: '2026-02-01', endDate: '2026-02-28', isFullCalendarMonth: true },
  expectedDays: 28,
  crmEnquiries: 0,
  ga4MappedProperties: 0,
  channels: [
    { key: 'meta', available: true, observedDays: 28, spend: 3951.6, currency: 'AUD', impressions: 98481, clicks: 2694, conversions: 95, deliveryDates: [] }
  ]
} as FirstPageInput

const text = (model: unknown) => JSON.stringify(model)

describe('client report first page with an unconnected lead source', () => {
  it('does not claim zero CRM enquiries when the count is unavailable (null)', () => {
    expect(text(buildClientReportFirstPage({ ...base, crmEnquiries: null }))).not.toMatch(/CRM enquir/)
  })

  it('still states a genuine zero once a lead source is connected', () => {
    expect(text(buildClientReportFirstPage({ ...base, crmEnquiries: 0 }))).toMatch(/No CRM enquiries were recorded/)
  })

  it('passes the server value straight through in portal and print', () => {
    expect(readFileSync('app/pages/portal/analytics/report.vue', 'utf8')).toContain('crmEnquiries: d.cover.crmLeadsSelected')
    expect(readFileSync('app/components/portal/ClientReportPrintPack.vue', 'utf8')).toContain('crmEnquiries: props.pack.core.cover.crmLeadsSelected')
  })
})
