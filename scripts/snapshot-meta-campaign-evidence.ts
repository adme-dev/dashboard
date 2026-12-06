// Refresh one authorised, closed dealer campaign month from an approved Meta read connection.
// Run with tsx --tsconfig .nuxt/tsconfig.server.json and the existing Dashboard DATABASE_URL.
import pg from 'pg'
import { z } from 'zod'
import { campaignEvidence, campaignEvidenceSql, campaignKeys, type CampaignSnapshot, type EvidenceMonth } from '../server/utils/reporting/campaignEvidence'

async function run() {
  const [client, account, campaign, month] = process.argv.slice(2)
  const clientId = z.uuid().parse(client)
  const startDate = z.iso.date().parse(month + '-01')
  const next = new Date(startDate)
  next.setUTCMonth(next.getUTCMonth() + 1)
  if (+next > Date.now()) throw new Error('Select a completed calendar month')
  const endDate = new Date(+next - 86400000).toISOString().slice(0, 10)
  const scope = { ...campaignKeys.parse({ accountId: account, campaignId: campaign, platform: 'meta' }), startDate, endDate }
  const bindings = [startDate, endDate, clientId, 'meta', account, campaign, 'overview', '/']
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await db.connect()
  try {
    const rows = (await db.query<EvidenceMonth>(campaignEvidenceSql, bindings)).rows
    if (rows.length !== 1 || !rows[0]?.mediaSpendId || rows[0].status !== 'active' || !rows[0].token) throw new Error('No eligible campaign month')
    const row = rows[0]
    const months = [{ ...row, snapshot: null }]
    const asOf = new Date().toISOString()
    const data: CampaignSnapshot = {}
    const overview = await campaignEvidence({ ...scope, campaignSection: 'overview' }, months)
    if ('objective' in overview && overview.objective) data.objective = overview.objective
    const audience = await campaignEvidence({ ...scope, campaignSection: 'audience' }, months)
    if ('audience' in audience && audience.audience && Object.values(audience.audience).some(v => (v as {status: string}).status !== 'unavailable')) {
      data.audience = audience.audience as CampaignSnapshot['audience']
    }
    const ads = await campaignEvidence({ ...scope, campaignSection: 'creatives' }, months)
    if ('rows' in ads && ads.status === 'observed' && 'source' in ads) {
      const creatives = ads as NonNullable<CampaignSnapshot['creatives']>
      const previews: NonNullable<CampaignSnapshot['previews']> = {}
      for (const ad of creatives.rows.filter(ad => ad.hasThumbnail).slice(0, 20)) {
        const preview = await campaignEvidence({ ...scope, campaignSection: 'preview', adId: ad.adId, creativeId: ad.creativeId }, months)
        if ('image' in preview && preview.image) previews[ad.adId + '/' + ad.creativeId] = preview.image
      }
      data.creatives = { ...creatives, rows: creatives.rows.map(ad => ({ ...ad, hasThumbnail: !!previews[ad.adId + '/' + ad.creativeId] })) }
      data.previews = previews
    }
    if (!data.audience && !data.creatives && !data.objective) throw new Error('No verified evidence received')
    // Repeat the identical ownership and period query in the write statement. Keep the newer verified capture on concurrent retries.
    const saved = await db.query(`WITH authorised AS (${campaignEvidenceSql})
      INSERT INTO meta_campaign_evidence_snapshots (media_spend_id,client_id,connection_id,account_id,campaign_id,start_date,end_date,captured_at,evidence)
      SELECT "mediaSpendId",$3,connection,$5,$6,$1::date,$2::date,$11,$10::jsonb FROM authorised
      WHERE "mediaSpendId"=$9::uuid AND status='active' AND token IS NOT NULL AND (expiry IS NULL OR expiry>now())
      ON CONFLICT (media_spend_id,client_id,start_date,end_date) DO UPDATE SET
        connection_id=EXCLUDED.connection_id,account_id=EXCLUDED.account_id,campaign_id=EXCLUDED.campaign_id,
        captured_at=EXCLUDED.captured_at,evidence=EXCLUDED.evidence
      WHERE meta_campaign_evidence_snapshots.captured_at <= EXCLUDED.captured_at`, [...bindings, row.mediaSpendId, JSON.stringify(data), asOf])
    if (saved.rowCount !== 1) throw new Error('Scope changed or a newer snapshot exists')
    console.log(JSON.stringify({ clientId, campaign, startDate, endDate, asOf, objective: !!data.objective,
      audience: Object.fromEntries(Object.entries(data.audience ?? {}).map(([k, v]) => [k, { status: v.status, groups: v.rows.length }])),
      creatives: data.creatives?.rows.length ?? null, previews: Object.keys(data.previews ?? {}).length }))
  } finally { await db.end() }
}
run().catch(() => { console.error('Campaign evidence snapshot failed. Check the selected scope and authorised sources.'); process.exitCode = 1 })
