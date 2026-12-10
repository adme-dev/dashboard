import { defineEventHandler } from 'h3'
import { catalogSyncAttemptedTodaySql } from '~~/server/utils/crm/catalogFeed'
import { synchronizeCatalogSource } from '~~/server/utils/crm/catalogSourceService'
import { queryRowsFresh } from '~~/server/utils/db'
import { requireCronJobSecret } from '~~/server/utils/financeMachineAccess'

const BATCH_SIZE = 20

// Schedule 15 * * * * UTC with the existing x-cron-secret. Each tick drains a
// bounded batch, with at most one scheduled attempt per source per UTC day.
export default defineEventHandler(async (event) => {
  requireCronJobSecret(event)
  const [sources, unprovisioned] = await Promise.all([
    queryRowsFresh<{ id: string, client_id: string }>(`
      SELECT source.id, source.client_id FROM crm_catalog_sources source
      WHERE (source.status = 'active' OR (source.status = 'error' AND source.last_sync_status = 'failed'))
        AND source.source_type IN ('feed', 'supabase', 'dealer_feed')
        AND NOT ${catalogSyncAttemptedTodaySql}
      ORDER BY source.last_synced_at ASC NULLS FIRST, source.id
      LIMIT $1
    `, [BATCH_SIZE]),
    // Bootstrap through the existing CRM Data Source setup using the Dealer Feed
    // connector. A provider link alone does not choose a CRM catalog scope or supply credentials.
    queryRowsFresh<{ count: number }>(`
      SELECT COUNT(*)::int AS count FROM client_feed_links link
      WHERE link.status = 'active' AND link.provider_id = 'social-dashboard'
        AND NOT EXISTS (SELECT 1 FROM crm_catalog_sources source
          WHERE source.client_id = link.client_id AND source.source_type = 'dealer_feed')
    `, [])
  ])

  const summary = {
    selected: sources.length, synced: 0, skipped: 0, failed: 0, removed: 0,
    unprovisionedFeedLinks: unprovisioned[0]?.count ?? 0
  }
  for (const source of sources) {
    try {
      const result = await synchronizeCatalogSource(event, source.client_id, source.id, null, { daily: true })
      if (result) {
        summary.synced++
        summary.removed += result.removed
      } else {
        summary.skipped++
      }
    } catch {
      summary.failed++
    }
  }
  return summary
})
