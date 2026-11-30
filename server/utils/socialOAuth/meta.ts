// server/utils/socialOAuth/meta.ts
// Meta (Facebook + Instagram) OAuth helpers for the publishing/inbox connection (social_accounts).
// Pure functions (buildMetaAuthUrl, mapPagesToAccountRows) + injected-fetch Graph calls
// (listManagedPages, subscribePageWebhook) so everything is unit-testable.
import type { AccountRow } from './store'

const GRAPH = 'https://graph.facebook.com/v25.0'

// Page + IG comment/publish/insights scopes — all standard (NO App Review; App Review is DMs/mentions,
// Slice 2d). FB post/page insights ride `pages_read_engagement` (already present); IG insights need
// `instagram_manage_insights` (added for Slice 3 reporting → operators reconnect once to collect).
export const META_D2_SCOPES = [
  'pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'pages_manage_engagement',
  'pages_manage_metadata', 'instagram_basic', 'instagram_content_publish',
  'instagram_manage_comments', 'instagram_manage_insights',
  'business_management',
]

// Slice 2d messaging scopes — gated behind Meta App Review. NEVER added to the live OAuth request
// until the app is approved (an unapproved scope can break the consent dialog that publishing +
// comments rely on today). The operator flips SOCIAL_DM_ENABLED post-approval and reconnects.
export const META_MESSAGING_SCOPES = [
  'pages_messaging', 'instagram_manage_messages',
]

// Page posts, comments, ratings, and their user identity fields require Advanced Access for a
// multi-tenant production app. Keep this independent from messaging so either Meta review can be
// approved and released without coupling the other consent surface.
export const META_USER_CONTENT_SCOPES = ['pages_read_user_content']

/** True only when the operator has explicitly enabled the App-Review-gated DM/mention channels. */
export function isSocialDmEnabled(): boolean {
  return process.env.SOCIAL_DM_ENABLED === 'true'
}

export function isSocialUserContentEnabled(): boolean {
  return process.env.SOCIAL_USER_CONTENT_ENABLED === 'true'
}

/** Scopes to request at connect: the base set, plus messaging only when DM channels are enabled. */
export function metaScopeSet(
  includeMessaging = false,
  includeUserContent = isSocialUserContentEnabled()
): string {
  return [
    ...META_D2_SCOPES,
    ...(includeUserContent ? META_USER_CONTENT_SCOPES : []),
    ...(includeMessaging ? META_MESSAGING_SCOPES : [])
  ].join(',')
}

/** Webhook fields to subscribe a Page to: comments always; mentions + DMs only when enabled. */
export function metaSubscribedFields(includeMessaging = false): string {
  return includeMessaging ? 'feed,mention,messages' : 'feed'
}

export function buildMetaAuthUrl(
  appId: string,
  redirectUri: string,
  state: string,
  includeMessaging = false,
  includeUserContent = isSocialUserContentEnabled()
): string {
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    state,
    scope: metaScopeSet(includeMessaging, includeUserContent),
    response_type: 'code'
  })
  return `https://www.facebook.com/v25.0/dialog/oauth?${params.toString()}`
}

export interface ManagedPage {
  id: string
  name: string
  accessToken: string
  category?: string
  igId?: string
  igUsername?: string
  /** Actual token inspection, scoped to this Page; absent evidence clears old reconnect claims. */
  grantedScopes?: string[]
}

/** Pure: a managed Page → its social_accounts rows (a facebook row, plus an instagram row if linked). */
export function mapPagesToAccountRows(page: ManagedPage, expiresAt: string | null): AccountRow[] {
  const rows: AccountRow[] = [{
    platform: 'facebook',
    platform_account_id: page.id,
    account_name: page.name,
    access_token: page.accessToken,
    token_expires_at: expiresAt,
    metadata: { grantedScopes: page.grantedScopes ?? [], webhook_subscribed: false, page_category: page.category ?? null, linked_ig_id: page.igId ?? null },
  }]
  if (page.igId) {
    rows.push({
      platform: 'instagram',
      platform_account_id: page.igId,
      account_name: page.igUsername || page.name,
      access_token: page.accessToken,
      token_expires_at: expiresAt,
      metadata: { grantedScopes: page.grantedScopes ?? [], webhook_subscribed: false, via_page_id: page.id },
    })
  }
  return rows
}

type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any>; text: () => Promise<string> }>

async function graphJson(f: FetchLike, url: string, init?: any): Promise<any> {
  const res = await f(url, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.error) {
    throw new Error(`Meta Graph ${res.status}: ${data?.error?.message || 'request failed'}`)
  }
  return data
}

/** GET /me/accounts with page tokens + linked IG. Returns the managed Pages. */
export async function listManagedPages(userToken: string, f: FetchLike = fetch as any): Promise<ManagedPage[]> {
  const fields = 'id,name,access_token,category,instagram_business_account{id,username}'
  const url = `${GRAPH}/me/accounts?fields=${encodeURIComponent(fields)}&limit=100&access_token=${encodeURIComponent(userToken)}`
  const data = await graphJson(f, url)
  return (data.data || []).map((p: any): ManagedPage => ({
    id: p.id, name: p.name, accessToken: p.access_token, category: p.category,
    igId: p.instagram_business_account?.id, igUsername: p.instagram_business_account?.username,
  }))
}

/** Inspect the actual user grant before discarding that token. Requested scopes are never evidence.
 * A present granted entry with omitted target_ids means all Pages; missing entries stay blocked.
 */
