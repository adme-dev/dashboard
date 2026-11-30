// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h } from 'vue'
import ClientVideoPreview from '~/components/banner/ClientVideoPreview.client.vue'

let app: ReturnType<typeof createApp> | undefined
let root: HTMLElement | undefined

afterEach(() => {
  app?.unmount()
  root?.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('waits for the preparation limit to reset and retries on the same preview', async () => {
  vi.useFakeTimers()
  const formatKey = 'custom_1200x1200'
  const video = { formatKey, revision: 'current', status: 'missing', url: null, canRetry: false }
  const retryAt = new Date(Date.now() + 5000).toISOString()
  const request = vi.fn()
    .mockResolvedValueOnce({ videos: [video] })
    .mockRejectedValueOnce({ statusCode: 429, data: { statusMessage: `Rate limit exceeded. Try again after ${retryAt}` } })
    .mockResolvedValueOnce({ videos: [video] })
    .mockResolvedValueOnce({ status: 'queued' })
  vi.stubGlobal('$fetch', request)
  root = document.createElement('div')
  document.body.append(root)
  app = createApp(ClientVideoPreview, { shareToken: 'share', canvas: { [formatKey]: { layers: [] } } })
  app.component('UButton', { render() { return h('button', this.$slots.default?.()) } })
  app.component('UIcon', { render() { return null } })
  app.mount(root)

  await vi.advanceTimersByTimeAsync(0)
  expect(root.textContent).toContain('This page will retry automatically')
  await vi.advanceTimersByTimeAsync(5999)
  expect(request).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(request).toHaveBeenCalledTimes(4)
  expect(request.mock.calls[3]).toEqual([
    '/api/public/banner-share/share/videos',
    expect.objectContaining({ method: 'POST', body: { formatKey } })
  ])
  expect(root.textContent).toContain('Your video preview is queued')
})
