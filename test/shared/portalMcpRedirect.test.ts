import { describe, expect, it } from 'vitest'
import { normalizePortalRedirect } from '~~/shared/portalRedirect'

describe('Client Portal MCP login continuation', () => {
  it('preserves the exact OAuth query across the email and verification steps', () => {
    const path = '/api/mcp/authorize?redirect_uri=https%3A%2F%2Fmcp.example%2Fcallback&state=abc&login_hint=client'
    expect(normalizePortalRedirect(path)).toBe(path)
    expect(normalizePortalRedirect(normalizePortalRedirect(path))).toBe(path)
  })

  it.each(['//evil.example', 'https://evil.example', '/\\evil.example', '/%2f/evil.example', '/api/other', '/portal/../api/mcp/authorize'])('rejects %s', (path) => {
    expect(normalizePortalRedirect(path)).toBe('/portal')
  })
})