export async function attachMetaGrantedScopes(pages: ManagedPage[], userToken: string, appId: string, appSecret: string, f: FetchLike = fetch as any): Promise<ManagedPage[]> {
  let data: any = null
  try {
    const inspected = await graphJson(f, `${GRAPH}/debug_token?input_token=${encodeURIComponent(userToken)}`, {
      headers: { Authorization: `Bearer ${appId}|${appSecret}` }, signal: AbortSignal.timeout(10_000)
    })
    if (inspected?.data?.is_valid === true && String(inspected.data.app_id) === appId) data = inspected.data
  } catch { /* Unknown grant is stored as empty, never inherited on reconnect. */ }
  const granted = new Set<string>(Array.isArray(data?.scopes) ? data.scopes.filter((s: unknown) => typeof s === 'string') : [])
  const granular = Array.isArray(data?.granular_scopes) ? data.granular_scopes : []
  return pages.map(page => ({ ...page, grantedScopes: [...granted].filter(scope => granular.some((entry: any) =>
    entry.scope === scope && (!Object.prototype.hasOwnProperty.call(entry, 'target_ids') || (Array.isArray(entry.target_ids) && entry.target_ids.includes(page.id))))) }))
}

export interface PageWebhookSubscription {
  ok: boolean
  error?: string
  /** Field set this app holds on the Page after the call (when known). */
  fields?: string[]
  /** Requested fields Meta did not grant (e.g. leadgen without leads_retrieval). */
  missingFields?: string[]
  partial?: boolean
  /** True when nothing was changed and the call can be retried safely. */
  retryable?: boolean
}

function splitFields(value: unknown): string[] {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',')
  return list.map(x => String(x).trim()).filter(Boolean)
}

/**
 * Subscribe the Page to webhook fields so engagement pushes to /api/webhooks/social/meta and
 * instant-form leads push to /api/leads/webhook/meta. Non-throwing.
 *
 * Meta REPLACES the app's field set on every subscribed_apps POST, so this reads the app's
 * current fields first and only ever ADDS: existing fields (including a working `leadgen`)
 * are never removed. `leadgen` is always requested; if the Page token cannot grant it, the
 * call falls back to existing + engagement fields and reports a partial grant. If the current
 * fields cannot be read, no POST is made (retryable). The result is verified by readback.
 * `fields` defaults to `feed` plus `mention,messages` when SOCIAL_DM_ENABLED. The app is identified
 * via GET /app with the Page token unless `appId` is passed.
 */
export async function subscribePageWebhook(
  pageId: string, pageToken: string, f: FetchLike = fetch as any,
  fields: string = metaSubscribedFields(isSocialDmEnabled()),
  // Resolved from the Page token (GET /app) when not supplied.
  appId?: string,
): Promise<PageWebhookSubscription> {
  const token = encodeURIComponent(pageToken)
  const timed = <T>(p: Promise<T>, label: string) => Promise.race([
    p,
    // Cap each call: subscription is non-critical to the connection, and a slow Graph
    // response must not stall /complete into a 524. The caller records the failure.
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), 15_000)),
  ])
  // Current fields held by this app on the Page. Meta REPLACES the field set on POST, so a
  // POST without knowing them could silently drop fields: if the lookup fails, make no change.
  const readFields = async (): Promise<string[]> => {
    const resolvedAppId = appId
      || String((await timed(graphJson(f, `${GRAPH}/app?access_token=${token}`), 'app lookup'))?.id ?? '')
    if (!resolvedAppId) throw new Error('could not resolve the Meta app for this Page token')
    const current = await timed(graphJson(f, `${GRAPH}/${pageId}/subscribed_apps?access_token=${token}`), 'subscription lookup')
    const mine = (Array.isArray(current?.data) ? current.data : []).find((app: any) => String(app?.id) === resolvedAppId)
    return splitFields(mine?.subscribed_fields)
  }
  let existing: string[]
  try {
    existing = await readFields()
  } catch (e: any) {
    return { ok: false, retryable: true, error: `webhook subscription unchanged; current fields unreadable: ${String(e?.message ?? e)}` }
  }
  try {
    const requested = splitFields(fields)
    const union = (...sets: string[][]) => [...new Set(sets.flat())]
    const post = (set: string[]) => timed(graphJson(f,
      `${GRAPH}/${pageId}/subscribed_apps?subscribed_fields=${encodeURIComponent(set.join(','))}&access_token=${token}`,
      { method: 'POST' }), 'webhook subscribe')
    // Readback: report what Meta actually holds, not what was requested.
    const verify = async (expected: string[]): Promise<PageWebhookSubscription | null> => {
      let held: string[]
      try {
        held = await readFields()
      } catch (e: any) {
        return { ok: false, retryable: true, error: `webhook subscription could not be verified: ${String(e?.message ?? e)}` }
      }
      const missing = expected.filter(x => !held.includes(x))
      const lost = existing.filter(x => !held.includes(x))
      if (lost.length) return { ok: false, fields: held, error: `webhook subscription lost existing fields: ${lost.join(', ')}` }
      return missing.length ? { ok: false, fields: held, missingFields: missing, error: `webhook subscription missing ${missing.join(', ')} after update` } : null
    }

    const full = union(existing, requested, ['leadgen'])
    try {
      await post(full)
      return (await verify(full)) ?? { ok: true, fields: full, missingFields: [] }
    } catch (fullError: any) {
      // Fallback keeps everything already granted plus the engagement fields.
      const reduced = union(existing, requested)
      if (reduced.length === full.length) {
        return { ok: false, error: String(fullError?.message ?? fullError) }
      }
      await post(reduced)
      const failed = await verify(reduced)
      if (failed) return failed
      const missingFields = full.filter(x => !reduced.includes(x))
      return {
        ok: true,
        partial: true,
        fields: reduced,
        missingFields,
        error: `Subscribed without ${missingFields.join(', ')}: ${String(fullError?.message ?? fullError)}`
      }
    }
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}
