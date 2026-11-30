import { describe, expect, it } from 'vitest'
import {
  deriveLeadHealthIssues,
  type LeadHealthSnapshot
} from '../../../../server/utils/leads/leadHealth'

function snapshot(overrides: Partial<LeadHealthSnapshot> = {}): LeadHealthSnapshot {
  return {
    formSubmits: 10,
    confirmedLeads: 5,
    providerNativeLeads: 2,
    websiteConfirmedLeads: 3,
    crmLinkedLeads: 5,
    campaignAttributedLeads: 5,
    browserLinkedLeads: 3,
    firstTouchLeads: 3,
    lastTouchLeads: 3,
    unmatchedSubmissions: 0,
    promotionFailures: 0,
    promotionPending: 0,
    contactedLeads: 2,
    qualifiedLeads: 1,
    wonLeads: 1,
    lostLeads: 0,
    wonValue: 42000,
    avgResponseMinutes: 12,
    lastSubmissionAt: null,
    lastConfirmedAt: null,
    unmatched: [],
    failedPromotions: [],
    ...overrides
  }
}

describe('lead integration health', () => {
  it('reports a missing lead source instead of downstream zero-count issues', () => {
    const issues = deriveLeadHealthIssues(
      snapshot({ formSubmits: 4, confirmedLeads: 0, crmLinkedLeads: 0 }),
      'full_crm',
      { connected: false }
    )
    expect(issues.map(issue => issue.code)).toEqual(['lead_source_not_connected'])
    // Connector failures stay visible (and critical) even before the first receipt.
    const withConnector = deriveLeadHealthIssues(
      snapshot({ connectors: [{ id: 'c1', provider: 'meta', type: 'lead_ads', status: 'error', authority: 'canonical', lastReceiptAt: null, lastAttemptAt: null, lastErrorClass: 'auth_expired' }] }),
      'full_crm',
      { connected: false }
    )
    expect(withConnector.map(issue => issue.code).sort()).toEqual(['connector_c1_error', 'lead_source_not_connected'])
    expect(issues[0]!.message).toMatch(/4 website form event\(s\).*no lead source is connected/)
  })

  it('keeps normal issue derivation once a lead source is connected', () => {
    const issues = deriveLeadHealthIssues(
      snapshot({ formSubmits: 4, confirmedLeads: 0, crmLinkedLeads: 0 }),
      'full_crm',
      { connected: true }
    )
    expect(issues.map(issue => issue.code)).toContain('submits_without_confirmed_leads')
  })

  it('does not require browser IDs for Meta and Google native lead forms', () => {
    const issues = deriveLeadHealthIssues(snapshot(), 'full_crm')
    expect(issues.map(issue => issue.code)).not.toContain('browser_linkage_low')
  })

  it('reports only missing website lead links against the website denominator', () => {
    const issues = deriveLeadHealthIssues(
      snapshot({ browserLinkedLeads: 2 }),
      'full_crm'
    )
    expect(issues).toContainEqual(expect.objectContaining({
      code: 'browser_linkage_low',
      message: expect.stringContaining('1 website lead')
    }))
  })

  it('surfaces durable CRM failures and stale unmatched submissions', () => {
    const issues = deriveLeadHealthIssues(snapshot({
      unmatchedSubmissions: 2,
      promotionFailures: 1,
      crmLinkedLeads: 4
    }), 'full_crm')

    expect(issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'unmatched_submissions',
      'crm_promotion_failed',
      'crm_delivery_gap'
    ]))
  })
})
