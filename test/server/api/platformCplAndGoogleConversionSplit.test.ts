import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeBlendedPlatformLeadTotals,
  computePlatformLeadMetrics
} from '../../../server/utils/analyticsMetrics'
import { aggregateGoogleConversionBreakdown } from '../../../server/utils/googleAdsClient'

interface TestEvent {
  context?: Record<string, unknown>
  query?: Record<string, string>
}

const testGlobal = globalThis as typeof globalThis & {
  defineEventHandler: <T>(fn: T) => T
  getQuery: (event: TestEvent) => Record<string, string>
  createError: (input: { statusCode: number, statusMessage: string }) => Error & {
    statusCode: number
    statusMessage: string
  }
}

testGlobal.defineEventHandler = fn => fn
testGlobal.getQuery = event => event.query ?? {}
testGlobal.createError = input => Object.assign(new Error(input.statusMessage), input)

const mockRequireClientAuth = vi.fn()
const mockRequireAuth = vi.fn()
const mockGetSelectedTenant = vi.fn()
const mockQueryRows = vi.fn()
const mockQueryOne = vi.fn()

vi.mock('~~/server/utils/clientAuth', () => ({
  requireClientAuth: (...args: unknown[]) => mockRequireClientAuth(...args)
}))

vi.mock('~~/server/utils/auth', () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args)
}))

vi.mock('~~/server/utils/session', () => ({
  getSelectedTenant: (...args: unknown[]) => mockGetSelectedTenant(...args)
}))

vi.mock('~~/server/utils/db', () => ({
  queryRows: (...args: unknown[]) => mockQueryRows(...args),
  queryOne: (...args: unknown[]) => mockQueryOne(...args),
  queryRowsFresh: (...args: unknown[]) => mockQueryRows(...args),
  queryOneFresh: (sql: string, params: unknown[]) =>
    sql.includes('team_members')
      ? Promise.resolve({ id: params[0] })
      : sql.includes('xero_org_connection')
        ? Promise.resolve({ tenant_id: 'tenant-1' })
        : mockQueryOne(sql, params)
}))

const { default: portalCampaignsHandler } = await import(
  '../../../server/api/portal/analytics/campaigns.get'
)
const { default: portalOverviewHandler } = await import(
  '../../../server/api/portal/analytics/overview.get'
)
const { default: agencyCampaignsHandler } = await import(
  '../../../server/api/agency/analytics/campaigns.get'
)

describe('aggregateGoogleConversionBreakdown', () => {
  it('splits SUBMIT_LEAD_FORM, CONTACT/Clicks to call, and GET_DIRECTIONS per campaign', () => {
    const syncedAt = '2026-11-30T12:00:00.000Z'
    const map = aggregateGoogleConversionBreakdown([
      {
        campaign: { id: '9001' },
        segments: { conversionActionCategory: 'SUBMIT_LEAD_FORM', conversionActionName: 'Website Lead Form' },
        metrics: { conversions: '2', allConversions: '3' }
      },
      {
        campaign: { id: '9001' },
        segments: { conversionActionCategory: 'CONTACT', conversionActionName: 'Clicks to call' },
        metrics: { conversions: '209', allConversions: '215' }
      },
      {
        campaign: { id: '9001' },
        segments: { conversionActionCategory: 'GET_DIRECTIONS', conversionActionName: 'Local actions - Directions' },
        metrics: { conversions: '297', allConversions: '310' }
      },
      {
        campaign: { id: '9002' },
        segments: { conversionActionCategory: 'DEFAULT', conversionActionName: 'Clicks to call - Mobile' },
        metrics: { conversions: '14', allConversions: '14' }
      }
    ], syncedAt)

    const pmax = map.get('9001')
    expect(pmax).toBeDefined()
    expect(pmax).toMatchObject({
      campaignId: '9001',
      formLeads: 2,
      callClicks: 209,
      directions: 297,
      syncedAt
    })
    expect(pmax?.breakdown).toHaveLength(3)
    expect(pmax?.breakdown[0]).toEqual({
      category: 'GET_DIRECTIONS',
      actionName: 'Local actions - Directions',
      conversions: 297,
      allConversions: 310
    })

    const mobileCalls = map.get('9002')
    expect(mobileCalls).toMatchObject({
      campaignId: '9002',
      formLeads: 0,
      callClicks: 14,
      directions: 0
    })
  })

  it('merges duplicate category/actionName rows and handles empty input', () => {
    expect(aggregateGoogleConversionBreakdown([]).size).toBe(0)

    const map = aggregateGoogleConversionBreakdown([
      {
        campaign: { id: '9001' },
        segments: { conversion_action_category: 'SUBMIT_LEAD_FORM', conversion_action_name: 'Enquiry' },
        metrics: { conversions: '1.5', all_conversions: '2' }
      },
      {
        campaign: { id: '9001' },
        segments: { conversion_action_category: 'SUBMIT_LEAD_FORM', conversion_action_name: 'Enquiry' },
        metrics: { conversions: '0.5', all_conversions: '1' }
      }
    ])
    expect(map.get('9001')?.formLeads).toBe(2)
    expect(map.get('9001')?.breakdown).toEqual([
      { category: 'SUBMIT_LEAD_FORM', actionName: 'Enquiry', conversions: 2, allConversions: 3 }
    ])
  })
})

