import { describe, expect, it } from 'vitest'
import { reportSourceStage, reportTimingId } from '../../shared/utils/reportTiming'

describe('private report timing', () => {
  it('emits only fixed source labels for internal requests', () => {
    expect(reportSourceStage('/api/portal/analytics/ga4-dimensions')).toBe('ga4-dimensions')
    expect(reportSourceStage('/api/portal/analytics/ga4-dimensions?clientId=private')).toBe('otherSource')
    expect(reportSourceStage('/private/customer/path')).toBe('otherSource')
  })

  it('accepts only complete opaque v4 timing IDs', () => {
    const id = crypto.randomUUID()
    expect(reportTimingId(id.toUpperCase())).toBe(id)
    expect(reportTimingId(id + '\n')).toBeUndefined()
    expect(reportTimingId('private')).toBeUndefined()
  })
})
