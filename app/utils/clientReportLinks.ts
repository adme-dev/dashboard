/**
 * Per-client report deep links.
 *
 * Staff open `/agency/clients/<clientId>/report?startDate=…&endDate=…`; that page starts the
 * audited agency portal session for that client (POST /api/agency/client-portal/access) and
 * then lands on the print report for the same range. The client id lives in the URL, so the
 * same link always means the same client regardless of which portal session the browser had.
 */

import { buildClientReportPrintUrl } from '~/utils/clientReportPrint'

export interface ClientReportRange {
  startDate: string
  endDate: string
}

export type ClientReportLinkQuery = Record<string, string | string[] | null | undefined>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTH_RE = /^(\d{4})-(\d{2})$/
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function first(value: string | string[] | null | undefined): string | undefined {
  if (Array.isArray(value)) return value[0] ?? undefined
  return value ?? undefined
}

export function isClientId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/** Strict calendar check: rejects `2026-02-30`, `2026-13-01`, and non-padded forms. */
export function isIsoCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = ISO_DATE_RE.exec(value)
  if (!match) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** Returns the range only when both dates are real calendar dates and start <= end. */
export function parseClientReportRange(query: ClientReportLinkQuery): ClientReportRange | null {
  const startDate = first(query.startDate)
  const endDate = first(query.endDate)
  if (!isIsoCalendarDate(startDate) || !isIsoCalendarDate(endDate)) return null
  if (startDate > endDate) return null
  return { startDate, endDate }
}

/** `YYYY-MM` → the inclusive first/last day of that month. */
export function monthRange(month: string): ClientReportRange | null {
  const match = MONTH_RE.exec(month)
  if (!match) return null
  const year = Number(match[1])
  const monthIndex = Number(match[2]) - 1
  if (monthIndex < 0 || monthIndex > 11) return null
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
  return {
    startDate: `${year}-${pad(monthIndex + 1)}-01`,
    endDate: `${year}-${pad(monthIndex + 1)}-${pad(lastDay)}`
  }
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`
}

/** The calendar month before `now` (local time), as `YYYY-MM`. */
export function lastMonthKey(now: Date = new Date()): string {
  return monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1))
}

export interface ClientReportMonthOption {
  label: string
  value: string
}

/** Most recent first; starts at last month (the default reporting period). */
export function recentReportMonthOptions(now: Date = new Date(), count = 18): ClientReportMonthOption[] {
  const options: ClientReportMonthOption[] = []
  for (let offset = 1; offset <= count; offset++) {
    const date = new Date(now.getFullYear(), now.getMonth() - offset, 1)
    options.push({ label: `${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`, value: monthKey(date) })
  }
  return options
}

export function clientReportLinkPath(clientId: string, range: ClientReportRange): string {
  const params = new URLSearchParams({ startDate: range.startDate, endDate: range.endDate })
  return `/agency/clients/${encodeURIComponent(clientId)}/report?${params.toString()}`
}

export function clientReportLinkUrl(origin: string, clientId: string, range: ClientReportRange): string {
  return `${origin.replace(/\/+$/, '')}${clientReportLinkPath(clientId, range)}`
}

/** Where the deep link lands once the client's portal session is open. */
export function clientReportDestination(range: ClientReportRange): string {
  return buildClientReportPrintUrl(range)
}

export { safeInternalRedirect } from '~~/shared/safeInternalRedirect'

export type ClientReportDeepLinkResult
  = | { ok: true, destination: string }
    | { ok: false, reason: 'invalid_client' | 'invalid_range' | 'access_failed', error?: unknown }

interface ClientReportDeepLinkDependencies {
  /** The audited agency portal access request (POST /api/agency/client-portal/access). */
  requestAccess: (clientId: string) => Promise<unknown>
  /** Full document navigation into the portal. */
  navigate: (path: string) => unknown
}

/**
 * Validate the link, open the audited portal session for exactly this client, then land on
 * the report for exactly this range. Nothing navigates unless access succeeded.
 */
export async function openClientReportDeepLink(
  clientId: unknown,
  query: ClientReportLinkQuery,
  dependencies: ClientReportDeepLinkDependencies
): Promise<ClientReportDeepLinkResult> {
  if (!isClientId(clientId)) return { ok: false, reason: 'invalid_client' }
  const range = parseClientReportRange(query)
  if (!range) return { ok: false, reason: 'invalid_range' }
  try {
    await dependencies.requestAccess(clientId)
  } catch (error: unknown) {
    return { ok: false, reason: 'access_failed', error }
  }
  const filters = new URLSearchParams({ view: 'enquiryProfiles', startDate: range.startDate, endDate: range.endDate })
  for (const key of ['enquiryWeekday', 'enquiryHour', 'enquiryModel']) {
    const value = first(query[key])
    if (value !== undefined) filters.set(key, value)
  }
  const destination = query.destination === 'enquiryProfiles' ? `/portal/crm?${filters}` : clientReportDestination(range)
  dependencies.navigate(destination)
  return { ok: true, destination }
}
