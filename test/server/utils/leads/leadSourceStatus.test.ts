import { beforeEach, describe, expect, it, vi } from 'vitest'

const queryOne = vi.hoisted(() => vi.fn())
vi.mock('~~/server/utils/db', () => ({ queryOne }))

const { getLeadSourceStatus } = await import('~~/server/utils/leads/leadSourceStatus')

describe('lead source status', () => {
  beforeEach(() => queryOne.mockReset())

  it('is not connected until a lead or canonical connector receipt exists', async () => {
    queryOne.mockResolvedValueOnce({ last_receipt_at: null })
    expect(await getLeadSourceStatus('c1')).toMatchObject({ connected: false, reason: expect.stringMatching(/unavailable rather than zero/) })
    queryOne.mockResolvedValueOnce({ last_receipt_at: '2026-09-21 06:18:50+00' })
    expect(await getLeadSourceStatus('c1')).toMatchObject({ connected: true, reason: null })
  })

  it('never fails the caller when the lookup errors', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    queryOne.mockRejectedValueOnce(new Error('statement timeout'))
    expect(await getLeadSourceStatus('c1')).toEqual({ connected: true, lastReceiptAt: null, reason: null })
  })
})
