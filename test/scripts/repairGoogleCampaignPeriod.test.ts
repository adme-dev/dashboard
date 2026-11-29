import { describe, expect, it, vi } from 'vitest'
import {
  buildRepairPlan,
  runBoundedGoogleCampaignRepair,
  type RepairDeps,
  type StoredDailySpendRow,
  type StoredMediaSpendRow
} from '~~/scripts/reporting/repair-google-campaign-period'

const CLIENT_ID = 'b6d459d4-aeaa-4c78-9868-e6682a0dbc68'
const CONN_ID = '415a8456-527f-441b-839c-dfdd5405ef8e'
const MS_ID = '6abfa7a5-45fd-4b61-8a54-cb3a8b26af27'

function baseTarget(): { mediaSpend: StoredMediaSpendRow, dailyRows: StoredDailySpendRow[] } {
  return {
    mediaSpend: {
      id: MS_ID,
      connection_id: CONN_ID,
      client_id: CLIENT_ID,
      period: '2026-02',
      campaign_id: '22001122',
      campaign_name: 'Search Campaign',
      campaign_type: 'SEARCH',
      campaign_status: 'ENABLED',
      actual_spend: '100.00',
      impressions: 200,
      clicks: 20,
      conversions: '1.25',
      revenue: '0.00',
      synced_at: '2026-02-25T12:00:00.000Z'
    },
    dailyRows: [
      { spend_date: '2026-02-24', spend: '50.00', impressions: 100, clicks: 10, conversions: '0.50', revenue: '0.00' },
      { spend_date: '2026-02-25', spend: '50.00', impressions: 100, clicks: 10, conversions: '0.75', revenue: '0.00' }
    ]
  }
}

function makeDeps(overrides: Partial<RepairDeps> = {}) {
  const txQueries: { sql: string, params?: unknown[] }[] = []
  const target = baseTarget()
  const deps: RepairDeps = {
    loadTarget: vi.fn(async () => ({
      ...target,
      connection: { id: CONN_ID, account_id: '1234567890', account_name: 'Knox', metadata: null, status: 'active' } as never
    })),
    fetchLive: vi.fn(async () => ({
      currencyCode: 'AUD',
      timeZone: 'Australia/Sydney',
      monthly: {
        campaignId: '22001122',
        campaignName: 'Search Campaign',
        status: 'PAUSED',
        channelType: 'SEARCH',
        endDate: '2026-03-31',
        bidStrategy: 'MAXIMIZE_CONVERSIONS',
        budgetType: 'daily',
        spend: 160.5,
        impressions: 350,
        clicks: 35,
        conversions: 3.75,
        revenue: 55
      },
      dailyRows: [
        { campaignId: '22001122', date: '2026-02-24', spend: 50, impressions: 100, clicks: 10, conversions: 1.25, revenue: 25 },
        { campaignId: '22001122', date: '2026-02-25', spend: 50, impressions: 100, clicks: 10, conversions: 0.75, revenue: 0 },
        { campaignId: '22001122', date: '2026-02-26', spend: 60.5, impressions: 150, clicks: 15, conversions: 1.75, revenue: 30 }
      ],
      diagnostic: {
        campaignId: '22001122',
        channelType: 'SEARCH',
        servingStatus: 'PAUSED',
        servingStatusReasons: [],
        providerServingStatusReasons: [],
        servingSyncedAt: '2026-11-29T08:00:00.000Z',
        servingUnavailableReason: null,
        impressionShare: 0.2518,
        lostImpressionShareBudget: 0.2352,
        lostImpressionShareRank: 0.513,
        impressionShareSyncedAt: '2026-11-29T08:00:00.000Z',
        impressionShareUnavailableReason: null
      }
    })),
    runInTransaction: vi.fn(async fn => fn({
      query: async (sql, params) => {
        txQueries.push({ sql, params })
        return { rows: [{ id: MS_ID }], rowCount: 1 }
      }
    })),
    loadAfterSnapshot: vi.fn(async () => ({
      mediaSpend: {
        actualSpend: 160.5,
        impressions: 350,
        clicks: 35,
        conversions: 3.75,
        revenue: 55,
        campaignStatus: 'PAUSED',
        syncedAt: '2026-11-29T08:00:00.000Z'
      },
      dailySpend: {
        rowCount: 3,
        spend: 160.5,
        impressions: 350,
        clicks: 35,
        conversions: 3.75,
        revenue: 55
      }
    })),
    ...overrides
  }
  return { deps, txQueries }
}

