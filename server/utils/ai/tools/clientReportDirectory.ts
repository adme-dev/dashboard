import { measureReportStage } from '~~/shared/utils/reportTiming'
import { z } from 'zod'
import { queryRowsFresh } from '~~/server/utils/db'
import { clientScopeSql, requireMarketingReadPermission, resolveMarketingReadScope } from '../marketing/readScope'
import type { AiTool } from '../toolRegistry'
import { escapeLike, fail, ok, type ToolContext, type ToolResult } from '../toolContext'

const params = z.object({
  query: z.string().trim().max(200).default(''),
  clientId: z.string().uuid().optional(),
  cursor: z.string().regex(/^\d{1,6}$/).optional(),
  limit: z.number().int().min(1).max(50).default(50)
})
type Args = z.infer<typeof params>
type ClientRow = { id: string, name: string }

export interface ClientReportDirectoryDeps {
  listClients: (args: Args, ctx: ToolContext) => Promise<ClientRow[]>
}

async function listScopedClients(args: Args, ctx: ToolContext): Promise<ClientRow[]> {
  const scope = await resolveMarketingReadScope(ctx)
  requireMarketingReadPermission(scope, 'clients')
  const values: unknown[] = [`%${escapeLike(args.query)}%`]
  const predicate = clientScopeSql(scope, 'c.id', values)
  const exact = args.clientId ? ` AND c.id = $${values.push(args.clientId)}::uuid` : ''
  const offset = args.cursor ? Number.parseInt(args.cursor, 10) : 0
  values.push(args.limit + 1, offset)
  return queryRowsFresh<ClientRow>(`SELECT c.id, c.name
    FROM agency_clients c
    WHERE ${predicate}${exact} AND (c.name ILIKE $1 OR EXISTS (
      SELECT 1 FROM agency_client_aliases a WHERE a.client_id = c.id AND a.alias ILIKE $1
    ))
    ORDER BY c.name, c.id LIMIT $${values.length - 1} OFFSET $${values.length}`, values)
}

const defaultDeps: ClientReportDirectoryDeps = { listClients: listScopedClients }

export async function listReportClients(
  args: Args,
  ctx: ToolContext,
  deps: ClientReportDirectoryDeps = defaultDeps
): Promise<ToolResult> {
  try {
    const rows = await measureReportStage(ctx.event?.context?.reportTimingId, 'directory', () => deps.listClients(args, ctx))
    const clients = rows.slice(0, args.limit).map(client => ({ clientId: client.id, name: client.name }))
    const hasMore = rows.length > args.limit
    const offset = args.cursor ? Number.parseInt(args.cursor, 10) : 0
    return ok({
      ...(args.clientId ? { actorId: ctx.userId } : {}),
      clients,
      page: {
        limit: args.limit,
        hasMore,
        nextCursor: hasMore ? String(offset + clients.length) : null
      }
    })
  } catch (error) {
    const status = (error as { statusCode?: number })?.statusCode
    if (status === 401) return fail('Reconnect to XeroFlow to read the report directory.', 'REPORT_DIRECTORY_AUTH_EXPIRED', { upstreamStatus: 401 })
    if (status === 403) return fail('Report directory permission required.', 'REPORT_DIRECTORY_PERMISSION_DENIED', { upstreamStatus: 403 })
    return fail('The authorised client directory could not be loaded.', 'client_directory_unavailable')
  }
}

export const clientReportDirectoryTool: AiTool<Args> = {
  name: 'list_report_clients',
  description: 'List every authorised XeroFlow client available for reporting, optionally filtered by canonical or alternate name. Returns stable client IDs and names only. Paginate with page.nextCursor until page.hasMore is false; each page contains at most 50 clients.',
  parameters: params,
  requiredPermission: 'CLIENTS',
  returnsUntrusted: true,
  handler: (args, ctx) => listReportClients(args, ctx)
}
