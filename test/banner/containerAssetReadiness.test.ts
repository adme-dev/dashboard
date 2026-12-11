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
    expect(page.waitForFunction).toHaveBeenCalledWith(expect.any(Function), { polling: 100, timeout: 30000 })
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
})

it('rechecks a stalled video after one bounded retry without reloading ready media', async () => {
  const recovered = { fontsReady: true, images: [], videos: [{ index: 0, ready: true, failed: false }, { index: 1, ready: true, failed: false }] }
  const stalled = { ...recovered, videos: [recovered.videos[0], { index: 1, ready: false, failed: false }] }
  const page = {
    waitForFunction: vi.fn().mockRejectedValue(new Error('Timed out')),
    evaluate: vi.fn().mockResolvedValueOnce(stalled).mockResolvedValueOnce(undefined).mockResolvedValueOnce(recovered)
  }
  await expect(waitForBannerAssets(page, 1000, { retryVideos: true })).resolves.toBeUndefined()
  expect(page.evaluate).toHaveBeenNthCalledWith(2, expect.any(Function), { indexes: [1], budgetMs: 1000 })
  expect(page.evaluate).toHaveBeenCalledTimes(3)
})

it('reports a failed retry and does not accept missing footage', async () => {
  const state = { fontsReady: true, images: [], videos: [{ index: 0, ready: false, failed: true }] }
  const page = {
    waitForFunction: vi.fn().mockResolvedValue(undefined),
    evaluate: vi.fn().mockResolvedValueOnce(state).mockResolvedValueOnce(undefined).mockResolvedValueOnce(state)
  }
  await expect(waitForBannerAssets(page, 1000, { retryVideos: true })).rejects.toThrow('videos=0')
  expect(page.evaluate).toHaveBeenCalledTimes(3)
})