describe('computePlatformLeadMetrics & computeBlendedPlatformLeadTotals', () => {
  it('computes Meta platform leads and CPL without touching CRM metrics', () => {
    const m = computePlatformLeadMetrics({
      platform: 'meta',
      spend: 486.5,
      conversions: 10,
      metaOnsiteLeads: 8,
      metaWebsiteLeads: 2
    })
    expect(m).toEqual({
      metaOnsiteLeads: 8,
      metaWebsiteLeads: 2,
      platformLeadCount: 10,
      platformCostPerLead: 48.65,
      googleFormLeads: null,
      googleCallClicks: null,
      googleDirections: null,
      googleCostPerCall: null,
      costPerConversion: 48.65
    })
  })

  it('computes Google conversion splits, platform CPL, cost per call, and cost per conversion', () => {
    const spend = 2540
    const m = computePlatformLeadMetrics({
      platform: 'google_ads',
      spend,
      conversions: 508,
      googleFormLeads: 2,
      googleCallClicks: 209,
      googleDirections: 297
    })
    expect(m.metaOnsiteLeads).toBeNull()
    expect(m.metaWebsiteLeads).toBeNull()
    expect(m.googleFormLeads).toBe(2)
    expect(m.googleCallClicks).toBe(209)
    expect(m.googleDirections).toBe(297)
    expect(m.platformLeadCount).toBe(2)
    expect(m.platformCostPerLead).toBeCloseTo(spend / 2, 6)
    expect(m.googleCostPerCall).toBeCloseTo(spend / 209, 6)
    expect(m.costPerConversion).toBeCloseTo(spend / 508, 6)
  })

  it('degrades cleanly to null when breakdown is unsynced', () => {
    const metaUnsynced = computePlatformLeadMetrics({
      platform: 'meta',
      spend: 500,
      conversions: 0,
      metaOnsiteLeads: null,
      metaWebsiteLeads: null
    })
    expect(metaUnsynced).toEqual({
      metaOnsiteLeads: null,
      metaWebsiteLeads: null,
      platformLeadCount: null,
      platformCostPerLead: null,
      googleFormLeads: null,
      googleCallClicks: null,
      googleDirections: null,
      googleCostPerCall: null,
      costPerConversion: null
    })

    const googleUnsynced = computePlatformLeadMetrics({
      platform: 'google_ads',
      spend: 1000,
      conversions: 50
    })
    expect(googleUnsynced.googleFormLeads).toBeNull()
    expect(googleUnsynced.googleCallClicks).toBeNull()
    expect(googleUnsynced.googleDirections).toBeNull()
    expect(googleUnsynced.platformLeadCount).toBeNull()
    expect(googleUnsynced.platformCostPerLead).toBeNull()
    expect(googleUnsynced.googleCostPerCall).toBeNull()
    expect(googleUnsynced.costPerConversion).toBe(20)
  })

  it('blends only synced platforms in overview totals', () => {
    expect(computeBlendedPlatformLeadTotals([
      { spend: 500, platformLeadCount: null },
      { spend: 800, platformLeadCount: null }
    ])).toEqual({ platformLeadCount: null, platformCostPerLead: null })

    expect(computeBlendedPlatformLeadTotals([
      { spend: 486.5, platformLeadCount: 10 },
      { spend: 1000, platformLeadCount: null }
    ])).toEqual({ platformLeadCount: 10, platformCostPerLead: 48.65 })
  })
})

