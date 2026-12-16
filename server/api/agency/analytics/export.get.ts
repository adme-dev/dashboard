import { parseCampaignBrowserQuery, readCampaignAnalytics } from '~~/server/utils/ai/marketing/campaignReads'
import { resolveBrowserMarketingReadScope } from '~~/server/utils/ai/marketing/readScope'
import { computeMetrics, toNum } from '~~/server/utils/analyticsMetrics'
import { serializeSafeCsv } from '~~/server/utils/safeCsv'

export default defineEventHandler(async (event) => {
  const scope = await resolveBrowserMarketingReadScope(event)
  const q = getQuery(event)
  const query = parseCampaignBrowserQuery(q)
  const { campaigns } = await readCampaignAnalytics(scope, query, { includeBreakdowns: q.includeBreakdowns === 'true' })

  const fixed = (value: number | null) => value == null ? '' : value.toFixed(2)
  const sections = [serializeSafeCsv([
    'Platform', 'Campaign', 'Client', 'Spend', 'Budget', 'Impressions', 'Clicks',
    'Leads', 'New Leads', 'Contacted Leads', 'Qualified Leads', 'Won Leads', 'Lost Leads',
    'Cost Per Lead', 'Conversions', 'Revenue', 'CPC', 'CPM', 'CTR', 'ROAS'
  ], campaigns.map(c => [
    c.platformDisplayName, c.campaignName, c.clientName, fixed(c.spend), fixed(c.budget), c.impressions, c.clicks,
    c.leadCount, c.leadNewCount, c.leadContactedCount, c.leadQualifiedCount, c.leadWonCount, c.leadLostCount,
    fixed(c.costPerLead), c.conversions, fixed(c.revenue), fixed(c.cpc), fixed(c.cpm), fixed(c.ctr), fixed(c.roas)
  ]))]

  const breakdownRows = campaigns.flatMap(c => (c.exportBreakdowns ?? []).map((b) => {
    const spend = toNum(b.spend)
    const impressions = toNum(b.impressions)
    const clicks = toNum(b.clicks)
    const conversions = toNum(b.conversions)
    const revenue = toNum(b.revenue)
    const metrics = computeMetrics(spend, impressions, clicks, conversions, revenue)

    return [c.platformDisplayName, c.campaignName, b.dimension_type, b.dimension_value,
      fixed(spend), impressions, clicks, conversions, fixed(revenue), fixed(metrics.ctr), fixed(metrics.cpc)]
  }))

  if (breakdownRows.length) {
    sections.push('--- Demographic & Device Breakdowns ---\r\n' + serializeSafeCsv(
      ['Platform', 'Campaign', 'Dimension', 'Value', 'Spend', 'Impressions', 'Clicks', 'Conversions', 'Revenue', 'CTR', 'CPC'],
      breakdownRows
    ))
  }

  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
  setResponseHeader(event, 'Content-Disposition', `attachment; filename="analytics-export-${query.startDate}-${query.endDate}.csv"`)
  return sections.join('\r\n\r\n')
})
