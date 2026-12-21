import { bannerShareCaptureOptions } from '../../../shared/bannerShareCapture'

interface Env {
  BROWSER: { quickAction: (action: 'screenshot', options: Record<string, unknown>) => Promise<Response> }
  BANNER_JPEG?: Fetcher
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname
    const exporting = path === '/export-slide'
    const gif = path === '/export-gif'
    if (request.method !== 'POST' || (!gif && !exporting && path !== '/screenshot')) return new Response(null, { status: 404 })
    if (Number(request.headers.get('content-length')) > 3 * 1024 * 1024) return new Response(null, { status: 413 })
    let input: { html?: unknown, width?: unknown, height?: unknown, time?: unknown, quality?: unknown, fps?: unknown }
    try {
      input = await request.json()
    } catch {
      return new Response(null, { status: 400 })
    }
    if (!input || typeof input !== 'object') return new Response(null, { status: 400 })
    const { html, width, height, time, quality } = input
    const limit = gif ? 2000 : exporting ? 8000 : 1200
    if (typeof html !== 'string' || html.length > 2 * 1024 * 1024
      || typeof width !== 'number' || !Number.isInteger(width) || width < 1 || width > limit
      || typeof height !== 'number' || !Number.isInteger(height) || height < 1 || height > limit
      || (!gif && (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time > 300))) {
      return new Response(null, { status: 400 })
    }
    if (gif) {
      if (typeof input.fps !== 'number' || !Number.isInteger(input.fps) || input.fps < 5 || input.fps > 15) return new Response(null, { status: 400 })
      const { renderGif } = await import('./gif.js')
      const { default: puppeteer } = await import('@cloudflare/puppeteer')
      return renderGif(await puppeteer.launch(env.BROWSER as Parameters<typeof puppeteer.launch>[0]), { html, width, height, fps: input.fps })
    }
    const options = bannerShareCaptureOptions(html, width, height, time as number)
    if (exporting) {
      if (typeof quality !== 'number' || !Number.isInteger(quality) || quality < 1 || quality > 100) return new Response(null, { status: 400 })
      options.screenshotOptions.quality = quality
      if (/<video\b/i.test(html)) {
        if (env.BANNER_JPEG) {
          return env.BANNER_JPEG.fetch('https://audio-jobs/render-banner-jpeg', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ html, width, height, time, quality }),
            signal: AbortSignal.timeout(26000)
          }).catch(() => new Response(null, { status: 503 }))
        }
        const { captureVideoJpeg } = await import('./jpeg.js')
        const { default: puppeteer } = await import('@cloudflare/puppeteer')
        const browser = await puppeteer.launch(env.BROWSER as Parameters<typeof puppeteer.launch>[0]).catch(() => {
          console.warn('Banner JPEG browser launch failed')
          return null
        })
        if (!browser) return new Response(null, { status: 503 })
        try {
          return await captureVideoJpeg(browser, options)
        } catch {
          return new Response(null, { status: 503 })
        }
      }
    }
    return env.BROWSER.quickAction('screenshot', options)
  }
}
