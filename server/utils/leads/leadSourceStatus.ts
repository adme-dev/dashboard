import { queryOne } from '~~/server/utils/db'

/**
 * Whether any trusted lead source has ever delivered an enquiry to XeroFlow
 * for a dealer. Website form events and platform-reported conversions are not
 * receipts: until a webhook, connector, email endpoint, CSV import or manual
 * entry has produced a lead row (test receipts included, since they prove the
 * pipe), CRM enquiry counts are unavailable rather than a genuine zero.
 */
export interface LeadSourceStatus {
  connected: boolean
  lastReceiptAt: string | null
  reason: string | null
}

export const LEAD_SOURCE_NOT_CONNECTED_REASON
  = 'No lead source has delivered enquiries to XeroFlow for this dealership yet, so CRM enquiry counts are unavailable rather than zero.'

export function leadSourceStatusFromReceipt(lastReceiptAt: string | null | undefined): LeadSourceStatus {
  const receipt = lastReceiptAt || null
  return {
    connected: receipt != null,
    lastReceiptAt: receipt,
    reason: receipt ? null : LEAD_SOURCE_NOT_CONNECTED_REASON
  }
}

/** Scalar SQL for the latest trusted lead receipt; `param` is the client-id placeholder. */
export function leadSourceLastReceiptSql(param: string): string {
  return `GREATEST(
       (SELECT MAX(receipt_lead.created_at) FROM leads receipt_lead
         WHERE receipt_lead.client_id = ${param} AND receipt_lead.deleted_at IS NULL),
       (SELECT MAX(receipt_connector.last_receipt_at) FROM lead_connectors receipt_connector
         WHERE receipt_connector.client_id = ${param} AND receipt_connector.authority = 'canonical')
     )::text`
}

/**
 * Never fails the caller: if the lookup errors, the source is reported as
 * connected (unknown) so counts render as before instead of breaking the report.
 */
export async function getLeadSourceStatus(clientId: string): Promise<LeadSourceStatus> {
  try {
    const row = await queryOne<{ last_receipt_at: string | null }>(
      `SELECT ${leadSourceLastReceiptSql('$1')} AS last_receipt_at`,
      [clientId]
    )
    return leadSourceStatusFromReceipt(row?.last_receipt_at)
  } catch (error) {
    console.warn('[lead-source-status] lookup failed', error)
    return { connected: true, lastReceiptAt: null, reason: null }
  }
}
