import { describe, expect, it } from 'vitest'
import { projectEnquiryPeriod } from '~~/server/utils/reporting/enquiryActivity'

const row = { period: 'current', startDate: '2026-11-01', endDate: '2026-11-30', firstReceiptDate: null, coverage: 'unavailable', total: 0, responded: 0, minutes: null, groups: [] }
describe('accepted enquiry aggregates', () => {
  it('keeps a connected zero distinct from periods before intake and disconnected dealers', () => {
    expect(projectEnquiryPeriod({ ...row, coverage: 'available' }).total).toEqual(0)
    for (const coverage of ['before_intake', 'unavailable']) {
      const result = projectEnquiryPeriod({ ...row, coverage })
      expect(result.total).toBeNull()
      expect(result.response).toEqual({ observed: null, averageMinutes: null })
    }
  })

  it('keeps distinct enquiry denominators when models or interests overlap', () => {
    const result = projectEnquiryPeriod({ ...row, coverage: 'partial', total: 1, responded: 0,
      groups: [{ dimension: 'model', key: 'sportage', count: 1 }, { dimension: 'model', key: 'seltos', count: 1 }] })
    expect(result.total).toBe(1)
    expect(result.buckets.model).toHaveLength(2)
    expect(result.response.averageMinutes).toBeNull()
  })
})
