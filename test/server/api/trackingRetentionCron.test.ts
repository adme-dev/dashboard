import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface TestEvent {
  headers?: Record<string, string>
}

const testGlobal = globalThis as typeof globalThis & {
  defineEventHandler: <T>(handler: T) => T
  getHeader: (event: TestEvent, name: string) => string | undefined
  createError: (input: { statusCode: number, statusMessage: string }) => Error & {
    statusCode: number
    statusMessage: string
  }
}

testGlobal.defineEventHandler = handler => handler
testGlobal.getHeader = (event, name) => event.headers?.[name]
testGlobal.createError = input => Object.assign(new Error(input.statusMessage), input)

const execute = vi.fn()
const reconcileConfirmedBrowserLeadEvents = vi.fn()
const reconcileIncludedMeasurementEnrollment = vi.fn()
const readAutoEnrollmentSettings = vi.fn()
const queryRowsFresh = vi.fn()
const cachedQuery = vi.fn()

vi.mock('~~/server/utils/db', () => ({
  execute,
  db: { query: cachedQuery },
  queryRowsFresh,
  transaction: vi.fn()
}))
vi.mock('~~/server/utils/measurement/autoEnrollment', () => ({
  reconcileIncludedMeasurementEnrollment,
  readAutoEnrollmentSettings
}))
vi.mock('~~/server/utils/leads/browserConfirmation', () => ({
  reconcileConfirmedBrowserLeadEvents
}))

const { default: handler } = await import('../../../server/api/cron/tracking-retention.post')

describe('tracking retention cron', () => {
  const originalSecret = process.env.CRON_SECRET

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CRON_SECRET = 'test-cron-secret'
    execute.mockResolvedValueOnce(6).mockResolvedValueOnce(2)
    reconcileConfirmedBrowserLeadEvents.mockResolvedValue(3)
    readAutoEnrollmentSettings.mockResolvedValue({ autoEnabled: true, maxPerRun: 5 })
    reconcileIncludedMeasurementEnrollment.mockResolvedValue({
      batchId: 'auto-2026-12-01',
      candidates: 1,
      enabled: 1,
      alreadyEnabled: 0,
      skipped: 0,
      failed: 0,
      notEligible: 0,
      results: [{ clientId: 'client-1', outcome: 'enabled' }],
      failures: []
    })
  })

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = originalSecret
  })

  it('repairs eligible accepted leads as part of an authenticated daily sweep', async () => {
    await expect(handler({ headers: { 'x-cron-secret': 'test-cron-secret' } } as never))
      .resolves.toEqual({
        ok: true,
        deleted: 6,
        deletedIntents: 2,
        repairedConfirmations: 3,
        measurementEnrollment: {
          armed: true,
          maxPerRun: 5,
          batchId: 'auto-2026-12-01',
          candidates: 1,
          enabled: 1,
          alreadyEnabled: 0,
          skipped: 0,
          failed: 0,
          notEligible: 0,
          stoppedBy: null,
          enabledClientIds: ['client-1'],
          failures: []
        }
      })
    expect(reconcileConfirmedBrowserLeadEvents).toHaveBeenCalledOnce()
    expect(reconcileIncludedMeasurementEnrollment).toHaveBeenCalledOnce()
    expect(reconcileIncludedMeasurementEnrollment.mock.calls[0]?.[1]).toEqual({ maxEnrollments: 5, requireArmed: true })
  })

  it('does not enrol anyone while the arm switch is off', async () => {
    readAutoEnrollmentSettings.mockResolvedValueOnce({ autoEnabled: false, maxPerRun: 5 })
    await expect(handler({ headers: { 'x-cron-secret': 'test-cron-secret' } } as never))
      .resolves.toMatchObject({ ok: true, deleted: 6, measurementEnrollment: { armed: false } })
    expect(reconcileIncludedMeasurementEnrollment).not.toHaveBeenCalled()
  })

  it('never lets an enrolment failure block retention', async () => {
    reconcileIncludedMeasurementEnrollment.mockRejectedValueOnce(new Error('lock timeout'))
    await expect(handler({ headers: { 'x-cron-secret': 'test-cron-secret' } } as never))
      .resolves.toMatchObject({ ok: true, deleted: 6, measurementEnrollment: { error: 'lock timeout' } })
  })

  it('rejects calls without the cron secret before touching data', async () => {
    await expect(handler({ headers: {} } as never)).rejects.toMatchObject({ statusCode: 401 })
    expect(execute).not.toHaveBeenCalled()
    expect(reconcileIncludedMeasurementEnrollment).not.toHaveBeenCalled()
  })

  it('reads the arm switch through the uncached path, never the cached binding', async () => {
    readAutoEnrollmentSettings.mockImplementationOnce(async (client: { query: (sql: string) => Promise<{ rows: unknown[] }> }) => {
      const result = await client.query('SELECT auto_enabled FROM measurement_auto_enrollment_settings')
      return { autoEnabled: (result.rows[0] as { auto_enabled: boolean }).auto_enabled, maxPerRun: 5 }
    })
    queryRowsFresh.mockResolvedValueOnce([{ auto_enabled: false }])
    cachedQuery.mockResolvedValue({ rows: [{ auto_enabled: true }] })
    await expect(handler({ headers: { 'x-cron-secret': 'test-cron-secret' } } as never))
      .resolves.toMatchObject({ measurementEnrollment: { armed: false } })
    expect(queryRowsFresh).toHaveBeenCalledOnce()
    expect(cachedQuery).not.toHaveBeenCalled()
    expect(reconcileIncludedMeasurementEnrollment).not.toHaveBeenCalled()
  })
})
