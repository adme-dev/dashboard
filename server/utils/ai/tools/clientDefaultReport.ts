import { measureReportStage, reportSourceStage, reportTimingHeader } from '~~/shared/utils/reportTiming'
import { enquiryKeys } from '~~/server/utils/reporting/enquiryActivity'
import { z } from 'zod'
import { readVehicleSearchReport } from '~~/server/utils/reporting/vehicleSearch/access'
import { inclusiveVehicleSearchWindow, reportingUuid } from '~~/server/utils/reporting/vehicleSearch/contract'
import { resolveVehicleSearchReadGate } from '~~/server/utils/reporting/vehicleSearch/runtime'
import { campaignKeys } from '~~/server/utils/reporting/campaignEvidence'
import { getHeader } from 'h3'
import { readPaidCampaignGrant } from '~~/server/utils/reporting/paidCampaignGrant'
import { requireMarketingReadPermission, requireScopedClient, resolveMarketingReadScope } from '../marketing/readScope'
import { executeClientPortalAccess, type ClientPortalAccessResult } from '~~/server/utils/clientPortal/access'
import { channelHasGa4, loadClientReportPrintSources, type ClientReportPrintSources, type PrintFetcher } from '~~/app/utils/clientReportPrintLoader'
import type { AiTool } from '~~/server/utils/ai/toolRegistry'
import { ok, fail, type ToolContext, type ToolResult } from '~~/server/utils/ai/toolContext'
import { fetchMcpClientPortalReport } from '~~/server/utils/ai/mcp/clientPortalAuthority'

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
const params = campaignKeys.partial().extend({
  ...enquiryKeys,
  clientId: z.string().uuid(),
  startDate: isoDate,
  endDate: isoDate,
  detail: z.enum(['summary', 'full', 'overview', 'seoEditionEligibility', 'firstFigures', 'campaign', 'enquiries', 'platformSignals', 'microsoft', 'vehicleSearch']).default('summary')
}).superRefine((value, issue) => {
  if (value.detail === 'campaign' && (!value.accountId || !value.campaignId || !value.platform
    || (value.campaignSection === 'preview' && (!value.adId || !value.creativeId)))) {
    issue.addIssue({ code: 'custom', message: 'Specify exact campaign scope and preview identifiers.' })
  }
  if (value.startDate > value.endDate) issue.addIssue({ code: 'custom', message: 'startDate must be on or before endDate.' })
  if (value.detail === 'vehicleSearch') {
    if (!reportingUuid.safeParse(value.clientId).success || !inclusiveVehicleSearchWindow(value.startDate, value.endDate)) {
      issue.addIssue({ code: 'custom', message: 'Choose valid dates spanning at most 366 Melbourne days and a valid client.' })
    }
  } else if (Date.parse(value.endDate) - Date.parse(value.startDate) > 366 * 86_400_000) {
    issue.addIssue({ code: 'custom', message: 'Choose a date range of up to one year.' })
  }
})
type Args = z.infer<typeof params>

export interface ClientDefaultReportDeps {
  checkFigureScope?: (clientId: string, ctx: ToolContext) => Promise<void>
  readPaidGrant?: typeof readPaidCampaignGrant
  createAccess: (args: Args, ctx: ToolContext) => Promise<ClientPortalAccessResult>
  loadSources: (
    fetcher: PrintFetcher,
    dates: { startDate: string, endDate: string },
    ga4Query: Record<string, unknown>,
    options?: { visual?: boolean }
  ) => Promise<ClientReportPrintSources<unknown> | null>
  fetch: (sessionToken: string, url: string, query: Record<string, unknown>, timingId?: string) => Promise<unknown>
}

async function defaultFetch(sessionToken: string, url: string, query: Record<string, unknown>, timingId?: string) {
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
    headers: { cookie: `client_session_token=${sessionToken}`, ...(timingId ? { [reportTimingHeader]: timingId } : {}) },
    signal: AbortSignal.timeout(45_000)
  })
}

async function checkFigureScope(clientId: string, ctx: ToolContext) {
  const scope = await resolveMarketingReadScope(ctx)
  requireMarketingReadPermission(scope, 'clients')
  await requireScopedClient(scope, clientId)
}

const defaultDeps: ClientDefaultReportDeps = {
  readPaidGrant: readPaidCampaignGrant,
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
  loadSources: (fetcher, dates, ga4Query, options) => loadClientReportPrintSources(fetcher, dates, ga4Query, undefined, options),
  fetch: defaultFetch
}

