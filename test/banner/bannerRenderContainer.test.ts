import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

import { inlineManagedBannerImages, prepareBannerCaptureHtml, uploadBannerMp4 } from '~~/workers/audio-jobs/src/bannerRenderContainer'

describe('uploadBannerMp4', () => {
  it('returns the private same-origin job download route after storing the MP4', async () => {
    const put = vi.fn().mockResolvedValue(undefined)
    const result = await uploadBannerMp4(
      { AUDIO_BUCKET: { put } } as Parameters<typeof uploadBannerMp4>[0],
      '22222222-2222-4222-8222-222222222222',
      'leaderboard',
      new Uint8Array([1, 2, 3]),
      '11111111-1111-4111-8111-111111111111'
    )

    expect(result).toEqual({
      r2Key: 'banner-videos/22222222-2222-4222-8222-222222222222/11111111-1111-4111-8111-111111111111.mp4',
      url: '/api/agency/banner-studio/export-video/jobs/11111111-1111-4111-8111-111111111111/download',
      size: 3
    })
  })

  it('isolates attempt objects while retaining the stable job download URL', async () => {
    const put = vi.fn().mockResolvedValue(undefined)
    const env = { AUDIO_BUCKET: { put } } as Parameters<typeof uploadBannerMp4>[0]
    const first = await uploadBannerMp4(env, 'project', 'format', new Uint8Array([1]), 'job', 'first-attempt')
    const second = await uploadBannerMp4(env, 'project', 'format', new Uint8Array([2]), 'job', 'second-attempt')
    expect(first.r2Key).not.toBe(second.r2Key)
    expect(first.url).toBe(second.url)
    expect(second.url).toBe('/api/agency/banner-studio/export-video/jobs/job/download')
  })

  it('does not embed an unsafe format key in the R2 object path', async () => {
    const put = vi.fn().mockResolvedValue(undefined)
    const result = await uploadBannerMp4(
      { AUDIO_BUCKET: { put } } as Parameters<typeof uploadBannerMp4>[0],
      '22222222-2222-4222-8222-222222222222',
      '../日本語 / takeover',
      new Uint8Array([1]),
      '11111111-1111-4111-8111-111111111111'
    )

    expect(result.r2Key).toBe('banner-videos/22222222-2222-4222-8222-222222222222/11111111-1111-4111-8111-111111111111.mp4')
  })
})

describe('video frame capture startup', () => {
  it('parks the generated timeline after initialization and before the renderer waits for video', () => {
    const input = '<body><video src="/clip.mp4"></video><script>window.__engagrFrame = runtime</script></body>'
    const result = prepareBannerCaptureHtml(input)
    expect(result).toMatch(/= runtime<\/script><script>\s*window\.__engagrFrame\?\.seek\(0\);/)
    expect(result).toMatch(/<\/script><\/body>$/)
  })

  it('reopens failed or stalled HTTP media once and leaves ready or inline media alone', () => {
    vi.useFakeTimers()
    try {
      function video(src: string, readyState = 0) {
        return Object.assign(new EventTarget(), { src, readyState, HAVE_CURRENT_DATA: 2, error: null, load: vi.fn() })
      }
      const failed = video('https://assets.example.com/fail.mp4')
      const stalled = video('https://assets.example.com/stalled.mp4')
      const ready = video('https://assets.example.com/ready.mp4', 2)
      const loaded = video('https://assets.example.com/loaded.mp4')
      const inline = video('data:video/mp4;base64,eA==')
      const html = prepareBannerCaptureHtml('<video></video>')
      const script = html.match(/<script>([\s\S]*)<\/script>/)![1]!
      const seek = vi.fn()
      runInNewContext(script, {
        window: { __engagrFrame: { seek } }, setTimeout, clearTimeout,
        document: { querySelectorAll: () => [failed, stalled, ready, loaded, inline] }
      })
      expect(seek).toHaveBeenCalledWith(0)
      failed.dispatchEvent(new Event('error'))
      failed.dispatchEvent(new Event('error'))
      loaded.readyState = 2
      loaded.dispatchEvent(new Event('loadeddata'))
      vi.advanceTimersByTime(5000)
      stalled.dispatchEvent(new Event('progress'))
      vi.advanceTimersByTime(5000)
      expect(stalled.load).not.toHaveBeenCalled()
      vi.advanceTimersByTime(4000)
      expect(stalled.load).toHaveBeenCalledTimes(1)
      expect(failed.load).toHaveBeenCalledTimes(1)
      for (const untouched of [ready, loaded, inline]) expect(untouched.load).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('permits buffering only from the same managed asset path in generated previews', () => {
    const assetPath = 'https://app.xeroflow.io/api/public/banner-assets/'
    const input = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src data: ${assetPath}; img-src data: ${assetPath};"><video></video>`
    expect(prepareBannerCaptureHtml(input)).toContain(`media-src data: blob: ${assetPath}; connect-src ${assetPath}; img-src data: ${assetPath};`)
    const custom = input.replace("default-src 'none';", "default-src 'none'; connect-src 'none';")
    expect(prepareBannerCaptureHtml(custom)).toContain(custom)
  })

  it('preserves the original render input for banners without video', () => {
    const input = '<body><img src="/offer.png"></body>'
    expect(prepareBannerCaptureHtml(input)).toBe(input)
  })
})

describe('managed stills in video render input', () => {
  const managed = 'https://app.xeroflow.io/api/public/banner-assets/v1.example.signature'

  it('reads each signed raster once without following redirects and preserves unrelated sources', async () => {
    const request = vi.fn().mockResolvedValue(new Response(new Uint8Array([12, 34, 56]), {
      headers: { 'content-type': 'image/jpeg' }
    }))
    const input = `<video src="${managed}"><img src="${managed}"><img src="${managed}"><img src="https://example.com/external.png">`
    const output = await inlineManagedBannerImages(input, request)
    expect(request).toHaveBeenCalledExactlyOnceWith(managed, { redirect: 'manual', signal: expect.any(AbortSignal) })
    expect(output).toBe(`<video src="${managed}"><img src="data:image/jpeg;base64,DCI4"><img src="data:image/jpeg;base64,DCI4"><img src="https://example.com/external.png">`)
  })

  it('keeps the saved source when a request fails or would exceed the byte limit', async () => {
    const input = `<video></video><img src="${managed}">`
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(4 * 1024 * 1024 + 1), {
        headers: { 'content-type': 'image/png' }
      }))
    await expect(inlineManagedBannerImages(input, request)).resolves.toBe(input)
    await expect(inlineManagedBannerImages(input, request)).resolves.toBe(input)
    expect(request).toHaveBeenCalledTimes(2)
  })
})
