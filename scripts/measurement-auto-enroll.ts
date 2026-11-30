// scripts/measurement-auto-enroll.ts
//
// Controlled batches for included pixel 360 measurement
// (docs/runbooks/pixel-measurement-auto-enrollment.md).
//
// INVENTORY (read-only, default): every active client with origin-matched
// pixel traffic, whether or not it already has a persona.identity decision.
//
//   export DATABASE_URL=...
//   pnpm exec tsx scripts/measurement-auto-enroll.ts [--window-days 14] [--min-visitors 3]
//
// DRY RUN of a batch (read-only): which of the listed clients would be enrolled.
//
//   pnpm exec tsx scripts/measurement-auto-enroll.ts --dry-run --clients <uuid,uuid>
//
// APPLY a batch (writes entitlement + append-only receipts, idempotent):
//
//   MEASUREMENT_AUTO_ENROLL_CONFIRM=apply \
//     pnpm exec tsx scripts/measurement-auto-enroll.ts --apply --batch <label> --clients <uuid,uuid>
//
// ROLLBACK a batch: suspends only entitlements this batch created (source
// pixel_measurement_included, still active) and appends rolled_back receipts.
//
//   MEASUREMENT_AUTO_ENROLL_CONFIRM=rollback \
//     pnpm exec tsx scripts/measurement-auto-enroll.ts --rollback --batch <label>
//
// Output is JSON receipts: client ids, site ids, origins, counts and
// timestamps. No visitor identifiers or personal data are printed.

import pg from 'pg'
import {
  INCLUDED_MEASUREMENT_FEATURE,
  INCLUDED_MEASUREMENT_SOURCE,
  findInstalledPixelClients,
  reconcileIncludedMeasurementEnrollment,
  type SqlClient,
  type Transaction
} from '../server/utils/measurement/autoEnrollment'

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}
const has = (name: string) => process.argv.includes(`--${name}`)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is required')
  const pool = new pg.Pool({ connectionString: url, max: 2 })
  const db: SqlClient = { query: (sql, params) => pool.query(sql, params as unknown[]) }
  const transaction: Transaction = async (callback) => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(`SET LOCAL statement_timeout = '300s'`)
      const result = await callback({ query: (sql, params) => client.query(sql, params as unknown[]) })
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
  await pool.query(`SET statement_timeout = '900s'`)

  const windowDays = Number(arg('window-days') ?? 14)
  const minVisitors = Number(arg('min-visitors') ?? 3)
  const clientIds = (arg('clients') ?? '').split(',').map(value => value.trim()).filter(Boolean)
  for (const id of clientIds) {
    if (!UUID.test(id)) throw new Error(`Not a client UUID: ${id}`)
  }
  const batchId = arg('batch')

  try {
    if (has('rollback')) {
      if (process.env.MEASUREMENT_AUTO_ENROLL_CONFIRM !== 'rollback') throw new Error('Set MEASUREMENT_AUTO_ENROLL_CONFIRM=rollback')
      if (!batchId) throw new Error('--batch is required')
      const rolled = await transaction(async (tx) => {
        const result = await tx.query(
          `WITH targets AS (
             SELECT receipt.client_id, receipt.site_id
               FROM measurement_auto_enrollment_receipts receipt
              WHERE receipt.batch_id = $1 AND receipt.outcome = 'enabled'
           ), suspended AS (
             UPDATE client_feature_entitlements entitlement
                SET status = 'suspended', updated_at = NOW()
               FROM targets
              WHERE entitlement.client_id = targets.client_id
                AND entitlement.feature_key = $2
                AND entitlement.source = $3
                AND entitlement.status = 'active'
              RETURNING entitlement.client_id
           )
           INSERT INTO measurement_auto_enrollment_receipts (
             client_id, site_id, batch_id, outcome, entitlement_before, entitlement_after, evidence, actor
           )
           SELECT targets.client_id, targets.site_id, $1, 'rolled_back',
                  jsonb_build_object('status', 'active', 'source', $3::text),
                  jsonb_build_object('status', 'suspended', 'source', $3::text),
                  '{}'::jsonb, 'operator:rollback-script'
             FROM targets JOIN suspended USING (client_id)
           RETURNING client_id`,
          [batchId, INCLUDED_MEASUREMENT_FEATURE, INCLUDED_MEASUREMENT_SOURCE]
        )
        return (result.rows ?? []).map(row => (row as { client_id: string }).client_id)
      })
      console.log(JSON.stringify({ mode: 'rollback', batchId, rolledBack: rolled }, null, 2))
      return
    }

    if (has('apply')) {
      if (process.env.MEASUREMENT_AUTO_ENROLL_CONFIRM !== 'apply') throw new Error('Set MEASUREMENT_AUTO_ENROLL_CONFIRM=apply')
      if (!batchId) throw new Error('--batch is required')
      if (!clientIds.length) throw new Error('--clients is required for a controlled batch')
    }

    if (has('apply') || has('dry-run')) {
      const summary = await reconcileIncludedMeasurementEnrollment(
        { db, transaction },
        {
          windowDays,
          minVisitors,
          clientIds,
          batchId: batchId ?? 'dry-run',
          actor: 'operator:measurement-auto-enroll-script',
          dryRun: !has('apply')
        }
      )
      console.log(JSON.stringify({ mode: has('apply') ? 'apply' : 'dry-run', ...summary }, null, 2))
      return
    }

    const inventory = await findInstalledPixelClients(db, {
      windowDays,
      minVisitors,
      clientIds,
      includeDecided: true
    })
    const decisions = await db.query(
      `SELECT entitlement.client_id, entitlement.status, entitlement.source
         FROM client_feature_entitlements entitlement
        WHERE entitlement.feature_key = $1`,
      [INCLUDED_MEASUREMENT_FEATURE]
    )
    const byClient = new Map((decisions.rows ?? []).map((row) => {
      const value = row as { client_id: string, status: string, source: string }
      return [value.client_id, { status: value.status, source: value.source }]
    }))
    console.log(JSON.stringify({
      mode: 'inventory',
      windowDays,
      minVisitors,
      installedClients: inventory.length,
      clients: inventory.map(item => ({ ...item, persona: byClient.get(item.clientId) ?? null }))
    }, null, 2))
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