/** Matches the ga4-dimensions pageSize maximum and the 1,000-row live GA4 window. */
const GA4_PAID_SEARCH_PAGE_LIMIT = 100
const GA4_PAID_SEARCH_MAX_PAGES = 10
const PAID_SEARCH_PARTIAL_NOTICE = 'Paid Search page paths are incomplete. The rows are a verified prefix of the ranked set.'

interface PaidSearchPageRow {
  rank: number
  dimensionValue: string
}

interface PaidSearchPagesPayload {
  mapped?: boolean
  incomplete?: boolean
  truncated?: boolean
  totalRows?: number
  matchedRows?: number
  page?: number
  pageSize?: number
  totalPages?: number
  rows?: PaidSearchPageRow[]
  notice?: string | null
}

function asPagesPayload(value: unknown): PaidSearchPagesPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const payload = value as PaidSearchPagesPayload
  if (payload.rows != null && !Array.isArray(payload.rows)) return null
  return payload
}

function verifiedPrefix(rows: readonly PaidSearchPageRow[]): PaidSearchPageRow[] {
  const seen = new Set<string>()
  const prefix: PaidSearchPageRow[] = []
  for (const row of rows) {
    if (!row || typeof row.rank !== 'number' || typeof row.dimensionValue !== 'string') break
    if (row.rank !== prefix.length + 1 || seen.has(row.dimensionValue)) break
    seen.add(row.dimensionValue)
    prefix.push(row)
  }
  return prefix
}

function withPaidSearchRows(
  base: PaidSearchPagesPayload,
  rows: PaidSearchPageRow[],
  complete: boolean
): PaidSearchPagesPayload {
  if (!complete) {
    return {
      ...base,
      incomplete: true,
      page: 1,
      pageSize: rows.length > 0 ? rows.length : base.pageSize,
      rows,
      notice: PAID_SEARCH_PARTIAL_NOTICE
    }
  }
  return {
    ...base,
    incomplete: false,
    page: 1,
    pageSize: rows.length,
    totalPages: rows.length > 0 ? 1 : 0,
    rows
  }
}

/**
 * Follow the authorised dimensions pages for one selected client and date range.
 * The print loader stays on its first page. This runs only for MCP detail=full.
 * A later page that fails, repeats, or breaks rank order stays incomplete and
 * returns only the verified prefix.
 */
