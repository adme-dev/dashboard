// server/api/internal/mcp/exchange.post.ts
// MCP Server Phase 1 (TODO A) — the Worker's OAuth /callback posts the app-issued assertion here to
// resolve it to a userId before completing the OAuth grant. Verification (HMAC + expiry) is single-sourced
// in assertion.ts (tested), so the Worker never does crypto itself. Auth: x-mcp-secret == MCP_INTERNAL_SECRET.
// HARD-gated by MCP_SERVER_ENABLED.
import { defineEventHandler, getHeader, readBody, createError } from 'h3'
import { digestMcpOAuthState, verifyMcpAssertion } from '~~/server/utils/ai/mcp/assertion'
import { resolveGodModeAuthority } from '~~/server/utils/godMode/authority'

export default defineEventHandler(async (event) => {
  if (process.env.MCP_SERVER_ENABLED !== 'true') {
    throw createError({ statusCode: 503, statusMessage: 'MCP server disabled' })
  }
  // Always require the shared secret (no dev bypass — that was a fail-open gate in non-prod builds).
  const expectedSecret = process.env.MCP_INTERNAL_SECRET
  const secret = getHeader(event, 'x-mcp-secret')
  if (!expectedSecret || secret !== expectedSecret) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  const hs = process.env.MCP_HANDSHAKE_SECRET
  if (!hs) throw createError({ statusCode: 503, statusMessage: 'MCP_HANDSHAKE_SECRET not configured' })

  const body = await readBody<{ assertion?: string, state?: unknown, supportsClientPrincipal?: boolean }>(event).catch(() => null)
  const verified = await verifyMcpAssertion(body?.assertion || '', hs)
  if (!verified) throw createError({ statusCode: 401, statusMessage: 'Invalid or expired assertion' })

  // An assertion completes only the exact OAuth request it was consented for. Unbound assertions,
  // a missing forwarded state or a different state are refused (no unbound or legacy window); a
  // connection in flight during the Pages-first rollout simply reconnects. Stored grants never exchange.
  if (!verified.stateHash || typeof body?.state !== 'string'
    || await digestMcpOAuthState(body.state) !== verified.stateHash) {
    throw createError({ statusCode: 401, statusMessage: 'Assertion does not match this authorization request' })
  }
  if (verified.principalType === 'client_user') {
    // Older Workers only understand staff props and cannot safely receive this subject.
    if (body?.supportsClientPrincipal !== true) throw createError({ statusCode: 403, statusMessage: 'Worker does not support client portal access' })
    return { userId: verified.uid, scope: ['mcp:read'], principalType: verified.principalType, godMode: false }
  }
  const pageStudioLogin = verified.pageStudioLogin

  // The OAuth assertion carries identity + consented scope only. Resolve owner authority here from the
  // verified subject; a client-provided role/God-mode bit is never accepted by this exchange.
  const authority = await resolveGodModeAuthority(event, verified.uid)
  return { userId: verified.uid, scope: verified.scope, principalType: verified.principalType, godMode: authority.active, ...(pageStudioLogin ? { pageStudioLogin } : {}) }
})
