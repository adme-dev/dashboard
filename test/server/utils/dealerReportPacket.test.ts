import { describe, expect, it } from 'vitest'
import { dealerReportPacket, deliveryWindow } from '../../../server/utils/reports/dealerReportPacket'

const clientId = 'a498a615-3061-445d-8c58-dd037624e196'
const period = { startDate: '2026-11-02', endDate: '2026-11-08' }
const scope = { clientId, ...period }
const report = { client: { id: clientId, name: 'Test' }, ...period,
  core: { cover: { clientId, period }, channelSummaries: [
    { key: 'meta', label: 'Meta', available: true, spend: 234.21, currency: 'AUD', observedDays: 6, expectedDays: 7 }
  ] }, sources: { meta: { available: true, data: { rows: [
    { campaign: '=Summer', level: 'Campaign', period: 'Selected', start: period.startDate, end: period.endDate,
      spend: 234.21, observedDays: 6, currency: 'AUD', allClicks: 0 }
  ] } } } }

describe('dealer schedule packet', () => {
  it('waits until local Monday and handles short and leap months', () => {
    expect(deliveryWindow(period.startDate, 'weekly', 'Australia/Melbourne', new Date('2026-11-08T12:59:59Z'))).toBeNull()
    expect(deliveryWindow(period.startDate, 'weekly', 'Australia/Melbourne', new Date('2026-11-08T13:00:00Z'))?.endDate).toBe(period.endDate)
    expect(deliveryWindow('2024-02-01', 'monthly', 'America/New_York', new Date('2024-03-01T05:00:00Z'))?.endDate).toBe('2024-02-29')
  })
  it('links the canonical campaign and exports the same scoped value safely', () => {
    const packet = dealerReportPacket(report, scope, 'weekly')
    expect(packet.text).toContain('spend with zero recorded clicks')
    expect(packet.csv).toContain("'=Summer")
    expect(packet.csv).toContain('234.21,AUD,6/7 days')
    expect(packet.text).toContain('view=visual#dealer-campaign-meta-%3DSummer')
  })
  it('rejects substituted dates or identity and withholds unverified channel rows', () => {
    expect(() => dealerReportPacket(report, { ...scope, clientId: 'other' }, 'monthly')).toThrow()
    expect(() => dealerReportPacket(report, { ...scope, endDate: '2026-11-09' }, 'weekly')).toThrow()
    const held = structuredClone(report)
    Object.assign(held.core.cover, { metaAccountUnverified: true })
    expect(dealerReportPacket(held, scope, 'weekly').csv).not.toContain('234.21')
  })
})
