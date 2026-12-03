import { z } from 'zod'
import { getHeader } from 'h3'
import { executeClientPortalAccess, type ClientPortalAccessResult } from '~~/server/utils/clientPortal/access'
import { loadClientReportPrintSources, type ClientReportPrintSources, type PrintFetcher } from '~~/app/utils/clientReportPrintLoader'
import type { AiTool } from '~~/server/utils/ai/toolRegistry'
import { ok, fail, type ToolContext, type ToolResult } from '~~/server/utils/ai/toolContext'

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
const params = z.object({
  clientId: z.string().uuid(),
  startDate: isoDate,
  endDate: isoDate,
  detail: z.enum(['summary', 'full']).default('summary')
}).superRefine((value, issue) => {
  if (value.startDate > value.endDate) issue.addIssue({ code: 'custom', message: 'startDate must be on or before endDate.' })
  if (Date.parse(value.endDate) - Date.parse(value.startDate) > 366 * 86_400_000) {
    issue.addIssue({ code: 'custom', message: 'Choose a date range of up to one year.' })
  }
})
type Args = z.infer<typeof params>

export interface ClientDefaultReportDeps {
  createAccess: (args: Args, ctx: ToolContext) => Promise<ClientPortalAccessResult>
  loadSources: (
    fetcher: PrintFetcher,
    dates: { startDate: string, endDate: string },
    ga4Query: Record<string, unknown>
  ) => Promise<ClientReportPrintSources<unknown> | null>
  fetch: (sessionToken: string, url: string, query: Record<string, unknown>) => Promise<unknown>
}

async function defaultFetch(sessionToken: string, url: string, query: Record<string, unknown>) {
  const internalFetch = (globalThis as {
    $fetch?: (request: string, options: {
      query: Record<string, unknown>
      headers: { cookie: string }
      signal: AbortSignal
    }) => Promise<unknown>
  }).$fetch
  if (!internalFetch) throw new Error('Nitro internal fetch is unavailable')
  return await internalFetch(url, {
    query,
    headers: { cookie: `client_session_token=${sessionToken}` },
    signal: AbortSignal.timeout(45_000)
  })
}

const defaultDeps: ClientDefaultReportDeps = {
  createAccess: (args, ctx) => {
    if (!ctx.userEmail) throw new Error('The MCP identity has no verified email address')
    const forwarded = getHeader(ctx.event, 'x-forwarded-for')
    const userAgentHeader = getHeader(ctx.event, 'user-agent')
    return executeClientPortalAccess(
      ctx.event,
      { id: ctx.userId, email: ctx.userEmail, name: ctx.userName, role: ctx.userRole },
      args.clientId,
      forwarded?.split(',')[0]?.trim() || null,
      userAgentHeader || null
    )
  },
  loadSources: (fetcher, dates, ga4Query) => loadClientReportPrintSources(fetcher, dates, ga4Query),
  fetch: defaultFetch
}

function sourceValue(source: unknown) {
  if (source && typeof source === 'object' && 'status' in source) {
    const settled = source as PromiseSettledResult<unknown>
    if (settled.status === 'fulfilled') return { available: true, data: settled.value }
    return { available: false, data: null }
  }
  return { available: source != null, data: source ?? null }
}

function projectSources(sources: ClientReportPrintSources<unknown>, detail: Args['detail']) {
  const projected = Object.fromEntries(
    Object.entries(sources)
      .filter(([key]) => key !== 'core')
      .map(([key, value]) => [key, sourceValue(value)])
  )
  if (detail === 'full') return { core: sources.core, sources: projected }
  return {
    core: {
      cover: (sources.core as { cover?: unknown }).cover,
      channelSummaries: (sources.core as { channelSummaries?: unknown }).channelSummaries
    },
    sources: {
      dealerContext: projected.dealerContext,
      googleCalls: projected.googleCalls,
      metaActions: projected.metaActions,
      metaEngagement: projected.metaEngagement
    },
    sectionAvailability: Object.fromEntries(
      Object.entries(projected).map(([key, value]) => [key, (value as { available: boolean }).available])
    )
  }
}

export async function getClientDefaultReport(
  args: Args,
  ctx: ToolContext,
  deps: ClientDefaultReportDeps = defaultDeps
): Promise<ToolResult> {
  try {
    const access = await deps.createAccess(args, ctx)
    const dates = { startDate: args.startDate, endDate: args.endDate }
    const sources = await deps.loadSources(
      (url, query) => deps.fetch(access.sessionToken, url, query),
      dates,
      dates
    )
    if (!sources) return fail('The default client report was superseded. Retry the read.', 'report_superseded')
    return ok({
      client: access.client,
      ...dates,
      detail: args.detail,
      source: 'xeroflow_standard_client_report_print_loader',
      ...projectSources(sources, args.detail)
    })
  } catch {
    return fail('The default client report could not be loaded. Check client access, the reporting period, and connected data sources.', 'default_report_unavailable')
  }
}

export const clientDefaultReportTool: AiTool<Args> = {
  name: 'get_client_default_report',
  description: 'Load the complete standard client report for an authorised client and exact date range, using the same portal report-print loader as XeroFlow. detail=summary returns the core report and executive context for voice; detail=full returns all standard channel, GA4, first-party, conversion and glossary sources with per-section availability. Read-only: creates an audited agency portal session internally but never returns its token. Unavailable values and failed sections remain distinct from zero.',
  parameters: params,
  requiredPermission: 'MEDIA_BUYING',
  returnsUntrusted: true,
  handler: (args, ctx) => getClientDefaultReport(args, ctx)
}
