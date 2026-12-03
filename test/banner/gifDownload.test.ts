import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ load: vi.fn(), access: vi.fn(), fetch: vi.fn(), upload: vi.fn(), insert: vi.fn() }))
vi.mock('~~/server/utils/banner/teamPreview', () => ({ teamBannerPreviewAccess: mocks.access }))
vi.mock('~~/server/utils/auth', () => ({ requireAuth: () => ({ id: 'designer' }) }))
vi.mock('~~/server/utils/db', () => ({ queryOne: mocks.insert }))
vi.mock('~~/server/utils/storage', () => ({ uploadFile: mocks.upload }))
vi.mock('~~/server/utils/rateLimit', () => ({ enforceRateLimit: vi.fn() }))
vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
vi.stubGlobal('getQuery', (event: { query: unknown }) => event.query)
vi.stubGlobal('readBody', (event: { body: unknown }) => event.body)
vi.stubGlobal('createError', (detail: object) => Object.assign(new Error(), detail))
const { default: handler } = await import('~~/server/api/agency/banner-studio/export-gif.post')
function run(formats: unknown[] = [{ key: 'custom_600x600', html: 'caller-supplied HTML' }], download = '1') {
  return handler({ query: { download }, body: { projectId: 'subaru', formats, fps: 10 },
    context: { cloudflare: { env: { BANNER_SHARE_IMAGES: { fetch: mocks.fetch } } } } } as never)
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.access.mockReturnValue({ load: mocks.load })
  mocks.load.mockResolvedValue({ project: { id: 'subaru', canvasData: {
    custom_600x600: { layers: [], playback: { duration: 3.1, loopCount: 0 } }
  } }, fonts: [] })
  mocks.fetch.mockResolvedValue(new Response('GIF89a', { headers: { 'Content-Type': 'image/gif' } }))
})
describe('GIF downloads', () => {
  it('renders the authorized saved custom layout and returns downloadable bytes', async () => {
    const response = await run() as Response
    expect(mocks.access).toHaveBeenCalledWith(expect.anything(), 'subaru')
    const format = await mocks.fetch.mock.calls[0][0].json()
    expect(format).toMatchObject({ width: 600, height: 600, fps: 10 })
    expect(format.html).toContain('__engagrFrame')
    expect(format.html).not.toContain('caller-supplied HTML')
    expect(await response.text()).toBe('GIF89a')
    expect(mocks.upload).not.toHaveBeenCalled()
  })
  it('retains stored export results for existing API clients', async () => {
    mocks.upload.mockResolvedValue({ url: '/file.gif', size: 123 })
    expect(await run(undefined, '0')).toEqual([{ formatKey: 'custom_600x600', url: '/file.gif', fileSize: 123 }])
    expect(mocks.insert).toHaveBeenCalledOnce()
  })
  it('rejects missing sizes and propagates authorization failures before rendering', async () => {
    await expect(run([null])).rejects.toMatchObject({ statusCode: 400 })
    await expect(run([{ key: 'custom_300x300' }])).rejects.toMatchObject({ statusCode: 400 })
    mocks.load.mockRejectedValueOnce(new Error('Forbidden'))
    await expect(run()).rejects.toThrow('Forbidden')
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
  it('rejects a failed or non-image renderer response', async () => {
    mocks.fetch.mockResolvedValue(new Response('error page'))
    await expect(run()).rejects.toMatchObject({ statusCode: 502 })
  })
})
