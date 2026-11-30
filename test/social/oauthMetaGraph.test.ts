import { describe, it, expect, vi } from 'vitest'
import { listManagedPages, subscribePageWebhook } from '~~/server/utils/socialOAuth/meta'

function fakeFetch(payload: any, ok = true, status = 200) {
  return vi.fn(async () => ({ ok, status, json: async () => payload, text: async () => JSON.stringify(payload) }))
}

describe('listManagedPages', () => {
  it('maps Graph /me/accounts into ManagedPage[] incl. linked IG', async () => {
    const f = fakeFetch({ data: [
      { id: 'P1', name: 'Acme', access_token: 'PT1', category: 'Brand',
        instagram_business_account: { id: 'IG1', username: 'acme_ig' } },
      { id: 'P2', name: 'Beta', access_token: 'PT2' },
    ] })
    const pages = await listManagedPages('USERTOKEN', f as any)
    expect(f).toHaveBeenCalledOnce()
    expect(pages).toHaveLength(2)
    expect(pages[0]).toMatchObject({ id: 'P1', name: 'Acme', accessToken: 'PT1', igId: 'IG1', igUsername: 'acme_ig' })
    expect(pages[1]).toMatchObject({ id: 'P2', accessToken: 'PT2' })
    expect(pages[1].igId).toBeUndefined()
  })
  it('returns [] when Graph returns no data', async () => {
    expect(await listManagedPages('T', fakeFetch({ data: [] }) as any)).toEqual([])
  })
  it('throws on a Graph error response', async () => {
    const f = fakeFetch({ error: { message: 'bad token' } }, false, 400)
    await expect(listManagedPages('T', f as any)).rejects.toThrow(/bad token/)
  })
})

describe('subscribePageWebhook', () => {
  // Stateful fake Graph: GET /app, GET/POST /{page}/subscribed_apps (POST replaces this app's
  // field set, as Meta does). `deny` lists fields whose POST fails; `ignore` fields are accepted
  // by the POST but not actually held (to prove readback verification).
  function graph(opts: { existing?: string[], appId?: string, deny?: string[], ignore?: string[], lookupFails?: boolean, postFails?: boolean } = {}) {
    const posts: string[][] = []
    const state = { held: [...(opts.existing ?? ['feed'])] }
    const f = vi.fn(async (url: string, init?: any) => {
      const u = new URL(url)
      const reply = (ok: boolean, body: any, status = ok ? 200 : 400) => ({ ok, status, json: async () => body, text: async () => JSON.stringify(body) })
      if (u.pathname.endsWith('/app')) return reply(true, { id: opts.appId ?? 'APP1' })
      if (init?.method === 'POST') {
        const fields = (u.searchParams.get('subscribed_fields') || '').split(',')
        posts.push(fields)
        if (opts.postFails) return reply(false, { error: { message: 'no perm' } }, 403)
        const denied = (opts.deny ?? []).filter(x => fields.includes(x))
        if (denied.length) return reply(false, { error: { message: `${denied.join(',')} requires leads_retrieval` } }, 403)
        state.held = fields.filter(x => !(opts.ignore ?? []).includes(x))
        return reply(true, { success: true })
      }
      if (opts.lookupFails) return reply(false, { error: { message: 'lookup failed' } }, 500)
      return reply(true, { data: [
        { id: 'OTHER', name: 'Other app', subscribed_fields: ['messages'] },
        { id: 'APP1', name: 'Dealership Analytics Tool', subscribed_fields: state.held }
      ] })
    })
    return { f, posts, state }
  }

  it('adds leadgen on reconnect, preserves every field this app already holds, and verifies by readback', async () => {
    const g = graph({ existing: ['feed', 'mention'] })
    const r = await subscribePageWebhook('P1', 'PT1', g.f as any, 'feed', 'APP1')
    expect(r).toMatchObject({ ok: true, fields: ['feed', 'mention', 'leadgen'], missingFields: [] })
    expect(g.posts).toEqual([['feed', 'mention', 'leadgen']])
    expect(g.state.held).toEqual(['feed', 'mention', 'leadgen'])
    // Another app's fields are never mixed in.
    expect(g.posts[0]).not.toContain('messages')
  })

  it('keeps a previously working leadgen subscription when re-subscribing', async () => {
    const g = graph({ existing: ['feed', 'leadgen'] })
    const r = await subscribePageWebhook('P1', 'PT1', g.f as any, 'feed', 'APP1')
    expect(r.ok).toBe(true)
    expect(g.state.held).toEqual(['feed', 'leadgen'])
  })

  it('never drops an existing leadgen when Meta rejects the subscription', async () => {
    const g = graph({ existing: ['feed', 'leadgen'], deny: ['leadgen'] })
    const r = await subscribePageWebhook('P1', 'PT1', g.f as any, 'feed', 'APP1')
    expect(r.ok).toBe(false)
    expect(g.posts.every(set => set.includes('leadgen'))).toBe(true)
    expect(g.state.held).toEqual(['feed', 'leadgen'])
  })

  it('reports a partial grant when the Page token cannot add leadgen, keeping existing fields', async () => {
    const g = graph({ existing: ['feed', 'mention'], deny: ['leadgen'] })
    const r = await subscribePageWebhook('P1', 'PT1', g.f as any, 'feed', 'APP1')
    expect(r).toMatchObject({ ok: true, partial: true, fields: ['feed', 'mention'], missingFields: ['leadgen'] })
    expect(r.error).toMatch(/without leadgen.*leads_retrieval/)
    expect(g.posts).toEqual([['feed', 'mention', 'leadgen'], ['feed', 'mention']])
    expect(g.state.held).toEqual(['feed', 'mention'])
  })

  it('reports a failure when readback shows Meta did not hold a requested field', async () => {
    const g = graph({ existing: ['feed'], ignore: ['leadgen'] })
    const r = await subscribePageWebhook('P1', 'PT1', g.f as any, 'feed', 'APP1')
    expect(r).toMatchObject({ ok: false, missingFields: ['leadgen'] })
  })

  it('resolves the app from the Page token when META_APP_ID is not set', async () => {
    const g = graph({ existing: ['feed', 'mention'], appId: 'APP1' })
    const r = await subscribePageWebhook('P1', 'PT1', g.f as any, 'feed', '')
    expect(r.fields).toEqual(['feed', 'mention', 'leadgen'])
    expect(g.f.mock.calls[0]![0]).toContain('/app?')
  })

  it('makes no change and returns a retryable failure when current fields cannot be read', async () => {
    const g = graph({ existing: ['feed', 'mention'], lookupFails: true })
    const r = await subscribePageWebhook('P1', 'PT1', g.f as any, 'feed', 'APP1')
    expect(r).toMatchObject({ ok: false, retryable: true })
    expect(g.posts).toEqual([])
    expect(g.state.held).toEqual(['feed', 'mention'])
  })

  it('returns ok:false + error on a Graph failure (does not throw — caller records last_error)', async () => {
    const g = graph({ postFails: true })
    const r = await subscribePageWebhook('P1', 'PT1', g.f as any, 'feed', 'APP1')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/no perm/)
  })
})
