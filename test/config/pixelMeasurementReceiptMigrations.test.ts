import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (name: string) => readFileSync(`server/database/migrations/${name}`, 'utf8')

describe('pixel measurement receipt migrations', () => {
  it('drops the site foreign key that conflicted with the append-only trigger', () => {
    const forward = read('527_pixel_measurement_receipt_site_reference.sql')
    expect(forward).toContain('DROP CONSTRAINT IF EXISTS measurement_auto_enrollment_receipts_site_id_fkey')
    expect(forward).not.toMatch(/^\s*(DELETE|TRUNCATE|UPDATE)\b|DROP TABLE|DROP COLUMN/im)
  })

  it('keeps receipts append-only and the client cascade intact', () => {
    const base = read('525_pixel_measurement_auto_enrollment.sql')
    expect(base).toContain('BEFORE UPDATE ON measurement_auto_enrollment_receipts')
    expect(base).toMatch(/client_id UUID NOT NULL REFERENCES agency_clients\(id\) ON DELETE CASCADE/)
  })

  it('ships the cron path disarmed', () => {
    const arm = read('526_pixel_measurement_auto_enrollment_arm.sql')
    expect(arm).toMatch(/auto_enabled BOOLEAN NOT NULL DEFAULT FALSE/)
  })
})
