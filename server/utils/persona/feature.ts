import { queryOne, queryRows } from '~~/server/utils/db'
import type { LeadTransactionClient } from '~~/server/utils/leads/db'

export const PERSONA_IDENTITY_FEATURE = 'persona.identity'

interface EntitlementRow {
  enabled: boolean
}

/**
 * Billing overrides take precedence over the client-level entitlement row
 * (same priority as resolveClientEntitlement), so a suspension override stops
 * collection even when an included or pilot entitlement row is active.
 */
const ENABLED_FOR_CLIENT_SQL = `
  WITH current_override AS (
    SELECT entitlement_override.status
      FROM client_entitlement_overrides entitlement_override
     WHERE entitlement_override.client_id = $1
       AND entitlement_override.feature_key = $2
       AND entitlement_override.starts_at <= NOW()
       AND (entitlement_override.expires_at IS NULL OR entitlement_override.expires_at > NOW())
     LIMIT 1
  )
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM current_override)
      THEN (SELECT status IN ('active', 'trial', 'grace') FROM current_override)
    ELSE EXISTS (
      SELECT 1
        FROM client_feature_entitlements
       WHERE client_id = $1
         AND feature_key = $2
         AND status IN ('active', 'trial')
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (expires_at IS NULL OR expires_at > NOW())
    )
  END AS enabled`

export async function isPersonaIdentityEnabled(
  clientId: string,
  db?: LeadTransactionClient
): Promise<boolean> {
  const params = [clientId, PERSONA_IDENTITY_FEATURE]
  if (db) {
    const result = await db.query(ENABLED_FOR_CLIENT_SQL, params)
    return Boolean((result.rows?.[0] as EntitlementRow | undefined)?.enabled)
  }
  return Boolean((await queryOne<EntitlementRow>(ENABLED_FOR_CLIENT_SQL, params))?.enabled)
}

export async function listPersonaIdentityEnabledClientIds(): Promise<string[]> {
  const rows = await queryRows<{ client_id: string }>(
    `SELECT DISTINCT entitlement.client_id
       FROM client_feature_entitlements entitlement
      WHERE entitlement.feature_key = $1
        AND entitlement.status IN ('active', 'trial')
        AND (entitlement.starts_at IS NULL OR entitlement.starts_at <= NOW())
        AND (entitlement.expires_at IS NULL OR entitlement.expires_at > NOW())
        AND NOT EXISTS (
          SELECT 1
            FROM client_entitlement_overrides entitlement_override
           WHERE entitlement_override.client_id = entitlement.client_id
             AND entitlement_override.feature_key = $1
             AND entitlement_override.starts_at <= NOW()
             AND (entitlement_override.expires_at IS NULL OR entitlement_override.expires_at > NOW())
             AND entitlement_override.status NOT IN ('active', 'trial', 'grace')
        )`,
    [PERSONA_IDENTITY_FEATURE]
  )
  return rows.map(row => row.client_id)
}
