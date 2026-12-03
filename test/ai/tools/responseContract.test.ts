import { describe, expect, it } from 'vitest'
import {
  buildDataHealth,
  buildSyncFreshness,
  mergeSyncFreshness,
  paginateWithCursor,
  evaluateHalt,
  evaluatePlatformScopedHalt,
  PACING_HALT_HOURS,
  STALENESS_THRESHOLD_HOURS,
} from '~~/server/utils/ai/tools/responseContract'

describe('MCP response contract helpers', () => {
  it('distinguishes populated, partial, not-configured, and unavailable data', () => {
    expect(buildDataHealth({ configured: false, expected: 22, withData: 0 })).toEqual({
      dataStatus: 'not_configured',
      coverage: { expected: 22, withData: 0 },
    })
    expect(buildDataHealth({ configured: true, expected: 22, withData: 4 }).dataStatus).toBe('partial')
    expect(buildDataHealth({ configured: true, expected: 22, withData: 22 }).dataStatus).toBe('populated')
    expect(buildDataHealth({ configured: true, available: false, expected: 22, withData: 0 }).dataStatus).toBe('unavailable')
  })

  it('never reports configured zero-coverage data as populated', () => {
    expect(buildDataHealth({ configured: true, expected: 0, withData: 0 })).toEqual({
      dataStatus: 'partial',
      coverage: { expected: 0, withData: 0 },
    })
    expect(buildDataHealth({ configured: true, expected: 5, withData: 0 }).dataStatus).toBe('partial')
  })

  it('reports worst-case sync freshness and counts missing timestamps as stale', () => {
    expect(buildSyncFreshness(
      ['2026-08-18T08:30:00Z', '2026-08-15T06:00:00Z', null, 'not-a-date'],
      { now: new Date('2026-08-19T12:00:00Z') },
    )).toEqual({
      lastSyncedAt: '2026-08-18T08:30:00Z',
      oldestSyncedAt: '2026-08-15T06:00:00Z',
      staleRowCount: 3,
      stalenessThresholdHours: 48,
      freshness: 'mixed',
    })
  })

  it('returns an explicit empty freshness summary when there are no source rows', () => {
    expect(buildSyncFreshness([], { now: new Date('2026-08-19T12:00:00Z') })).toEqual({
      lastSyncedAt: null,
      oldestSyncedAt: null,
      staleRowCount: 0,
      stalenessThresholdHours: 48,
      freshness: 'stale',
    })
  })

  it('merges pre-aggregated freshness without hiding stale rows behind a newer sync', () => {
    expect(mergeSyncFreshness([
      { lastSyncedAt: '2026-08-18T08:30:00Z', oldestSyncedAt: '2026-08-07T01:00:00Z', staleRowCount: 4, freshness: 'stale' },
      { lastSyncedAt: '2026-08-18T09:00:00Z', oldestSyncedAt: '2026-08-16T01:00:00Z', staleRowCount: 1, freshness: 'mixed' },
    ])).toEqual({
      lastSyncedAt: '2026-08-18T09:00:00Z',
      oldestSyncedAt: '2026-08-07T01:00:00Z',
      staleRowCount: 5,
      stalenessThresholdHours: 48,
      freshness: 'mixed',
    })
  })

  it('paginates with an opaque cursor and exact totals', () => {
    const rows = Array.from({ length: 25 }, (_, i) => `row-${i}`)
    const first = paginateWithCursor(rows, undefined, 20)
    expect(first.items).toEqual(rows.slice(0, 20))
    expect(first.total).toBe(25)
    expect(first.more).toBe(5)
    expect(first.nextCursor).toBeTruthy()

    const second = paginateWithCursor(rows, first.nextCursor, 20)
    expect(second.items).toEqual(rows.slice(20))
    expect(second.total).toBe(25)
    expect(second.more).toBe(0)
    expect(second.nextCursor).toBeNull()
  })

  it('rejects malformed cursors instead of silently restarting at page one', () => {
    expect(() => paginateWithCursor(['a'], 'not-a-cursor', 20)).toThrow(/cursor/i)
  })

  it('declares source-side truncation and prefers the true source total over the capped array', () => {
    const rows = Array.from({ length: 100 }, (_, i) => `row-${i}`)
    const plain = paginateWithCursor(rows, undefined, 20)
    expect(plain.truncatedAtSource).toBe(false)
    expect(plain.total).toBe(100)

    const capped = paginateWithCursor(rows, undefined, 20, { truncatedAtSource: true })
    expect(capped.truncatedAtSource).toBe(true)
    expect(capped.total).toBe(100)

    const counted = paginateWithCursor(rows, undefined, 20, { sourceTotal: 4_212, truncatedAtSource: true })
    expect(counted.total).toBe(4_212)
    expect(counted.more).toBe(4_192)
    expect(counted.truncatedAtSource).toBe(true)
  })

  it('exports the staleness constants that SQL and tools share', () => {
    expect(STALENESS_THRESHOLD_HOURS).toBe(48)
    expect(PACING_HALT_HOURS).toBe(23.5)
    expect(buildSyncFreshness([], {}).stalenessThresholdHours).toBe(STALENESS_THRESHOLD_HOURS)
  })

  describe('evaluateHalt', () => {
    const now = new Date('2026-08-20T12:00:00Z')
    const fresh = (lastSyncedAt: string | null) => buildSyncFreshness([lastSyncedAt], { now })

    it('does not halt when the newest sync is inside the halt window', () => {
      expect(evaluateHalt(fresh('2026-08-19T13:00:00Z'), { haltAfterHours: PACING_HALT_HOURS, now }))
        .toEqual({ halted: false })
    })

    it('halts with stale_sync one minute past the window, carrying the as-of', () => {
      const freshness = fresh('2026-08-19T12:29:00Z')
      expect(evaluateHalt(freshness, { haltAfterHours: PACING_HALT_HOURS, now })).toEqual({
        halted: true,
        haltReason: 'stale_sync',
        haltDetail: 'Newest sync 2026-08-19T12:29:00Z is older than 23.5h; figures withheld until a sync lands.',
        asOf: freshness,
      })
    })

    it('halts with no_sync_record when there is no timestamp at all', () => {
      const result = evaluateHalt(fresh(null), { haltAfterHours: PACING_HALT_HOURS, now })
      expect(result.halted).toBe(true)
      expect(result.halted && result.haltReason).toBe('no_sync_record')
    })

    it('halts on a coverage drop beyond the threshold even when the sync is fresh', () => {
      const result = evaluateHalt(fresh('2026-08-20T11:00:00Z'), {
        haltAfterHours: PACING_HALT_HOURS,
        now,
        coverageDelta: { meta: { deltaPct: -12.5 }, google: { deltaPct: 0.4 } },
      })
      expect(result.halted).toBe(true)
      expect(result.halted && result.haltReason).toBe('coverage_drop')
      expect(result.halted && result.haltDetail).toContain('meta')
    })

    it('ignores a coverage delta inside the tolerance', () => {
      expect(evaluateHalt(fresh('2026-08-20T11:00:00Z'), {
        haltAfterHours: PACING_HALT_HOURS,
        now,
        coverageDelta: { meta: { deltaPct: -4.9 } },
      })).toEqual({ halted: false })
    })

    it('halts when the previous coverage baseline is stale', () => {
      const result = evaluateHalt(fresh('2026-08-20T11:00:00Z'), {
        haltAfterHours: PACING_HALT_HOURS,
        now,
        coverageDelta: { meta: { deltaPct: 0, staleBaseline: true } },
      })
      expect(result.halted).toBe(true)
      expect(result.halted && result.haltReason).toBe('stale_coverage_baseline')
    })

    it('BF-2: a platform-scoped read ignores another platform\'s stale baseline', () => {
      const coverageDelta = {
        meta: { deltaPct: 0, staleBaseline: true },
        google: { deltaPct: 0, staleBaseline: false },
      }
      const scoped = evaluateHalt(fresh('2026-08-20T11:00:00Z'), { haltAfterHours: PACING_HALT_HOURS, now, coverageDelta, platform: 'google' })
      expect(scoped.halted).toBe(false)
      const metaScoped = evaluateHalt(fresh('2026-08-20T11:00:00Z'), { haltAfterHours: PACING_HALT_HOURS, now, coverageDelta, platform: 'meta' })
      expect(metaScoped.halted && metaScoped.haltReason).toBe('stale_coverage_baseline')
      const unscoped = evaluateHalt(fresh('2026-08-20T11:00:00Z'), { haltAfterHours: PACING_HALT_HOURS, now, coverageDelta })
      expect(unscoped.halted).toBe(true)
      expect(unscoped.halted && unscoped.haltDetail).toMatch(/for meta;/)
      expect(unscoped.halted && unscoped.haltDetail).not.toMatch(/google/)
    })

    it('BF-2: platform scoping also applies to coverage drops and tolerates the google_ads alias', () => {
      const coverageDelta = { meta: { deltaPct: -80, staleBaseline: false }, google: { deltaPct: 1, staleBaseline: false } }
      const scoped = evaluateHalt(fresh('2026-08-20T11:00:00Z'), { haltAfterHours: PACING_HALT_HOURS, now, coverageDelta, platform: 'google_ads' })
      expect(scoped.halted).toBe(false)
      const all = evaluateHalt(fresh('2026-08-20T11:00:00Z'), { haltAfterHours: PACING_HALT_HOURS, now, coverageDelta, platform: 'all' })
      expect(all.halted && all.haltReason).toBe('coverage_drop')
    })
  })
})

