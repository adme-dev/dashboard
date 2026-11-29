import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('GBP and TikTok dedicated portal analytics routes', () => {
  it('mounts PortalGoogleBusinessReport at /portal/analytics/google-business-profile with inclusive startDate/endDate sync', () => {
    const page = readFileSync('app/pages/portal/analytics/google-business-profile.vue', 'utf8')
    expect(page).toContain('definePageMeta({ layout: \'portal\', middleware: \'portal-auth\' })')
    expect(page).toContain('route.query.startDate')
    expect(page).toContain('route.query.endDate')
    expect(page).toContain('<PortalGoogleBusinessReport')
    expect(page).toContain(':start-date="startDate"')
    expect(page).toContain(':end-date="endDate"')
  })

  it('mounts PortalTiktokCampaignReport at /portal/analytics/tiktok while preserving existing TikTok platform surfaces', () => {
    const page = readFileSync('app/pages/portal/analytics/tiktok.vue', 'utf8')
    expect(page).toContain('definePageMeta({ layout: \'portal\', middleware: \'portal-auth\' })')
    expect(page).toContain('const platform = \'tiktok\'')
    expect(page).toContain('route.query.startDate')
    expect(page).toContain('route.query.endDate')
    expect(page).toContain('<PortalTiktokCampaignReport')
    expect(page).toContain('/api/portal/analytics/overview')
    expect(page).toContain('/api/portal/analytics/trends')
    expect(page).toContain('/api/portal/analytics/export')
    expect(page).toContain('<PortalPersonaInsights')
    expect(page).toContain('<AnalyticsCampaignTable')
  })
})
