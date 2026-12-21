// workers/audio-jobs/container/bannerCapture.mjs
// Chromium captures GSAP frames of a banner HTML page at WxH; ffmpeg encodes to MP4.
// Ported from the former server/api/agency/banner-studio/export-video.post.ts loop.
// Uses Puppeteer Core to drive the Chromium binary installed in the container.
import { execFile, spawn } from 'node:child_process'
import { mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { createPageDiagnostics, resolveFrameRuntime, seekFrameRuntime, waitForBannerAssets } from './frameRuntime.mjs'

import { readBannerAudioManifest, buildBannerAudioMixArgs, MAX_AUDIO_BYTES, MAX_VIDEO_AUDIO_BYTES } from './bannerAudioRender.mjs'
import { downloadBannerAudio } from './bannerAudioDownload.mjs'

const MAX_FRAMES = 1800
const execFileAsync = promisify(execFile)

const allowedJpegResources = [
  /^https:\/\/app\.xeroflow\.io\/api\/public\/banner-assets\/v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
  /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/gsap\/3\.12\.2\/(gsap|CustomEase|MotionPathPlugin)\.min\.js$/,
  /^https:\/\/fonts\.googleapis\.com\/css2\?/,
  /^https:\/\/fonts\.gstatic\.com\//
]

export async function captureBannerJpeg(browser, { html, width, height, time, quality }) {
  const page = await browser.newPage()
  await page.setViewport({ width, height, deviceScaleFactor: 1 })
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    const url = request.url()
    const type = request.resourceType()
    const inlineImage = type === 'image' && /^data:image\//i.test(url)
    const inlineMedia = type === 'media' && /^(?:blob:|data:video\/)/i.test(url)
    return inlineImage || inlineMedia || allowedJpegResources.some(pattern => pattern.test(url))
      ? request.continue()
      : request.abort()
  })
  await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 12000 })
  const { mode } = await resolveFrameRuntime(page, 5)
  if (mode !== 'runtime') throw new Error('Banner JPEG requires the frame runtime')
  await page.evaluate((target) => {
    window.__engagrFrame.seek(0)
    window.__engagrFrame.seek(target)
  }, time)
  await waitForBannerAssets(page, 12000, { visibleVideosOnly: true })
  // A buffered replacement can reset currentTime; replay the timeline update
  // after media is ready so we still capture the requested point in the clip.
  await page.evaluate(() => window.__engagrFrame.seek(0))
  await seekFrameRuntime(page, mode, time)
  return page.screenshot({ type: 'jpeg', quality })
}

export async function probeVideoSoundtrack(path) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error', '-max_alloc', '67108864',
    '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm',
    '-select_streams', 'a:0', '-show_entries', 'stream=index:format=duration',
    '-of', 'json', path
  ], { timeout: 10000, maxBuffer: 65536 })
  const info = JSON.parse(stdout)
  if (!info.streams?.length) return null
  const duration = Number(info.format?.duration)
  if (!Number.isFinite(duration) || duration <= 0 || duration > 86400) throw new Error('Could not determine video soundtrack duration')
  return duration
}

export async function captureBannerMp4({ html, width, height, fps, crf, quality }) {
  const audioTracks = readBannerAudioManifest(html)
  const vpW = width * (quality || 1)
  const vpH = height * (quality || 1)
  const puppeteer = (await import('puppeteer-core')).default
  const browser = await puppeteer.launch({
    // The HTTP server drains accepted jobs before allowing process exit.
    handleSIGTERM: false,
    handleSIGINT: false,
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  })
  const tmp = join(tmpdir(), `banner-${randomUUID()}`)
  mkdirSync(tmp, { recursive: true })
  let page = null
  let diagnostics = null
  try {
    page = await browser.newPage()
    diagnostics = createPageDiagnostics(page)
    await page.setViewport({ width: vpW, height: vpH, deviceScaleFactor: 1 })

    // DOM content waits for the blocking GSAP script. Streaming video can keep
    // networkidle0 from ever firing. Later clips can continue buffering while
    // earlier frames render. seekFrameRuntime still waits before painting any
    // frame that shows one of those clips.
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 15000 })
    await waitForBannerAssets(page, 30000, { visibleVideosOnly: true })

    const runtime = await resolveFrameRuntime(page, 5)
    let duration = runtime.duration

    duration = Math.min(duration, 30)
    const totalFrames = Math.min(MAX_FRAMES, Math.ceil(duration * fps))

    for (let f = 0; f < totalFrames; f++) {
      const t = f / fps

      await seekFrameRuntime(page, runtime.mode, t)

      // JPEG avoids expensive PNG compression for frames that FFmpeg immediately re-encodes.
      await page.screenshot({
        path: join(tmp, `frame_${String(f).padStart(5, '0')}.jpg`),
        type: 'jpeg',
        quality: 92,
        clip: { x: 0, y: 0, width: vpW, height: vpH }
      })
    }

    const renderedDuration = totalFrames / fps
    const tracks = []
    const paths = []
    const downloaded = new Map()
    let audioBytes = 0
    const candidates = audioTracks.filter(t => t.volume > 0 && t.start < renderedDuration)
    const byteLimit = candidates.some(track => track.videoSource) ? 120 * 1024 * 1024 : 80 * 1024 * 1024
    for (const track of candidates) {
      const key = `${track.videoSource ? 'video' : 'audio'}:${track.src}`
      let source = downloaded.get(key)
      if (!source) {
        const bytes = await downloadBannerAudio(track.src, 0, track.videoSource ? MAX_VIDEO_AUDIO_BYTES : MAX_AUDIO_BYTES)
        audioBytes += bytes.length
        if (audioBytes > byteLimit) throw new Error('Banner soundtrack sources exceed the total size limit')
        const path = join(tmp, `audio_${downloaded.size}`)
        writeFileSync(path, bytes)
        source = { path, duration: track.videoSource ? await probeVideoSoundtrack(path) : undefined }
        downloaded.set(key, source)
      }
      if (source.duration === null) continue
      if (track.videoSource && source.duration !== undefined) {
        const mediaEnd = Math.min(track.mediaEnd ?? source.duration, source.duration)
        if (mediaEnd <= (track.mediaStart ?? 0)) continue
        tracks.push({ ...track, mediaEnd })
      } else {
        tracks.push(track)
      }
      paths.push(source.path)
    }
    const mix = buildBannerAudioMixArgs(tracks, paths, renderedDuration)
    const out = join(tmp, 'out.mp4')
    await new Promise((resolve, reject) => {
      const ff = spawn('ffmpeg', [
        '-y',
        '-framerate', String(fps),
        '-i', join(tmp, 'frame_%05d.jpg'),
        ...mix.inputs,
        ...mix.output,
        '-t', String(renderedDuration),
        '-c:v', 'libx264',
        '-crf', String(crf),
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        '-vf', `scale=${vpW}:${vpH}:flags=lanczos`,
        out
      ], { timeout: 120000 })
      let stderr = ''
      ff.stderr?.on('data', (d) => {
        stderr = (stderr + d.toString()).slice(-4000)
      })
      ff.on('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-800)}`)))
      ff.on('error', reject)
    })
    return readFileSync(out)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const suffix = diagnostics?.events?.length ? ` diagnostics=${diagnostics.format()}` : ''
    throw new Error(`${message}${suffix}`, { cause: e })
  } finally {
    await page?.close().catch(() => {})
    await browser.close().catch(() => {})
    try {
      rmSync(tmp, { recursive: true, force: true })
    } catch { /* ignore */ }
  }
}
