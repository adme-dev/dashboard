import { GIFEncoder, quantize, applyPalette } from 'gifenc'
import pngjs from 'pngjs/browser.js'
import { SHARE_IMAGE_REQUESTS } from '../../../shared/bannerShareCapture'

const allowed = SHARE_IMAGE_REQUESTS.map(pattern => new RegExp(pattern))

/** One browser session per layout keeps fonts, videos and images loaded across frames. */
export async function renderGif(browser, { html, width, height, fps }) {
  try {
    const page = await browser.newPage()
    await page.setViewport({ width, height, deviceScaleFactor: 1 })
    await page.setRequestInterception(true)
    page.on('request', req => {
      if (allowed.some(pattern => pattern.test(req.url()))) return req.continue()
      return req.abort()
    })
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 20000 })
    await page.waitForFunction(() => window.__engagrFrame?.ready, { timeout: 15000 })
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(Array.from(document.images, image => image.decode()))
    })
    const duration = await page.evaluate(() => window.__engagrFrame.duration)
    if (!(duration > 0 && duration <= 300)) throw new Error('Invalid timeline duration')
    // Spread the bounded sample over the whole timeline, including its final scene.
    const frames = Math.min(100, Math.ceil(duration * fps))
    const gif = GIFEncoder()
    for (let frame = 0; frame < frames; frame++) {
      await page.evaluate(time => window.__engagrFrame.seek(time), frame * duration / frames)
      await page.waitForFunction(() => Array.from(document.querySelectorAll('video')).every(video => !video.seeking && (video.readyState >= 2 || !video.currentSrc)), { timeout: 10000 })
      const bytes = await page.screenshot({ type: 'png' })
      const { data } = pngjs.PNG.sync.read(Buffer.from(bytes))
      const palette = quantize(data, 256)
      const delay = 10 * (Math.round((frame + 1) * duration * 100 / frames) - Math.round(frame * duration * 100 / frames))
      gif.writeFrame(applyPalette(data, palette), width, height, { palette, delay })
      if (gif.bytesView().length > 24 * 1024 * 1024) throw new Error('GIF exceeds 24 MB')
    }
    gif.finish()
    return new Response(gif.bytesView(), { headers: { 'Content-Type': 'image/gif' } })
  } finally {
    await browser.close()
  }
}
