import { beforeEach, describe, expect, it, vi } from 'vitest'

import { gaqlQuery, getDailySpend, getMonthlySpend } from '~~/server/utils/googleAdsClient'

const ofetchMock = vi.fn()
vi.mock('ofetch', () => ({
  ofetch: (...args: unknown[]) => ofetchMock(...args)
}))

beforeEach(() => ofetchMock.mockReset())

describe('gaqlQuery compatibility adapter', () => {
  it('preserves the legacy return shape while enforcing the internal row cap', async () => {
    const rows = Array.from({ length: 1_001 }, (_, id) => ({ customer: { id } }))
    ofetchMock.mockResolvedValue([{ results: rows }])

    const result = await gaqlQuery(
      '123-456-7890',
      'access',
      'developer',
      'SELECT customer.id FROM customer',
      '098-765-4321',
      0
    )

    expect(result).toHaveLength(1_000)
    expect(result[0]).toEqual({ customer: { id: 0 } })
    expect(result[999]).toEqual({ customer: { id: 999 } })
  })
})

describe('Google Ads spend sync', () => {
  const row = { campaign: { id: '1', name: 'Campaign' }, segments: { date: '2026-10-01' }, metrics: { costMicros: '1000000' } }

  it.each([getDailySpend, getMonthlySpend])('reads every spend page before returning', async (read) => {
    ofetchMock.mockResolvedValueOnce({ results: Array(10000).fill(row), nextPageToken: 'second' })
      .mockResolvedValueOnce({ results: [row] })
    const result = await read('1234567890', 'access', 'dev', 10, 2026)
    expect(result).toHaveLength(10001)
    const first = ofetchMock.mock.calls[0][1].body
    expect(first.query).not.toMatch(/LIMIT/i)
    expect(ofetchMock.mock.calls[1][1].body).toEqual({ ...first, pageToken: 'second' })
  })

  it('rejects an incomplete result when a continuation token repeats', async () => {
    ofetchMock.mockResolvedValue({ results: [row], nextPageToken: 'same' })
    await expect(getDailySpend('1234567890', 'access', 'dev', 10, 2026)).rejects.toThrow('repeated')
  })
})
