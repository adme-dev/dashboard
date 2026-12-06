import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import type { H3Event } from 'h3'
import { describe, expect, it, vi } from 'vitest'
import { runDealerDelivery, type DealerSchedule } from '../../../server/utils/reports/dealerDelivery'
import type { ReportPacket } from '../../../server/utils/reports/dealerReportPacket'

const { db, report, send, actor, scope } = vi.hoisted(() => ({
  db: vi.fn(), report: vi.fn(), send: vi.fn(), actor: vi.fn(), scope: vi.fn()
}))
vi.mock('../../../server/utils/db', () => ({ queryOneFresh: db }))
vi.mock('../../../server/utils/email', () => ({ sendDealerReportEmail: send }))
vi.mock('../../../server/utils/ai/tools/clientDefaultReport', () => ({ getClientDefaultReport: report }))
vi.mock('../../../server/utils/ai/mcp/staffAuthority', () => ({ resolveMcpStaffContext: actor }))
vi.mock('../../../server/utils/ai/marketing/readScope', () => ({
  requireScopedClient: scope, resolveMarketingReadScope: async (x: unknown) => x, requireMarketingReadPermission: vi.fn()
}))

const hasPostgres = spawnSync('initdb', ['--version']).status === 0 && process.getuid?.() !== 0
describe.skipIf(!hasPostgres)('private PostgreSQL dealer delivery', () => {
  it('isolates recipients and recovers competing claims and a lost acknowledgement', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dealer-pg-'))
    const data = join(dir, 'data')
    const port = 25432
    execFileSync('initdb', ['-D', data, '-A', 'trust', '--no-locale'], { stdio: 'ignore' })
    execFileSync('pg_ctl', ['-D', data, '-l', join(dir, 'postgres.log'), '-o', `-c listen_addresses='' -k ${dir} -p ${port}`, '-w', 'start'])
    const pool = new Pool({ host: dir, port, user: userInfo().username, database: 'postgres' })
    try {
      await pool.query('CREATE TABLE agency_clients(id uuid PRIMARY KEY, is_active boolean DEFAULT true); CREATE TABLE client_users(id uuid PRIMARY KEY, client_id uuid, email text, status text, can_view_analytics boolean)')
      for (const path of ['131-report-schedules.sql', '532_dealer_report_delivery.sql'])
        await pool.query(readFileSync('server/database/migrations/' + path, 'utf8'))
      db.mockImplementation(async (sql, values) => (await pool.query(sql, values)).rows[0] ?? null)
      const event = {} as H3Event
      const now = new Date('2026-12-01T04:00:00Z')
      const owner = randomUUID()
      const buyer = randomUUID()
      const stranger = randomUUID()
      const capture = 'local-capture@example.invalid'
      const receipts = new Map<string, ReportPacket>()
      let loseAck = true
      send.mockImplementation(async (_event, to, packet, key) => {
        expect(to).toBe(capture)
        if (receipts.has(key)) expect(receipts.get(key)).toEqual(packet)
        receipts.set(key, packet)
        if (loseAck) { loseAck = false; return { state: 'uncertain' } }
        return { state: 'sent', id: 'local-receipt' }
      })
      for (const cadence of ['monthly', 'weekly'] as const) {
        const startDate = cadence === 'monthly' ? '2026-11-01' : '2026-11-23'
        const endDate = cadence === 'monthly' ? '2026-11-30' : '2026-11-29'
        const proof = process.env.DEALER_CAPTURE_DIR
        const real = proof ? JSON.parse(readFileSync(join(proof, cadence + '.json'), 'utf8')) : null
        const clientId = real?.client.id ?? randomUUID()
        const period = { startDate, endDate }
        const fixture = { client: { id: clientId, name: 'Test' }, ...period, sources: {},
          core: { cover: { clientId, period }, channelSummaries: [{ key: 'google_pmax', label: 'PMax', available: true,
            currency: 'AUD', spend: 0, observedDays: 1, expectedDays: 30 }] } }
        report.mockResolvedValue({ ok: true, data: real ?? fixture })
        actor.mockImplementation(async (_event, id) => ({ id, userEmail: capture }))
        scope.mockImplementation(async (subject, dealer) => {
          if (subject.id === stranger || dealer !== clientId) throw Error('Outside dealer scope')
        })
        await pool.query('INSERT INTO agency_clients(id) VALUES ($1) ON CONFLICT DO NOTHING', [clientId])
        const recipientId = randomUUID()
        await pool.query("INSERT INTO client_users VALUES ($1,$2,$3,'active',true)", [recipientId, clientId, capture])
        const s: DealerSchedule = { id: randomUUID(), client_id: clientId, cadence, recipients: [capture], enabled: true,
          created_by: owner, approved_recipient_id: cadence === 'monthly' ? recipientId : buyer,
          delivery_period_start: startDate, delivery_timezone: 'Australia/Melbourne' }
        await pool.query(`INSERT INTO report_schedules(id,client_id,cadence,recipients,created_by,dealer_delivery,delivery_timezone,delivery_period_start,approved_recipient_id)
          VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8)`, [s.id, clientId, cadence, s.recipients, owner, s.delivery_timezone, startDate, s.approved_recipient_id])
        const before = send.mock.calls.length
        expect((await runDealerDelivery(event, { ...s, enabled: false }, now)).status).toBe('skipped')
        await expect(runDealerDelivery(event, { ...s, approved_recipient_id: stranger }, now)).rejects.toThrow()
        await expect(runDealerDelivery(event, { ...s, recipients: ['unapproved@example.invalid'] }, now)).rejects.toThrow()
        expect(send.mock.calls).toHaveLength(before)
        send.mockResolvedValueOnce({ state: 'failed' })
        await expect(runDealerDelivery(event, s, now)).rejects.toThrow('delivery failed')
        loseAck = true
        const runs = await Promise.allSettled([runDealerDelivery(event, s, now), runDealerDelivery(event, s, now)])
        expect(runs.filter(r => r.status === 'rejected')).toHaveLength(1)
        expect(send.mock.calls).toHaveLength(before + 2)
        await pool.query("UPDATE dealer_report_deliveries SET first_attempt=now()-interval '25 hours',lease_until=now()-interval '1 hour' WHERE schedule_id=$1", [s.id])
        expect((await runDealerDelivery(event, s, now)).status).toBe('skipped')
        expect(send.mock.calls).toHaveLength(before + 2)
        // Restore the simulated lost acknowledgement to just inside its replay window.
        await pool.query("UPDATE dealer_report_deliveries SET first_attempt=now()-interval '10 minutes',lease_until=now()-interval '1 minute' WHERE schedule_id=$1", [s.id])
        expect((await runDealerDelivery(event, s, now)).status).toBe('success')
        expect((await runDealerDelivery(event, s, now)).status).toBe('skipped')
        expect(send.mock.calls).toHaveLength(before + 3)
        const ledger = await pool.query('SELECT state,attempts FROM dealer_report_deliveries WHERE schedule_id=$1', [s.id])
        expect(ledger.rows).toEqual([{ state: 'sent', attempts: 3 }])
        if (proof) {
          const packet = [...receipts.values()].at(-1)!
          writeFileSync(join(proof, cadence + '.txt'), packet.text, { mode: 0o600 })
          writeFileSync(join(proof, cadence + '.csv'), packet.csv, { mode: 0o600 })
        }
      }
      expect(receipts.size).toBe(2)
    } finally {
      await pool.end()
      execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
      rmSync(dir, { recursive: true, force: true })
    }
  }, 45000)
})