export async function completeGa4PaidSearchPages(
  value: unknown,
  fetchPage: (page: number) => Promise<unknown>
): Promise<unknown> {
  const first = asPagesPayload(value)
  if (!first?.mapped || first.incomplete === true || typeof first.matchedRows !== 'number' || first.matchedRows < 0) {
    return value
  }
  const initialRows = Array.isArray(first.rows) ? first.rows : []
  const initialPrefix = verifiedPrefix(initialRows)
  if (initialPrefix.length === first.matchedRows) return value

  const pageCount = Math.min(
    GA4_PAID_SEARCH_MAX_PAGES,
    Math.max(1, Math.ceil(first.matchedRows / GA4_PAID_SEARCH_PAGE_LIMIT))
  )
  const collected: PaidSearchPageRow[] = []
  let template = first
  for (let page = 1; page <= pageCount; page++) {
    let body: unknown
    try {
      body = await fetchPage(page)
    } catch {
      return withPaidSearchRows(template, verifiedPrefix(collected.length ? collected : initialRows), false)
    }
    const payload = asPagesPayload(body)
    if (
      !payload?.mapped
      || payload.incomplete === true
      || payload.matchedRows !== first.matchedRows
      || payload.totalRows !== first.totalRows
      || !Array.isArray(payload.rows)
    ) {
      return withPaidSearchRows(template, verifiedPrefix(collected.length ? collected : initialRows), false)
    }
    if (payload.page !== page) break
    template = { ...template, ...payload }
    collected.push(...payload.rows)
    const prefix = verifiedPrefix(collected)
    if (prefix.length !== collected.length) return withPaidSearchRows(template, prefix, false)
    if (prefix.length >= first.matchedRows || (payload.totalPages ?? 0) <= page) break
  }
  const prefix = verifiedPrefix(collected)
  return withPaidSearchRows(template, prefix, prefix.length === first.matchedRows)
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
    const portal = ctx.mcpClientPortalAuthority
    if (args.detail === 'vehicleSearch' && (portal || ctx.userRole === 'client_user')) {
      return fail('Vehicle search report permission required.', 'VEHICLE_SEARCH_PERMISSION_DENIED', { upstreamStatus: 403 })
    }
    if (portal && (args.clientId !== portal.clientId || ctx.userId !== portal.userId || ctx.clientScope !== portal.clientId || ctx.source !== 'mcp')) {
      return fail('Report scope mismatch.', 'REPORT_SCOPE_MISMATCH')
    }
    if (args.detail === 'vehicleSearch') {
      const { site } = resolveVehicleSearchReadGate(ctx.event)
      const requestedClient = reportingUuid.safeParse(args.clientId)
      if (!requestedClient.success || requestedClient.data !== site.clientId) {
        return fail('Vehicle search report permission required.', 'VEHICLE_SEARCH_PERMISSION_DENIED', { upstreamStatus: 403 })
      }
      const window = inclusiveVehicleSearchWindow(args.startDate, args.endDate)
      if (!window) {
        return fail('Invalid reporting dates.', 'INVALID_DATE_RANGE', { upstreamStatus: 400 })
      }
      const scope = await resolveMarketingReadScope(ctx)
      const vehicleSearch = await readVehicleSearchReport(ctx.event, scope, {
        siteId: site.siteId, ...window
      })
      return ok({ client: { id: site.clientId, name: site.clientName }, detail: 'vehicleSearch', vehicleSearch })
    }
    const timingId = ['firstFigures', 'full', 'overview'].includes(args.detail) ? ctx.event?.context?.reportTimingId : undefined
    if (['overview', 'firstFigures', 'seoEditionEligibility'].includes(args.detail)) {
      await measureReportStage(timingId, 'figureScope', () => (deps.checkFigureScope ?? checkFigureScope)(args.clientId, ctx))
    }
    const access = await measureReportStage(timingId, 'portalGrant', () => portal
      ? Promise.resolve({ client: { id: portal.clientId, name: portal.clientName, logoUrl: portal.logoUrl } })
      : deps.createAccess(args, ctx))
    const fetchReport = (...read: [url: string, query: Record<string, unknown>, timingId?: string]) => {
      if (portal) return fetchMcpClientPortalReport(ctx.event, portal, ...read)
      if ('sessionToken' in access && typeof access.sessionToken === 'string') {
        return deps.fetch(access.sessionToken, ...read)
      }
      throw new Error('Report session unavailable')
    }
    const dates = { startDate: args.startDate, endDate: args.endDate }
    if (args.detail === 'enquiries') {
      const { enquiryWeekday, enquiryHour, enquiryModel } = args
      const enquiries = await fetchReport('/api/portal/analytics/client-report', {
        ...dates, section: 'enquiries', enquiryWeekday, enquiryHour, enquiryModel
      }) as { clientId?: string, startDate?: string, endDate?: string, filters?: { enquiryWeekday?: number, enquiryHour?: number, enquiryModel?: string } } | null
      if (!enquiries || enquiries.clientId !== args.clientId || enquiries.startDate !== dates.startDate || enquiries.endDate !== dates.endDate
        || !enquiries.filters || enquiries.filters.enquiryWeekday !== enquiryWeekday
        || enquiries.filters.enquiryHour !== enquiryHour || enquiries.filters.enquiryModel !== enquiryModel) {
        return fail('Enquiry report scope mismatch.', 'REPORT_SCOPE_MISMATCH')
      }
      return ok({ client: access.client, detail: 'enquiries', enquiries })
    }
    if (args.detail === 'platformSignals' || args.detail === 'microsoft') {
      const report = await fetchReport('/api/portal/analytics/client-report', {
        ...dates, section: args.detail
      }) as { clientId?: string, startDate?: string, endDate?: string } | null
      if (report?.clientId !== args.clientId || report.startDate !== dates.startDate || report.endDate !== dates.endDate) {
        return fail('Source report scope mismatch.', 'REPORT_SCOPE_MISMATCH')
      }
      return ok({ client: access.client, detail: args.detail, [args.detail]: report })
    }
    if (args.detail === 'campaign') {
      const { accountId, campaignId, platform, campaignSection, adId, creativeId } = args
      const query = { ...dates, accountId, campaignId, platform, campaignSection, adId, creativeId }
      const evidence = await fetchReport('/api/portal/analytics/campaign-evidence', query)
      const scope = evidence as Record<string, unknown> | null
      if (!scope || scope.clientId !== args.clientId || scope.accountId !== accountId
        || scope.campaignId !== campaignId || scope.platform !== platform || scope.startDate !== dates.startDate
        || scope.endDate !== dates.endDate || scope.campaignSection !== campaignSection
        || scope.adId !== adId || scope.creativeId !== creativeId) return fail('Campaign evidence scope mismatch.', 'campaign_scope_mismatch')
      return ok({ client: access.client, detail: 'campaign', evidence })
    }
    if (args.detail === 'seoEditionEligibility') {
      const gate = await fetchReport('/api/portal/analytics/client-report', {
        ...dates, section: args.detail
      }) as { clientId?: string, startDate?: string, endDate?: string, template?: string, eligibility?: string } | null
      if (access.client.id !== args.clientId || gate?.clientId !== args.clientId || gate.startDate !== dates.startDate
        || gate.endDate !== dates.endDate || gate.template !== 'six-month-seo') {
        return fail('SEO edition eligibility scope mismatch.', 'REPORT_SCOPE_MISMATCH')
      }
      return ok({ client: access.client, ...dates, detail: args.detail, template: gate.template,
        eligibility: gate.eligibility === 'eligible' ? 'eligible' : 'withheld' })
    }
    if (args.detail === 'firstFigures') {
      const snapshot = await fetchReport('/api/portal/analytics/client-report', {
        ...dates, section: 'firstFigures'
      }, timingId) as {
        state?: string
        clientId?: string
        startDate?: string
        endDate?: string
        asOf?: string
        freshnessAsOf?: string
        channelSummaries?: unknown[]
      } | null
      if (snapshot?.state !== 'hit' || snapshot.clientId !== args.clientId
        || snapshot.startDate !== args.startDate || snapshot.endDate !== args.endDate
        || !snapshot.asOf || !snapshot.freshnessAsOf || !Array.isArray(snapshot.channelSummaries)) {
        return ok({ state: 'miss' })
      }
      return ok({ state: 'hit', actorId: ctx.userId, client: access.client, ...dates, asOf: snapshot.asOf, freshnessAsOf: snapshot.freshnessAsOf,
        detail: 'firstFigures', core: { channelSummaries: snapshot.channelSummaries }, sources: {} })
    }
    const fetchSource = (url: string, query: Record<string, unknown>) => timingId
      ? measureReportStage(timingId, reportSourceStage(url), () => fetchReport(url, query))
      : fetchReport(url, query)
    const grant = await deps.readPaidGrant?.(access.client.id, dates.startDate, dates.endDate)
    if (grant) {
      if (access.client.id !== args.clientId) return fail('Report scope mismatch.', 'REPORT_SCOPE_MISMATCH')
      const read = (route: string, query = {}) => fetchSource('/api/portal/analytics/' + route, { ...dates, ...query })
      const [core, results] = await Promise.all([
        read('client-report'),
        Promise.allSettled([
          read('google-campaign-report', { channel: 'PERFORMANCE_MAX' }),
          read('google-campaign-report', { channel: 'SEARCH' }),
          read('meta-campaign-report')
        ])
      ])
      const cover = (core as { cover?: { clientId?: string, period?: typeof dates, paidCampaignReportOnly?: boolean } } | null)?.cover
      if (cover?.clientId !== args.clientId || cover.period?.startDate !== dates.startDate
        || cover.period.endDate !== dates.endDate || cover.paidCampaignReportOnly !== true) {
        return fail('Report scope mismatch.', 'REPORT_SCOPE_MISMATCH')
      }
      const unavailable = { available: false, data: null }
      return ok({ client: access.client, actorId: ctx.userId, ...dates, detail: args.detail,
        source: args.detail === 'overview' ? 'xeroflow_standard_client_report_overview' : 'xeroflow_standard_client_report_print_loader',
        core, sources: {
          googlePmax: sourceValue(results[0]), googleSearch: sourceValue(results[1]), meta: sourceValue(results[2]),
          dealerContext: unavailable, tiktok: unavailable, gbp: unavailable, googleCalls: unavailable,
          ga4All: unavailable, ga4Events: unavailable
        } })
    }
    if (args.detail === 'overview') {
      if (access.client.id !== args.clientId) return fail('Report scope mismatch.', 'REPORT_SCOPE_MISMATCH')
      const read = (route: string, query = {}) => fetchSource('/api/portal/analytics/' + route, { ...dates, ...query })
      const coreRead = read('client-report')
      const sections = {
        dealerContext: read('dealer-report-context'),
        googlePmax: read('google-campaign-report', { channel: 'PERFORMANCE_MAX' }),
        googleSearch: read('google-campaign-report', { channel: 'SEARCH' }),
        meta: read('meta-campaign-report'),
        tiktok: read('tiktok-campaign-report'),
        gbp: read('gbp-report'),
        googleCalls: read('google-call-metrics'),
        ga4All: read('ga4-report', { scope: 'all' })
      }
      const ga4Events = sections.ga4All.then(data =>
        channelHasGa4({ status: 'fulfilled', value: data }) ? read('ga4-events', { scope: 'all' }) : null,
      () => null)
      const entries = Object.entries({ ...sections, ga4Events })
      const [core, results] = await Promise.all([coreRead, Promise.allSettled(entries.map(([, read]) => read))])
      const cover = (core as { cover?: { clientId?: string, period?: typeof dates } } | null)?.cover
      if (cover?.clientId !== args.clientId || cover.period?.startDate !== dates.startDate || cover.period.endDate !== dates.endDate) {
        return fail('Report scope mismatch.', 'REPORT_SCOPE_MISMATCH')
      }
      return ok({ client: access.client, actorId: ctx.userId, ...dates, detail: args.detail,
        source: 'xeroflow_standard_client_report_overview', core,
        sources: Object.fromEntries(entries.map(([key], index) => [key, sourceValue(results[index])])) })
    }
    const sources = await deps.loadSources(
      fetchSource,
      dates,
      dates,
      { visual: args.detail === 'full' }
    )
    if (!sources) return fail('The default client report was superseded. Retry the read.', 'report_superseded')
    if (portal) {
      const cover = (sources.core as { cover?: { clientId?: string, period?: typeof dates } })?.cover
      if (cover?.clientId !== portal.clientId || cover.period?.startDate !== dates.startDate || cover.period.endDate !== dates.endDate) {
        return fail('Report scope mismatch.', 'REPORT_SCOPE_MISMATCH')
      }
    }
    if (args.detail === 'full' && sources.ga4PaidSearchPages.status === 'fulfilled') {
      const completed = await completeGa4PaidSearchPages(
        sources.ga4PaidSearchPages.value,
        page => fetchSource('/api/portal/analytics/ga4-dimensions', {
          startDate: args.startDate,
          endDate: args.endDate,
          scope: 'paid_search',
          dimension: 'pagePath',
          page,
          pageSize: GA4_PAID_SEARCH_PAGE_LIMIT
        })
      )
      sources.ga4PaidSearchPages = { status: 'fulfilled', value: completed }
    }
    return ok({
      client: access.client,
      ...dates,
      detail: args.detail,
      source: 'xeroflow_standard_client_report_print_loader',
      ...projectSources(sources, args.detail)
    })
  } catch (error) {
    if (args.detail === 'vehicleSearch') {
      const status = (error as { statusCode?: number }).statusCode
      if (status === 401) return fail('Reconnect to XeroFlow to read the vehicle search report.', 'VEHICLE_SEARCH_AUTH_EXPIRED', { upstreamStatus: 401 })
      if (status === 403) return fail('Vehicle search report permission required.', 'VEHICLE_SEARCH_PERMISSION_DENIED', { upstreamStatus: 403 })
    }
    return fail('The default client report could not be loaded. Check client access, the reporting period, and connected data sources.', 'default_report_unavailable')
  }
}

