/**
 * Meta reach / link clicks / landing-page views for the printed client report.
 *
 * Reuses the portal Meta Ads view loader (`/api/portal/analytics/meta-campaign-detail`)
 * and reduces its rows to print figures. A figure is returned only when the live
 * Meta read is complete for the period; otherwise it is null and the print pack
 * omits it rather than printing a partial or placeholder value.
 */

export interface MetaDetailPayload {
  columns: string[]
  rows: Array<Array<number | string | null>>
  incomplete?: boolean
  liveDetailUnavailable?: boolean
  currency?: string | null
}

export interface MetaEngagementFigures {
  reach: number | null
  linkClicks: number | null
  landingPageViews: number | null
  costPerLandingPageView: number | null
  currency: string | null
}

export interface MetaEngagementSources {
  selectedAccount: MetaDetailPayload | null
  previousAccount: MetaDetailPayload | null
  selectedCampaign: MetaDetailPayload | null
}

export interface MetaEngagementAccount {
  name: string
  figures: MetaEngagementFigures
}

export interface MetaEngagement {
  selected: MetaEngagementFigures | null
  previous: MetaEngagementFigures | null
  accounts: MetaEngagementAccount[]
  campaigns: Record<string, MetaEngagementFigures>
}

function num(v: number | string | null | undefined): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function usable(payload: MetaDetailPayload | null | undefined): payload is MetaDetailPayload {
  return Boolean(payload && !payload.incomplete && !payload.liveDetailUnavailable && payload.rows?.length)
}

function figuresFromRows(columns: string[], rows: MetaDetailPayload['rows'], currency: string | null): MetaEngagementFigures {
  const idx = (name: string) => columns.indexOf(name)
  const sum = (name: string): number | null => {
    const i = idx(name)
    if (i < 0) return null
    let total = 0
    for (const r of rows) {
      const v = num(r[i])
      if (v == null) return null
      total += v
    }
    return total
  }
  // Period-unique reach is never summed across rows (accounts or scope windows).
  const reach = rows.length === 1 && idx('Period reach') >= 0 ? num(rows[0]![idx('Period reach')]) : null
  const spend = sum('Spend')
  const linkClicks = sum('Link clicks')
  const landingPageViews = sum('Landing page views')
  return {
    reach,
    linkClicks,
    landingPageViews,
    costPerLandingPageView: currency && spend != null && landingPageViews ? spend / landingPageViews : null,
    currency
  }
}

function totals(payload: MetaDetailPayload | null | undefined): MetaEngagementFigures | null {
  if (!usable(payload)) return null
  return figuresFromRows(payload.columns, payload.rows, payload.currency ?? null)
}

function accountsFrom(payload: MetaDetailPayload | null | undefined): MetaEngagementAccount[] {
  if (!usable(payload)) return []
  const nameIdx = payload.columns.indexOf('Account')
  if (nameIdx < 0) return []
  return payload.rows.flatMap((row) => {
    const name = String(row[nameIdx] ?? '').trim()
    if (!name) return []
    const figures = figuresFromRows(payload.columns, [row], payload.currency ?? null)
    return figures.reach == null ? [] : [{ name, figures }]
  })
}

export function buildMetaEngagement(sources: MetaEngagementSources): MetaEngagement | null {
  const selected = totals(sources.selectedAccount)
  const previous = totals(sources.previousAccount)
  const campaigns: Record<string, MetaEngagementFigures> = {}
  const campaignPayload = sources.selectedCampaign
  if (usable(campaignPayload)) {
    const nameIdx = campaignPayload.columns.indexOf('Campaign')
    if (nameIdx >= 0) {
      const byName = new Map<string, MetaDetailPayload['rows']>()
      for (const row of campaignPayload.rows) {
        const name = String(row[nameIdx] ?? '')
        if (!name) continue
        byName.set(name, [...(byName.get(name) ?? []), row])
      }
      for (const [name, rows] of byName) {
        campaigns[name] = figuresFromRows(campaignPayload.columns, rows, campaignPayload.currency ?? null)
      }
    }
  }
  const accounts = accountsFrom(sources.selectedAccount)
  if (!selected && !accounts.length && !Object.keys(campaigns).length) return null
  return { selected, previous, accounts, campaigns }
}

/** Selected/previous report windows from the stored Meta campaign report rows. */
export function metaReportWindows(meta: unknown): { selected: { startDate: string, endDate: string } | null, previous: { startDate: string, endDate: string } | null } {
  const rows = (meta as { rows?: Array<{ level?: string, period?: string, start?: string, end?: string, observedDays?: number }> } | null)?.rows ?? []
  const pick = (period: string) => {
    const r = rows.find(row => row.level === 'Total' && row.period === period && (row.observedDays ?? 0) > 0)
    return r?.start && r?.end ? { startDate: r.start, endDate: r.end } : null
  }
  return { selected: pick('Selected'), previous: pick('Previous period') }
}
