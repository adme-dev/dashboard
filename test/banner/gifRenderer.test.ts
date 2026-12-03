import { describe, expect, it, vi } from 'vitest'
import { PNG } from 'pngjs'
import { renderGif } from '../../workers/banner-share-images/src/gif.js'

describe('GIF capture', () => {
  it('captures each timeline position, encodes animated bytes and releases the browser', async () => {
    const close = vi.fn()
    const seeks: number[] = []
    const page = {
      setViewport: vi.fn(), setRequestInterception: vi.fn(), on: vi.fn(), setContent: vi.fn(),
      waitForFunction: vi.fn(),
      evaluate: vi.fn((_body: unknown, time?: number) => {
        if (time !== undefined) seeks.push(time)
        return 3.1
      }),
      screenshot: vi.fn(() => {
        const frame = new PNG({ width: 2, height: 2 })
        frame.data.fill(seeks.length > 15 ? 255 : 0)
        return PNG.sync.write(frame)
      })
    }
    const response = await renderGif({ newPage: () => page, close }, { html: '<html></html>', width: 2, height: 2, fps: 10 })
    const data = Buffer.from(await response.arrayBuffer())
    expect(data.subarray(0, 6).toString()).toBe('GIF89a')
    expect(data.at(-1)).toBe(0x3b)
    expect(data.readUInt16LE(6)).toBe(2)
    expect(seeks).toHaveLength(31)
    expect(seeks.at(-1)).toBe(3)
    expect(page.screenshot).toHaveBeenCalledTimes(31)
    expect(close).toHaveBeenCalledOnce()
  })
})
