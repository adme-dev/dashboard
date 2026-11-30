/** Purge tracking_events older than each site's retention_days. Cron-gated.
 *  Wire in CF dashboard: POST with header x-cron-secret: $CRON_SECRET, daily.
 *  (/api/cron/ is already exempt from auth middleware; this verifies the secret
 *  inline so the route stays unauthenticated but protected.)
 *
 *  Also reconciles included pixel 360 measurement: clients whose installed
 *  pixel shows verified traffic and who have no existing persona decision are
 *  enrolled once, with an append-only receipt, only while
 *  measurement_auto_enrollment_settings is armed and at most max_per_run per
 *  tick. Runs before the 03:55
 *  persona-tier-recompute cron. Failures never block retention. */
import { db, execute, queryRowsFresh, transaction } from '~~/server/utils/db'
import { reconcileConfirmedBrowserLeadEvents } from '~~/server/utils/leads/browserConfirmation'
import {
  readAutoEnrollmentSettings,
  reconcileIncludedMeasurementEnrollment,
  type SqlClient,
  type Transaction
} from '~~/server/utils/measurement/autoEnrollment'

export default defineEventHandler(async (event) => {
  const secret = getHeader(event, 'x-cron-secret')
  if (!secret || secret !== process.env.CRON_SECRET) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }
  const deleted = await execute(
    `DELETE FROM tracking_events e
       USING tracking_sites s
      WHERE e.site_id = s.id
        AND e.received_at < NOW() - MAKE_INTERVAL(days => s.retention_days)`
  )
  const deletedIntents = await execute(
    `DELETE FROM lead_submission_intents
      WHERE expires_at < NOW()
         OR (matched_at IS NOT NULL AND matched_at < NOW() - INTERVAL '30 days')`
  )
  const repairedConfirmations = await reconcileConfirmedBrowserLeadEvents(db)

  let measurementEnrollment: Record<string, unknown>
  try {
    // Uncached pre-check; every grant re-reads the switch inside its own
    // transaction, so a disarm committed mid-run applies to the next claim.
    const settings = await readAutoEnrollmentSettings({
      query: async (sql, params) => ({ rows: await queryRowsFresh(sql, params as unknown[]) })
    })
    if (!settings.autoEnabled || settings.maxPerRun <= 0) {
      measurementEnrollment = { armed: false }
    } else {
      const summary = await reconcileIncludedMeasurementEnrollment({
        db: db as SqlClient,
        transaction: transaction as unknown as Transaction
      }, { maxEnrollments: settings.maxPerRun, requireArmed: true })
      measurementEnrollment = {
        armed: true,
        maxPerRun: settings.maxPerRun,
        batchId: summary.batchId,
        candidates: summary.candidates,
        enabled: summary.enabled,
        alreadyEnabled: summary.alreadyEnabled,
        skipped: summary.skipped,
        failed: summary.failed,
        notEligible: summary.notEligible,
        stoppedBy: summary.stoppedBy ?? null,
        enabledClientIds: summary.results.filter(result => result.outcome === 'enabled').map(result => result.clientId),
        failures: summary.failures
      }
      if (summary.enabled || summary.failed) {
        console.info('[measurement-auto-enrollment]', JSON.stringify(measurementEnrollment))
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[measurement-auto-enrollment] reconcile failed:', message)
    measurementEnrollment = { error: message }
  }

  return { ok: true, deleted, deletedIntents, repairedConfirmations, measurementEnrollment }
})
