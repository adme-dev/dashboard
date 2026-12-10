import { createError, type H3Event } from 'h3'
import { z } from 'zod'
import { queryOne } from '~~/server/utils/db'
import { mergedRuntimeEnv } from '~~/server/utils/feeds/serverContext'
import type { LeadCaptureMode } from '~~/server/utils/leads/acceptance'

const metaId = z.string().regex(/^\d+$/)
const pageRoute = z.object({
  pageId: metaId,
  pageClientId: z.string().uuid(),
  leadClientId: z.string().uuid(),
  formIds: z.union([z.array(metaId).min(1), z.literal('*')])
}).strict()
const routeConfig = z.array(pageRoute).refine(routes =>
  new Set(routes.map(route => route.pageId)).size === routes.length)

type MetaLeadFormRoute = z.infer<typeof pageRoute>

export function readMetaLeadFormRoutes(event: H3Event): MetaLeadFormRoute[] {
  const raw = mergedRuntimeEnv(event).META_LEAD_FORM_ROUTES
  if (raw == null || raw === '') return []

  try {
    return routeConfig.parse(typeof raw === 'string' ? JSON.parse(raw) : raw)
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'invalid_meta_lead_form_routes' })
  }
}

export interface MetaLeadClient {
  client_id: string
  lead_capture_mode: LeadCaptureMode
}

/**
 * Resolves Meta lead ownership independently from the OAuth token used to
 * fetch the lead. Shared agency OAuth grants can appear on many client rows,
 * so token ownership is never a safe routing signal.
 */
export async function resolveMetaLeadClient(
  pageId?: string | null,
  formId?: string | null,
  routes: readonly MetaLeadFormRoute[] = [],
): Promise<MetaLeadClient | null> {
  if (!pageId && !formId) return null

  const route = routes.find(route => route.pageId === pageId)
  if (route?.formIds === '*' && !formId) return null
  if (route && formId && (route.formIds === '*' || route.formIds.includes(formId))) {
    // The route is only valid while this Page still belongs to the authorized social client.
    // Never retry the ordinary Page lookup when an explicit route fails that guard.
    return queryOne<MetaLeadClient>(
      `SELECT client.id AS client_id, client.lead_capture_mode
         FROM social_accounts account
         JOIN agency_clients client ON client.id = $3
        WHERE account.platform = 'facebook'
          AND account.platform_account_id = $1
          AND account.client_id = $2
          AND account.is_active = TRUE
          AND client.is_active = TRUE`,
      [pageId, route.pageClientId, route.leadClientId],
    )
  }

  // Resolve the database route and ordinary ownership in a single snapshot.
  // A scoped route blocks fallback even when the guarded join returns no row.
  return queryOne<MetaLeadClient>(
    `WITH scoped_route AS (
       SELECT page_client_id, lead_client_id
         FROM meta_lead_form_routes
        WHERE page_id = $3
          AND enabled = TRUE
          AND (route_all_forms = TRUE OR ($2 <> '' AND $2 = ANY(form_ids)))
     ),
     route_candidate AS (
       SELECT client.id AS client_id, client.lead_capture_mode
         FROM scoped_route route
         JOIN agency_clients client ON client.id = route.lead_client_id
         JOIN social_accounts account ON account.client_id = route.page_client_id
        WHERE $2 <> ''
          AND account.platform = 'facebook'
          AND account.platform_account_id = $1
          AND account.is_active = TRUE
          AND client.is_active = TRUE
     ),
     page_candidate AS (
       SELECT account.client_id, client.lead_capture_mode
         FROM social_accounts account
         JOIN agency_clients client ON client.id = account.client_id
        WHERE account.platform = 'facebook'
          AND account.platform_account_id = $1
          AND account.is_active = TRUE
        LIMIT 1
     ),
     form_candidate AS (
       SELECT MIN(rule.client_id::text)::uuid AS client_id,
              MIN(client.lead_capture_mode) AS lead_capture_mode
         FROM lead_form_rules rule
         JOIN agency_clients client ON client.id = rule.client_id
        WHERE rule.source = 'meta'
          AND rule.form_id = $2
          AND rule.enabled = TRUE
       HAVING COUNT(DISTINCT rule.client_id) = 1
     ),
     candidate AS (
       SELECT client_id, lead_capture_mode, 0 AS priority FROM route_candidate
       UNION ALL
       SELECT client_id, lead_capture_mode, 1 AS priority FROM page_candidate
       UNION ALL
       SELECT client_id, lead_capture_mode, 2 AS priority FROM form_candidate
     )
     SELECT client_id, lead_capture_mode
       FROM candidate
      WHERE client_id IS NOT NULL
        AND (priority = 0 OR NOT EXISTS (SELECT 1 FROM scoped_route))
      ORDER BY candidate.priority
      LIMIT 1`,
    [pageId ?? '', formId ?? '', route ? null : pageId || null],
  )
}
