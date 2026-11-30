import { beforeEach, describe, expect, it, vi } from 'vitest'
import { queryOne } from '~~/server/utils/db'
import { isPersonaIdentityEnabled } from '~~/server/utils/persona/feature'
import {
  getFirstPartyActivityReport,
  labelFirstTouch,
  resolveFirstPartyCoverage
} from '~~/server/utils/reporting/firstPartyActivity'

vi.mock('~~/server/utils/db', () => ({ queryOne: vi.fn() }))
vi.mock('~~/server/utils/persona/feature', () => ({ isPersonaIdentityEnabled: vi.fn() }))

const base = { today: '2026-11-30', trackingStartedOn: '2026-07-31', retentionDays: 395, activeSites: 1 }

describe('resolveFirstPartyCoverage', () => {
  it('marks a period that ended before the first tag event as unavailable, never zero', () => {
    const c = resolveFirstPartyCoverage({ ...base, periodStart: '2026-02-01', periodEnd: '2026-02-28' })
    expect(c.status).toBe('before_tracking')
    expect(c.coveredStart).toBeNull()
    expect(c.coveredDays).toBe(0)
    expect(c.periodDays).toBe(28)
    expect(c.note).toContain('31 July 2026')
    expect(c.note).toContain('not carried back')
  })

  it('covers only the tracked days when tracking started mid-period', () => {
    const c = resolveFirstPartyCoverage({ ...base, periodStart: '2026-07-01', periodEnd: '2026-07-31' })
    expect(c).toMatchObject({ status: 'partial', coveredStart: '2026-07-31', coveredEnd: '2026-07-31', coveredDays: 1, periodDays: 31 })
  })

  it('reports a complete month as available', () => {
    const c = resolveFirstPartyCoverage({ ...base, periodStart: '2026-10-01', periodEnd: '2026-10-31' })
    expect(c).toMatchObject({ status: 'available', coveredDays: 31, note: null })
  })

  it('clips an in-progress period to today and says so', () => {
    const c = resolveFirstPartyCoverage({ ...base, periodStart: '2026-11-01', periodEnd: '2026-12-31' })
    expect(c).toMatchObject({ status: 'partial', coveredEnd: '2026-11-30', coveredDays: 30 })
    expect(c.note).toContain('still in progress')
  })

  it('treats a period ending today as in progress, not a full period', () => {
    const c = resolveFirstPartyCoverage({ ...base, periodStart: '2026-11-01', periodEnd: '2026-11-30' })
    expect(c).toMatchObject({ status: 'partial', inProgress: true, coveredEnd: '2026-11-30', coveredDays: 30, periodDays: 30 })
    expect(c.note).toContain('latest day is incomplete')
  })

  it('is unavailable when the tag never reported, the period is in the future, or events have aged out', () => {
    expect(resolveFirstPartyCoverage({ ...base, trackingStartedOn: null, periodStart: '2026-11-01', periodEnd: '2026-11-30' }).status).toBe('not_installed')
    expect(resolveFirstPartyCoverage({ ...base, periodStart: '2026-12-01', periodEnd: '2026-12-31' }).status).toBe('future')
    const aged = resolveFirstPartyCoverage({ ...base, today: '2028-01-31', periodStart: '2026-08-01', periodEnd: '2026-08-31' })
    expect(aged.status).toBe('outside_retention')
    const edge = resolveFirstPartyCoverage({ ...base, today: '2027-09-15', periodStart: '2026-08-01', periodEnd: '2026-08-31' })
    expect(edge.status).toBe('partial')
    expect(edge.coveredStart).toBe(edge.retainedFrom)
  })
})

describe('labelFirstTouch', () => {
  it('prefers UTM tags, then click IDs, then referrers, then direct', () => {
    expect(labelFirstTouch({ utm_source: 'fb', utm_medium: 'paid_social', click_kind: 'meta', referrer_host: null })).toEqual({ label: 'fb / paid_social', kind: 'utm' })
    expect(labelFirstTouch({ utm_source: null, utm_medium: null, click_kind: 'google', referrer_host: 'www.google.com' })).toEqual({ label: 'Google Ads click (no UTM tags)', kind: 'click_id' })
    expect(labelFirstTouch({ utm_source: null, utm_medium: null, click_kind: null, referrer_host: 'www.google.com.au' })).toEqual({ label: 'Google organic search', kind: 'referral' })
    expect(labelFirstTouch({ utm_source: null, utm_medium: null, click_kind: null, referrer_host: 'carsales.com.au' })).toEqual({ label: 'Referral: carsales.com.au', kind: 'referral' })
    expect(labelFirstTouch({ utm_source: null, utm_medium: null, click_kind: null, referrer_host: null })).toEqual({ label: 'Direct or unknown', kind: 'direct' })
  })
})

