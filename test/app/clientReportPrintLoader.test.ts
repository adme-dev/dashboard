import { describe, expect, it, vi } from 'vitest'
import { loadClientReportPrintSources } from '~/utils/clientReportPrintLoader'

type Deferred = { resolve: (v: unknown) => void, reject: (e: unknown) => void, promise: Promise<unknown> }
function deferred(): Deferred {
  let resolve!: Deferred['resolve']
  let reject!: Deferred['reject']
  const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej })
  return { resolve, reject, promise }
}
const key = (url: string, q: Record<string, unknown>) =>
  url.replace('/api/portal/analytics/', '') + (q.channel ? ':' + q.channel : '') + (q.detail ? ':' + q.detail : '') + (q.scope ? ':' + q.scope : '') + (q.dimension ? ':' + q.dimension : '')

const dates = { startDate: '2026-02-01', endDate: '2026-02-28' }
const searchRows = { rows: [{ level: 'Total', period: 'Selected', observedDays: 28 }] }
const coreWith = (search: number, ga4: number) => ({
  channelSummaries: [{ key: 'google_search', observedDays: search }],
  cover: { ga4MappedProperties: ga4 }
})

function harness() {
  const pending = new Map<string, Deferred>()
  const calls: string[] = []
  const fetcher = vi.fn((url: string, q: Record<string, unknown>) => {
    const k = key(url, q)
    calls.push(k)
    const d = deferred()
    pending.set(k, d)
    return d.promise
  })
  const settle = async (k: string, value: unknown) => {
    pending.get(k)!.resolve(value)
    await new Promise(r => setTimeout(r, 0))
  }
  return { fetcher, calls, pending, settle }
}

const CHANNELS = ['dealer-report-context', 'google-campaign-report:PERFORMANCE_MAX', 'google-campaign-report:SEARCH', 'meta-campaign-report', 'ga4-report:all', 'gbp-report', 'tiktok-campaign-report', 'first-party-activity', 'google-call-metrics']

