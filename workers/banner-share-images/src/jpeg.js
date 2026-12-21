/** Capture after the timeline seeks and Chromium decodes the requested video frames. */
export async function captureVideoJpeg(browser, options) {
  try {
    const page = await browser.newPage()
    const allowed = options.allowRequestPattern.map(pattern => new RegExp(pattern))
    await page.setViewport(options.viewport)
    await page.setRequestInterception(true)
    page.on('request', request => allowed.some(pattern => pattern.test(request.url()))
      ? request.continue()
      : request.abort())
    await page.setContent(options.html, options.gotoOptions)
    await page.addScriptTag(options.addScriptTag[0])
    await page.waitForSelector('[data-share-image-ready], [data-share-image-error]', { timeout: options.waitForSelector.timeout })
    if (await page.$('[data-share-image-error]')) throw new Error('Banner media could not be decoded')
    const jpeg = await page.screenshot({ type: 'jpeg', quality: options.screenshotOptions.quality })
    return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } })
  } finally {
    await browser.close()
  }
}
