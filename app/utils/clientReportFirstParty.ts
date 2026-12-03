/**
 * View model for the "Website shoppers & campaign attribution" report section.
 * Shared by the live portal report and the printed PDF so both read the same
 * figures, labels and definitions. Pure: no IO, no Vue.
 *
 * Unavailable figures stay unavailable ("Not available" plus the reason).
 * They are never rendered as 0.
 */
import type { FirstPartyActivityReport, FirstPartyCampaignRow } from '~~/server/utils/reporting/firstPartyActivity'

export type { FirstPartyActivityReport }

export interface FirstPartyTile {
  key: string
  label: string
  value: string
  detail: string
}

export interface FirstPartyShareRow {
  key: string
  label: string
  value: string
  share: number | null
  shareLabel: string
  detail: string
}

export interface FirstPartyFunnelRow {
  key: string
  label: string
  value: string
  source: 'Website tag' | 'Lead intake'
  definition: string
}

export interface FirstPartyCampaignView {
  campaign: string
  sourceMedium: string
  sessions: string
  pageViews: string
}

export interface Customer360Row {
  key: string
  label: string
  value: string
  scope: 'Lifetime' | 'This period'
  definition: string
}

export interface FirstPartyViewModel {
  status: 'available' | 'partial' | 'unavailable'
  statusLabel: string
  coverageNote: string | null
  coveredRange: string | null
  timezone: string
  behaviour: NonNullable<NonNullable<FirstPartyActivityReport['campaignTagging']>['behaviour']>
  compactFunnel: boolean
  tiles: FirstPartyTile[]
  tagging: FirstPartyShareRow[]
  taggingNote: string | null
  sources: FirstPartyShareRow[]
  campaigns: FirstPartyCampaignView[]
  funnel: FirstPartyFunnelRow[]
  funnelNote: string | null
  customer360: {
    enabled: boolean
    rows: Customer360Row[]
    note: string | null
  }
  footnotes: string[]
}

export const NOT_AVAILABLE = 'Not available'

const intFormat = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
function int(value: number | null | undefined): string {
  return value == null ? NOT_AVAILABLE : intFormat.format(value)
}

function pct(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null
}

function pctLabel(share: number | null): string {
  return share == null ? '' : `${share.toLocaleString('en-AU', { maximumFractionDigits: 1 })}%`
}

