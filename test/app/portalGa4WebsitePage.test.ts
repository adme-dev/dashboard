import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const websitePage = readFileSync('app/pages/portal/analytics/website.vue', 'utf8')
const ga4Report = readFileSync('app/components/portal/Ga4Report.vue', 'utf8')
const ga4Dimensions = readFileSync('app/components/portal/Ga4DimensionDetail.vue', 'utf8')
const ga4Events = readFileSync('app/components/portal/Ga4EventsCoverage.vue', 'utf8')

describe('portal GA4 website reporting page and components', () => {
  it('uses Nuxt UI calendar popovers and mounts GA4 alongside existing funnel and tracking sections', () => {
    expect(websitePage).not.toContain('type="date"')
    expect(websitePage).toContain('<UPopover>')
    expect(websitePage).toContain('<UCalendar')
    expect(websitePage).toContain('<PortalGa4Report')
    expect(websitePage).toContain('<PortalFunnelChart')
    expect(websitePage).toContain('<PortalTrackingAnalyticsSection')
    expect(websitePage).toContain('<PortalPersonaInsights')
  })

  it('exposes GA4 and Paid Search GA4 scopes, period-unique users, CSV exports and non-empty select sentinels', () => {
    expect(ga4Report).toContain('Google Analytics 4')
    expect(ga4Report).toContain('Paid Search GA4')
    expect(ga4Report).toContain('Period-unique users')
    expect(ga4Report).toContain('Totals CSV')
    expect(ga4Report).toContain('Daily CSV')
    expect(ga4Report).toContain('ALL_PROPERTIES_SENTINEL = \'__all__\'')
    expect(ga4Report).toContain('<PortalGa4DimensionDetail')
    expect(ga4Report).toContain('<PortalGa4EventsCoverage')
  })

  it('includes paginated ranked page-path views and event definitions/coverage with CSV exports', () => {
    expect(ga4Dimensions).toContain('<UPagination')
    expect(ga4Dimensions).toContain('Export dimension CSV')
    expect(ga4Dimensions).toContain('screenPageViews')
    expect(ga4Events).toContain('Dealer conversion event coverage')
    expect(ga4Events).toContain('Export events CSV')
    expect(ga4Events).toContain('GA4 key event')

    for (const source of [websitePage, ga4Report, ga4Dimensions, ga4Events]) {
      expect(source).not.toMatch(/\b(alert|confirm|prompt)\(/)
      expect(source).not.toContain('<select')
    }
  })
})
