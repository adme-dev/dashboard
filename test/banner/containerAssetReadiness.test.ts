import { describe, expect, it, vi } from 'vitest'
import { waitForBannerAssets } from '../../workers/audio-jobs/container/frameRuntime.mjs'

describe('banner container asset readiness', () => {
  it('accepts ready media without waiting for unrelated network requests', async () => {
    const page = {
      waitForFunction: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue({
        fontsReady: true,
        images: [{ index: 0, ready: true, failed: false }],
        videos: [{ index: 0, ready: true, failed: false }]
      })
    }

    await expect(waitForBannerAssets(page)).resolves.toBeUndefined()
    expect(page.waitForFunction).toHaveBeenCalledWith(expect.any(Function), { polling: 100, timeout: 30000 }, false)
  })

  it('stops when a media asset fails instead of exporting a blank video', async () => {
    const page = {
      waitForFunction: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue({
        fontsReady: true,
        images: [{ index: 0, ready: true, failed: false }],
        videos: [{ index: 0, ready: false, failed: true }]
      })
    }

    await expect(waitForBannerAssets(page)).rejects.toThrow('videos=0')
  })

  it('identifies the still-pending asset when readiness times out', async () => {
    const page = {
      waitForFunction: vi.fn().mockRejectedValue(new Error('Timed out')),
      evaluate: vi.fn().mockResolvedValue({
        fontsReady: true,
        images: [],
        videos: [{ index: 0, ready: false, failed: false }]
      })
    }

    await expect(waitForBannerAssets(page, 1000)).rejects.toThrow('videos=0')
  })

  it('defers an offscreen clip at startup and still requires it once visible', async () => {
    let visible = false
    const clips = [
      { readyState: 2, checkVisibility: () => true },
      { readyState: 0, checkVisibility: () => visible }
    ]
    const doc = { fonts: { status: 'loaded' }, images: [], querySelectorAll: () => clips }
    vi.stubGlobal('document', doc)
    const page = {
      async waitForFunction(predicate: (visibleOnly: boolean) => boolean, _options: unknown, visibleOnly: boolean) {
        if (!predicate(visibleOnly)) throw new Error('Timed out')
      },
      async evaluate<T>(read: (visibleOnly: boolean) => T, visibleOnly: boolean) {
        return read(visibleOnly)
      }
    }
    try {
      await expect(waitForBannerAssets(page, 1000, { visibleVideosOnly: true })).resolves.toBeUndefined()
      await expect(waitForBannerAssets(page, 1000)).rejects.toThrow('videos=1')
      visible = true
      await expect(waitForBannerAssets(page, 1000, { visibleVideosOnly: true })).rejects.toThrow('videos=1')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
