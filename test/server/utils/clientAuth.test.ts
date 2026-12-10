import { beforeEach, describe, expect, it, vi } from 'vitest'
import { digestPortalSessionToken } from '../../../server/utils/portalSession'

const testGlobal = globalThis as typeof globalThis & {
  getCookie: (event: unknown, name: string) => string | undefined
  createError: (input: { statusCode: number, statusMessage: string }) => Error & {
    statusCode: number
    statusMessage: string
  }
}

testGlobal.getCookie = vi.fn(() => 'portal-session-token')
testGlobal.createError = input => Object.assign(new Error(input.statusMessage), input)

const mockQueryOne = vi.fn()
vi.mock('~~/server/utils/db', () => ({
  queryOneFresh: (...args: unknown[]) => mockQueryOne(...args)
}))

const { requireClientAuth, mcpPortalReadIdentity } = await import('../../../server/utils/clientAuth')

const activeUserRow = {
  id: 'client-user-1',
  email: 'jane@example.com',
  name: 'Jane',
  title: null,
  phone: null,
  avatar_url: null,
  role: 'client_admin',
  status: 'active',
  is_primary_contact: true,
  can_manage_lead_outcomes: false,
  can_view_projects: true,
  can_view_invoices: true,
  can_approve_work: true,
  can_view_time_entries: true,
  can_view_budgets: true,
  can_add_comments: true,
  can_upload_files: true,
  can_invite_users: true,
  can_view_analytics: true,
  can_submit_requests: true,
  can_view_crm: false,
  can_edit_crm: false,
  can_admin_crm: false,
  notification_preferences: {},
  timezone: 'Australia/Melbourne',
  client_id: 'client-1',
  client_name: 'Client Co',
  client_is_active: true,
  client_logo: null,
  lead_capture_mode: 'capture_only'
}

describe('portal client authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQueryOne.mockReset()
  })

  it('authenticates a digest session with one indexed lookup and no bcrypt scan', async () => {
    mockQueryOne.mockResolvedValueOnce(activeUserRow)

    const event = { context: {} }
    const user = await requireClientAuth(event as never)
    const digest = await digestPortalSessionToken('portal-session-token')

    expect(user.id).toBe('client-user-1')
    expect(user.agencyAccess).toBe(false)
    expect(String(mockQueryOne.mock.calls[0]?.[0])).toContain('cs.token_hash = $1')
    expect(mockQueryOne.mock.calls[0]?.[1]).toEqual([digest])
    expect(mockQueryOne).toHaveBeenCalledOnce()
  })

  it('identifies reserved agency proxy identities as agency access', async () => {
    mockQueryOne.mockResolvedValueOnce({
      ...activeUserRow,
      email: 'agency-user-1-client-1@portal-access.local'
    })

    const user = await requireClientAuth({ context: {} } as never)

    expect(user.agencyAccess).toBe(true)
  })

  it('rejects an unknown or legacy session after one indexed lookup', async () => {
    mockQueryOne.mockResolvedValueOnce(null)

    await expect(requireClientAuth({ context: {} } as never)).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Invalid or expired session'
    })
    expect(mockQueryOne).toHaveBeenCalledOnce()
  })

  it('rejects a session whose client was deactivated after it was issued', async () => {
    mockQueryOne.mockResolvedValueOnce({ ...activeUserRow, client_is_active: false })

    await expect(requireClientAuth({ context: {} } as never)).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Invalid or expired session'
    })
  })

  it.each([
    { status: 'disabled' },
    { client_is_active: false },
    { can_view_analytics: false },
    { can_view_analytics: null },
    { email: 'shadow@PORTAL-ACCESS.LOCAL' }
  ])('refuses an ineligible reporting session from the database', async (fields) => {
    mockQueryOne.mockResolvedValueOnce({ ...activeUserRow, ...fields })
    await expect(requireClientAuth({ context: {} } as never, { reporting: true })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('uses an internal report identity only for the exact client without relying on a browser cookie', async () => {
    mockQueryOne.mockResolvedValueOnce(activeUserRow)
    const identity = { userId: 'client-user-1', clientId: 'client-1' }
    const event = { context: {}, node: { req: { __unenv__: { [mcpPortalReadIdentity]: identity } } } }
    const user = await requireClientAuth(event as never)
    expect(user).toMatchObject({ clientId: identity.clientId, agencyAccess: false, permissions: { canViewAnalytics: true, canViewBudgets: false } })
    expect(mockQueryOne.mock.calls[0]?.[0]).toContain('cu.id = $1 AND c.id = $2')
    expect(mockQueryOne.mock.calls[0]?.[1]).toEqual([identity.userId, identity.clientId])
    expect(testGlobal.getCookie).not.toHaveBeenCalled()
  })
})
