// Run with node --env-file=.env --import tsx scripts/reporting/check-pma-period.ts
// See docs/runbooks/pma-retirement.md for arguments and reference-file schema.
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { z } from 'zod'
import { buildClientCondition } from '../../server/utils/analyticsMetrics'
import { PORTAL_VISIBLE_LEADS_EXISTS } from '../../server/utils/leads/portalAnalytics'

const metric = z.number().finite().nonnegative()
const platformReference = z.object({
  spend: metric, clicks: metric, impressions: metric,
  confirmedZeroDelivery: z.object({ dates: z.array(z.iso.date()).min(1), evidence: z.string().trim().min(1) }).optional()
})
const referenceSchema = z.object({
  clientId: z.uuid(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  currency: z.literal('AUD'),
  timezone: z.string().min(1),
  eligibleCrmLeads: z.number().int().nonnegative(),
  platforms: z.record(z.string(), platformReference)
})

async function main() {
  const [clientId, startDate, endDate, referenceFile] = process.argv.slice(2)
  z.uuid().parse(clientId)
  z.iso.date().parse(startDate)
  z.iso.date().parse(endDate)
  if (startDate > endDate) throw new Error('Start date follows end date')
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
  const reference = referenceFile
    ? referenceSchema.parse(JSON.parse(await readFile(referenceFile, 'utf8')))
    : null
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await db.connect()
  try {
    await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query('SET LOCAL statement_timeout = \'30s\'')
    const client = (await db.query('SELECT name, reporting_timezone FROM agency_clients WHERE id = $1', [clientId])).rows[0]
    if (!client?.reporting_timezone) throw new Error('Verify client mapping and reporting timezone')
    const timezone = client.reporting_timezone
    if (reference && (reference.clientId !== clientId || reference.startDate !== startDate
      || reference.endDate !== endDate || reference.timezone !== timezone)) {
      throw new Error('Client, dates or timezone differ from the reference')
    }

    const { rows } = await db.query(`
      SELECT ms.platform, SUM(ds.spend)::float8 AS spend, SUM(ds.clicks)::float8 AS clicks,
             SUM(ds.impressions)::float8 AS impressions, COUNT(DISTINCT ds.spend_date)::int AS observed_days,
             ARRAY_AGG(DISTINCT ds.spend_date::text) AS observed_dates, MAX(ds.spend_date)::text AS last_observed_date
      FROM daily_spend ds JOIN media_spend ms ON ms.id = ds.media_spend_id
      WHERE ds.spend_date BETWEEN $1 AND $2 AND ${buildClientCondition(3)}
      GROUP BY ms.platform ORDER BY ms.platform
    `, [startDate, endDate, clientId])
    const lead = await db.query(`
      SELECT COUNT(*)::int AS count FROM leads l
      WHERE l.client_id = $1 AND l.deleted_at IS NULL AND ${PORTAL_VISIBLE_LEADS_EXISTS}
        AND l.submitted_at >= ($2::timestamp AT TIME ZONE $4::text)
        AND l.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE $4::text)
    `, [clientId, startDate, endDate, timezone])

    const issues: string[] = []
    const days = 1 + (Date.parse(endDate) - Date.parse(startDate)) / 86400000
    if (!rows.length) issues.push('No paid-media daily rows')
    for (const row of rows) {
      const observed = new Set<string>(row.observed_dates)
      const confirmed = reference?.platforms[row.platform]?.confirmedZeroDelivery
      for (const date of confirmed?.dates || []) {
        if (date < startDate || date > endDate || observed.has(date)) {
          throw new Error(`Invalid or overlapping confirmed zero date for ${row.platform}: ${date}`)
        }
      }
      const coveredDays = observed.size + new Set(confirmed?.dates).size
      if (coveredDays !== days) issues.push(`${row.platform}: ${days - coveredDays} dates require delivery evidence`)
      if (!reference) continue
      const expected = reference.platforms[row.platform]
      if (!expected) {
        issues.push(`${row.platform}: missing reference`)
        continue
      }
      for (const key of ['spend', 'clicks', 'impressions'] as const) {
        if (row[key] == null || Math.abs(row[key] - expected[key]) > expected[key] * 0.02) {
          issues.push(`${row.platform} ${key}: ${row[key]} vs reference ${expected[key]}`)
        }
      }
    }
    if (reference) {
      for (const platform of Object.keys(reference.platforms)) {
        if (!rows.some(row => row.platform === platform)) issues.push(`${platform}: missing XeroFlow daily data`)
      }
      if (reference.eligibleCrmLeads !== lead.rows[0].count) issues.push('Eligible CRM lead count differs')
    }
    console.log(JSON.stringify({ clientId, client: client.name, timezone, startDate, endDate,
      eligibleCrmLeads: lead.rows[0].count, platforms: rows, issues,
      comparison: reference ? (issues.length ? 'review' : 'matched') : 'awaiting-reference' }, null, 2))
    if (reference && issues.length) process.exitCode = 1
  } finally {
    try {
      await db.query('ROLLBACK')
    } finally {
      await db.end()
    }
  }
}
main().catch((error: Error) => {
  console.error(error.message)
  process.exitCode = 1
})
