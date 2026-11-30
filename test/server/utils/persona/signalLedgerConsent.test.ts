import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { TrackingEventRow } from '../../../../server/utils/tracking/event-insert'

vi.mock('../../../../server/utils/persona/feature', () => ({
  isPersonaIdentityEnabled: vi.fn()
}))

const { isPersonaIdentityEnabled } = await import('../../../../server/utils/persona/feature')
const { appendTrackingSignals, personaSignalPermitted } = await import('../../../../server/utils/persona/signalLedger')

function row(eventId: string, consent: Record<string, string>) {
  return {
    site_id: 'site-1',
    client_id: 'client-1',
    event_id: eventId,
    anon_id: `anon-${eventId}`,
    session_id: null,
    event_name: 'page_view',
    page_url: 'https://dealer.example/',
    referrer: null,
    utm_source: null, utm_medium: null, utm_campaign: null, utm_term: null, utm_content: null,
    gclid: null, gbraid: null, wbraid: null, fbclid: null, fbc: null, fbp: null,
    ttclid: null, msclkid: null, li_fat_id: null,
    event_data: {},
    consent,
    ua: null, ip_hash: null, origin: 'https://dealer.example',
    occurred_at: '2026-11-30T00:00:00.000Z'
  } as unknown as TrackingEventRow
}

describe('persona signal purpose gate', () => {
  beforeEach(() => vi.mocked(isPersonaIdentityEnabled).mockReset())

  it('permits granted and unknown tracking consent, refuses denied', () => {
    expect(personaSignalPermitted({ tracking: 'granted', analytics: 'denied' })).toBe(true)
    expect(personaSignalPermitted({})).toBe(true)
    expect(personaSignalPermitted(null)).toBe(true)
    expect(personaSignalPermitted({ tracking: 'denied' })).toBe(false)
  })

  it('stores no behavioural signal for a tracking opt-out but keeps consent evidence', async () => {
    vi.mocked(isPersonaIdentityEnabled).mockResolvedValue(true)
    const statements: Array<{ sql: string, params: unknown[] }> = []
    const db = {
      async query(sql: string, params: unknown[] = []) {
        statements.push({ sql, params })
        if (sql.includes('INSERT INTO crm_customer_signals')) return { rows: [{ id: 1 }] }
        return { rows: [] }
      }
    }
    const inserted = await appendTrackingSignals(db, [
      row('allowed', { tracking: 'granted', analytics: 'denied', marketing: 'denied', source: 'au_implicit_essential' }),
      row('denied', { tracking: 'denied', analytics: 'denied', marketing: 'denied', source: 'explicit_cookie' })
    ], '2026-11-30T00:00:00.000Z')

    expect(inserted).toBe(1)
    const signalInserts = statements.filter(s => s.sql.includes('INSERT INTO crm_customer_signals'))
    expect(signalInserts).toHaveLength(1)
    expect(signalInserts[0]?.params[3]).toBe('allowed')
    const consentInserts = statements.filter(s => s.sql.includes('INSERT INTO crm_consent_history'))
    expect(consentInserts).toHaveLength(2)
  })

  it('writes no signals at all when the client is not enrolled', async () => {
    vi.mocked(isPersonaIdentityEnabled).mockResolvedValue(false)
    const statements: string[] = []
    const db = {
      async query(sql: string) {
        statements.push(sql)
        return { rows: [] }
      }
    }
    await appendTrackingSignals(db, [row('x', { tracking: 'granted' })], '2026-11-30T00:00:00.000Z')
    expect(statements.some(sql => sql.includes('crm_customer_signals'))).toBe(false)
  })
})
