// SQL expressions are supplied by the caller. Match the explicit tag within
// dealer-owned provider connections. Spend and click IDs cannot pick a campaign.
export function bridgeCampaignCandidatesSql(client: string, tag: string, source: string, googleClick: string, metaClick: string, tiktokClick: string, storedNameMatch = 'FALSE') {
  return `FROM media_spend ms
    JOIN social_connections sc ON sc.id = ms.connection_id
      AND sc.client_id = ms.client_id AND sc.status = 'active' AND sc.attribution_hold IS NOT TRUE
      AND sc.platform = CASE ms.platform WHEN 'google_ads' THEN 'google' WHEN 'meta' THEN 'meta' WHEN 'tiktok' THEN 'tiktok' END
    WHERE ms.client_id = ${client}
      AND ms.campaign_id IS NOT NULL AND ms.campaign_id <> ''
      AND (ms.campaign_id = ${tag} OR lower(ms.campaign_name) = lower(${tag}) OR (${storedNameMatch}))
      AND (NOT (${googleClick}) OR ms.platform = 'google_ads')
      AND (NOT (${metaClick}) OR ms.platform = 'meta')
      AND (NOT (${tiktokClick}) OR ms.platform = 'tiktok')
      AND CASE lower(trim(COALESCE(${source}, '')))
        WHEN 'google' THEN ms.platform = 'google_ads'
        WHEN 'googleads' THEN ms.platform = 'google_ads'
        WHEN 'google_ads' THEN ms.platform = 'google_ads'
        WHEN 'google_adwords' THEN ms.platform = 'google_ads'
        WHEN 'facebook' THEN ms.platform = 'meta'
        WHEN 'instagram' THEN ms.platform = 'meta'
        WHEN 'meta' THEN ms.platform = 'meta'
        WHEN 'meta_ads' THEN ms.platform = 'meta'
        WHEN 'fb' THEN ms.platform = 'meta'
        WHEN 'ig' THEN ms.platform = 'meta'
        WHEN 'tiktok' THEN ms.platform = 'tiktok'
        WHEN 'tiktok_ads' THEN ms.platform = 'tiktok'
        WHEN '' THEN TRUE
        WHEN 'direct' THEN TRUE
        WHEN '(direct)' THEN TRUE
        ELSE FALSE
      END`
}

export function bridgeClickPresentSql(lead: string, keys: string[]) {
  return `(${keys.map(key => `NULLIF(trim(${lead}.attribution->>'${key}'), '') IS NOT NULL`).join(' OR ')})`
}

export function bridgeCampaignReportSql(lead: string, campaign: string, connectionTest?: string) {
  const tag = `NULLIF(trim(${lead}.attribution->>'utm_campaign'), '')`
  const googleClick = bridgeClickPresentSql(lead, ['gclid', 'gbraid', 'wbraid'])
  const metaClick = bridgeClickPresentSql(lead, ['fbclid', 'fbc'])
  const tiktokClick = bridgeClickPresentSql(lead, ['ttclid'])
  // A captured name can agree with the stored name even after a provider rename.
  // Keep the bound ID in the same ambiguity check as current tag matches.
  const storedNameMatch = `ms.campaign_id = ${lead}.campaign_id AND lower(${lead}.campaign_name) = lower(${tag})`
  return `(
    ${lead}.source = 'driveagent'
    AND ${lead}.campaign_id = ${campaign}.campaign_id
    AND ${tag} IS NOT NULL
    AND (
      SELECT count(DISTINCT (ms.platform, ms.connection_id, ms.campaign_id)) = 1
         AND bool_and(ms.platform = ${campaign}.platform AND ms.campaign_id = ${lead}.campaign_id
           ${connectionTest ? `AND (${connectionTest})` : ''})
      ${bridgeCampaignCandidatesSql(`${lead}.client_id`, tag, `${lead}.attribution->>'utm_source'`, googleClick, metaClick, tiktokClick, storedNameMatch)}
    )
  )`
}
