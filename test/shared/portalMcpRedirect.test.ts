import { describe, expect, it, vi } from 'vitest'
import { normalizePortalRedirect } from '~~/shared/portalRedirect'

describe('Client Portal MCP login continuation', () => {
  it('admits the legacy staff login alias without replacing its OAuth continuation', async () => {
    const navigate = vi.fn()
    vi.stubGlobal('defineNuxtRouteMiddleware', (handler: unknown) => handler)
    vi.stubGlobal('useCookie', () => ({ value: undefined }))
    vi.stubGlobal('navigateTo', navigate)
    try {
      const middleware = (await import('~~/app/middleware/auth.global')).default
      const redirect = encodeURIComponent('/api/mcp/authorize?state=abc&login_hint=staff')
      const route = { path: '/sign-in', fullPath: `/sign-in?redirect=${redirect}` }
      await middleware(route as never, {} as never)
      expect(navigate).not.toHaveBeenCalled()
      await middleware({ path: '/sign-in/private', fullPath: '/sign-in/private' } as never, {} as never)
      expect(navigate).toHaveBeenCalledWith({ path: '/auth/login', query: { redirect: '/sign-in/private' } })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves the exact OAuth query across the email and verification steps', () => {
    const path = '/api/mcp/authorize?redirect_uri=https%3A%2F%2Fmcp.example%2Fcallback&state=abc&login_hint=client'
    expect(normalizePortalRedirect(path)).toBe(path)
    expect(normalizePortalRedirect(normalizePortalRedirect(path))).toBe(path)
  })

  it.each(['//evil.example', 'https://evil.example', '/\\evil.example', '/%2f/evil.example', '/api/other', '/portal/../api/mcp/authorize'])('rejects %s', (path) => {
    expect(normalizePortalRedirect(path)).toBe('/portal')
  })
})
