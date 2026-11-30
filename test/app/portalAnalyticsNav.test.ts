import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  canonicalPortalAnalyticsPath,
  canonicalPortalPlatformSlug,
  portalAnalyticsDates,
  withPortalAnalyticsDates
} from '~/utils/portalAnalyticsNav'
import { resolveActiveSidebarNavItem } from '~/utils/sidebarActiveNav'

const portalLayout = readFileSync('app/layouts/portal.vue', 'utf8')
const platformPage = readFileSync('app/pages/portal/analytics/[platform].vue', 'utf8')

describe('portal analytics navigation helpers', () => {
  it('carries only valid selected dates and keeps existing query', () => {
    const dates = portalAnalyticsDates({ startDate: '2026-02-01', endDate: '2026-02-28', tab: 'x' })
    expect(dates).toEqual({ startDate: '2026-02-01', endDate: '2026-02-28' })
    expect(withPortalAnalyticsDates('/portal/analytics/meta', dates))
      .toBe('/portal/analytics/meta?startDate=2026-02-01&endDate=2026-02-28')
    expect(withPortalAnalyticsDates('/portal/analytics?metric=leads', dates))
      .toBe('/portal/analytics?metric=leads&startDate=2026-02-01&endDate=2026-02-28')
    expect(portalAnalyticsDates({ startDate: 'garbage', endDate: '2026-02-28' })).toBeNull()
    expect(portalAnalyticsDates({ startDate: '2026-02-01' })).toBeNull()
    expect(withPortalAnalyticsDates('/portal/analytics/meta', null)).toBe('/portal/analytics/meta')
  })

  it('canonicalises alias platform slugs and rejects unknown ones', () => {
    expect(canonicalPortalPlatformSlug('google_ads')).toBe('google')
    expect(canonicalPortalPlatformSlug('facebook')).toBe('meta')
    expect(canonicalPortalPlatformSlug('linkedin')).toBe('linkedin')
    expect(canonicalPortalPlatformSlug('microsoft')).toBe('microsoft_ads')
    expect(canonicalPortalPlatformSlug('x')).toBe('twitter')
    expect(canonicalPortalPlatformSlug('personas')).toBeNull()
    expect(canonicalPortalPlatformSlug('')).toBeNull()
    expect(canonicalPortalAnalyticsPath('/portal/analytics/google_ads')).toBe('/portal/analytics/google')
    expect(canonicalPortalAnalyticsPath('/portal/analytics/google-business-profile')).toBe('/portal/analytics/google-business-profile')
  })

  it('highlights the matching analytics item for dated, alias and unlisted routes', () => {
    const dates = { startDate: '2026-02-01', endDate: '2026-02-28' }
    const items = [
      { label: 'Overview', to: withPortalAnalyticsDates('/portal/analytics?metric=leads', dates), exact: true },
      { label: 'Google', to: withPortalAnalyticsDates('/portal/analytics/google', dates) },
      { label: 'Meta', to: withPortalAnalyticsDates('/portal/analytics/meta', dates) }
    ]
    const groups = [[{ label: 'Analytics', to: '/portal/analytics?metric=leads', children: items }]]
    const active = (path: string, query: Record<string, string> = dates) =>
      resolveActiveSidebarNavItem(groups, { path: canonicalPortalAnalyticsPath(path), query })?.label ?? null

    expect(active('/portal/analytics/meta')).toBe('Meta')
    expect(active('/portal/analytics/google_ads')).toBe('Google')
    expect(active('/portal/analytics', { metric: 'leads', ...dates })).toBe('Overview')
    expect(active('/portal/analytics/google-business-profile')).not.toBe('Overview')
  })
})

describe('portal layout and platform page wiring', () => {
  it('offers a menu button below the lg breakpoint that opens the sidebar drawer', () => {
    expect(portalLayout).toContain('aria-label="Open navigation menu"')
    expect(portalLayout).toMatch(/lg:hidden[\s\S]*@click="open = true"/)
    expect(portalLayout).toContain('v-model:open="open"')
    // Pages with their own UDashboardNavbar toggle opt out to avoid two menu buttons.
    expect(portalLayout).toContain('v-if="!route.meta.portalOwnNavbar"')
    expect(readFileSync('app/pages/portal/measurement.vue', 'utf8')).toContain('portalOwnNavbar: true')
  })

  it('does not suspend the layout (and every page) on the Search Authority availability check', () => {
    expect(portalLayout).not.toMatch(/await useFetch[^(]*\(\s*'\/api\/portal\/search-authority\/availability'/)
    expect(portalLayout).toMatch(/useFetch<\{\s*available: boolean\s*\}>\('\/api\/portal\/search-authority\/availability', \{\s*lazy: true/)
  })

  it('builds analytics sidebar links with the selected dates and an exact overview', () => {
    expect(portalLayout).toContain("to: analyticsLink('/portal/analytics/meta')")
    expect(portalLayout).toMatch(/label: 'Overview',[\s\S]*?exact: true/)
    expect(portalLayout).toContain('canonicalPortalAnalyticsPath(route.path)')
  })

  it('404s unknown platform slugs and redirects aliases to the canonical page', () => {
    expect(platformPage).toContain("statusCode: 404")
    expect(platformPage).toContain('navigateTo({ path: `/portal/analytics/${canonicalSlug}`')
  })
})
