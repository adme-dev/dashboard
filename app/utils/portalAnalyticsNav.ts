/**
 * Portal analytics navigation helpers: carry the selected report dates between
 * analytics pages, keep one canonical URL per platform page, and reject unknown
 * platform slugs instead of rendering a fake "platform" page.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Slug aliases that render the same page as a canonical sidebar destination. */
const PLATFORM_SLUG_ALIASES: Record<string, string> = {
  google: 'google',
  google_ads: 'google',
  meta: 'meta',
  meta_ads: 'meta',
  facebook: 'meta',
  instagram: 'meta',
  fb: 'meta',
  microsoft: 'microsoft_ads',
  bing: 'microsoft_ads',
  x: 'twitter'
}

/** Other platform keys the generic `[platform]` page can report on (mirrors ALL_PLATFORM_KEYS in useAnalytics). */
const GENERIC_PLATFORM_SLUGS = new Set(['linkedin', 'pinterest', 'snapchat', 'twitter', 'microsoft_ads', 'tiktok'])

export interface PortalAnalyticsDates {
  startDate: string
  endDate: string
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value
}

/** The selected report window from a route query, only when both dates are valid ISO dates. */
export function portalAnalyticsDates(query: Record<string, unknown> | undefined): PortalAnalyticsDates | null {
  const startDate = first(query?.startDate)
  const endDate = first(query?.endDate)
  if (typeof startDate !== 'string' || typeof endDate !== 'string') return null
  if (!ISO_DATE.test(startDate) || !ISO_DATE.test(endDate)) return null
  return { startDate, endDate }
}

/** Appends the selected dates to an analytics link, keeping any query it already has. */
export function withPortalAnalyticsDates(to: string, dates: PortalAnalyticsDates | null): string {
  if (!dates) return to
  const [path, search = ''] = to.split('?')
  const params = new URLSearchParams(search)
  params.set('startDate', dates.startDate)
  params.set('endDate', dates.endDate)
  return `${path}?${params.toString()}`
}

/**
 * Canonical URL slug for a `/portal/analytics/[platform]` slug, or null when the
 * slug is not a platform this page reports on.
 */
export function canonicalPortalPlatformSlug(raw: string | null | undefined): string | null {
  const value = String(raw ?? '').trim().toLowerCase()
  if (!value) return null
  if (PLATFORM_SLUG_ALIASES[value]) return PLATFORM_SLUG_ALIASES[value]!
  return GENERIC_PLATFORM_SLUGS.has(value) ? value : null
}

/** Maps alias platform paths onto their canonical sidebar path for active-item matching. */
export function canonicalPortalAnalyticsPath(path: string): string {
  const match = /^\/portal\/analytics\/([^/?#]+)(.*)$/.exec(path)
  if (!match) return path
  const canonical = canonicalPortalPlatformSlug(decodeURIComponent(match[1]!))
  return canonical && canonical !== match[1] ? `/portal/analytics/${canonical}${match[2]}` : path
}
