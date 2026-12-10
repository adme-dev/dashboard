import { queryOneFresh, queryRowsFresh } from '~~/server/utils/db'
import { describe, it, expect, vi } from 'vitest'
import { getCampaignBreakdown, getLeadAttributionSummary, type CampaignBreakdownDeps, type BreakdownCampaign } from '~~/server/utils/ai/tools/campaignBreakdown'
import type { ToolContext } from '~~/server/utils/ai/toolContext'

vi.mock('~~/server/utils/db', async original => ({ ...(await original<any>()),
  queryOneFresh: vi.fn(async (sql: string, params: any[]) => sql.includes('team_members') ? { id: params[0] } : sql.includes('FROM leads') ? { total_submissions: 63, campaign_attributed: 4, ad_attributed: 3 } : { id: 'c1' }),
  queryRowsFresh: vi.fn(async (_sql: string, params: any[]) => [{ id: 'c1', name: String(params[0]).toLowerCase().includes('globex') ? 'Globex' : 'Acme' }])
}))

const ctx = { userId: '11111111-1111-4111-8111-111111111111', userRole: 'owner', event: { context: {} } as any } as ToolContext

const rows: BreakdownCampaign[] = [
  { campaignId: 'c1', mediaSpendId: '00000000-0000-4000-8000-0000000000c1', campaignName: 'Acme Prospecting', clientName: 'Acme', platform: 'meta', spend: 100, roas: 2.0, cpc: 1.5, campaignStatus: 'ACTIVE', effectiveStatus: 'active', firstServedDate: '2026-08-01', lastServedDate: '2026-08-18', endDate: null, lastSyncedAt: '2026-08-18T08:00:00Z', impressions: 1000, clicks: 67, conversions: 4, leadCount: 3, costPerLead: 33.33, frequency: 1.4 },
  { campaignId: 'c2', campaignName: 'Acme Retargeting', clientName: 'Acme', platform: 'meta', spend: 400, roas: 5.0, cpc: 0.8, campaignStatus: 'PAUSED', effectiveStatus: 'paused', firstServedDate: '2026-08-02', lastServedDate: '2026-08-14', endDate: null, lastSyncedAt: '2026-08-18T08:00:00Z', impressions: 2000, clicks: 500, conversions: 20, leadCount: 10, costPerLead: 40, frequency: 3.2 },
  { campaignId: 'c3', campaignName: 'Globex Search', clientName: 'Globex', platform: 'google', spend: 250, roas: null, cpc: 3.2, campaignStatus: 'ENABLED', effectiveStatus: 'active', firstServedDate: '2026-08-03', lastServedDate: '2026-08-18', endDate: '2026-09-30', lastSyncedAt: '2026-08-18T08:30:00Z', impressions: 900, clicks: 78, conversions: 7, leadCount: 5, costPerLead: 50, frequency: null },
]

const deps = (over: Partial<CampaignBreakdownDeps> = {}): CampaignBreakdownDeps => ({
  breakdown: vi.fn().mockResolvedValue({ campaigns: rows, total: rows.length }),
  now: () => new Date('2026-08-19T06:00:00Z'),
  loadCoverageDeltas: async () => null,
  ...over,
})

const data = (r: any) => { expect(r.ok).toBe(true); return (r as any).data }

