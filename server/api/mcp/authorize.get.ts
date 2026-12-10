import { captureMcpPageStudioLogin } from '~~/server/utils/ai/mcp/pageStudioLogin'
// server/api/mcp/authorize.get.ts
// MCP Server Phase 1 — the "reuse app identity" point (mcp-server-phase1 spec §3, TODO A). The MCP Worker
// redirects the browser here to authenticate the user against XeroFlow's OWN login. If logged in, we mint a
// short-lived HMAC assertion of their userId and redirect back to the Worker's callback; if not, we bounce
// to sign-in and return here. So the MCP user == the in-app user, with no separate identity store.
//
// Open-redirect guard: redirect_uri must match MCP_WORKER_ORIGIN (never hand a valid assertion to an
// arbitrary host). HARD-gated by MCP_SERVER_ENABLED.
//
// Consent is explicit: an unconsented request renders the consent screen (read-only vs read+write); the
// chosen scope (mcp:read, optionally mcp:write) is signed INTO the assertion so the Worker mints exactly it.
import { defineEventHandler, getQuery, sendRedirect, createError, setResponseHeader, setResponseStatus, type H3Event } from 'h3'
import { requireAuth } from '~~/server/utils/auth'
import { requireClientAuth, type ServerClientUser } from '~~/server/utils/clientAuth'
import { digestMcpOAuthState, signMcpAssertion } from '~~/server/utils/ai/mcp/assertion'
import { buildConsentHtml } from '~~/server/utils/ai/mcp/consent'

function denyPortalReporting(event: H3Event) {
  setResponseStatus(event, 403)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Content-Type', 'text/html; charset=utf-8')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reporting access unavailable — XeroFlow</title></head>
<body><main><h1>Reporting access unavailable</h1>
<p>Contact your account manager to check your Client Portal analytics access.</p></main></body></html>`
}

export default defineEventHandler(async (event) => {
  if (process.env.MCP_SERVER_ENABLED !== 'true') {
    throw createError({ statusCode: 503, statusMessage: 'MCP server disabled' })
  }

  const query = getQuery(event)
  const redirectUri = String(query.redirect_uri || '')
  const state = String(query.state || '')
  if (!redirectUri) throw createError({ statusCode: 400, statusMessage: 'redirect_uri required' })

  // Authenticate against the app's existing session. Not logged in → sign-in, then back here.
  let user: Awaited<ReturnType<typeof requireAuth>> | undefined
  let client: ServerClientUser | undefined
  try {
    user = await requireAuth(event)
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode !== 401) throw error
    try {
      client = await requireClientAuth(event, { reporting: true })
    } catch (portalError) {
      const status = (portalError as { statusCode?: number }).statusCode
      if (status === 403) return denyPortalReporting(event)
      if (status !== 401) throw portalError
      const login = query.login_hint === 'client' ? '/portal/login' : '/sign-in'
      return sendRedirect(event, `${login}?redirect=${encodeURIComponent(event.path)}`, 302)
    }
  }

  const secret = process.env.MCP_HANDSHAKE_SECRET
  if (!secret) throw createError({ statusCode: 503, statusMessage: 'MCP_HANDSHAKE_SECRET not configured' })

  // Open-redirect guard: only ever redirect back to our own MCP Worker.
  let dest: URL
  try {
    dest = new URL(redirectUri)
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'invalid redirect_uri' })
  }
  const allowedOrigin = process.env.MCP_WORKER_ORIGIN
  if (!allowedOrigin || dest.origin !== allowedOrigin) {
    throw createError({ statusCode: 400, statusMessage: 'redirect_uri not allowed' })
  }

  // Consent is the ONLY way scope is granted, and it is NOT forgeable via query params. We mint two
  // short-lived, scope-BOUND assertions (the granted scope is signed INTO each via HMAC) and embed one
  // behind each consent button — the read-only button carries an mcp:read assertion, the read+write button
  // an mcp:read+mcp:write one. The user's click selects which scoped assertion is handed to the Worker.
  // A crafted link can neither skip this screen nor pre-elevate to mcp:write: it cannot forge an assertion,
  // and scope is never derived from a raw `write`/`consent` query param. (Closes the self-elevation defect.)
  // Both assertions are bound to this exact OAuth request: a captured assertion cannot complete a
  // different client's authorization, and only a bound assertion carries the original Studio login.
  const stateHash = await digestMcpOAuthState(state)
  const ttlSec = 300
  const cancelUrl = new URL(dest)
  cancelUrl.searchParams.set('state', state)
  cancelUrl.searchParams.set('error', 'access_denied')
  const allowUrl = new URL(dest)
  allowUrl.searchParams.set('state', state)

  if (client) {
    if (client.permissions.canViewAnalytics !== true || client.email.toLowerCase().endsWith('@portal-access.local')) {
      return denyPortalReporting(event)
    }
    setResponseHeader(event, 'Cache-Control', 'no-store')
    setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
    const assertion = await signMcpAssertion(client.id, secret, { scope: ['mcp:read'], principalType: 'client_user', ttlSec, stateHash })
    allowUrl.searchParams.set('assertion', assertion)
    return buildConsentHtml({
      userName: client.name || client.email,
      clientName: client.clientName,
      allowUrl: allowUrl.toString(),
      cancelUrl: cancelUrl.toString()
    })
  }

  if (!user) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  const pageStudioLogin = await captureMcpPageStudioLogin(event, user.id)
  const [readAssertion, writeAssertion] = await Promise.all([
    signMcpAssertion(user.id, secret, { scope: ['mcp:read'], ttlSec, stateHash, pageStudioLogin }),
    signMcpAssertion(user.id, secret, { scope: ['mcp:read', 'mcp:write'], ttlSec, stateHash, pageStudioLogin })
  ])
  allowUrl.searchParams.set('assertion', readAssertion)
  const allowWriteUrl = new URL(dest)
  allowWriteUrl.searchParams.set('state', state)
  allowWriteUrl.searchParams.set('assertion', writeAssertion)
  return buildConsentHtml({
    userName: user.name || user.email || 'your account',
    allowUrl: allowUrl.toString(),
    allowWriteUrl: allowWriteUrl.toString(),
    cancelUrl: cancelUrl.toString()
  })
})