describe('getFirstPartyActivityReport', () => {
  beforeEach(() => vi.resetAllMocks())

  it('skips the event scan for an unobservable period and keeps every query on the dealer', async () => {
    vi.mocked(isPersonaIdentityEnabled).mockResolvedValue(false)
    vi.mocked(queryOne)
      .mockResolvedValueOnce({ today: '2026-11-30', tracking_started_on: '2026-07-31', retention_days: 395, active_sites: 1 })
      .mockResolvedValueOnce({ received: 0, campaign_attributed: 0, browser_linked: 0, first_receipt_on: null, last_receipt_at: null })

    const report = await getFirstPartyActivityReport({ clientId: 'dealer-a', startDate: '2026-02-01', endDate: '2026-02-28', timezone: 'Australia/Melbourne' })

    const sqls = vi.mocked(queryOne).mock.calls.map(call => String(call[0]))
    expect(sqls.some(sql => sql.includes('base AS MATERIALIZED'))).toBe(false)
    for (const call of vi.mocked(queryOne).mock.calls) expect((call[1] as unknown[])[0]).toBe('dealer-a')
    expect(report.coverage.status).toBe('before_tracking')
    expect(report.shopper).toBeNull()
    expect(report.campaignTagging).toBeNull()
    expect(report.enquiries).toMatchObject({ formSubmits: null, contactFormSubmits: null, browserReportedSuccesses: null, leadIntake: 'not_connected', receivedLeads: null })
    expect(report.customer360).toMatchObject({ status: 'not_enabled', lifetimeProfiles: null })
  })

  it('maps the single event scan, merges duplicate source labels and keeps lead counts when intake is connected', async () => {
    vi.mocked(isPersonaIdentityEnabled).mockResolvedValue(true)
    vi.mocked(queryOne).mockImplementation(async (sql: string) => {
      if (sql.includes('tracking_started_on')) return { today: '2026-11-30', tracking_started_on: '2026-07-31', retention_days: 395, active_sites: 1 }
      if (sql.includes('base AS MATERIALIZED')) {
        return {
          visitors: 10, sessions: 12, page_views: 40, bot_page_views: 3, vehicle_views: 8, return_to_vehicle: 1, vehicle_comparisons: 1,
          phone_clicks: 2, engaged_sessions: 5, avg_engaged_seconds: 95, sessions_scrolled_75: 4, form_submits: 6, contact_form_submits: 2,
          browser_successes: 1, pv_utm: 10, pv_click: 12, pv_both: 8, pv_either: 14, tagged_sessions: 5,
          sources: [
            { utm_source: null, utm_medium: null, click_kind: null, referrer_host: 'www.google.com', sessions: 3 },
            { utm_source: null, utm_medium: null, click_kind: null, referrer_host: 'google.com.au', sessions: 2 },
            { utm_source: 'fb', utm_medium: 'paid_social', click_kind: null, referrer_host: null, sessions: 4 }
          ],
          campaigns: [{ campaign: 'Spring', source: 'fb', medium: 'paid_social', sessions: 4, page_views: 9 }]
        }
      }
      if (sql.includes('campaign_attributed')) return { received: 3, campaign_attributed: 2, browser_linked: 1, first_receipt_on: '2026-08-01', last_receipt_at: null }
      if (sql.includes('lifetime_profiles')) return { lifetime_profiles: 50, period_active: 7, period_consent_eligible: 2, period_lead_linked: 3 }
      return null
    })

    const report = await getFirstPartyActivityReport({ clientId: 'dealer-b', startDate: '2026-11-01', endDate: '2026-11-30', timezone: 'Australia/Sydney' })
    expect(report.shopper).toMatchObject({ pageViews: 40, botPageViewsExcluded: 3, avgEngagedSeconds: 95 })
    expect(report.campaignTagging?.topSources[0]).toEqual({ label: 'Google organic search', kind: 'referral', sessions: 5 })
    expect(report.campaignTagging?.withBoth).toBe(8)
    expect(report.enquiries).toMatchObject({ formSubmits: 6, contactFormSubmits: 2, browserReportedSuccesses: 1, leadIntake: 'connected', receivedLeads: 3, campaignAttributedLeads: 2, browserLinkedLeads: 1, note: null })
    expect(report.customer360).toMatchObject({ status: 'enabled', lifetimeProfiles: 50, periodActiveProfiles: 7, periodConsentEligibleProfiles: 2 })
    for (const call of vi.mocked(queryOne).mock.calls) expect((call[1] as unknown[])[0]).toBe('dealer-b')
    const eventCall = vi.mocked(queryOne).mock.calls.find(call => String(call[0]).includes('base AS MATERIALIZED'))!
    expect(eventCall[1]).toEqual(['dealer-b', '2026-11-01', '2026-11-30', 'Australia/Sydney'])
  })

  it('treats a period before the first lead receipt as unavailable rather than zero', async () => {
    vi.mocked(isPersonaIdentityEnabled).mockResolvedValue(false)
    vi.mocked(queryOne).mockImplementation(async (sql: string) => {
      if (sql.includes('tracking_started_on')) return { today: '2026-12-15', tracking_started_on: '2026-07-31', retention_days: 395, active_sites: 1 }
      if (sql.includes('campaign_attributed')) return { received: 0, campaign_attributed: 0, browser_linked: 0, first_receipt_on: '2026-12-02', last_receipt_at: null }
      if (sql.includes('base AS MATERIALIZED')) return { sources: [], campaigns: [] }
      return null
    })
    const report = await getFirstPartyActivityReport({ clientId: 'dealer-c', startDate: '2026-11-01', endDate: '2026-11-30', timezone: 'Australia/Melbourne' })
    expect(report.enquiries).toMatchObject({ leadIntake: 'before_intake', receivedLeads: null, campaignAttributedLeads: null })
    expect(report.enquiries.note).toContain('2 December 2026')
  })
})
