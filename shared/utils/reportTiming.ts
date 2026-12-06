export const reportTimingHeader = 'x-report-timing-id'

/** Only opt-in v4 UUIDs cross the private reporting trace boundary. */
export function reportTimingId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value) && value.length === 36
    ? value.toLowerCase()
    : undefined
}

const portalSources = [
  'client-report', 'dealer-report-context', 'google-campaign-report', 'meta-campaign-report',
  'ga4-report', 'gbp-report', 'tiktok-campaign-report', 'first-party-activity', 'google-call-metrics',
  'client-report-audience', 'google-campaign-detail', 'ga4-dimensions', 'ga4-events', 'meta-campaign-detail'
] as const

/** Never copy query strings, provider IDs or unknown routes into timing records. */
export function reportSourceStage(path: string) {
  return portalSources.find(source => path === `/api/portal/analytics/${source}`) ?? 'otherSource'
}

type ReportStage = typeof portalSources[number] | 'otherSource' | 'pagesCall' | 'claim' | 'authority' | 'catalog' | 'generationSpend' | 'syncStatus'
  | 'directory' | 'figureScope' | 'portalGrant' | 'portalAuth' | 'spendCoverage' | 'ownership'

export async function measureReportStage<T>(id: string | undefined, stage: ReportStage, run: () => Promise<T>): Promise<T> {
  if (!id) return run()
  const start = Date.now()
  try {
    return await run()
  } finally {
    console.info('report_timing', { id, stage, start, elapsedMs: Date.now() - start })
  }
}
