/** Capture after the timeline seeks and Chromium decodes the requested video frames. */
export async function captureVideoJpeg(browser, options) {
  let stage = 'open-page'
  let blockedRequests = 0
  let failedResponses = 0
  try {
    const page = await browser.newPage()
    const allowed = options.allowRequestPattern.map(pattern => new RegExp(pattern))
    stage = 'configure-page'
    await page.setViewport(options.viewport)
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (allowed.some(pattern => pattern.test(request.url()))) return request.continue()
      blockedRequests++
      return request.abort()
    })
    page.on('response', (response) => {
      if (response.status() >= 400) failedResponses++
    })
    stage = 'load-document'
    await page.setContent(options.html, options.gotoOptions)
    stage = 'wait-for-frame'
    await page.addScriptTag(options.addScriptTag[0])
    await page.waitForSelector('[data-share-image-ready], [data-share-image-error]', { timeout: options.waitForSelector.timeout })
    if (await page.$('[data-share-image-error]')) {
      stage = 'frame-error'
      const media = await page.evaluate(() => ({
        timelineReady: Boolean(window.__engagrTimeline),
        failedImages: Array.from(document.images).filter(image => image.complete && !image.naturalWidth).length,
        videoErrors: Array.from(document.querySelectorAll('video'), video => video.error?.code || 0).slice(0, 20)
      })).catch(() => undefined)
      console.warn('Banner JPEG frame unavailable', media)
      throw new Error('Banner media could not be decoded')
    }
    stage = 'screenshot'
    const jpeg = await page.screenshot({ type: 'jpeg', quality: options.screenshotOptions.quality })
    return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } })
  } catch (error) {
    console.warn('Banner JPEG capture failed', { stage, blockedRequests, failedResponses, timedOut: error?.name === 'TimeoutError' })
    throw error
  } finally {
    await browser.close()
  }
}
