import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const migration = readFileSync(
  new URL('../../server/database/migrations/531_social_connection_attribution_hold.sql', import.meta.url),
  'utf8'
)
const attribution = readFileSync(
  new URL('../../server/utils/analyticsMetrics.ts', import.meta.url),
  'utf8'
)
const autoMap = readFileSync(
  new URL('../../server/api/agency/social/spend/auto-map.post.ts', import.meta.url),
  'utf8'
)

describe('explicit provider-account attribution hold', () => {
  it('keeps an unassigned provider account unassigned without naming a client', () => {
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS attribution_hold boolean NOT NULL DEFAULT false')
    expect(migration).toContain('social_connection_attribution_hold_keeps_client_null')
    expect(migration).toContain('media_spend_respects_attribution_hold')
    expect(migration).toContain('RETURN NULL')
    expect(migration).not.toMatch(/Knox Ford|NE 4x4|1228759157941600/)
  })

  it('drops held accounts from report attribution and from name-based auto-map', () => {
    expect(attribution).toContain('held.attribution_hold')
    expect(attribution).toContain('sc.attribution_hold IS NOT TRUE')
    expect(autoMap).toContain('COALESCE(sc.attribution_hold, false) = false')
  })
})