describe('client report print loader', () => {
  it('starts channel reports with the core report and detail as soon as core needs it', async () => {
    const h = harness()
    const done = loadClientReportPrintSources(h.fetcher, dates, dates)
    await new Promise(r => setTimeout(r, 0))
    // Stage 1 + 2 issued together: no waterfall behind the core report.
    expect(h.calls.sort()).toEqual(['client-report', ...CHANNELS].sort())

    await h.settle('client-report', coreWith(28, 1))
    // Detail begins while every channel report is still pending.
    expect(h.calls).toEqual(expect.arrayContaining([
      'google-campaign-detail:SEARCH:adGroups',
      'google-campaign-detail:SEARCH:keywords',
      'ga4-report:paid_search',
      'ga4-dimensions:paid_search:pagePath',
      'ga4-events:all'
    ]))
    const dimensionCall = h.fetcher.mock.calls.find(call => String(call[0]).includes('ga4-dimensions'))
    expect(dimensionCall?.[1]).toMatchObject({
      startDate: dates.startDate,
      endDate: dates.endDate,
      scope: 'paid_search',
      dimension: 'pagePath',
      page: 1,
      pageSize: 20
    })

    for (const k of CHANNELS) {
      await h.settle(k, k === 'google-campaign-report:SEARCH' ? searchRows : k === 'ga4-report:all' ? { mapped: true } : { k })
    }
    for (const k of ['google-campaign-detail:SEARCH:adGroups', 'google-campaign-detail:SEARCH:keywords', 'ga4-report:paid_search', 'ga4-dimensions:paid_search:pagePath', 'ga4-events:all']) {
      await h.settle(k, { k })
    }
    const sources = await done
    expect(sources?.googleSearchKeywords).toEqual({ status: 'fulfilled', value: { k: 'google-campaign-detail:SEARCH:keywords' } })
    expect(sources?.ga4Events).toEqual({ status: 'fulfilled', value: { k: 'ga4-events:all' } })
    // No duplicate detail requests, and no previous-period or Meta detail without a signal.
    expect(h.calls.filter(c => c.startsWith('google-campaign-detail')).length).toBe(2)
    expect(h.calls.some(c => c.startsWith('meta-campaign-detail'))).toBe(false)
    expect(h.calls.filter(c => c === 'first-party-activity').length).toBe(1)
  })

  it('starts Meta detail while unrelated first-party and audience reads are pending', async () => {
    const h = harness()
    const done = loadClientReportPrintSources(h.fetcher, dates, dates, () => true, { visual: true })
    await h.settle('client-report', { channelSummaries: [{ key: 'meta', observedDays: 2 }] })
    await h.settle('meta-campaign-report', { rows: [
      { level: 'Total', period: 'Selected', observedDays: 2, start: dates.startDate, end: dates.endDate }
    ] })
    expect(h.calls).toEqual(expect.arrayContaining([
      'meta-campaign-detail:actions', 'meta-campaign-detail:account', 'meta-campaign-detail:campaign'
    ]))
    for (const [key, request] of h.pending) {
      if (key !== 'client-report' && key !== 'meta-campaign-report') request.resolve({})
    }
    expect((await done)?.audience.status).toBe('fulfilled')
  })

  it('keeps the channel-report gates: early detail is discarded when channels show no rows', async () => {
    const h = harness()
    const done = loadClientReportPrintSources(h.fetcher, dates, dates)
    await new Promise(r => setTimeout(r, 0))
    await h.settle('client-report', coreWith(28, 1))
    for (const k of CHANNELS) await h.settle(k, k === 'google-campaign-report:SEARCH' ? { rows: [] } : k === 'ga4-report:all' ? { mapped: false } : {})
    const sources = await done
    expect(sources?.googleSearchAdGroups).toEqual({ status: 'fulfilled', value: null })
    expect(sources?.ga4PaidSearch).toEqual({ status: 'fulfilled', value: null })
  })

  it('falls back to fetching detail after channels when core did not signal it', async () => {
    const h = harness()
    const done = loadClientReportPrintSources(h.fetcher, dates, dates)
    await new Promise(r => setTimeout(r, 0))
    await h.settle('client-report', coreWith(0, 0))
    expect(h.calls.some(c => c.startsWith('google-campaign-detail'))).toBe(false)
    for (const k of CHANNELS) await h.settle(k, k === 'google-campaign-report:SEARCH' ? searchRows : {})
    expect(h.calls.filter(c => c.startsWith('google-campaign-detail')).length).toBe(2)
    await h.settle('google-campaign-detail:SEARCH:adGroups', { a: 1 })
    await h.settle('google-campaign-detail:SEARCH:keywords', { k: 1 })
    const sources = await done
    expect(sources?.googleSearchAdGroups).toEqual({ status: 'fulfilled', value: { a: 1 } })
    expect(sources?.ga4Events).toEqual({ status: 'fulfilled', value: null })
  })

  it('loads first-party activity with the channel reports and degrades only that section on failure', async () => {
    const h = harness()
    const done = loadClientReportPrintSources(h.fetcher, dates, dates)
    await new Promise(r => setTimeout(r, 0))
    expect(h.calls).toContain('first-party-activity')
    await h.settle('client-report', coreWith(0, 0))
    for (const k of CHANNELS) {
      if (k === 'first-party-activity') {
        h.pending.get(k)!.reject(new Error('activity down'))
        await new Promise(r => setTimeout(r, 0))
      } else {
        await h.settle(k, {})
      }
    }
    const sources = await done
    expect(sources?.firstPartyActivity.status).toBe('rejected')
    expect(sources?.meta).toEqual({ status: 'fulfilled', value: {} })
  })

  it('throws when the core report fails and returns null when superseded', async () => {
    const failing = vi.fn(async (url: string) => {
      if (url.endsWith('client-report')) throw new Error('core down')
      return {}
    })
    await expect(loadClientReportPrintSources(failing, dates, dates)).rejects.toThrow('core down')
    const ok = vi.fn(async () => ({}))
    await expect(loadClientReportPrintSources(ok, dates, dates, () => false)).resolves.toBeNull()
  })

  it('loads audience with the channels, and previous Meta detail only when the core names a previous period and Meta delivery', async () => {
    const calls: Array<{ url: string, query: Record<string, unknown> }> = []
    const fetcher = vi.fn(async (url: string, query: Record<string, unknown>) => {
      calls.push({ url, query })
      if (url.endsWith('client-report')) {
        return {
          channelSummaries: [{ key: 'meta', observedDays: 30 }],
          cover: { ga4MappedProperties: 0, period: { prevStart: '2026-01-01', prevEnd: '2026-01-31' } }
        }
      }
      return {}
    })
    const sources = await loadClientReportPrintSources(fetcher, dates, dates, () => true, { visual: true })
    const urls = (suffix: string, detail?: string) => calls
      .filter(call => call.url.endsWith(suffix) && (detail == null || call.query.detail === detail))
      .map(call => call.query.startDate)
      .sort()
    expect(urls('client-report-audience')).toEqual(['2026-02-01'])
    expect(urls('first-party-activity')).toEqual(['2026-01-01', '2026-02-01'])
    expect(urls('meta-campaign-detail', 'account')).toEqual(['2026-01-01', '2026-02-01'])
    expect(urls('meta-campaign-detail', 'actions')).toEqual(['2026-01-01', '2026-02-01'])
    expect(sources?.audience.status).toBe('fulfilled')
    expect(sources?.previousFirstParty.status).toBe('fulfilled')
    expect(sources?.metaAccount.status).toBe('fulfilled')
    expect(sources?.previousMetaActions.status).toBe('fulfilled')
  })

  it('leaves the standard report on today\'s sources, including Meta actions and not the audience endpoint', async () => {
    const calls: Array<{ url: string, query: Record<string, unknown> }> = []
    const fetcher = vi.fn(async (url: string, query: Record<string, unknown>) => {
      calls.push({ url, query })
      if (url.endsWith('client-report')) {
        return {
          channelSummaries: [{ key: 'meta', observedDays: 30 }],
          cover: { ga4MappedProperties: 0, period: { prevStart: '2026-01-01', prevEnd: '2026-01-31' } }
        }
      }
      return {}
    })
    const sources = await loadClientReportPrintSources(fetcher, dates, dates)
    const matched = (suffix: string, detail?: string) => calls
      .filter(call => call.url.endsWith(suffix) && (detail == null || call.query.detail === detail))
      .map(call => call.query.startDate)
    expect(matched('client-report-audience')).toEqual([])
    expect(matched('first-party-activity')).toEqual(['2026-02-01'])
    expect(matched('meta-campaign-detail', 'actions')).toEqual(['2026-02-01'])
    expect(matched('meta-campaign-detail', 'account')).toEqual([])
    expect(sources?.metaActions.status).toBe('fulfilled')
    expect(sources?.audience).toEqual({ status: 'fulfilled', value: null })
    expect(sources?.metaAccount).toEqual({ status: 'fulfilled', value: null })
  })
})
