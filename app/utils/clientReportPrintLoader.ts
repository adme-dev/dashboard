/**
 * Request plan for the complete monthly client report (report-print).
 *
 * The core client report and the walkthrough channel reports are independent,
 * so they load in parallel. Live Search ad-group/keyword detail and Paid Search
 * GA4 detail start as soon as the core report shows they are needed, instead of
 * waiting for the slowest channel report. The channel-report gates still decide
 * what is kept, so the resolved sources match a serial load exactly.
 */

import { buildMetaEngagement, metaReportWindows, type MetaDetailPayload, type MetaEngagement } from '~/utils/clientReportMetaEngagement'

export type PrintFetcher = (url: string, query: Record<string, unknown>) => Promise<unknown>

export interface PrintCoreSignals {
  channelSummaries?: Array<{ key: string, observedDays?: number }>
  cover?: { ga4MappedProperties?: number }
}

interface SearchRowsPayload {
  rows?: Array<{ level?: string, period?: string, observedDays?: number }>
}

export interface ClientReportPrintSources<TCore> {
  core: TCore
  dealerContext: PromiseSettledResult<unknown>
  googleCalls: PromiseSettledResult<unknown>
  googlePmax: PromiseSettledResult<unknown>
  googleSearch: PromiseSettledResult<unknown>
  metaActions: PromiseSettledResult<unknown>
  metaEngagement: MetaEngagement | null
  meta: PromiseSettledResult<unknown>
  ga4All: PromiseSettledResult<unknown>
  gbp: PromiseSettledResult<unknown>
  tiktok: PromiseSettledResult<unknown>
  firstPartyActivity: PromiseSettledResult<unknown>
  googleSearchAdGroups: PromiseSettledResult<unknown>
  googleSearchKeywords: PromiseSettledResult<unknown>
  ga4PaidSearch: PromiseSettledResult<unknown>
  ga4PaidSearchPages: PromiseSettledResult<unknown>
  ga4Events: PromiseSettledResult<unknown>
}

const NOT_NEEDED: PromiseSettledResult<unknown> = { status: 'fulfilled', value: null }

export function coreNeedsSearchDetail(core: PrintCoreSignals | null | undefined): boolean {
  return Boolean(core?.channelSummaries?.some(ch => ch.key === 'google_search' && (ch.observedDays ?? 0) > 0))
}

export function coreNeedsGa4Detail(core: PrintCoreSignals | null | undefined): boolean {
  return (core?.cover?.ga4MappedProperties ?? 0) > 0
}

export function channelHasSearchRows(result: PromiseSettledResult<unknown>): boolean {
  if (result.status !== 'fulfilled') return false
  const rows = (result.value as SearchRowsPayload | null)?.rows ?? []
  return rows.some(r => r.level === 'Total' && r.period === 'Selected' && (r.observedDays ?? 0) > 0)
}

export function channelHasGa4(result: PromiseSettledResult<unknown>): boolean {
  return result.status === 'fulfilled' && Boolean((result.value as { mapped?: boolean } | null)?.mapped)
}

/**
 * Loads every source for the print pack. Returns null when `isCurrent()` turns
 * false (a newer load superseded this one). Throws only when the core report fails.
 */
