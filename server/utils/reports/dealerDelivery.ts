import type { H3Event } from 'h3'
import { createHash, randomUUID } from 'node:crypto'
import { queryOneFresh } from '../db'
import { sendDealerReportEmail } from '../email'
import { getClientDefaultReport } from '../ai/tools/clientDefaultReport'
import { resolveMcpStaffContext } from '../ai/mcp/staffAuthority'
import { requireMarketingReadPermission, requireScopedClient, resolveMarketingReadScope } from '../ai/marketing/readScope'
import { dealerReportPacket, deliveryWindow, type DealerCadence } from './dealerReportPacket'

export interface DealerSchedule {
  id: string
  client_id: string | null
  cadence: DealerCadence
  recipients: string[]
  enabled: boolean
  created_by: string | null
  delivery_timezone: string | null
  delivery_period_start: string | null
  approved_recipient_id: string | null
}

async function staff(event: H3Event, id: string, clientId: string) {
  const actor = await resolveMcpStaffContext(event, id, [])
  const scope = await resolveMarketingReadScope(actor)
  requireMarketingReadPermission(scope, 'clients')
  await requireScopedClient(scope, clientId)
  return actor
}

async function recipient(event: H3Event, s: DealerSchedule) {
  if (!s.approved_recipient_id || !s.client_id || s.recipients.length !== 1) throw new Error('Missing approved destination')
  const email = s.cadence === 'weekly'
    ? (await staff(event, s.approved_recipient_id, s.client_id)).userEmail
    : (await queryOneFresh<{ email: string }>(
        `SELECT cu.email FROM client_users cu JOIN agency_clients c ON c.id = cu.client_id
         WHERE cu.id = $1 AND cu.client_id = $2 AND cu.status = 'active'
           AND cu.can_view_analytics AND c.is_active`, [s.approved_recipient_id, s.client_id]))?.email
  if (!email || email.toLowerCase() !== s.recipients[0]?.toLowerCase()) throw new Error('Dealer destination is not authorised')
  return email
}

export async function runDealerDelivery(event: H3Event | null, s: DealerSchedule, now: Date) {
  const skipped = { scheduleId: s.id, status: 'skipped' as const }
  if (!s.enabled) return skipped
  if (!event || !s.client_id || !s.created_by || !s.delivery_period_start || !s.delivery_timezone)
    throw new Error('Incomplete dealer schedule')
  const window = deliveryWindow(s.delivery_period_start, s.cadence, s.delivery_timezone, now)
  if (!window) return skipped
  const actor = await staff(event, s.created_by, s.client_id)
  await recipient(event, s)
  const scope = { clientId: s.client_id, startDate: window.startDate, endDate: window.endDate }
  const result = await getClientDefaultReport({ ...scope, detail: 'full' }, actor)
  if (!result.ok) throw new Error('Dealer report unavailable')
  const packet = dealerReportPacket(result.data, scope, s.cadence)
  const to = await recipient(event, s)
  const hash = createHash('sha256').update(JSON.stringify([to, packet])).digest('hex')
  const lease = randomUUID()
  const key = [s.id, window.startDate]
  // Pin the exact authorised message before entering the provider's idempotency window.
  const claim = await queryOneFresh(
    `INSERT INTO dealer_report_deliveries AS d
     (schedule_id, period_start, client_id, recipient_id, state, lease, lease_until, first_attempt, attempts, packet_hash)
     SELECT id, delivery_period_start, client_id, approved_recipient_id, 'sending', $3, now()+interval '5 minutes', now(), 1, $4
     FROM report_schedules WHERE id=$1 AND delivery_period_start=$2 AND enabled AND dealer_delivery
       AND client_id=$5 AND approved_recipient_id=$6 AND recipients=$7 AND cadence=$8 AND created_by=$9
       AND delivery_timezone=$10
     ON CONFLICT (schedule_id,period_start) DO UPDATE SET state='sending', lease=EXCLUDED.lease,
       lease_until=EXCLUDED.lease_until, attempts=d.attempts+1, updated_at=now(), packet_hash=EXCLUDED.packet_hash,
       first_attempt=CASE WHEN d.state='failed' THEN now() ELSE d.first_attempt END
     WHERE d.client_id=EXCLUDED.client_id AND d.recipient_id=EXCLUDED.recipient_id
       AND (d.state='failed' OR d.packet_hash=EXCLUDED.packet_hash) AND (d.state='failed' OR
       (d.state IN ('sending','uncertain') AND d.lease_until <= now() AND d.first_attempt > now()-interval '23 hours'))
     RETURNING attempts, first_attempt = now() AS fresh_attempt`, [...key, lease, hash, s.client_id, s.approved_recipient_id, s.recipients, s.cadence, s.created_by, s.delivery_timezone])
  if (!claim) return skipped
  const response = await sendDealerReportEmail(event, to, packet, 'dealer-report/' + key.join('/'))
  if (response.state !== 'sent') {
    const state = response.state === 'failed' && claim.fresh_attempt ? 'failed' : 'uncertain'
    await queryOneFresh(`UPDATE dealer_report_deliveries SET state=$4, updated_at=now()
      WHERE schedule_id=$1 AND period_start=$2 AND lease=$3 RETURNING state`, [...key, lease, state])
    throw new Error('Dealer delivery ' + state)
  }
  const advanced = await queryOneFresh(`WITH delivered AS (
    UPDATE dealer_report_deliveries SET state='sent', provider_id=$4, updated_at=now()
    WHERE schedule_id=$1 AND period_start=$2 AND lease=$3 RETURNING schedule_id)
    UPDATE report_schedules SET delivery_period_start=$5, last_run_at=now(), updated_at=now()
    FROM delivered WHERE id=delivered.schedule_id AND delivery_period_start=$2 RETURNING id`,
  [...key, lease, response.id, window.next])
  if (!advanced) throw new Error('Confirm the provider receipt and schedule cursor')
  return { scheduleId: s.id, status: 'success' as const }
}