describe('evaluatePlatformScopedHalt', () => {
  const now = new Date('2026-08-20T12:00:00Z')
  type Row = { platform: string, client: string, syncedAt: string | null }
  const rows: Row[] = [
    { platform: 'meta', client: 'Acme', syncedAt: '2026-08-20T10:00:00Z' },
    { platform: 'google_ads', client: 'Globex', syncedAt: '2026-08-20T11:00:00Z' },
  ]
  const run = (input: Row[], extra: Record<string, unknown> = {}) => evaluatePlatformScopedHalt(input, {
    platformOf: r => r.platform,
    clientOf: r => r.client,
    freshnessOf: rs => buildSyncFreshness(rs.map(r => r.syncedAt), { now }),
    platforms: ['meta', 'google'],
    haltAfterHours: PACING_HALT_HOURS,
    now,
    ...extra,
  })

  it('withholds only the stale-baseline platform and reports it as unavailable, not zero', () => {
    const result = run(rows, { coverageDelta: { meta: { staleBaseline: true, currentFinishedAt: '2026-07-29T20:03:26Z' }, google: { deltaPct: 0, staleBaseline: false } } })
    expect(result.halt).toEqual({ halted: false })
    expect(result.rows.map(r => r.client)).toEqual(['Globex'])
    expect(result.unavailablePlatforms).toEqual([{
      platform: 'meta',
      status: 'unavailable',
      reason: 'stale_coverage_baseline',
      detail: expect.stringContaining('meta'),
      asOf: expect.objectContaining({ lastSyncedAt: '2026-08-20T10:00:00Z' }),
      baselineAsOf: '2026-07-29T20:03:26Z',
      affectedScope: { requestScope: 'all_platforms', rowsWithheld: 1, clientsWithheld: ['Acme'], clientCountWithheld: 1 },
    }])
    expect(result.platformAvailability).toEqual({
      meta: result.unavailablePlatforms[0],
      google: { status: 'available', rows: 1 },
    })
  })

  it('names a stale-baseline platform as unavailable even when it has no rows in scope', () => {
    const result = run([rows[1]!], { coverageDelta: { meta: { staleBaseline: true }, google: { deltaPct: 0 } } })
    expect(result.halt.halted).toBe(false)
    expect(result.rows).toHaveLength(1)
    expect(result.unavailablePlatforms).toEqual([expect.objectContaining({ platform: 'meta', affectedScope: expect.objectContaining({ rowsWithheld: 0 }) })])
  })

  it('ignores platforms outside the tool (e.g. linkedin) and halts whole only when no platform with rows is trustworthy', () => {
    expect(run(rows, { coverageDelta: { linkedin: { staleBaseline: true } } }).halt.halted).toBe(false)
    const allBad = run(rows, { coverageDelta: { meta: { staleBaseline: true }, google: { deltaPct: -30 } } })
    expect(allBad.halt.halted).toBe(true)
    expect(allBad.rows).toEqual([])
    expect(allBad.unavailablePlatforms.map(u => u.reason).sort()).toEqual(['coverage_drop', 'stale_coverage_baseline'])
  })

  it('keeps the whole-response freshness gate and the single verdict for platform-scoped requests', () => {
    const stale = run(rows, { now: new Date('2026-08-22T12:00:00Z'), coverageDelta: null })
    expect(stale.halt.halted && stale.halt.haltReason).toBe('stale_sync')
    expect(stale.unavailablePlatforms).toEqual([])
    const scoped = run(rows, { requestedPlatform: 'meta', coverageDelta: { meta: { staleBaseline: true } } })
    expect(scoped.halt.halted && scoped.halt.haltReason).toBe('stale_coverage_baseline')
    expect(scoped.platformAvailability).toBeUndefined()
  })

  it('gates rows with no platform on every platform\'s coverage', () => {
    const result = run([...rows, { platform: '', client: 'Mystery', syncedAt: '2026-08-20T11:00:00Z' }], { coverageDelta: { meta: { staleBaseline: true }, google: { deltaPct: 0 } } })
    expect(result.rows.map(r => r.client)).toEqual(['Globex'])
    expect(result.unavailablePlatforms.map(u => u.platform).sort()).toEqual(['meta', 'unattributed_platform'])
  })
})