export async function loadClientReportPrintSources<TCore extends PrintCoreSignals>(
  fetcher: PrintFetcher,
  dates: { startDate: string, endDate: string },
  ga4Query: Record<string, unknown>,
  isCurrent: () => boolean = () => true
): Promise<ClientReportPrintSources<TCore> | null> {
  const searchDetail = () => Promise.allSettled([
    fetcher('/api/portal/analytics/google-campaign-detail', { ...dates, channel: 'SEARCH', detail: 'adGroups' }),
    fetcher('/api/portal/analytics/google-campaign-detail', { ...dates, channel: 'SEARCH', detail: 'keywords' })
  ])
  const ga4Detail = () => Promise.allSettled([
    fetcher('/api/portal/analytics/ga4-report', { ...ga4Query, scope: 'paid_search' }),
    fetcher('/api/portal/analytics/ga4-dimensions', { ...ga4Query, scope: 'paid_search', dimension: 'pagePath', page: 1, pageSize: 20 }),
    fetcher('/api/portal/analytics/ga4-events', { ...ga4Query, scope: 'all' })
  ])
  let earlySearch: Promise<PromiseSettledResult<unknown>[]> | null = null
  let earlyGa4: Promise<PromiseSettledResult<unknown>[]> | null = null

  const corePromise = (fetcher('/api/portal/analytics/client-report', dates) as Promise<TCore>)
    .then((core) => {
      if (isCurrent()) {
        if (coreNeedsSearchDetail(core)) earlySearch = searchDetail()
        if (coreNeedsGa4Detail(core)) earlyGa4 = ga4Detail()
      }
      return core
    })

  // Partial channel failures degrade to per-section errors.
  const channelPromise = Promise.allSettled([
    fetcher('/api/portal/analytics/dealer-report-context', dates),
    fetcher('/api/portal/analytics/google-campaign-report', { ...dates, channel: 'PERFORMANCE_MAX' }),
    fetcher('/api/portal/analytics/google-campaign-report', { ...dates, channel: 'SEARCH' }),
    fetcher('/api/portal/analytics/meta-campaign-report', dates),
    fetcher('/api/portal/analytics/ga4-report', { ...ga4Query, scope: 'all' }),
    fetcher('/api/portal/analytics/gbp-report', dates),
    fetcher('/api/portal/analytics/tiktok-campaign-report', dates),
    fetcher('/api/portal/analytics/first-party-activity', dates),
    fetcher('/api/portal/analytics/google-call-metrics', dates)
  ])

  const core = await corePromise
  if (!isCurrent()) return null
  const [dealerContext, googlePmax, googleSearch, meta, ga4All, gbp, tiktok, firstPartyActivity, googleCalls] = await channelPromise
  if (!isCurrent()) return null

  const metaActive = Boolean(core.channelSummaries?.some(ch => ch.key === 'meta' && (ch.observedDays ?? 0) > 0))
  const metaDetail = (q: Record<string, unknown>) => fetcher('/api/portal/analytics/meta-campaign-detail', q)
  const optionalMetaDetail = (q: Record<string, unknown>) => metaDetail(q).then(v => v as MetaDetailPayload, () => null)
  const windows = metaReportWindows(meta!.status === 'fulfilled' ? meta!.value : null)
  const [metaActions, metaEngagement] = await Promise.all([
    metaActive
      ? Promise.allSettled([metaDetail({ ...dates, detail: 'actions' })]).then(r => r[0]!)
      : Promise.resolve(NOT_NEEDED),
    // Reach, link clicks and landing-page views come from the same live loader as the portal Meta Ads view.
    metaActive && windows.selected
      ? Promise.all([
          optionalMetaDetail({ ...dates, detail: 'account' }),
          windows.previous ? optionalMetaDetail({ ...windows.previous, detail: 'account' }) : Promise.resolve(null),
          optionalMetaDetail({ ...dates, detail: 'campaign' })
        ]).then(([selectedAccount, previousAccount, selectedCampaign]) =>
          buildMetaEngagement({ selectedAccount, previousAccount, selectedCampaign }))
      : Promise.resolve(null)
  ])
  const needSearch = channelHasSearchRows(googleSearch!)
  const needGa4 = channelHasGa4(ga4All!)
  const [searchRes, ga4Res] = await Promise.all([
    needSearch ? (earlySearch ?? searchDetail()) : Promise.resolve([NOT_NEEDED, NOT_NEEDED]),
    needGa4 ? (earlyGa4 ?? ga4Detail()) : Promise.resolve([NOT_NEEDED, NOT_NEEDED, NOT_NEEDED])
  ])
  if (!isCurrent()) return null

  return {
    core,
    dealerContext: dealerContext!,
    googleCalls: googleCalls!,
    googlePmax: googlePmax!,
    googleSearch: googleSearch!,
    metaActions,
    metaEngagement,
    meta: meta!,
    ga4All: ga4All!,
    gbp: gbp!,
    tiktok: tiktok!,
    firstPartyActivity: firstPartyActivity!,
    googleSearchAdGroups: searchRes[0]!,
    googleSearchKeywords: searchRes[1]!,
    ga4PaidSearch: ga4Res[0]!,
    ga4PaidSearchPages: ga4Res[1]!,
    ga4Events: ga4Res[2]!
  }
}