describe('getCampaignBreakdown', () => {
  it('projects only the selected stored campaigns without CRM, comparison, write IDs or refresh', async () => {
    const parameters = { clientName: 'Acme', platform: 'meta' as const, startDate: '2026-11-01', endDate: '2026-11-30',
      comparePrevious: true, sortBy: 'spend' as const }
    const d = deps({
      findPaidGrantClient: vi.fn().mockResolvedValue({ id: 'c1', name: 'Acme' }),
      leadAttribution: vi.fn(), refreshDiagnostics: vi.fn(), now: () => new Date('2026-12-08T00:00:00Z')
    })
    const assigned: ToolContext = {
      ...ctx, userRole: 'member', source: 'mcp', mcpStaffAuthority: 'fresh', permissionGroups: ['MEDIA_BUYING'],
      assistantScope: { clientAccessMode: 'assigned', assignedClientIds: ['c1'], departmentIds: [], catalogReleaseIds: [] }
    }
    vi.mocked(queryOneFresh).mockResolvedValueOnce({ id: 'c1' }).mockResolvedValueOnce({ admitted: true })
    vi.mocked(queryRowsFresh).mockResolvedValueOnce([{ campaignId: '1001', campaignName: 'Campaign', platform: 'meta', spend: 40,
      observedDays: 10, firstServedDate: '2026-11-21', lastServedDate: '2026-11-30', lastSyncedAt: '2026-12-03T00:00:00Z' }])
    const result = data(await getCampaignBreakdown(parameters, assigned, d))
    expect(result.halted).toBe(false)
    expect(result.campaigns).toMatchObject([{ campaignId: '1001', clientId: 'c1', clientName: 'Acme',
      observedDays: 10, expectedDays: 30, firstServedDate: '2026-11-21', lastServedDate: '2026-11-30',
      leadCount: null, costPerLead: null, mediaSpendId: null }])
    expect(result).not.toHaveProperty('previousPeriod')
    expect(result).not.toHaveProperty('leadAttribution')
    expect(d.breakdown).not.toHaveBeenCalled()
    expect(d.leadAttribution).not.toHaveBeenCalled()
    expect(queryRowsFresh).toHaveBeenLastCalledWith(expect.stringContaining('ds.spend_date BETWEEN g.starts_on AND g.ends_on'),
      ['2026-11-01', '2026-11-30', 'c1', 'meta'])
    expect(await getCampaignBreakdown({ ...parameters, refresh: true }, assigned, d))
      .toMatchObject({ ok: false, code: 'MARKETING_REFRESH_REQUIRES_REVIEW' })
    expect(await getCampaignBreakdown(parameters, {
      ...assigned, assistantScope: { ...assigned.assistantScope!, assignedClientIds: [] }
    }, d)).toMatchObject({ ok: false })
    expect(d.refreshDiagnostics).not.toHaveBeenCalled()
  })

  it.each([
    [null, 'no_sync_record'],
    ['2026-11-15T00:00:00Z', 'stale_sync'],
    ['2026-11-30T13:59:59Z', 'stale_sync']
  ])('withholds granted figures if any campaign has sync %s', async (lastSyncedAt, haltReason) => {
    const assigned: ToolContext = {
      ...ctx, userRole: 'member', source: 'mcp', mcpStaffAuthority: 'fresh', permissionGroups: ['MEDIA_BUYING'],
      assistantScope: { clientAccessMode: 'assigned', assignedClientIds: ['c1'], departmentIds: [], catalogReleaseIds: [] }
    }
    vi.mocked(queryOneFresh).mockResolvedValueOnce({ id: 'c1' }).mockResolvedValueOnce({ admitted: true })
    vi.mocked(queryRowsFresh).mockResolvedValueOnce([
      { campaignId: '1', platform: 'meta', lastSyncedAt },
      { campaignId: '2', platform: 'google', lastSyncedAt: '2026-11-30T14:00:00Z' }
    ])
    const d = deps({
      findPaidGrantClient: vi.fn().mockResolvedValue({ id: 'c1', name: 'Acme' }),
      now: () => new Date('2026-12-01T00:00:00Z')
    })
    const result = data(await getCampaignBreakdown({ clientName: 'Acme', startDate: '2026-11-01', endDate: '2026-11-30' }, assigned, d))
    expect(result).toMatchObject({ halted: true, haltReason, campaigns: [], total: 0 })
  })

  it('counts only real submitted leads and preserves campaign/ad attribution coverage', async () => {
    const load = vi.mocked(queryOneFresh)
    const result = await getLeadAttributionSummary({
      platform: 'meta', clientName: 'South % Morang', startDate: '2026-08-01', endDate: '2026-08-19',
    }, ctx)

    expect(result).toMatchObject({ totalSubmissions: 63, campaignAttributed: 4, adAttributed: 3 })
    expect(String(load.mock.calls.find(call => String(call[0]).includes('FROM leads'))![0])).toContain('l.is_test = false')
    expect(String(load.mock.calls.find(call => String(call[0]).includes('FROM leads'))![0])).toContain('l.campaign_id IS NOT NULL')
    expect(load.mock.calls.find(call => String(call[0]).includes('FROM leads'))![1]).toEqual(['2026-08-01', '2026-08-19', '%South \\% Morang%', 'meta'])
  })

  it('returns campaigns sorted by spend desc (default) capped with a more count', async () => {
    const r = await getCampaignBreakdown({ sortBy: 'spend' }, ctx, deps())
    const d = data(r)
    expect(d.campaigns.map((c: any) => c.campaignName)).toEqual(['Acme Retargeting', 'Globex Search', 'Acme Prospecting'])
    expect(d.more).toBe(0)
    expect(d.total).toBe(3)
    expect(d.nextCursor).toBeNull()
    expect(d.dataStatus).toBe('populated')
    expect(d.lastSyncedAt).toBe('2026-08-18T08:30:00Z')
    expect(d.oldestSyncedAt).toBe('2026-08-18T08:00:00Z')
    expect(d.staleRowCount).toBe(0)
    expect(d.stalenessThresholdHours).toBe(48)
    expect(d.freshness).toBe('fresh')
  })

  it('returns delivery status, dates, leads, CPL and frequency without stripping them', async () => {
    const d = data(await getCampaignBreakdown({ sortBy: 'spend' }, ctx, deps({
      leadAttribution: vi.fn().mockResolvedValue({ totalSubmissions: 63, campaignAttributed: 0, adAttributed: 0 }),
    })))
    expect(d.campaigns[0]).toMatchObject({
      campaignStatus: 'PAUSED',
      effectiveStatus: 'paused',
      firstServedDate: '2026-08-02',
      lastServedDate: '2026-08-14',
      leadCount: 10,
      costPerLead: 40,
      frequency: 3.2,
      conversions: 20,
    })
    // Unfiltered: per-platform contract with both Google and Meta conversions available.
    expect(d.conversionMetric).toMatchObject({ dataStatus: 'available', definition: 'per_platform' })
    expect(d.conversionMetric.byPlatform.meta).toMatchObject({ dataStatus: 'available', definition: 'meta_insights_deduplicated_outcomes' })
    expect(d.conversionMetric.byPlatform.google).toMatchObject({ dataStatus: 'available', definition: 'google_ads_metrics_conversions' })
    // Round-7 A-1: mediaSpendId must survive to the projected rows so the budget
    // allocation write tools are addressable from this read alone.
    const acmeProspecting = d.campaigns.find((row: any) => row.campaignId === 'c1')
    expect(acmeProspecting?.mediaSpendId).toBe('00000000-0000-4000-8000-0000000000c1')
    expect(d.leadAttribution).toEqual({
      totalSubmissions: 63,
      campaignAttributed: 0,
      adAttributed: 0,
      unattributed: 63,
      coveragePct: 0,
      definition: 'submitted_non_test_leads',
    })
  })

  it('reads both campaign pages without refreshing missing diagnostics, even for an owner', async () => {
    const many = Array.from({ length: 27 }, (_, i) => ({ ...rows[0]!, campaignId: `c${i}`, campaignName: `Campaign ${i}`, spend: 100 - i }))
    const refreshDiagnostics = vi.fn().mockResolvedValue([])
    const d = deps({ breakdown: vi.fn().mockResolvedValue({ campaigns: many, total: many.length }), refreshDiagnostics })
    const first = data(await getCampaignBreakdown({ sortBy: 'spend', limit: 20 }, ctx, d))
    expect(first.campaigns).toHaveLength(20)
    expect(first.total).toBe(27)
    expect(first.more).toBe(7)
    const second = data(await getCampaignBreakdown({ sortBy: 'spend', cursor: first.nextCursor, limit: 20, refresh: false }, ctx, d))
    expect(second.campaigns).toHaveLength(7)
    expect(second.nextCursor).toBeNull()
    expect([first.diagnosticRefresh.attempted, second.diagnosticRefresh.attempted]).toEqual([0, 0])
    expect(refreshDiagnostics).not.toHaveBeenCalled()
  })

  it('filters by clientName (case-insensitive contains)', async () => {
    const r = await getCampaignBreakdown({ clientName: 'acme', sortBy: 'spend' }, ctx, deps())
    const d = data(r)
    expect(d.campaigns).toHaveLength(2)
    expect(d.campaigns.every((c: any) => c.clientName === 'Acme')).toBe(true)
  })

  it('filters by platform', async () => {
    const r = await getCampaignBreakdown({ platform: 'google', sortBy: 'spend' }, ctx, deps())
    expect(data(r).campaigns).toEqual([expect.objectContaining({ ...rows[2], conversions: 7, roas: null })])
  })

  it('projects provider serving reasons and Search impression-share evidence with separate clocks', async () => {
    const diagnostic = {
      ...rows[2]!,
      campaignType: 'SEARCH',
      servingStatus: 'LIMITED',
      servingStatusReasons: ['LIMITED_BY_BUDGET'],
      providerServingStatusReasons: ['BUDGET_CONSTRAINED'],
      servingStatusAsOf: '2026-08-19T05:00:00Z',
      servingStatusUnavailableReason: null,
      impressionShare: { share: 0.4, lostBudget: 0.2, lostRank: 0.4, asOf: '2026-08-19T04:00:00Z' },
      impressionShareAsOf: '2026-08-19T04:00:00Z',
      impressionShareUnavailableReason: null,
    }
    const d = data(await getCampaignBreakdown({ platform: 'google' }, ctx, deps({
      breakdown: vi.fn().mockResolvedValue({ campaigns: [diagnostic], total: 1 }),
    })))
    expect(d.campaigns[0]).toMatchObject({
      servingStatus: 'LIMITED',
      servingStatusReasons: ['LIMITED_BY_BUDGET'],
      providerServingStatusReasons: ['BUDGET_CONSTRAINED'],
      servingStatusDataStatus: 'fresh',
      impressionShare: { share: 0.4, lostBudget: 0.2, lostRank: 0.4 },
      impressionShareDataStatus: 'fresh',
    })
  })

  it('does not project an impression-share block for unsupported campaign types', async () => {
    const pmax = {
      ...rows[2]!,
      campaignType: 'PERFORMANCE_MAX',
      impressionShare: { share: 0.7, lostBudget: 0.1, lostRank: 0.2, asOf: '2026-08-19T04:00:00Z' },
      impressionShareAsOf: '2026-08-19T04:00:00Z',
    }
    const d = data(await getCampaignBreakdown({ platform: 'google' }, ctx, deps({
      breakdown: vi.fn().mockResolvedValue({ campaigns: [pmax], total: 1 }),
    })))

    expect(d.campaigns[0].impressionShare).toBeNull()
    expect(d.campaigns[0].impressionShareDataStatus).toBe('unsupported')
  })

  it('explicit owner refresh updates diagnostics once and reloads the projection', async () => {
    const mediaSpendId = '00000000-0000-4000-8000-0000000000c3'
    const refreshed = {
      ...rows[2]!,
      mediaSpendId,
      campaignType: 'SEARCH',
      servingStatus: 'LIMITED',
      servingStatusReasons: ['LIMITED_BY_BUDGET'],
      providerServingStatusReasons: ['BUDGET_CONSTRAINED'],
      servingStatusAsOf: '2026-08-19T05:00:00Z',
      impressionShare: { share: 0.5, lostBudget: 0.1, lostRank: 0.4, asOf: '2026-08-19T05:00:00Z' },
      impressionShareAsOf: '2026-08-19T05:00:00Z',
    }
    const breakdown = vi.fn()
      .mockResolvedValueOnce({ campaigns: [{ ...rows[2]!, mediaSpendId, campaignType: 'SEARCH' }], total: 1 })
      .mockResolvedValueOnce({ campaigns: [refreshed], total: 1 })
    const refreshDiagnostics = vi.fn().mockResolvedValue([{ available: true, error: null }])
    const d = data(await getCampaignBreakdown({ platform: 'google', refresh: true }, ctx, deps({ breakdown, refreshDiagnostics })))
    expect(refreshDiagnostics).toHaveBeenCalledWith([mediaSpendId], ctx)
    expect(breakdown).toHaveBeenCalledTimes(2)
    expect(d.diagnosticRefresh).toMatchObject({ attempted: 1, succeeded: 1, failed: 0, targetCap: 20 })
    expect(d.campaigns[0]).toMatchObject({ servingStatus: 'LIMITED', impressionShareDataStatus: 'fresh' })
  })

  it('applies client scope before selecting the bounded diagnostic refresh targets', async () => {
    const acmeId = '00000000-0000-4000-8000-0000000000a1'
    const globexId = '00000000-0000-4000-8000-0000000000b1'
    const candidates = [
      { ...rows[2]!, campaignId: 'acme-google', mediaSpendId: acmeId, clientName: 'Acme' },
      { ...rows[2]!, campaignId: 'globex-google', mediaSpendId: globexId, clientName: 'Globex' },
    ]
    const breakdown = vi.fn().mockResolvedValue({ campaigns: candidates, total: candidates.length })
    const refreshDiagnostics = vi.fn().mockResolvedValue([{ available: true, error: null }])

    await getCampaignBreakdown({ platform: 'google', clientName: 'Globex', refresh: true }, ctx, deps({
      breakdown,
      refreshDiagnostics,
    }))

    expect(refreshDiagnostics).toHaveBeenCalledWith([globexId], ctx)
  })

  it('never ranks by ROAS: falls back to spend order with an explicit note', async () => {
    const r = await getCampaignBreakdown({ sortBy: 'roas' }, ctx, deps())
    const d = data(r)
    expect(d.campaigns.map((c: any) => c.campaignName)).toEqual(['Acme Retargeting', 'Globex Search', 'Acme Prospecting'])
    expect(d.note).toMatch(/ROAS is unavailable/)
  })

  describe('provider outcome lineage (2026-11-19 marketing review)', () => {
    const googleRow = { ...rows[2]!, roas: 1.39, conversions: 7.5, providerConversionValue: 348 }
    const metaRow = { ...rows[0]!, roas: 2.0, conversions: 40, providerConversionValue: 0 }
    const lineageDeps = () => deps({ breakdown: vi.fn().mockResolvedValue({ campaigns: [googleRow, metaRow], total: 2 }) })

    it('serves Meta de-duplicated primary outcomes when platform=meta', async () => {
      const d = data(await getCampaignBreakdown({ platform: 'meta', sortBy: 'spend' }, ctx, lineageDeps()))
      expect(d.conversionMetric).toMatchObject({ dataStatus: 'available', definition: 'meta_insights_deduplicated_outcomes', source: 'meta_insights_actions' })
      expect(d.conversionMetric.note).toMatch(/Meta/)
      expect(d.campaigns[0]).toMatchObject({ platform: 'meta', conversions: 40, conversionsDataStatus: 'available', conversionsUnavailableReason: null })
    })

    it('serves Google conversions from metrics.conversions when platform=google', async () => {
      const d = data(await getCampaignBreakdown({ platform: 'google', sortBy: 'spend' }, ctx, lineageDeps()))
      expect(d.conversionMetric).toMatchObject({ dataStatus: 'available', definition: 'google_ads_metrics_conversions', source: 'google_ads_api.campaign.metrics.conversions' })
      expect(JSON.stringify(d.conversionMetric)).not.toContain('suppressed_pending_historical_resync')
      expect(d.campaigns[0]).toMatchObject({ platform: 'google', conversions: 7.5, conversionsDataStatus: 'available', conversionsUnavailableReason: null })
    })

    it('mixed results keep per-campaign conversion status for both Google and Meta', async () => {
      const d = data(await getCampaignBreakdown({ sortBy: 'spend' }, ctx, lineageDeps()))
      const google = d.campaigns.find((c: any) => c.platform === 'google')
      const meta = d.campaigns.find((c: any) => c.platform === 'meta')
      expect(google.conversions).toBe(7.5)
      expect(meta.conversions).toBe(40)
      expect(meta.conversionsDataStatus).toBe('available')
    })

    it('returns ROAS as null with an explicit per-platform unavailable reason, even when upstream computed one', async () => {
      const d = data(await getCampaignBreakdown({ sortBy: 'spend' }, ctx, lineageDeps()))
      const google = d.campaigns.find((c: any) => c.platform === 'google')
      const meta = d.campaigns.find((c: any) => c.platform === 'meta')
      expect(google).toMatchObject({ roas: null, roasDataStatus: 'unavailable', roasUnavailableReason: 'google_conversion_value_not_verified_revenue', providerConversionValue: 348 })
      expect(meta).toMatchObject({ roas: null, roasDataStatus: 'unavailable', roasUnavailableReason: 'meta_revenue_pending_historical_resync', providerConversionValue: null })
      expect(d.roasMetric).toMatchObject({ dataStatus: 'unavailable', byPlatform: { meta: 'meta_revenue_pending_historical_resync', google: 'google_conversion_value_not_verified_revenue' } })
      expect(d.costPerLeadMetric).toMatchObject({ dataStatus: 'available', definition: 'spend_per_submitted_non_test_lead' })
    })
  })

  it('sorts by cpc ascending (lower CPC is better)', async () => {
    const r = await getCampaignBreakdown({ sortBy: 'cpc' }, ctx, deps())
    const d = data(r)
    expect(d.campaigns.map((c: any) => c.campaignName)).toEqual(['Acme Retargeting', 'Acme Prospecting', 'Globex Search'])
  })

  it('adds a window caveat when ranking by roas/cpc over a truncated set (finding #5)', async () => {
    const d = deps({ breakdown: vi.fn().mockResolvedValue({ campaigns: rows, total: 250 }) })
    const r = await getCampaignBreakdown({ sortBy: 'cpc' }, ctx, d)
    expect((r as any).data.note).toMatch(/highest-spend campaigns \(of 250\)/)
  })

  it('does NOT add a caveat when sorting by spend or the window is complete', async () => {
    const bySpend = await getCampaignBreakdown({ sortBy: 'spend' }, ctx, deps({ breakdown: vi.fn().mockResolvedValue({ campaigns: rows, total: 250 }) }))
    expect((bySpend as any).data.note).toBeUndefined()
    const complete = await getCampaignBreakdown({ sortBy: 'cpc' }, ctx, deps())
    expect((complete as any).data.note).toBeUndefined()
  })

  it('forwards the platform filter to the data source (server-side narrowing)', async () => {
    const d = deps()
    await getCampaignBreakdown({ platform: 'google', sortBy: 'spend' }, ctx, d)
    expect((d.breakdown as any).mock.calls[0][1]).toMatchObject({ platform: 'google' })
  })

  it('supports explicit date windows and previous-period comparisons', async () => {
    const current = [{ ...rows[0]!, spend: 300, leadCount: 6 }]
    const previous = [{ ...rows[0]!, spend: 200, leadCount: 4 }]
    const breakdown = vi.fn()
      .mockResolvedValueOnce({ campaigns: current, total: 1 })
      .mockResolvedValueOnce({ campaigns: previous, total: 1 })
    const d = data(await getCampaignBreakdown({
      sortBy: 'spend',
      startDate: '2026-08-01',
      endDate: '2026-08-18',
      comparePrevious: true,
    }, ctx, deps({ breakdown })))
    expect(breakdown.mock.calls[0][1]).toMatchObject({ startDate: '2026-08-01', endDate: '2026-08-18' })
    expect(breakdown.mock.calls[1][1]).toMatchObject({ startDate: '2026-07-14', endDate: '2026-07-31' })
    expect(d.previousPeriod).toEqual({ start: '2026-07-14', end: '2026-07-31' })
    expect(d.comparisonStatus).toBe('available')
    expect(d.campaigns[0].comparisonStatus).toBe('available')
    expect(d.campaigns[0].comparison).toMatchObject({ spendDelta: 100, spendDeltaPct: 50, leadDelta: 2 })
  })

  it('reports no_baseline instead of fabricating a zero-spend previous period', async () => {
    const breakdown = vi.fn()
      .mockResolvedValueOnce({ campaigns: [{ ...rows[0]!, spend: 300 }], total: 1 })
      .mockResolvedValueOnce({ campaigns: [], total: 0 })
    const d = data(await getCampaignBreakdown({
      sortBy: 'spend', startDate: '2026-08-01', endDate: '2026-08-18', comparePrevious: true,
    }, ctx, deps({ breakdown })))

    expect(d.comparisonStatus).toBe('no_baseline')
    expect(d.campaigns[0].comparisonStatus).toBe('no_baseline')
    expect(d.campaigns[0].comparison).toBeUndefined()
  })

  it('marks a new campaign as no_baseline when the prior window has other campaigns', async () => {
    const breakdown = vi.fn()
      .mockResolvedValueOnce({ campaigns: [{ ...rows[0]!, campaignId: 'new' }], total: 1 })
      .mockResolvedValueOnce({ campaigns: [{ ...rows[0]!, campaignId: 'old' }], total: 1 })
    const d = data(await getCampaignBreakdown({
      sortBy: 'spend', startDate: '2026-08-01', endDate: '2026-08-18', comparePrevious: true,
    }, ctx, deps({ breakdown })))

    expect(d.comparisonStatus).toBe('available')
    expect(d.campaigns[0]).toMatchObject({ comparisonStatus: 'no_baseline' })
    expect(d.campaigns[0].comparison).toBeUndefined()
  })

  it('fails gracefully when the data source throws', async () => {
    const r = await getCampaignBreakdown({ sortBy: 'spend' }, ctx, deps({ breakdown: vi.fn().mockRejectedValue(new Error('down')) }))
    expect(r.ok).toBe(false)
  })

  describe('P-02 halt', () => {
    it('BF-2: a google-scoped breakdown returns rows while meta\'s baseline is stale', async () => {
      const coverage = { meta: { deltaPct: 0, staleBaseline: true }, google: { deltaPct: 0, staleBaseline: false } }
      const googleOnly = data(await getCampaignBreakdown({ platform: 'google' }, ctx, deps({ loadCoverageDeltas: async () => coverage as any })))
      expect(googleOnly.halted).toBe(false)
      expect(googleOnly.campaigns.map((c: any) => c.campaignId)).toEqual(['c3'])
      expect(googleOnly.unavailablePlatforms).toBeUndefined()
      const metaOnly = data(await getCampaignBreakdown({ platform: 'meta' }, ctx, deps({ loadCoverageDeltas: async () => coverage as any })))
      expect(metaOnly.halted).toBe(true)
      expect(metaOnly.haltReason).toBe('stale_coverage_baseline')
      expect(metaOnly.campaigns).toEqual([])
    })

    it('platform-scoped halt: a combined breakdown returns Google rows and an explicit unavailable Meta entry (not zeros)', async () => {
      const coverage = {
        meta: { deltaPct: null, staleBaseline: true, previousFinishedAt: '2026-08-01T20:00:00Z', currentFinishedAt: '2026-08-02T20:00:00Z' },
        google: { deltaPct: 0, staleBaseline: false, currentFinishedAt: '2026-08-18T21:50:00Z' },
      }
      const d = data(await getCampaignBreakdown({}, ctx, deps({ loadCoverageDeltas: async () => coverage as any })))
      expect(d.halted).toBe(false)
      expect(d.campaigns.map((c: any) => c.campaignId)).toEqual(['c3'])
      expect(d.campaigns.every((c: any) => c.platform === 'google')).toBe(true)
      expect(d.total).toBe(1)
      expect(d.dataStatus).toBe('partial')
      expect(d.lastSyncedAt).toBe('2026-08-18T08:30:00Z')
      expect(d.unavailablePlatforms).toHaveLength(1)
      expect(d.unavailablePlatforms[0]).toMatchObject({
        platform: 'meta',
        status: 'unavailable',
        reason: 'stale_coverage_baseline',
        baselineAsOf: '2026-08-02T20:00:00Z',
        asOf: { lastSyncedAt: '2026-08-18T08:00:00Z' },
        affectedScope: { requestScope: 'all_platforms', rowsWithheld: 2, clientsWithheld: ['Acme'], clientCountWithheld: 1 },
      })
      expect(d.platformAvailability.google).toEqual({ status: 'available', rows: 1 })
      expect(d.platformAvailability.meta.status).toBe('unavailable')
      // Unavailable is not zero: no Meta campaign, spend or zero-filled placeholder leaks into the figures.
      expect(JSON.stringify(d.campaigns)).not.toContain('Acme')
      expect(d.campaigns.some((c: any) => c.platform === 'meta')).toBe(false)
    })

    it('platform-scoped halt: the combined response still halts when every platform with rows is untrusted', async () => {
      const coverage = { meta: { staleBaseline: true }, google: { deltaPct: -40, staleBaseline: false } }
      const d = data(await getCampaignBreakdown({}, ctx, deps({ loadCoverageDeltas: async () => coverage as any })))
      expect(d.halted).toBe(true)
      expect(d.campaigns).toEqual([])
      expect(d.unavailablePlatforms.map((u: any) => [u.platform, u.reason]).sort()).toEqual([
        ['google', 'coverage_drop'], ['meta', 'stale_coverage_baseline'],
      ])
    })

    it('halts with no figures before the newest sync reaches 24h old', async () => {
      const d = data(await getCampaignBreakdown({}, ctx, deps({ now: () => new Date('2026-08-19T10:31:00Z') })))
      expect(d.halted).toBe(true)
      expect(d.haltReason).toBe('stale_sync')
      expect(d.asOf.lastSyncedAt).toBe('2026-08-18T08:30:00Z')
      expect(d.campaigns).toEqual([])
      expect(d.total).toBe(0)
      expect(JSON.stringify(d)).not.toContain('"spend"')
      expect(d.coverage.expected).toBe(3)
    })

    it('serves a closed range whose newest sync landed after the range ended, however old', async () => {
      // November 2026 report pulled on 3 Dec: rollover means November rows were last synced 1 Dec.
      const closed = rows.map(row => ({ ...row, lastSyncedAt: row.platform === 'google' ? '2026-11-30T21:51:00Z' : '2026-12-01T19:18:00Z' }))
      const d = data(await getCampaignBreakdown({ startDate: '2026-11-01', endDate: '2026-11-30' }, ctx, deps({
        breakdown: vi.fn().mockResolvedValue({ campaigns: closed, total: closed.length }),
        now: () => new Date('2026-12-03T05:00:00Z'),
      })))
      expect(d.halted).toBe(false)
      expect(d.campaigns).toHaveLength(3)
    })

    it('still halts a closed range whose newest sync predates the range end', async () => {
      const stopped = rows.map(row => ({ ...row, lastSyncedAt: '2026-11-20T21:51:00Z' }))
      const d = data(await getCampaignBreakdown({ startDate: '2026-11-01', endDate: '2026-11-30' }, ctx, deps({
        breakdown: vi.fn().mockResolvedValue({ campaigns: stopped, total: stopped.length }),
        now: () => new Date('2026-12-03T05:00:00Z'),
      })))
      expect(d.halted).toBe(true)
      expect(d.haltReason).toBe('stale_sync')
    })

    it('still halts a closed range synced before the final local day ended', async () => {
      // 2026-11-30T13:30Z is 00:30 AEDT on 1 Dec but before midnight AEST — not provably complete.
      const early = rows.map(row => ({ ...row, lastSyncedAt: '2026-11-30T13:30:00Z' }))
      const d = data(await getCampaignBreakdown({ startDate: '2026-11-01', endDate: '2026-11-30' }, ctx, deps({
        breakdown: vi.fn().mockResolvedValue({ campaigns: early, total: early.length }),
        now: () => new Date('2026-12-03T05:00:00Z'),
      })))
      expect(d.halted).toBe(true)
    })

    it('reports halted:false and declares a truncated source window', async () => {
      const d = data(await getCampaignBreakdown({}, ctx, deps({
        breakdown: vi.fn().mockResolvedValue({ campaigns: rows, total: 250 }),
      })))
      expect(d.halted).toBe(false)
      expect(d.truncatedAtSource).toBe(true)
    })
  })
})

it('verified owner substring retains multiple client names', async () => {
  const matching = [
    { ...rows[0], clientName: 'Acme North', campaignId: 'north' },
    { ...rows[0], clientName: 'Acme South', campaignId: 'south' },
    { ...rows[0], clientName: 'Other', campaignId: 'other' }
  ]
  const result = data(await getCampaignBreakdown({ clientName: 'acme', sortBy: 'spend' }, ctx, deps({ breakdown: async () => ({ campaigns: matching, total: matching.length }) })))
  expect(result.campaigns.map((row: any) => row.clientName)).toEqual(['Acme North', 'Acme South'])
})
