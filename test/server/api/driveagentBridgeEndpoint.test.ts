import { createHmac, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { createApp, defineEventHandler, toNodeListener } from 'h3'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import handler from '../../../server/api/internal/driveagent/bridge.post'

const tx = vi.hoisted(() => vi.fn())
vi.mock('~~/server/utils/db', async original => ({ ...await original<typeof import('~~/server/utils/db')>(), transactionWithoutRetry: tx }))
const key = randomBytes(32).toString('hex')
let server: Server
let origin: string
let configured: boolean

describe('bridge HTTP authentication', () => {
  beforeAll(async () => {
    const app = createApp()
    app.use(defineEventHandler((event) => {
      event.context.cloudflare = { env: { DRIVEAGENT_BRIDGE_HMAC_SECRET: configured ? key : undefined } }
    }))
    app.use('/api/internal/driveagent/bridge', handler)
    server = createServer(toNodeListener(app))
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    origin = 'http://127.0.0.1:' + address.port + '/api/internal/driveagent/bridge'
  })
  afterAll(() => new Promise<void>(done => server.close(() => done())))
  it('rejects unconfigured, unsigned, changed bytes, malformed authenticated JSON and oversized bodies before database access', async () => {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const body = '{}'
    const signature = 'v1=' + createHmac('sha256', key).update('driveagent-bridge.v1.' + timestamp + '.' + body).digest('hex')
    const headers = { 'content-type': 'application/json', 'x-driveagent-timestamp': timestamp, 'x-driveagent-signature': signature }
    const post = (data: string, signed = true) => fetch(origin, { method: 'POST', body: data, headers: signed ? headers : {} })
    configured = false
    expect((await post(body)).status).toBe(503)
    configured = true
    expect((await post(body, false)).status).toBe(401)
    expect((await post('\uFEFF' + body)).status).toBe(401)
    expect((await post(body)).status).toBe(422)
    expect((await post(' '.repeat(16385))).status).toBe(413)
    expect(tx).not.toHaveBeenCalled()
  })
})
