import { parseCampaignBrowserQuery, readCampaignAnalytics } from '~~/server/utils/ai/marketing/campaignReads'
import { resolveBrowserMarketingReadScope } from '~~/server/utils/ai/marketing/readScope'

export default defineEventHandler(async (event) => {
  const scope = await resolveBrowserMarketingReadScope(event)
  return readCampaignAnalytics(scope, parseCampaignBrowserQuery(getQuery(event)))
})
