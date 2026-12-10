import { createError, type H3Event } from 'h3'
import { queryOneFresh } from '~~/server/utils/db'
import { mcpPortalReadIdentity } from '~~/server/utils/clientAuth'
import { reportTimingHeader } from '~~/shared/utils/reportTiming'

export type McpClientPortalAuthority = Readonly<{
  userId: string
  clientId: string
  clientName: string
  logoUrl: string | null
}>

interface ClientPortalRow {
  id: string
  email: string
  status: string
  can_view_analytics: boolean
  client_id: string
  client_name: string
  client_active: boolean
  logo_url: string | null
}

export async function resolveMcpClientPortalAuthority(userId: string): Promise<McpClientPortalAuthority> {
  const row = await queryOneFresh<ClientPortalRow>(`
    SELECT cu.id, cu.email, cu.status, cu.can_view_analytics,
           ac.id AS client_id, ac.name AS client_name, ac.is_active AS client_active, ac.logo_url
    FROM client_users cu
    JOIN agency_clients ac ON ac.id = cu.client_id
    WHERE cu.id = $1
  `, [userId]).catch(() => {
    throw createError({ statusCode: 503, statusMessage: 'Client Portal reporting authority unavailable' })
  })
  if (!row || row.status !== 'active' || row.can_view_analytics !== true
    || row.client_active !== true || row.email.toLowerCase().endsWith('@portal-access.local')) {
    throw createError({ statusCode: 403, statusMessage: 'Client Portal reporting access is unavailable for this account' })
  }
  return Object.freeze({ userId: row.id, clientId: row.client_id, clientName: row.client_name, logoUrl: row.logo_url })
}

/**
 * Run an existing portal report handler in-process with a verified, tenant-bound identity.
 * No browser cookie is created or forwarded. Each portal handler checks the same user and
 * client again through requireClientAuth, including revocations and reassignment.
 */
export async function fetchMcpClientPortalReport(
  event: H3Event,
  authority: McpClientPortalAuthority,
  path: string,
  query: Record<string, unknown>,
  timingId?: string
): Promise<unknown> {
  if (!/^\/api\/portal\/analytics\/[a-z0-9-]+$/.test(path)) throw new Error('Invalid portal report route')
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.set(key, String(value))
  }
  const response = await useNitroApp().localCall({
    method: 'GET',
    url: `${path}?${params}`,
    headers: timingId ? { [reportTimingHeader]: timingId } : {},
    context: {
      _platform: event.context._platform,
      [mcpPortalReadIdentity]: { userId: authority.userId, clientId: authority.clientId }
    }
  })
  if (response.status !== 200) throw new Error('Portal report source unavailable')
  return JSON.parse(String(response.body))
}
