import { requireAuth } from '~~/server/utils/auth'
import { queryOne, transaction } from '~~/server/utils/db'

export default eventHandler(async (event) => {
  await requireAuth(event)
  const id = getRouterParam(event, 'id')!
  const body = await readBody(event)

  const conn = await queryOne<any>(`SELECT id FROM social_connections WHERE id = $1`, [id])
  if (!conn) throw createError({ statusCode: 404, statusMessage: 'Connection not found' })

  // Update client_id (can be null to unlink)
  const clientId = body.clientId || null
  let clientName: string | null = null
  if (clientId) {
    const client = await queryOne<{ id: string, name: string }>(`SELECT id, name FROM agency_clients WHERE id = $1`, [clientId])
    if (!client?.name) throw createError({ statusCode: 400, statusMessage: 'Client not found' })
    clientName = client.name
  }

  // An explicit unlink holds the provider account unassigned. The account-level
  // map is removed in the same transaction so a later sync cannot restore it.
  // Campaign-scoped rows are left for an explicit remap to clear the hold.
  const spendRowsUpdated = await transaction(async (db) => {
    await db.query(
      `UPDATE social_connections
          SET client_id = $1,
              attribution_hold = ($1::uuid IS NULL),
              updated_at = NOW()
        WHERE id = $2`,
      [clientId, id]
    )
    if (!clientId) {
      await db.query(
        `DELETE FROM ad_account_client_map
          WHERE connection_id = $1
            AND COALESCE(campaign_id, '') = ''
            AND COALESCE(campaign_name_pattern, '') = ''`,
        [id]
      )
    } else {
      const existing = await db.query(
        `SELECT id FROM ad_account_client_map
          WHERE connection_id = $1
            AND COALESCE(campaign_id, '') = ''
            AND COALESCE(campaign_name_pattern, '') = ''
          LIMIT 1`,
        [id]
      )
      if (existing.rows[0]) {
        await db.query(
          `UPDATE ad_account_client_map SET xero_client_name = $1, xero_client_code = NULL WHERE id = $2`,
          [clientName, existing.rows[0].id]
        )
      } else {
        await db.query(
          `INSERT INTO ad_account_client_map (connection_id, campaign_id, campaign_name_pattern, xero_client_name, xero_client_code)
           VALUES ($1, NULL, NULL, $2, NULL)`,
          [id, clientName]
        )
      }
    }
    const updated = await db.query(
      `UPDATE media_spend SET client_id = $1, updated_at = NOW() WHERE connection_id = $2`,
      [clientId, id]
    )
    return updated.rowCount || 0
  })

  return { success: true, spendRowsUpdated }
})