function duration(seconds: number | null): string {
  if (seconds == null) return NOT_AVAILABLE
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`
}

const shortDate = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
function day(iso: string): string {
  return shortDate.format(new Date(`${iso}T00:00:00Z`))
}

/** Unexpanded ad-platform macros such as `{campaignname}` mean the tracking template is broken. */
/**
 * Ad-platform URL macros that reached the site unexpanded: Google ValueTrack
 * ({campaignname}), Meta dynamic parameters ({{campaign.name}}) and TikTok
 * macros (__CAMPAIGN_NAME__).
 */
export function isUnresolvedTemplate(value: string): boolean {
  const v = value.trim()
  return /^\{[^{}]+\}$/.test(v) || /^\{\{[^{}]+\}\}$/.test(v) || /^__[A-Z0-9_]+__$/.test(v)
}

// Internal, non-advertising sources (CRM / dealer email tooling) that tag links
// with UTMs. They are not campaigns the client paid for, so the client-facing
// campaigns table omits them. Visits still count in every site-wide total.
const INTERNAL_CAMPAIGNS = new Set(['crm_leads'])
const INTERNAL_SOURCES = new Set(['pulsar'])

export function isInternalCampaignSource(row: { campaign: string, source?: string | null }): boolean {
  return INTERNAL_CAMPAIGNS.has(row.campaign.trim().toLowerCase())
    || INTERNAL_SOURCES.has((row.source ?? '').trim().toLowerCase())
}

/**
 * Client-facing tagged-campaign rows. Shows only what resolves: internal
 * sources are dropped, tracking templates are shown under the synced campaign
 * name when the click carried a matching campaign ID, and templates that never
 * resolved are omitted entirely (no placeholder row). Site-wide totals are not
 * affected — this only shapes the campaigns table.
 */
export function buildCampaignRows(rows: FirstPartyCampaignRow[]): FirstPartyCampaignView[] {
  const merged = new Map<string, { campaign: string, sourceMedium: string, sessions: number, pageViews: number }>()
  for (const row of rows) {
    if (isInternalCampaignSource(row)) continue
    const template = isUnresolvedTemplate(row.campaign)
    if (template && !row.resolvedName) continue
    const campaign = template ? row.resolvedName! : row.campaign
    const sourceMedium = [row.source, row.medium].filter(Boolean).join(' / ') || 'Not tagged'
    const key = `${campaign}\u0000${sourceMedium}`
    const existing = merged.get(key)
    if (existing) {
      existing.sessions += row.sessions || 0
      existing.pageViews += row.pageViews || 0
    } else {
      merged.set(key, { campaign, sourceMedium, sessions: row.sessions || 0, pageViews: row.pageViews || 0 })
    }
  }
  return [...merged.values()]
    .sort((a, b) => b.sessions - a.sessions || a.campaign.localeCompare(b.campaign))
    .map(row => ({ ...row, sessions: int(row.sessions), pageViews: int(row.pageViews) }))
}

const STATUS_LABEL: Record<FirstPartyActivityReport['coverage']['status'], string> = {
  available: 'Full period',
  partial: 'Part of period',
  before_tracking: 'Before website tracking started',
  outside_retention: 'Outside the retention window',
  not_installed: 'Website tag not reporting',
  future: 'Period not started'
}

export const FIRST_PARTY_DEFINITIONS = {
  visitors: 'Distinct browsers seen by the XeroFlow website tag (first-party cookie). One person on two devices counts twice.',
  sessions: 'Visits. A new visit starts after 30 minutes without activity unless the site is configured otherwise.',
  pageViews: 'Pages loaded on the dealer website, with bot and crawler traffic removed.',
  vehicleViews: 'Vehicle detail pages viewed.',
  engaged: 'Visits with measured active time on the page; the time shown is the average for those visits.',
  phoneClicks: 'Taps or clicks on a phone number link. Not every tap becomes a call.',
  utm: 'Page views whose address carried campaign tags (utm_source or utm_campaign).',
  clickId: 'Page views whose address carried an ad-platform click ID (Google gclid/gbraid/wbraid, Meta fbclid, TikTok, Microsoft or LinkedIn).',
  overlap: 'Page views carrying both. These are counted once in "Tagged by either".',
  either: 'Page views carrying a campaign tag, a click ID or both, counted once.',
  firstTouch: 'Where each visit came from, using the first page of the visit.',
  formSubmits: 'Every website form submit the tag saw, including service, finance and search forms. A submit is not a confirmed enquiry.',
  contactSubmits: 'Form submits that contained an email or phone field when submitted, so they could become an enquiry. Multi-step forms that ask for contact details on an earlier step are not counted here.',
  browserSuccess: 'Success signals the website or its form provider sent from the browser after a form completed. These are reported by the browser and not yet confirmed by a received lead.',
  received: 'Enquiries XeroFlow received from a connected lead source and shows in this portal, excluding test leads. Repeat deliveries of the same enquiry from a source are counted once; separate submissions by the same person count separately.',
  campaignAttributed: 'Received enquiries that carry campaign evidence: an ad-platform campaign, a click ID or UTM tags on the enquiry, or a matched website visit that carried them. Each enquiry is counted once.',
  browserLinked: 'Received enquiries matched to the website visit that submitted them.',
  lifetimeProfiles: 'Privacy-preserving Customer 360 profiles built for this dealership since it was switched on. This is the whole pool, not this period.',
  activeProfiles: 'Customer 360 profiles with any recorded signal in this period.',
  consentEligible: 'Profiles active in this period whose latest recorded marketing consent is granted and that are not suppressed. Only these can be used for marketing audiences.',
  leadLinkedProfiles: 'Profiles linked to an enquiry received in this period.'
} as const

export function buildFirstPartyViewModel(report: FirstPartyActivityReport): FirstPartyViewModel {
  const cov = report.coverage
  const observable = cov.status === 'available' || cov.status === 'partial'
  const status: FirstPartyViewModel['status'] = cov.status === 'available' ? 'available' : cov.status === 'partial' ? 'partial' : 'unavailable'
  const coveredRange = observable && cov.coveredStart && cov.coveredEnd
    ? `${day(cov.coveredStart)} – ${day(cov.coveredEnd)} (${cov.coveredDays} of ${cov.periodDays} days)`
    : null

  const s = report.shopper
  const tiles: FirstPartyTile[] = s
    ? [
        { key: 'visitors', label: 'Website visitors', value: int(s.visitors), detail: `${int(s.sessions)} visits` },
        { key: 'pageViews', label: 'Page views', value: int(s.pageViews), detail: s.botPageViewsExcluded ? `${int(s.botPageViewsExcluded)} bot page views removed` : 'No bot page views detected' },
        { key: 'vehicleViews', label: 'Vehicle views', value: int(s.vehicleViews), detail: `${int(s.returnToVehicle)} returns to a vehicle · ${int(s.vehicleComparisons)} comparisons` },
        { key: 'engaged', label: 'Engaged visits', value: int(s.engagedSessions), detail: s.avgEngagedSeconds == null ? 'No active time measured' : `${duration(s.avgEngagedSeconds)} average active time` },
        { key: 'phoneClicks', label: 'Phone number taps', value: int(s.phoneClicks), detail: 'Website phone links' }
      ]
    : []

  const t = report.campaignTagging
  const tagging: FirstPartyShareRow[] = t
    ? [
        { key: 'utm', label: 'Campaign tags (UTM)', value: int(t.withUtm), share: pct(t.withUtm, t.pageViews), shareLabel: pctLabel(pct(t.withUtm, t.pageViews)), detail: FIRST_PARTY_DEFINITIONS.utm },
        { key: 'clickId', label: 'Ad click IDs', value: int(t.withClickId), share: pct(t.withClickId, t.pageViews), shareLabel: pctLabel(pct(t.withClickId, t.pageViews)), detail: FIRST_PARTY_DEFINITIONS.clickId },
        { key: 'overlap', label: 'Both (overlap)', value: int(t.withBoth), share: pct(t.withBoth, t.pageViews), shareLabel: pctLabel(pct(t.withBoth, t.pageViews)), detail: FIRST_PARTY_DEFINITIONS.overlap },
        { key: 'either', label: 'Tagged by either', value: int(t.withEither), share: pct(t.withEither, t.pageViews), shareLabel: pctLabel(pct(t.withEither, t.pageViews)), detail: FIRST_PARTY_DEFINITIONS.either }
      ]
    : []
  const taggingNote = t
    ? `Shares are of ${int(t.pageViews)} page views. ${int(t.campaignTaggedSessions)} of ${int(t.sessions)} visits (${pctLabel(pct(t.campaignTaggedSessions, t.sessions)) || '0%'}) started on a tagged page. UTM and click-ID counts overlap, so they are not added together.`
    : null

  const sources: FirstPartyShareRow[] = t
    ? [
        ...t.topSources.map((row, index) => ({
          key: `source-${index}`,
          label: row.label,
          value: int(row.sessions),
          share: pct(row.sessions, t.sessions),
          shareLabel: pctLabel(pct(row.sessions, t.sessions)),
          detail: row.kind === 'utm' ? 'UTM source / medium' : row.kind === 'click_id' ? 'Click ID only' : row.kind === 'referral' ? 'Referring site' : 'No source recorded'
        })),
        ...(t.otherSourceSessions > 0
          ? [{ key: 'source-other', label: 'All other sources', value: int(t.otherSourceSessions), share: pct(t.otherSourceSessions, t.sessions), shareLabel: pctLabel(pct(t.otherSourceSessions, t.sessions)), detail: 'Combined' }]
          : [])
      ]
    : []

  const campaigns: FirstPartyCampaignView[] = t ? buildCampaignRows(t.topCampaigns) : []
  const e = report.enquiries
  const leadValue = (value: number | null) => (e.leadIntake === 'connected' ? int(value) : NOT_AVAILABLE)
  const funnel: FirstPartyFunnelRow[] = [
    { key: 'formSubmits', label: 'Website form submits', value: int(e.formSubmits), source: 'Website tag', definition: FIRST_PARTY_DEFINITIONS.formSubmits },
    { key: 'contactSubmits', label: 'Contact-form submits', value: int(e.contactFormSubmits), source: 'Website tag', definition: FIRST_PARTY_DEFINITIONS.contactSubmits },
    { key: 'browserSuccess', label: 'Browser-reported successes', value: int(e.browserReportedSuccesses), source: 'Website tag', definition: FIRST_PARTY_DEFINITIONS.browserSuccess },
    { key: 'received', label: 'Received enquiries', value: leadValue(e.receivedLeads), source: 'Lead intake', definition: FIRST_PARTY_DEFINITIONS.received },
    { key: 'campaignAttributed', label: 'Campaign-attributed enquiries', value: leadValue(e.campaignAttributedLeads), source: 'Lead intake', definition: FIRST_PARTY_DEFINITIONS.campaignAttributed },
    { key: 'browserLinked', label: 'Enquiries linked to a website visit', value: leadValue(e.browserLinkedLeads), source: 'Lead intake', definition: FIRST_PARTY_DEFINITIONS.browserLinked }
  ]
  const funnelNotes = [
    !observable ? 'Website-tag figures are not available for this period.' : null,
    e.note
  ].filter(Boolean)

  const c = report.customer360
  const customer360 = c.status === 'enabled'
    ? {
        enabled: true,
        rows: [
          { key: 'lifetime', label: 'Customer 360 profiles', value: int(c.lifetimeProfiles), scope: 'Lifetime' as const, definition: FIRST_PARTY_DEFINITIONS.lifetimeProfiles },
          { key: 'active', label: 'Active profiles', value: int(c.periodActiveProfiles), scope: 'This period' as const, definition: FIRST_PARTY_DEFINITIONS.activeProfiles },
          { key: 'eligible', label: 'Consent-eligible profiles', value: int(c.periodConsentEligibleProfiles), scope: 'This period' as const, definition: FIRST_PARTY_DEFINITIONS.consentEligible },
          { key: 'leadLinked', label: 'Profiles linked to an enquiry', value: int(c.periodLeadLinkedProfiles), scope: 'This period' as const, definition: FIRST_PARTY_DEFINITIONS.leadLinkedProfiles }
        ],
        note: c.note
      }
    : { enabled: false, rows: [], note: c.note }

  const footnotes = [
    `All figures use local days in ${report.timezone}. Website figures come from the XeroFlow first-party tag on this dealer's own website; bot and crawler traffic is removed.`,
    'Website-tag counts and received enquiries come from different systems and are shown side by side. They should not be added together.'
  ]

  return {
    status,
    statusLabel: cov.inProgress ? 'Period in progress' : STATUS_LABEL[cov.status],
    coverageNote: cov.note,
    coveredRange,
    timezone: report.timezone,
    compactFunnel: e.leadIntake !== 'connected',
    behaviour: t?.behaviour ?? [],
    tiles,
    tagging,
    taggingNote,
    sources,
    campaigns,
    funnel,
    funnelNote: funnelNotes.length ? funnelNotes.join(' ') : null,
    customer360,
    footnotes
  }
}

/**
 * True when the section has at least one figure a client should see. The
 * client PDF omits the whole section otherwise (e.g. tag not installed and no
 * lead source connected), instead of printing a page of "Not available".
 */
export function hasClientFacingFirstPartyData(model: FirstPartyViewModel): boolean {
  return model.status !== 'unavailable'
    || model.funnel.some(row => row.value !== NOT_AVAILABLE)
    || model.customer360.enabled
}