describe('portal & agency campaigns endpoints — separated CRM vs platform CPL', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRequireClientAuth.mockResolvedValue({
      clientId: 'client-dealer-1',
      permissions: { canViewAnalytics: true }
    })
    mockRequireAuth.mockResolvedValue({ id: '11111111-1111-4111-8111-111111111111' })
    mockGetSelectedTenant.mockResolvedValue('tenant-1')
  })

  it('portal campaigns: Meta campaign with 0 CRM leads and onsite=8, website=2 keeps CRM leadCount=0 / costPerLead=null and exposes platformLeadCount=10 / platformCostPerLead=48.65', async () => {
    mockQueryOne.mockResolvedValueOnce({ count: '1' })
    mockQueryRows.mockResolvedValueOnce([
      {
        campaign_id: 'meta-camp-1',
        campaign_name: 'Model Launch Meta',
        platform: 'meta',
        campaign_type: 'LEAD_GENERATION',
        campaign_status: 'ACTIVE',
        spend: '486.50',
        impressions: '24000',
        clicks: '420',
        conversions: '10',
        revenue: null,
        reach: '18000',
        cost_per_result: '48.65',
        result_type: 'Lead',
        end_date: null,
        bid_strategy: null,
        budget_type: 'daily',
        media_spend_id: 'ms-meta-1',
        meta_onsite_leads: '8',
        meta_website_leads: '2',
        google_form_leads: null,
        google_call_clicks: null,
        google_directions: null,
        lead_count: '0',
        lead_new_count: '0',
        lead_contacted_count: '0',
        lead_qualified_count: '0',
        lead_won_count: '0',
        lead_lost_count: '0',
        cost_per_lead: null
      }
    ])

    const res = await portalCampaignsHandler({
      query: { startDate: '2026-11-01', endDate: '2026-11-30' }
    })

    expect(res.campaigns[0]).toMatchObject({
      campaignId: 'meta-camp-1',
      leadCount: 0,
      costPerLead: null,
      metaOnsiteLeads: 8,
      metaWebsiteLeads: 2,
      platformLeadCount: 10,
      platformCostPerLead: 48.65,
      googleFormLeads: null,
      googleCallClicks: null,
      googleDirections: null,
      googleCostPerCall: null,
      costPerConversion: 48.65
    })
    // Portal privacy guard: never expose budget or commission fields
    expect(res.campaigns[0]).not.toHaveProperty('budget')
    expect(res.campaigns[0]).not.toHaveProperty('commission')
    expect(res.campaigns[0]).not.toHaveProperty('commissionRate')
  })

  it('portal campaigns: Google campaign with 0 CRM leads and SUBMIT_LEAD_FORM=2, CONTACT=209, GET_DIRECTIONS=297 exposes split metrics and keeps CRM CPL null', async () => {
    const spend = 2540
    mockQueryOne.mockResolvedValueOnce({ count: '1' })
    mockQueryRows.mockResolvedValueOnce([
      {
        campaign_id: 'google-pmax-1',
        campaign_name: 'Dealer PMax',
        platform: 'google_ads',
        campaign_type: 'PERFORMANCE_MAX',
        campaign_status: 'ENABLED',
        spend: String(spend),
        impressions: '85000',
        clicks: '1900',
        conversions: '508',
        revenue: '508',
        reach: null,
        cost_per_result: null,
        result_type: null,
        end_date: null,
        bid_strategy: 'MAXIMIZE_CONVERSIONS',
        budget_type: 'daily',
        media_spend_id: 'ms-google-1',
        meta_onsite_leads: null,
        meta_website_leads: null,
        google_form_leads: '2',
        google_call_clicks: '209',
        google_directions: '297',
        lead_count: '0',
        lead_new_count: '0',
        lead_contacted_count: '0',
        lead_qualified_count: '0',
        lead_won_count: '0',
        lead_lost_count: '0',
        cost_per_lead: null
      }
    ])

    const res = await portalCampaignsHandler({
      query: { startDate: '2026-11-01', endDate: '2026-11-30' }
    })

    const camp = res.campaigns[0]
    expect(camp.leadCount).toBe(0)
    expect(camp.costPerLead).toBeNull()
    expect(camp.metaOnsiteLeads).toBeNull()
    expect(camp.metaWebsiteLeads).toBeNull()
    expect(camp.googleFormLeads).toBe(2)
    expect(camp.googleCallClicks).toBe(209)
    expect(camp.googleDirections).toBe(297)
    expect(camp.platformLeadCount).toBe(2)
    expect(camp.platformCostPerLead).toBeCloseTo(spend / 2, 6)
    expect(camp.googleCostPerCall).toBeCloseTo(spend / 209, 6)
    expect(camp.costPerConversion).toBeCloseTo(spend / 508, 6)
  })

  it('agency campaigns: preserves existing CRM leadCount & costPerLead unchanged alongside platform metrics and handles unsynced rows cleanly', async () => {
    mockQueryOne.mockResolvedValueOnce({ count: '2' })
    mockQueryRows
      .mockResolvedValueOnce([
        {
          campaign_id: 'crm-meta-1',
          campaign_name: 'Dealer With CRM',
          platform: 'meta',
          campaign_type: 'LEAD_GENERATION',
          campaign_status: 'ACTIVE',
          client_id: 'client-1',
          client_name: 'Dealer With CRM',
          spend: '1000',
          budget: '1500',
          budget_rolling: false,
          impressions: '20000',
          clicks: '500',
          conversions: '25',
          revenue: '0',
          meta_onsite_leads: '15',
          meta_website_leads: '10',
          google_form_leads: null,
          google_call_clicks: null,
          google_directions: null,
          reach: '14000',
          cost_per_result: '40',
          result_type: 'Lead',
          frequency: '1.4',
          quality_ranking: null,
          engagement_rate_ranking: null,
          conversion_rate_ranking: null,
          impression_share: null,
          end_date: null,
          bid_strategy: null,
          budget_type: null,
          last_synced: '2026-11-30T00:00:00.000Z',
          media_spend_id: 'ms-crm-1',
          connection_id: 'conn-1',
          budget_period: '2026-11',
          budget_period_count: '1',
          connection_account_id: 'act-1',
          connection_metadata: '{}',
          lead_count: '20',
          lead_new_count: '10',
          lead_contacted_count: '5',
          lead_qualified_count: '3',
          lead_won_count: '2',
          lead_lost_count: '0',
          cost_per_lead: '50',
          first_served_date: '2026-11-01',
          last_served_date: '2026-11-30'
        },
        {
          campaign_id: 'google-unsynced-1',
          campaign_name: 'Legacy Google Campaign',
          platform: 'google_ads',
          campaign_type: 'SEARCH',
          campaign_status: 'ENABLED',
          client_id: 'client-1',
          client_name: 'Dealer With CRM',
          spend: '600',
          budget: '800',
          budget_rolling: false,
          impressions: '5000',
          clicks: '200',
          conversions: '12',
          revenue: '0',
          meta_onsite_leads: null,
          meta_website_leads: null,
          google_form_leads: null,
          google_call_clicks: null,
          google_directions: null,
          reach: null,
          cost_per_result: null,
          result_type: null,
          frequency: null,
          quality_ranking: null,
          engagement_rate_ranking: null,
          conversion_rate_ranking: null,
          impression_share: null,
          end_date: null,
          bid_strategy: null,
          budget_type: null,
          last_synced: '2026-11-30T00:00:00.000Z',
          media_spend_id: 'ms-google-legacy',
          connection_id: 'conn-2',
          budget_period: '2026-11',
          budget_period_count: '1',
          connection_account_id: '1234567890',
          connection_metadata: '{}',
          lead_count: '0',
          lead_new_count: '0',
          lead_contacted_count: '0',
          lead_qualified_count: '0',
          lead_won_count: '0',
          lead_lost_count: '0',
          cost_per_lead: null,
          first_served_date: '2026-11-01',
          last_served_date: '2026-11-30'
        }
      ])
      .mockResolvedValueOnce([])

    const res = await agencyCampaignsHandler({
      context: {},
      query: { startDate: '2026-11-01', endDate: '2026-11-30' }
    })

    // CRM dealer preserves existing leadCount=20 & costPerLead=50 unchanged, while platform metrics are separate
    expect(res.campaigns[0]).toMatchObject({
      campaignId: 'crm-meta-1',
      leadCount: 20,
      costPerLead: 50,
      metaOnsiteLeads: 15,
      metaWebsiteLeads: 10,
      platformLeadCount: 25,
      platformCostPerLead: 40,
      costPerConversion: 40
    })

    // Unsynced Google row degrades cleanly to null without errors
    expect(res.campaigns[1]).toMatchObject({
      campaignId: 'google-unsynced-1',
      leadCount: 0,
      costPerLead: null,
      metaOnsiteLeads: null,
      metaWebsiteLeads: null,
      googleFormLeads: null,
      googleCallClicks: null,
      googleDirections: null,
      platformLeadCount: null,
      platformCostPerLead: null,
      googleCostPerCall: null,
      costPerConversion: 50
    })
  })

  it('portal overview exposes platform CPL per platform and blended without leaking budget or commission', async () => {
    mockQueryRows
      .mockResolvedValueOnce([
        {
          platform: 'meta',
          spend: '486.5',
          impressions: '24000',
          clicks: '420',
          conversions: '10',
          revenue: null,
          observed_days: 30,
          last_observed_date: '2026-11-30',
          campaign_count: '1',
          meta_onsite_leads: '8',
          meta_website_leads: '2',
          google_form_leads: null,
          google_call_clicks: null,
          google_directions: null
        },
        {
          platform: 'google_ads',
          spend: '2540',
          impressions: '85000',
          clicks: '1900',
          conversions: '508',
          revenue: '508',
          observed_days: 30,
          last_observed_date: '2026-11-30',
          campaign_count: '1',
          meta_onsite_leads: null,
          meta_website_leads: null,
          google_form_leads: '2',
          google_call_clicks: '209',
          google_directions: '297'
        }
      ])
      .mockResolvedValueOnce([{ spend: '0', impressions: '0', clicks: '0', conversions: '0', revenue: null }])
      .mockResolvedValueOnce([{ lead_count: '0', lead_new_count: '0', lead_contacted_count: '0', lead_contacted_at_count: '0', lead_uncontacted_count: '0', lead_qualified_count: '0', lead_won_count: '0', lead_lost_count: '0', avg_response_minutes: null }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ lead_count: '0', lead_new_count: '0', lead_contacted_count: '0', lead_qualified_count: '0', lead_won_count: '0', lead_lost_count: '0' }])

    const res = await portalOverviewHandler({
      query: { startDate: '2026-11-01', endDate: '2026-11-30' }
    })

    expect(res.totals.leads).toBe(0)
    expect(res.totals.costPerLead).toBeNull()
    expect(res.totals.platformLeadCount).toBe(12)
    expect(res.totals.platformCostPerLead).toBeCloseTo((486.5 + 2540) / 12, 6)
    expect(res.totals).not.toHaveProperty('budget')
    expect(res.totals).not.toHaveProperty('commission')

    const metaRow = res.byPlatform.find((p: { platform: string }) => p.platform === 'meta')
    const googleRow = res.byPlatform.find((p: { platform: string }) => p.platform === 'google_ads')
    expect(metaRow).toMatchObject({
      leads: 0,
      costPerLead: null,
      metaOnsiteLeads: 8,
      metaWebsiteLeads: 2,
      platformLeadCount: 10,
      platformCostPerLead: 48.65
    })
    expect(googleRow).toMatchObject({
      leads: 0,
      costPerLead: null,
      googleFormLeads: 2,
      googleCallClicks: 209,
      googleDirections: 297,
      platformLeadCount: 2
    })
    expect(googleRow.platformCostPerLead).toBeCloseTo(2540 / 2, 6)
    expect(googleRow.googleCostPerCall).toBeCloseTo(2540 / 209, 6)
    expect(googleRow).not.toHaveProperty('budget')
    expect(googleRow).not.toHaveProperty('commission')
  })
})
