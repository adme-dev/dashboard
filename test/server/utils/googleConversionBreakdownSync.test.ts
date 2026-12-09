import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockQueryRows = vi.fn()
const mockQueryOne = vi.fn()
const mockGetMonthlySpend = vi.fn()
const mockGetDailySpend = vi.fn()
const mockRefreshGoogleToken = vi.fn()
const mockListAccessibleCustomers = vi.fn()
const mockGetGoogleCampaignDiagnostics = vi.fn()
const mockGetGoogleConversionBreakdown = vi.fn()

vi.mock('~~/server/utils/db', () => ({
  queryRows: (...args: unknown[]) => mockQueryRows(...args),
  queryOne: (...args: unknown[]) => mockQueryOne(...args)
}))

vi.mock('~~/server/utils/googleCredentialProfiles', () => ({
  GOOGLE_CREDENTIAL_PROFILE_JOIN: '',
  GOOGLE_CREDENTIAL_PROFILE_SELECT: 'NULL AS google_credential_profile_id',
  resolveGoogleCredential: vi.fn(async (row: { access_token: string, refresh_token: string | null, token_expires_at: string | null }) => ({
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    expiresAt: row.token_expires_at
  })),
  persistGoogleCredentialRefresh: vi.fn()
}))

vi.mock('~~/server/utils/spendSyncJobs', () => ({
  applySpendCoverageGate: vi.fn(async () => ({ halted: false, warning: null })),
  recordSourceCampaignCount: vi.fn(async () => {})
}))

vi.mock('~~/server/utils/googleAdsClient', () => ({
  getMonthlySpend: (...args: unknown[]) => mockGetMonthlySpend(...args),
  getDailySpend: (...args: unknown[]) => mockGetDailySpend(...args),
  refreshGoogleToken: (...args: unknown[]) => mockRefreshGoogleToken(...args),
  listAccessibleCustomers: (...args: unknown[]) => mockListAccessibleCustomers(...args),
  getGoogleCampaignDiagnostics: (...args: unknown[]) => mockGetGoogleCampaignDiagnostics(...args),
  getGoogleConversionBreakdown: (...args: unknown[]) => mockGetGoogleConversionBreakdown(...args)
}))

const testGlobal = globalThis as typeof globalThis & {
  useRuntimeConfig: () => Record<string, string>
}
testGlobal.useRuntimeConfig = () => ({
  googleClientId: 'cid',
  googleClientSecret: 'csec',
  googleDeveloperToken: 'dev-tok',
  googleAdsLoginCustomerId: '1112223333'
})

const { syncGoogleSpendByConnectionId } = await import('../../../server/utils/spendSync')

describe('Google spend sync conversion-category breakdown', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQueryRows.mockResolvedValue([])
    mockGetMonthlySpend.mockResolvedValue([
      {
        campaignId: '7001',
        campaignName: 'PMax Campaign',
        costMicros: '2540000000',
        spend: 2540,
        impressions: 85000,
        clicks: 1900,
        conversions: 508,
        conversionsValue: 508,
        status: 'ENABLED',
        channelType: 'PERFORMANCE_MAX',
        endDate: null,
        bidStrategy: 'MAXIMIZE_CONVERSIONS',
        budgetType: 'daily'
      }
    ])
    mockGetDailySpend.mockResolvedValue([])
    mockGetGoogleCampaignDiagnostics.mockResolvedValue([])
  })

  it('persists google_conversion_breakdown, google_form_leads, google_call_clicks, and google_directions on media_spend update', async () => {
    const syncedAt = '2026-11-30T12:00:00.000Z'
    mockGetGoogleConversionBreakdown.mockResolvedValue(
      new Map([
        ['7001', {
          campaignId: '7001',
          formLeads: 2,
          callClicks: 209,
          directions: 297,
          breakdown: [
            { category: 'GET_DIRECTIONS', actionName: 'Directions', conversions: 297, allConversions: 297 },
            { category: 'CONTACT', actionName: 'Clicks to call', conversions: 209, allConversions: 209 },
            { category: 'SUBMIT_LEAD_FORM', actionName: 'Lead Form', conversions: 2, allConversions: 2 }
          ],
          syncedAt
        }]
      ])
    )

    mockQueryOne
      .mockResolvedValueOnce({
        id: 'conn-1',
        client_id: 'client-1',
        account_id: '1234567890',
        account_name: 'Dealer Google Ads',
        access_token: 'tok',
        refresh_token: null,
        token_expires_at: null,
        metadata: {}
      })
      .mockResolvedValueOnce({ id: 'client-1', media_commission_rate: '0' })
      .mockResolvedValueOnce({ id: 'ms-existing-1' })
      .mockResolvedValueOnce({ id: 'ms-existing-1' })

    const res = await syncGoogleSpendByConnectionId('conn-1', 11, 2026)

    expect(res.synced).toBe(1)
    expect(res.failures).toEqual([])
    const updateCall = mockQueryOne.mock.calls.find(([sql]) => String(sql).includes('UPDATE media_spend SET'))
    expect(updateCall).toBeDefined()
    const [sql, params] = updateCall!
    expect(String(sql)).toContain('google_conversion_breakdown = CASE WHEN $29::timestamptz IS NOT NULL')
    expect(String(sql)).toContain('google_form_leads = CASE WHEN $29::timestamptz IS NOT NULL')
    expect(String(sql)).toContain('google_call_clicks = CASE WHEN $29::timestamptz IS NOT NULL')
    expect(String(sql)).toContain('google_directions = CASE WHEN $29::timestamptz IS NOT NULL')
    expect(params[24]).toContain('SUBMIT_LEAD_FORM')
    expect(params[25]).toBe(2)
    expect(params[26]).toBe(209)
    expect(params[27]).toBe(297)
    expect(params[28]).toBe(syncedAt)
  })

  it('degrades gracefully when getGoogleConversionBreakdown throws so core spend sync never breaks', async () => {
    mockGetGoogleConversionBreakdown.mockRejectedValue(new Error('GAQL conversion breakdown timeout'))

    mockQueryOne
      .mockResolvedValueOnce({
        id: 'conn-1',
        client_id: 'client-1',
        account_id: '1234567890',
        account_name: 'Dealer Google Ads',
        access_token: 'tok',
        refresh_token: null,
        token_expires_at: null,
        metadata: {}
      })
      .mockResolvedValueOnce({ id: 'client-1', media_commission_rate: '0' })
      .mockResolvedValueOnce({ id: 'ms-existing-1' })
      .mockResolvedValueOnce({ id: 'ms-existing-1' })

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await syncGoogleSpendByConnectionId('conn-1', 11, 2026)
    warnSpy.mockRestore()

    expect(res.synced).toBe(1)
    expect(res.totalSpend).toBe(2540)
    expect(res.failures).toEqual([])

    const updateCall = mockQueryOne.mock.calls.find(([sql]) => String(sql).includes('UPDATE media_spend SET'))
    expect(updateCall).toBeDefined()
    const [, params] = updateCall!
    // Null syncedAt preserves any previously synced breakdown columns via CASE WHEN $29::timestamptz IS NOT NULL
    expect(params[24]).toBeNull()
    expect(params[25]).toBeNull()
    expect(params[26]).toBeNull()
    expect(params[27]).toBeNull()
    expect(params[28]).toBeNull()
  })
})
