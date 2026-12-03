import { readFileSync } from 'node:fs'
import { computed, createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import ClientReportFirstPartyActivity from '~~/app/components/portal/ClientReportFirstPartyActivity.vue'
import {
  NOT_AVAILABLE,
  buildCampaignRows,
  buildFirstPartyViewModel,
  hasClientFacingFirstPartyData,
  isUnresolvedTemplate,
  type FirstPartyActivityReport
} from '~~/app/utils/clientReportFirstParty'

Object.assign(globalThis, { computed })

// Fixtures are real producer output (getFirstPartyActivityReport against the
// read-only production database, 30 Nov 2026), so they pin the actual shape.
function fixture(name: string): FirstPartyActivityReport {
  return JSON.parse(readFileSync(`test/fixtures/first-party-activity/${name}.json`, 'utf8'))
}

async function render(report: FirstPartyActivityReport, variant: 'portal' | 'print' = 'print') {
  const app = createSSRApp({ render: () => h(ClientReportFirstPartyActivity, { model: buildFirstPartyViewModel(report), variant }) })
  return renderToString(app)
}

describe('first-party report view model', () => {
  it('renders an active month with tagging overlap, first-touch sources and campaign rows', () => {
    const model = buildFirstPartyViewModel(fixture('knox-2026-11'))
    expect(model.status).toBe('available')
    expect(model.tiles.find(t => t.key === 'pageViews')?.value).toBe('12,825')
    const tagging = Object.fromEntries(model.tagging.map(r => [r.key, r.value]))
    expect(tagging).toEqual({ utm: '2,484', clickId: '4,354', overlap: '2,216', either: '4,622' })
    // Overlap is counted once: either = utm + click − both.
    expect(2484 + 4354 - 2216).toBe(4622)
    expect(model.taggingNote).toContain('not added together')
    expect(model.sources[0]).toMatchObject({ label: 'Direct or unknown', value: '2,034' })
    expect(model.campaigns.map(c => c.campaign)).toContain('Capture_Fixed_Meta_Traffic_Knox_GWM_Knock_Out_Demo_Deals')
  })

  it('never shows raw tracking templates or internal CRM sources in the client-facing campaigns table', async () => {
    const report = fixture('knox-2026-11')
    const model = buildFirstPartyViewModel(report)
    const labels = model.campaigns.map(c => c.campaign)
    expect(labels.some(l => l.includes('{') || l.includes('Unresolved'))).toBe(false)
    expect(labels).not.toContain('crm_leads')
    expect(model.campaigns.some(c => c.sourceMedium.startsWith('pulsar'))).toBe(false)
    // The unresolved {campaignname} row (135 visits) carried no matching campaign ID, so it is omitted.
    expect(model.campaigns).toHaveLength(6)
    expect(model.campaigns.some(c => c.sourceMedium === 'google / cpc')).toBe(false)
    // Site-wide totals are untouched; only the campaigns table omits internal rows.
    expect(model.tiles.find(t => t.key === 'pageViews')?.value).toBe('12,825')
    const html = await render(report)
    expect(html).not.toContain('{campaignname}')
    expect(html).not.toContain('crm_leads')
    expect(html).not.toContain('Unresolved tracking template')
  })

  it('shows templates only when resolved to the synced campaign name and drops unresolved ones entirely', () => {
    const rows = buildCampaignRows([
      { campaign: '{campaignname}', resolvedName: 'PMax Knock Out Deals', source: 'google', medium: 'cpc', sessions: 40, pageViews: 90 },
      { campaign: '{campaignname}', resolvedName: null, source: 'google', medium: 'cpc', sessions: 30, pageViews: 60 },
      { campaign: '{campaign}', source: 'google', medium: 'cpc', sessions: 5, pageViews: 9 },
      { campaign: '{campaignname}', source: 'newsletter', medium: 'email', sessions: 3, pageViews: 4 },
      { campaign: 'PMax Knock Out Deals', source: 'google', medium: 'cpc', sessions: 2, pageViews: 2 },
      { campaign: 'crm_leads', source: 'pulsar', medium: 'email', sessions: 25, pageViews: 56 },
      { campaign: 'Service reminder', source: 'Pulsar', medium: 'email', sessions: 7, pageViews: 7 },
      { campaign: '__CAMPAIGN_NAME__', source: 'tiktok', medium: 'paid', sessions: 9, pageViews: 58 }
    ])
    expect(rows).toEqual([
      { campaign: 'PMax Knock Out Deals', sourceMedium: 'google / cpc', sessions: '42', pageViews: '92' }
    ])
  })

  it('keeps website-tag measures separate from received enquiries and never shows unconnected intake as zero', () => {
    const model = buildFirstPartyViewModel(fixture('knox-2026-11'))
    const funnel = Object.fromEntries(model.funnel.map(r => [r.key, r]))
    expect(funnel.formSubmits).toMatchObject({ value: '173', source: 'Website tag' })
    expect(funnel.contactSubmits).toMatchObject({ value: '2', source: 'Website tag' })
    expect(funnel.browserSuccess).toMatchObject({ value: '0', source: 'Website tag' })
    for (const key of ['received', 'campaignAttributed', 'browserLinked']) {
      expect(funnel[key]).toMatchObject({ value: NOT_AVAILABLE, source: 'Lead intake' })
    }
    expect(model.funnelNote).toContain('unavailable rather than zero')
  })

  it('reports a month before tracking started as unavailable with no borrowed or zero counts', async () => {
    const report = fixture('knox-2026-02')
    const model = buildFirstPartyViewModel(report)
    expect(model.status).toBe('unavailable')
    expect(model.tiles).toEqual([])
    expect(model.tagging).toEqual([])
    expect(model.coverageNote).toContain('31 July 2026')
    expect(model.funnel.filter(r => r.source === 'Website tag').every(r => r.value === NOT_AVAILABLE)).toBe(true)
    const html = await render(report, 'portal')
    expect(html).toContain('Before website tracking started')
    // The client PDF shows nothing unresolved: no status badge, no Not available rows.
    const print = await render(report, 'print')
    expect(print).not.toContain('Before website tracking started')
    expect(print).not.toContain(NOT_AVAILABLE)
    expect(hasClientFacingFirstPartyData(model)).toBe(false)
    expect(html).not.toMatch(/fpa-tile-value[^>]*>\s*0\s*</)
    expect(html).not.toContain('12,825')
  })

  it('distinguishes Customer 360 not switched on from zero, and separates lifetime pool from period activity', () => {
    const off = buildFirstPartyViewModel(fixture('knox-2026-11')).customer360
    expect(off).toMatchObject({ enabled: false, rows: [] })
    expect(off.note).toContain('not the same as zero')
    const on = buildFirstPartyViewModel(fixture('persona-enabled-2026-11')).customer360
    expect(on.enabled).toBe(true)
    expect(on.rows.map(r => [r.key, r.scope, r.value])).toEqual([
      ['lifetime', 'Lifetime', '288'],
      ['active', 'This period', '89'],
      ['eligible', 'This period', '0'],
      ['leadLinked', 'This period', '89']
    ])
  })

  it('detects unexpanded ad-platform macros only', () => {
    expect(isUnresolvedTemplate('{campaignname}')).toBe(true)
    expect(isUnresolvedTemplate(' {lpurl} ')).toBe(true)
    expect(isUnresolvedTemplate('Black Friday {2026}')).toBe(false)
    expect(isUnresolvedTemplate('__CAMPAIGN_NAME__')).toBe(true)
    expect(isUnresolvedTemplate('{{campaign.name}}')).toBe(true)
    expect(isUnresolvedTemplate('GWS_Kia_Meta_')).toBe(false)
    expect(isUnresolvedTemplate('__init')).toBe(false)
  })

  it('prints definitions next to every enquiry measure and the portal variant links to Personas & audiences', async () => {
    const html = await render(fixture('knox-2026-11'))
    for (const label of ['Website form submits', 'Contact-form submits', 'Browser-reported successes', 'multi-step']) {
      expect(html).toContain(label)
    }
    // Unconnected lead intake is not described as unavailable in the client PDF.
    expect(html).not.toContain('Confirmed intake unavailable')
    expect(html).not.toContain('unavailable rather than zero')
    expect(await render(fixture('knox-2026-11'), 'portal')).toContain('Confirmed intake unavailable')
    expect(html).toContain('Australia/Melbourne')
    expect(html).not.toContain('Personas &amp; audiences')
  })
})

describe('report wiring', () => {
  it('loads the section client-side on the live report and in the print pack', () => {
    const page = readFileSync('app/pages/portal/analytics/report.vue', 'utf8')
    expect(page).toContain('\'/api/portal/analytics/first-party-activity\'')
    expect(page).toMatch(/server: false/)
    expect(page).toContain('<PortalClientReportFirstPartyActivity')
    const pack = readFileSync('app/components/portal/ClientReportPrintPack.vue', 'utf8')
    expect(pack).toContain('<ClientReportFirstPartyActivity :model="firstPartyModel" variant="print" />')
    const print = readFileSync('app/pages/portal/analytics/report-print.vue', 'utf8')
    expect(print).toContain('unwrap<FirstPartyActivityReport>(sources.firstPartyActivity, \'firstPartyActivity\'')
  })
})