export const clientDefaultReportTool: AiTool<Args> = {
  name: 'get_client_default_report',
  description: 'Load the complete standard client report for an authorised client and exact date range, using the same portal report-print loader as XeroFlow. detail=campaign loads an exact platform, accountId and campaignId for campaignSection overview, audience, creatives, preview or products. Preview requires adId and creativeId. Products returns inventory feed drop-offs and per-product ad performance where available. detail=vehicleSearch reads the site-scoped internal vehicle-search pilot aggregates when available. detail=platformSignals reads first-party receiver aggregates. detail=microsoft reads paid and connection coverage. detail=enquiries reads distinct accepted CRM enquiries for the dealer, including local dates, time, recorded interests, status and response. Optional enquiryWeekday, enquiryHour and enquiryModel filter both periods. detail=seoEditionEligibility checks current access and ownership for a dated six-month SEO edition. detail=firstFigures checks current directory and portal access and returns only recent stored closed-period spend and coverage or a miss. detail=overview loads the current core, channel reports and GA4 touchpoints for the dashboard. Request full for appendices or print. detail=summary returns the core report and executive context for voice. detail=full returns all standard channel, GA4, first-party, audience demand/attribution, conversion and glossary sources with per-section availability, including every ranked Paid Search page path in ga4PaidSearchPages when that read succeeds. A later page failure leaves ga4PaidSearchPages available with incomplete true and only the verified row prefix. Read-only: creates an audited agency portal session internally but never returns its token. Unavailable values and failed sections remain distinct from zero.',
  parameters: params,
  requiredPermission: 'MEDIA_BUYING',
  returnsUntrusted: true,
  handler: (args, ctx) => getClientDefaultReport(args, ctx)
}
