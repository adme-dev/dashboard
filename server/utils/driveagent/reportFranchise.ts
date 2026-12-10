import type { H3Event } from 'h3'
import pg from 'pg'
import { queryOneFresh } from '~~/server/utils/db'

export type ReportFranchise
  = | { status: 'mapped', oemCodes: string[] }
    | { status: 'unmapped' }
    | { status: 'unavailable' }

type DealerLink = { dealerId: string, dealerCode: string }
type DealerBrands = { primaryCode: string | null, extraCodes: string[] }

// XeroFlow callers must establish exact client membership before touching the bridge.
export async function readReportFranchise(event: H3Event, authorizedClientId: string): Promise<ReportFranchise> {
  try {
    const link = await queryOneFresh<DealerLink>(`
      SELECT driveagent_dealer_id AS "dealerId", driveagent_dealer_code AS "dealerCode"
      FROM driveagent_bridge_links WHERE client_id = $1::uuid`, [authorizedClientId])
    if (!link) return { status: 'unmapped' }
    const connectionString = event.context.cloudflare?.env?.DRIVEAGENT_REPORTS_READ_HYPERDRIVE?.connectionString
    // A mapped dealer requires this binding even when the XeroFlow database is available.
    if (typeof connectionString !== 'string' || !connectionString.trim()) return { status: 'unavailable' }

    const client = new pg.Client({
      connectionString, connectionTimeoutMillis: 3500, query_timeout: 4000, statement_timeout: 3500
    })
    try {
      await client.connect()
      const { rows: [dealer] } = await client.query<DealerBrands>(`
        SELECT d.oem_code AS "primaryCode",
          ARRAY(SELECT b.oem_code FROM dealer_oem_brands b
            WHERE b.dealer_id = d.id ORDER BY b.sort_order, b.oem_code) AS "extraCodes"
        FROM dealers d WHERE d.id = $1::uuid AND d.code = $2 AND d.active = true`,
      [link.dealerId, link.dealerCode])
      if (!dealer) return { status: 'unavailable' }
      const oemCodes = [...new Set([dealer.primaryCode, ...dealer.extraCodes].filter(
        (code): code is string => typeof code === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(code)
      ))]
      return oemCodes.length ? { status: 'mapped', oemCodes } : { status: 'unavailable' }
    } finally {
      await client.end()
    }
  } catch {
    return { status: 'unavailable' }
  }
}
