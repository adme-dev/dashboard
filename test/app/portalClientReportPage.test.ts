import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const reportPage = readFileSync('app/pages/portal/analytics/report.vue', 'utf8')
const coverComponent = readFileSync('app/components/portal/ClientReportCover.vue', 'utf8')
const auctionComponent = readFileSync('app/components/portal/ClientReportAuctionInsights.vue', 'utf8')
const benchmarkComponent = readFileSync('app/components/portal/ClientReportBenchmarksGlossary.vue', 'utf8')
const conversionComponent = readFileSync('app/components/portal/ClientReportConversionDefinitions.vue', 'utf8')
const portalLayout = readFileSync('app/layouts/portal.vue', 'utf8')
const agencyClientPortal = readFileSync('app/pages/agency/client-portal.vue', 'utf8')
const websitePage = readFileSync('app/pages/portal/analytics/website.vue', 'utf8')

describe('cohesive full client report page, components and navigation', () => {
  it('mounts cover, auction insights, benchmarks/glossary and conversion definitions with Nuxt UI calendar controls', () => {
    expect(reportPage).not.toContain('type="date"')
    expect(reportPage).toContain('<UPopover>')
    expect(reportPage).toContain('<UCalendar')
    expect(reportPage).toContain('<PortalClientReportCover')
    expect(reportPage).toContain('<PortalClientReportAuctionInsights')
    expect(reportPage).toContain('<PortalClientReportBenchmarksGlossary')
    expect(reportPage).toContain('<PortalClientReportConversionDefinitions')
    expect(reportPage).toContain('Print / Save PDF')
  })

  it('links every coordinator-confirmed channel route preserving inclusive startDate and endDate', () => {
    expect(reportPage).toContain('/portal/analytics/google_ads')
    expect(reportPage).toContain('/portal/analytics/meta')
    expect(reportPage).toContain('/portal/analytics/website')
    expect(reportPage).toContain('scope=paid_search')
    for (const route of ['/portal/analytics/google-business-profile', '/portal/analytics/tiktok']) {
      expect(reportPage).toContain(route)
      expect(existsSync(`app/pages${route}.vue`)).toBe(true)
    }
    expect(websitePage).toContain('/portal/analytics/report')
    expect(websitePage).toContain('initialGa4Scope')
  })

  it('wires portal sidebar and agency preview navigation while preserving existing access guards', () => {
    expect(portalLayout).toContain('to: analyticsLink(\'/portal/analytics/report\')')
    expect(agencyClientPortal).toContain('openClientPortal(clientId, \'/portal/analytics/report\')')
    expect(agencyClientPortal).toContain('openClientPortal(clientId, \'/portal/analytics/google_ads\')')
    expect(agencyClientPortal).toContain('canLoadSelectedDashboard')
    expect(agencyClientPortal).toContain('selectedDashboardRestricted')
  })

  it('follows Nuxt UI v4 rules and uses non-empty select sentinels across all client report components', () => {
    expect(benchmarkComponent).toContain('ALL_CATEGORIES = \'__all__\'')
    expect(auctionComponent).toContain('Competitor shares not exposed by Google Ads API')
    expect(conversionComponent).toContain('About Google Ads All Conversions')
    expect(coverComponent).toContain('Report contents')

    for (const source of [reportPage, coverComponent, auctionComponent, benchmarkComponent, conversionComponent]) {
      expect(source).not.toMatch(/\b(alert|confirm|prompt)\(/)
      expect(source).not.toContain('<select')
    }
  })
})