describe('evaluateHalt rangeClosedAt', () => {
  const now = new Date('2026-12-03T05:00:00Z')
  const fresh = (lastSyncedAt: string) => ({ lastSyncedAt, oldestSyncedAt: lastSyncedAt, staleRowCount: 1, stalenessThresholdHours: 48, freshness: 'stale' as const })
  it('does not age-halt a closed range synced after it closed', async () => {
    const { evaluateHalt } = await import('~~/server/utils/ai/tools/responseContract')
    expect(evaluateHalt(fresh('2026-12-01T19:18:00Z'), { haltAfterHours: 23.5, now, rangeClosedAt: '2026-11-30T14:00:00.000Z' })).toEqual({ halted: false })
  })
  it('age-halts when the sync predates the range close', async () => {
    const { evaluateHalt } = await import('~~/server/utils/ai/tools/responseContract')
    expect(evaluateHalt(fresh('2026-11-29T19:18:00Z'), { haltAfterHours: 23.5, now, rangeClosedAt: '2026-11-30T14:00:00.000Z' })).toMatchObject({ halted: true, haltReason: 'stale_sync' })
  })
  it('ignores a range close in the future (open range keeps the rolling gate)', async () => {
    const { evaluateHalt } = await import('~~/server/utils/ai/tools/responseContract')
    expect(evaluateHalt(fresh('2026-12-01T19:18:00Z'), { haltAfterHours: 23.5, now, rangeClosedAt: '2026-12-03T14:00:00.000Z' })).toMatchObject({ halted: true, haltReason: 'stale_sync' })
  })
})
