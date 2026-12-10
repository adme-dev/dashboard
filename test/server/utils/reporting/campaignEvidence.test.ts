import { expect, it, vi } from 'vitest'
import { campaignEvidence, type CampaignRequest, type EvidenceMonth } from '~~/server/utils/reporting/campaignEvidence'

const request: CampaignRequest = { platform: 'meta', accountId: '11', campaignId: '22', startDate: '2026-11-01', endDate: '2026-11-30' }
const month: EvidenceMonth = { period: '2026-11', connection: 'c', token: 'example', status: 'active', expiry: null,
  currency: 'AUD', objective: null, days: [{ day: '2026-11-03', impressions: 50, clicks: 0, spend: 1 }], asOf: '2026-12-02' }
const row = { account_id: '11', campaign_id: '22', date_start: request.startDate, date_stop: request.endDate }

it('withholds unowned, discontinuous and expired provider scope before fetching', async () => {
  const read = vi.fn()
  const audience = { ...request, campaignSection: 'audience' as const }
  expect(await campaignEvidence(audience, [], read)).toEqual({ status: 'withheld' })
  for (const months of [[month], [{ ...month, expiry: 'invalid' }]]) {
    await campaignEvidence({ ...audience, startDate: '2026-10-31' }, months, read)
  }
  await campaignEvidence(audience, [{ ...month, expiry: '2000-01-01' }], read)
  expect(read).not.toHaveBeenCalled()
})

it('keeps sparse days, unverified currency and missing actions distinct from zero', async () => {
  const read = vi.fn().mockResolvedValue([{ ...row, inline_link_clicks: '0' }])
  const report = await campaignEvidence(request, [{ ...month, currency: null }], read)
  expect(report).toMatchObject({ currency: null, daily: [{ day: '2026-11-03', spend: null, clicks: 0 }],
    objective: { linkClicks: 0, landingPageViews: null, onsiteLeads: null } })
})

it('isolates failed breakdowns and suppresses small or missing reach without inventing a remainder', async () => {
  const read = vi.fn(async (_edge: string, q: Record<string, string>) => {
    if (q.breakdowns === 'region') return [{ ...row, campaign_id: '99' }]
    if (q.breakdowns !== 'age') throw new Error()
    return [{ ...row, age: '25-34', reach: '20', account_currency: 'AUD', spend: '10', inline_link_clicks: '0' },
      { ...row, age: '18-24', reach: '3' }]
  })
  const report = await campaignEvidence({ ...request, campaignSection: 'audience' }, [month], read)
  expect(report).toMatchObject({ audience: { age: { status: 'partial', rows: [{ age: '25-34', linkClicks: 0, spend: 10 }] },
    region: { status: 'unavailable', rows: [] }, placementDevice: { status: 'unavailable' } } })
})

it('matches the current ad to period delivery and never returns a provider media URL', async () => {
  const hash = 'a'.repeat(32)
  const read = vi.fn(async (edge: string) => edge === 'adimages' ? [{ hash, url_128: 'https://example.test/signed' }] : edge === 'ads'
    ? ['33', '44'].map(id => ({ ...row, id, creative: { id: '55', image_hash: hash, thumbnail_url: 'https://example.test/signed' } }))
    : [{ ...row, ad_id: '33', impressions: '200' }])
  const report = await campaignEvidence({ ...request, campaignSection: 'creatives' }, [month], read)
  expect(report).toMatchObject({ rows: [{ adId: '33', creativeId: '55', hasThumbnail: true }] })
  expect(JSON.stringify(report)).not.toContain('signed')
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    expect(await campaignEvidence({ ...request, campaignSection: 'preview', adId: '44', creativeId: '55' }, [month], read))
      .toMatchObject({ status: 'unavailable' })
    expect(await campaignEvidence({ ...request, campaignSection: 'preview', adId: '33', creativeId: '55' }, [month], read))
      .toMatchObject({ status: 'unavailable' })
    expect(fetch).not.toHaveBeenCalled()
  } finally { fetch.mockRestore() }
})

