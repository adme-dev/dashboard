import { bridgeCampaignReportSql } from '../driveagent/campaignEvidence'

export const PORTAL_VISIBLE_LEADS_EXISTS = `l.is_test = FALSE
AND (
  EXISTS (
    SELECT 1 FROM lead_form_rules r
    JOIN lead_rule_destinations d ON d.rule_id = r.id
    WHERE r.source = l.source AND r.form_id = l.form_id
      AND r.client_id = l.client_id
      AND r.enabled = TRUE
      AND d.destination_type = 'portal' AND d.enabled = TRUE
  )
  OR NOT EXISTS (
    SELECT 1 FROM lead_form_rules portal_rule
    JOIN lead_rule_destinations portal_destination
      ON portal_destination.rule_id = portal_rule.id
    WHERE portal_rule.client_id = l.client_id
      AND portal_rule.enabled = TRUE
      AND portal_destination.destination_type = 'portal'
      AND portal_destination.enabled = TRUE
  )
)`

export const PORTAL_LEAD_STATUS_SELECT = `
  COUNT(*)::int AS lead_count,
  COUNT(*) FILTER (WHERE l.status = 'new')::int AS lead_new_count,
  COUNT(*) FILTER (WHERE l.status = 'contacted')::int AS lead_contacted_count,
  COUNT(*) FILTER (WHERE l.status = 'qualified')::int AS lead_qualified_count,
  COUNT(*) FILTER (WHERE l.status = 'won')::int AS lead_won_count,
  COUNT(*) FILTER (WHERE l.status = 'lost')::int AS lead_lost_count
`

export function leadSourceForPlatformSql(alias = 'ms'): string {
  return `CASE
    WHEN ${alias}.platform = 'google_ads' THEN 'google'
    WHEN ${alias}.platform = 'meta' THEN 'meta'
    ELSE ${alias}.platform
  END`
}

export function leadMatchesCampaignSql(campaign: string, lead = 'l', connectionTest?: string, bridgeGroup = 'TRUE'): string {
  return `((
    ${lead}.source = ${leadSourceForPlatformSql(campaign)}
    AND (
      (${campaign}.campaign_id IS NOT NULL AND ${lead}.campaign_id = ${campaign}.campaign_id)
      OR (${campaign}.campaign_id IS NULL AND ${campaign}.campaign_name IS NOT NULL AND ${lead}.campaign_name = ${campaign}.campaign_name)
    )
  ) OR (${bridgeGroup} AND ${bridgeCampaignReportSql(lead, campaign, connectionTest)}))`
}

export function leadPlatformForSourceSql(alias = 'l'): string {
  return `CASE
    WHEN ${alias}.source = 'google' THEN 'google_ads'
    WHEN ${alias}.source = 'meta' THEN 'meta'
    WHEN ${alias}.source = 'driveagent'
      AND lower(${alias}.attribution->>'utm_source') = 'google'
      AND lower(${alias}.attribution->>'utm_medium') IN ('cpc', 'ppc', 'paid', 'paid_search', 'pmax') THEN 'google_ads'
    WHEN ${alias}.source = 'driveagent'
      AND lower(${alias}.attribution->>'utm_source') IN ('facebook', 'instagram', 'meta', 'fb', 'ig')
      AND lower(${alias}.attribution->>'utm_medium') IN ('cpc', 'ppc', 'paid', 'paid_social') THEN 'meta'
    ELSE ${alias}.source
  END`
}

export function leadDateBucketSql(groupBy: string, timestamp = 'l.submitted_at'): string {
  if (groupBy === 'week') return `DATE_TRUNC('week', ${timestamp})::date`
  if (groupBy === 'month') return `DATE_TRUNC('month', ${timestamp})::date`
  return `${timestamp}::date`
}
