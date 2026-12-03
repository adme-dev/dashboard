import { describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '~~/server/utils/ai/toolContext'
import { listReportClients, type ClientReportDirectoryDeps } from '~~/server/utils/ai/tools/clientReportDirectory'

const ctx = { userId: 'user-1', userRole: 'admin', event: {} } as ToolContext
const clients = Array.from({ length: 51 }, (_, index) => ({
  id: `client-${index + 1}`,
  name: `Client ${String(index + 1).padStart(2, '0')}`
}))

function deps(): ClientReportDirectoryDeps {
  return { listClients: vi.fn().mockResolvedValue(clients) }
}

describe('listReportClients', () => {
  it('returns stable client identities and the next page cursor', async () => {
    const dependencies = deps()
    const args = { query: '', limit: 50 }
    const result = await listReportClients(args, ctx, dependencies)
    expect(dependencies.listClients).toHaveBeenCalledWith(args, ctx)
    expect(result).toMatchObject({
      ok: true,
      data: {
        clients: Array.from({ length: 50 }, (_, index) => ({
          clientId: `client-${index + 1}`,
          name: `Client ${String(index + 1).padStart(2, '0')}`
        })),
        page: { limit: 50, hasMore: true, nextCursor: '50' }
      }
    })
  })

  it('preserves search and cursor inputs and closes the final page', async () => {
    const dependencies = deps()
    dependencies.listClients = vi.fn().mockResolvedValue(clients.slice(0, 2))
    const args = { query: 'kia', cursor: '50', limit: 50 }
    const result = await listReportClients(args, ctx, dependencies)
    expect(dependencies.listClients).toHaveBeenCalledWith(args, ctx)
    expect(result).toMatchObject({
      ok: true,
      data: { page: { hasMore: false, nextCursor: null } }
    })
  })

  it('returns a recoverable error when scoped directory access fails', async () => {
    const dependencies = deps()
    dependencies.listClients = vi.fn().mockRejectedValue(new Error('forbidden'))
    const result = await listReportClients({ query: '', limit: 50 }, ctx, dependencies)
    expect(result).toMatchObject({ ok: false, code: 'client_directory_unavailable' })
  })
})