it('aggregates only additive Google location rows and retains unknown clicks', async () => {
  const { googleAudienceDimension } = await import('~~/server/utils/reporting/googleCampaignAudience')
  const base = { customer: { id: '11', currencyCode: 'AUD' }, campaign: { id: '22' }, segments: { geoTargetCity: 'geoTargetConstants/1' } }
  const query = vi.fn().mockResolvedValueOnce({ more: 0, rows: [
    { ...base, metrics: { impressions: '6', clicks: '1', costMicros: '50000' } },
    { ...base, metrics: { impressions: '4', costMicros: '20000' } },
  ] }).mockResolvedValueOnce({ more: 0, rows: [{ geoTargetConstant: { resourceName: 'geoTargetConstants/1', canonicalName: 'City' } }] })
  expect(await googleAudienceDimension(request, 'city', query)).toMatchObject({
    source: 'google_ads_user_location_view', rows: [{ city: 'City', clicks: null, impressions: 10, currency: 'AUD', spend: 0.07 }],
  })
  expect(query.mock.calls[0]![0]).toContain('FROM user_location_view')
})

it('keeps catalogue templates and bare provider thumbnails out of the artwork card', async () => {
  const read = vi.fn(async (edge: string) => edge === 'ads' ? [{ ...row, id: '33',
    creative: { id: '55', image_hash: 'f'.repeat(32), object_story_spec: { template_data: {} }, thumbnail_url: 'https://placeholder.fbcdn.net/icon.png' } }]
    : [{ ...row, ad_id: '33', impressions: '20' }])
  expect(await campaignEvidence({ ...request, campaignSection: 'creatives' }, [month], read))
    .toMatchObject({ rows: [{ hasThumbnail: false, mediaBasis: 'catalogue_template' }] })
  expect(await campaignEvidence({ ...request, campaignSection: 'preview', adId: '33', creativeId: '55' }, [month], read))
    .toMatchObject({ status: 'unavailable' })
  expect(read.mock.calls.some(([edge]) => edge === 'adimages')).toBe(false)
})

it('serves exact preview evidence only for a matched creative with a current connection', async () => {
  const image = { mime: 'image/jpeg', base64: '/9j/' }
  const saved = { ...month, snapshot: { asOf: '2026-12-05T02:00:00Z', data: {
    creatives: { status: 'observed', rows: [{ adId: '33', creativeId: '55', hasThumbnail: true }] },
    previews: { '33/55': image }
  } } }
  const read = vi.fn().mockRejectedValue(new Error('unavailable'))
  const preview = { ...request, campaignSection: 'preview' as const, adId: '33', creativeId: '55' }
  expect(await campaignEvidence(preview, [saved], read)).toMatchObject({ status: 'observed', image })
  expect(read).not.toHaveBeenCalled()
  expect(await campaignEvidence(preview, [{ ...saved, token: null }], read)).toMatchObject({ status: 'unavailable' })
  expect(await campaignEvidence({ ...preview, adId: '34' }, [saved], read)).toMatchObject({ status: 'unavailable' })
})

it('uses Workers-compatible redirect manual mode and fails closed on 3xx responses', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    if (init?.redirect === 'error') throw new TypeError('Invalid redirect value')
    return new Response(null, { status: 302, headers: { location: 'https://example.test/elsewhere' } })
  })
  try {
    const report = await campaignEvidence({ ...request, campaignSection: 'audience' }, [month])
    expect(report).toMatchObject({
      audience: {
        age: { status: 'unavailable', rows: [] },
        region: { status: 'unavailable', rows: [] },
        placementDevice: { status: 'unavailable', rows: [] }
      }
    })
    expect(fetchSpy).toHaveBeenCalled()
    expect(fetchSpy.mock.calls.every(([, init]) => init?.redirect === 'manual')).toBe(true)
  } finally {
    fetchSpy.mockRestore()
  }
})
