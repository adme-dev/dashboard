import { describe, expect, it, vi } from 'vitest'
import { loadVehicleSearchReport } from '~~/server/utils/reporting/vehicleSearch/report'
import staleFixture from '../fixtures/vehicle-search/qa-stale-report.json'

const site = {
  siteId: '00000000-0000-4000-8000-000000000581',
  clientId: '00000000-0000-4000-8000-000000000582',
  dealerId: '00000000-0000-4000-8000-000000000583',
  dealerCode: 'example-dealer', hostname: 'dealer.example', clientName: 'Example Dealer'
}
const grantId = '00000000-0000-4000-8000-000000000584'
const window = { siteId: site.siteId, from: staleFixture.from, to: staleFixture.to }
const now = Date.parse('2026-12-27T03:00:00Z')
const ads = { accountId: 'account_fixture', campaignId: 'campaign_fixture', currency: 'AUD' }

const row = {
  search_as_of: null, search_verified_at: null,
  outcome_as_of: null, outcome_verified_at: null, accepted_enquiries: 0,
  completedSearches: 0, failedSearches: 0, zeroResultSearches: 0, vehicleOpens: 0,
  comparisons: 0, searchesWithVehicleOpens: 0, durationSampleCount: 0, p50DurationMs: null, p95DurationMs: null,
  ads: null, ads_as_of: null, provider_due_at: '2026-12-21T13:00:00.000Z'
}

describe('vehicle-search SQL scope bindings', () => {
  it.each(['qa', 'internal'] as const)('binds every placeholder in order for a permitted %s read', async (environment) => {
    const scopeId = environment === 'internal' ? grantId : undefined
    const adsScope = environment === 'internal' ? ads : null
    const query = vi.fn(async (sql: string, values?: unknown[]) => {
      const placeholders = [...new Set([...sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1])))].sort((a, b) => a - b)
      expect(placeholders).toEqual(Array.from({ length: 15 }, (_, index) => index + 1))
      expect(values).toEqual([
        site.siteId, site.clientId, 'https://dealer.example', window.from, window.to, 'Australia/Melbourne',
        site.hostname, site.dealerId, site.dealerCode, environment, adsScope?.accountId ?? null,
        adsScope?.campaignId ?? null, adsScope?.currency ?? null, new Date(now).toISOString(),
        scopeId ?? site.siteId
      ])
      expect(sql).toContain('s.id=$1 AND s.client_id=$2')
      expect(sql).toContain('AND $3 = ANY(s.allowed_origins)')
      expect(sql).toContain('WHERE e.environment=$10 AND e.scope_id=$15')
      return { rows: [row] }
    })

    const result = await loadVehicleSearchReport({ query }, site, window, now, environment, adsScope, scopeId)
    expect(query).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ environment, siteId: site.siteId, sources: {
      search: { status: 'unavailable', metrics: null }, outcomes: { status: 'unavailable', metrics: null }
    } })
  })

  it('denies foreign scope or a missing hosted grant before reaching SQL', async () => {
    const query = vi.fn(async () => ({ rows: [row] }))
    await expect(loadVehicleSearchReport({ query }, site, { ...window, siteId: grantId }, now))
      .rejects.toMatchObject({ statusCode: 403 })
    await expect(loadVehicleSearchReport({ query }, site, window, now, 'internal'))
      .rejects.toMatchObject({ statusCode: 404 })
    expect(query).not.toHaveBeenCalled()
  })

  it('distinguishes verified empty coverage from stale observed Ads', async () => {
    const adsSource = staleFixture.sources.ads
    const query = vi.fn(async () => ({ rows: [{
      ...row, search_verified_at: '2026-12-26T01:00:00.000Z', ads: adsSource.metrics, ads_as_of: adsSource.asOf
    }] }))
    const result = await loadVehicleSearchReport({ query }, site, window, now, 'qa', ads)
    expect(result.sources.search).toMatchObject({
      status: 'available', coverage: 'authoritative', reason: 'no_events', metrics: { completedSearches: 0 }
    })
    expect(result.sources.ads).toEqual(adsSource)
    expect(result.sources.outcomes.metrics).toBeNull()
  })

  it('distinguishes a missing database site and a failed query from an authorized empty period', async () => {
    const empty = { query: vi.fn(async () => ({ rows: [] })) }
    await expect(loadVehicleSearchReport(empty, site, window, now)).rejects.toMatchObject({ statusCode: 404 })
    const failed = {
      query: vi.fn(async () => { throw new Error('Fixture driver failure') })
    }
    await expect(loadVehicleSearchReport(failed, site, window, now))
      .rejects.toThrow('Fixture driver failure')
  })
})