describe('repair-google-campaign-period', () => {
  it('runs dry-run without writing and classifies absent, restated, unchanged, and zero-delivery dates with fractional conversions', async () => {
    const { deps, txQueries } = makeDeps()
    const receipt = await runBoundedGoogleCampaignRepair({
      clientId: CLIENT_ID,
      period: '2026-02',
      channel: 'SEARCH',
      campaignId: '22001122',
      apply: false
    }, deps)

    expect(receipt.mode).toBe('dry-run')
    expect(receipt.applied).toBe(false)
    expect(txQueries).toHaveLength(0)
    expect(receipt.diffSummary.absentDates).toEqual(['2026-02-26'])
    expect(receipt.diffSummary.restatedDates).toEqual(['2026-02-24'])
    expect(receipt.diffSummary.unchangedDays).toBe(1)
    expect(receipt.diffSummary.zeroDeliveryDays).toBe(25)
    expect(receipt.before.dailySpend.conversions).toBe(1.25)
  })

  it('applies bounded single-campaign repair inside one transaction and enforces client/campaign/period guards', async () => {
    const { deps, txQueries } = makeDeps()
    const receipt = await runBoundedGoogleCampaignRepair({
      clientId: CLIENT_ID,
      period: '2026-02',
      channel: 'SEARCH',
      campaignId: '22001122',
      apply: true
    }, deps)

    expect(receipt.mode).toBe('apply')
    expect(receipt.applied).toBe(true)
    expect(txQueries).toHaveLength(4) // 1 media_spend UPDATE + 3 daily_spend UPSERTs
    expect(txQueries[0]!.sql).toContain('AND client_id = $22')
    expect(txQueries[0]!.sql).toContain('AND campaign_id = $26')
    expect(receipt.after.mediaSpend.conversions).toBe(3.75)
    expect(receipt.after.dailySpend.conversions).toBe(3.75)
  })

  it('fails closed on currency mismatch, out-of-scope campaign row, or inconsistent daily vs monthly aggregates', () => {
    const { mediaSpend, dailyRows } = baseTarget()
    const args = {
      clientId: CLIENT_ID,
      period: '2026-02',
      channel: 'SEARCH' as const,
      campaignId: '22001122',
      expectedCurrency: 'AUD',
      apply: false
    }
    const monthly = {
      campaignId: '22001122', campaignName: 'Search', status: 'PAUSED', channelType: 'SEARCH',
      endDate: null, bidStrategy: null, budgetType: 'daily' as const,
      spend: 100, impressions: 200, clicks: 20, conversions: 1.25, revenue: 0
    }
    const liveDailyRows = [
      { campaignId: '22001122', date: '2026-02-24', spend: 50, impressions: 100, clicks: 10, conversions: 0.5, revenue: 0 },
      { campaignId: '22001122', date: '2026-02-25', spend: 50, impressions: 100, clicks: 10, conversions: 0.75, revenue: 0 }
    ]

    expect(() => buildRepairPlan({
      args, mediaSpend, storedDailyRows: dailyRows, connectionStatus: 'active',
      currencyCode: 'USD', timeZone: 'Australia/Sydney', monthly, liveDailyRows, diagnostic: null
    })).toThrow(/currency USD does not match expected AUD/)

    expect(() => buildRepairPlan({
      args, mediaSpend, storedDailyRows: dailyRows, connectionStatus: 'active',
      currencyCode: 'AUD', timeZone: 'Australia/Sydney', monthly,
      liveDailyRows: [{ ...liveDailyRows[0]!, campaignId: '999999' }, liveDailyRows[1]!], diagnostic: null
    })).toThrow(/outside requested campaign scope/)

    expect(() => buildRepairPlan({
      args, mediaSpend, storedDailyRows: dailyRows, connectionStatus: 'active',
      currencyCode: 'AUD', timeZone: 'Australia/Sydney',
      monthly: { ...monthly, clicks: 99 }, liveDailyRows, diagnostic: null
    })).toThrow(/Daily clicks .* do not equal monthly/)
  })
})
