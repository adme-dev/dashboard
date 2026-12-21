import type { H3Event } from 'h3'
import { queryOneFresh } from '~~/server/utils/db'

export type ReportFranchise
  = | { status: 'mapped', oemCodes: string[] }
    | { status: 'unmapped' | 'unavailable', oemCodes: [] }

type DealerLink = { dealerId: string, dealerCode: string }

const dealerIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const dealerCodePattern = /^[a-z0-9][a-z0-9_-]{0,99}$/i
const brandCodePattern = /^[a-z0-9][a-z0-9_-]{0,79}$/i
const maxBodyBytes = 8 * 1024
const encoder = new TextEncoder()

function publicHttpsOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const input = value.trim()
  if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/?$/i.test(input)) return null
  const url = new URL(input)
  const host = url.hostname
  const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/
  const privateSuffix = /(?:^|\.)(?:localhost|localdomain|local|internal|lan|home|home\.arpa|corp|private|intranet|onion)$/
  if (host.length > 253 || !dnsName.test(host) || privateSuffix.test(host)) return null
  return url.origin
}

async function franchiseSignature(keyBytes: Uint8Array<ArrayBuffer>, timestamp: string, link: DealerLink) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const message = ['xeroflow-franchise-read.v1', timestamp, link.dealerId, link.dealerCode].join('.')
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(message))
  return 'v1=' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function readFranchiseJson(response: Response): Promise<unknown> {
  if (!response.body) return null
  if (response.status !== 200 || Number(response.headers.get('content-length')) > maxBodyBytes) {
    await response.body.cancel()
    return null
  }
  const reader = response.body.getReader()
  const buffer = new Uint8Array(maxBodyBytes)
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (size + value.byteLength > maxBodyBytes) {
        await reader.cancel()
        return null
      }
      buffer.set(value, size)
      size += value.byteLength
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)))
  } finally {
    reader.releaseLock()
  }
}

function matchCodes(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object' || !('status' in payload) || payload.status !== 'matched'
    || !('oemCodes' in payload) || !Array.isArray(payload.oemCodes)) return []
  const codes = payload.oemCodes.filter((code): code is string => typeof code === 'string' && brandCodePattern.test(code))
  return [...new Set(codes)].slice(0, 32)
}

// The caller establishes exact client membership before this bridge read.
export async function readReportFranchise(event: H3Event, authorizedClientId: string): Promise<ReportFranchise> {
  const unavailable: ReportFranchise = { status: 'unavailable', oemCodes: [] }
  try {
    const link = await queryOneFresh<DealerLink>(
      'SELECT driveagent_dealer_id AS "dealerId", driveagent_dealer_code AS "dealerCode" FROM driveagent_bridge_links WHERE client_id = $1::uuid',
      [authorizedClientId]
    )
    if (!link) return { status: 'unmapped', oemCodes: [] }
    if (typeof link.dealerId !== 'string' || !dealerIdPattern.test(link.dealerId)
      || typeof link.dealerCode !== 'string' || !dealerCodePattern.test(link.dealerCode)) return unavailable

    const env = event.context.cloudflare?.env ?? process.env
    const origin = publicHttpsOrigin(env.DRIVEAGENT_FRANCHISE_API_ORIGIN)
    const secret = env.DRIVEAGENT_FRANCHISE_READ_SECRET
    if (!origin || typeof secret !== 'string' || !secret.trim()) return unavailable
    const keyBytes = encoder.encode(secret)
    if (keyBytes.byteLength < 32) return unavailable

    const timestamp = Math.floor(Date.now() / 1000).toString()
    if (!/^[0-9]{10}$/.test(timestamp)) return unavailable
    const query = 'dealerId=' + encodeURIComponent(link.dealerId) + '&dealerCode=' + encodeURIComponent(link.dealerCode)
    const response = await fetch(origin + '/api/internal/xeroflow/dealer-franchise?' + query, {
      method: 'GET',
      headers: {
        'X-XeroFlow-Timestamp': timestamp,
        'X-XeroFlow-Signature': await franchiseSignature(keyBytes, timestamp, link),
        'Accept': 'application/json'
      },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(4000)
    })
    const oemCodes = matchCodes(await readFranchiseJson(response))
    return oemCodes.length ? { status: 'mapped', oemCodes } : unavailable
  } catch {
    return unavailable
  }
}
