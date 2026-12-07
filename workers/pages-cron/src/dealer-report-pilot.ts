// The nil UUID is reserved for the empty pilot. Pin the Pages version whose
// handler validates dealerScheduleId and selects only that dealer schedule.
const emptyDealerPilotUrl = 'https://2342dfc8.agency-dashboard-6cm.pages.dev/api/cron/scheduled-reports?dealerScheduleId=00000000-0000-0000-0000-000000000000'

export async function runEmptyDealerReportPilot(scheduledTime: number, cronSecret: string) {
  if (!cronSecret) throw new Error('Missing dealer report cron credential')
  const response = await fetch(emptyDealerPilotUrl, {
    method: 'POST',
    headers: { 'x-cron-secret': cronSecret },
    redirect: 'manual'
  })
  if (!response.ok) throw new Error('Dealer report pilot HTTP ' + response.status)
  const result = await response.json() as { ok?: boolean, processed?: number, results?: unknown[] }
  if (result?.ok !== true || result.processed !== 0 || !Array.isArray(result.results) || result.results.length !== 0) {
    throw new Error('Dealer report pilot did not confirm an empty scope')
  }
  console.log('dealer-report-pilot', { scheduledTime, status: response.status, processed: 0 })
}
