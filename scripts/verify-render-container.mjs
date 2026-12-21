// Run inside the built image, without mounting application source over /app:
// docker run --rm --platform linux/amd64 --network none --entrypoint node \
//   -v "$PWD/scripts/verify-render-container.mjs:/verification.mjs:ro" IMAGE /verification.mjs
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { request } from 'node:http'
import { once } from 'node:events'

const dir = mkdtempSync(join(tmpdir(), 'render-verification-'))
const origin = 'http://127.0.0.1:8080'
const drainSignal = process.env.VERIFY_DRAIN_SIGNAL || 'SIGTERM'
assert.ok(['SIGTERM', 'SIGINT'].includes(drainSignal))
let logs = ''
const server = spawn(process.execPath, ['/app/server.mjs'], { stdio: ['ignore', 'pipe', 'pipe'] })
for (const stream of [server.stdout, server.stderr]) {
  stream.on('data', (b) => {
    logs = (logs + b).slice(-16000)
  })
}
const ffmpeg = args => execFileSync('ffmpeg', ['-v', 'error', '-threads', '1', '-filter_complex_threads', '1', '-y', ...args], { timeout: 60000 })
const post = (path, body, headers = {}) => fetch(origin + path, {
  method: 'POST', body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...headers }, signal: AbortSignal.timeout(120000)
})
async function output(response, name, kind) {
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(response.status, 200, `${name}: ${bytes.toString().slice(0, 500)}\n${logs}`)
  assert.ok(response.headers.get('content-type')?.startsWith(kind), name)
  const path = join(dir, name)
  writeFileSync(path, bytes)
  const facts = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], { timeout: 30000 }))
  ffmpeg(['-i', path, '-f', 'null', '-']) // Decode the entire result, not just its headers.
  return { facts, path }
}
try {
  let ready = false
  for (let n = 0; n < 100; n++) {
    if (server.exitCode !== null) throw new Error(`Server exited: ${logs}`)
    ready = await fetch(origin + '/health').then(r => r.ok).catch(() => false)
    if (ready) break
    await delay(100)
  }
  assert.ok(ready, `Server readiness: ${logs}`)
  console.log(execFileSync('ffmpeg', ['-version'], { encoding: 'utf8' }).split('\n')[0])
  const tonePath = join(dir, 'tone.wav')
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', tonePath])
  const tone = readFileSync(tonePath)
  const probe = await post('/probe', tone, { 'x-probe-size': String(tone.length) })
  assert.equal(probe.status, 200)
  assert.deepEqual(await probe.json(), { kind: 'audio', durationSeconds: 1 })
  for (const bad of ['not media', '#EXTM3U\n#EXTINF:1\nhttp://127.0.0.1/private']) {
    assert.equal((await post('/probe', Buffer.from(bad), { 'x-probe-size': String(Buffer.byteLength(bad)) })).status, 422)
  }
  const normalized = await output(await post('/render', tone, {
    'x-audio-profile': JSON.stringify({ format: 'wav', lufs: -16, truePeak: -1, lra: 11, maxDurationSec: 1, fadeOutSec: 0.1 })
  }), 'normalized.wav', 'audio/')
  assert.equal(normalized.facts.streams[0].codec_name, 'pcm_s16le')
  const timeline = await output(await post('/render-timeline', {
    plan: { inputs: [{}], filterComplex: '[0:a]anull[mix]', outLabel: '[mix]', sampleRate: 48000 },
    files: [{ b64: tone.toString('base64') }]
  }), 'timeline.wav', 'audio/wav')
  assert.ok(Math.abs(Number(timeline.facts.format.duration) - 1) < 0.02)
  const videoPath = join(dir, 'source.mp4')
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=12:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath])
  const composite = await output(await post('/render-composite', {
    plan: { inputs: [{}], overlayInputs: [], filterComplex: '[0:v]format=yuv420p[vout]', vLabel: '[vout]', aLabel: null, profile: { fps: 12, videoBitrate: '200k' } },
    files: [{ b64: readFileSync(videoPath).toString('base64') }]
  }), 'composite.mp4', 'video/mp4')
  assert.equal(composite.facts.streams[0].codec_name, 'h264')
  assert.equal(composite.facts.streams[0].width, 64)
  const copyHtml = '<html><body style="margin:0;background:white"><div data-storyboard-copy-id="copy1" style="position:absolute;left:5px;top:5px;color:black;background:white;font:16px Arial">Test</div></body></html>'
  const copy = { html: copyHtml, width: 128, height: 64, fps: 2, durationSec: 0.5, required: [{ clipId: 'copy1', text: 'Test', startSec: 0, durationSec: 0.5 }] }
  const measured = await post('/measure-copy', copy)
  const measuredBody = await measured.text()
  assert.equal(measured.status, 200, measuredBody + '\n' + logs)
  assert.deepEqual(JSON.parse(measuredBody).findings, [])
  const mismatch = await post('/measure-copy', { ...copy, required: [{ ...copy.required[0], text: 'Wrong' }] })
  assert.equal(mismatch.status, 200)
  assert.ok((await mismatch.json()).findings.some(f => f.code === 'COPY_TEXT_MISMATCH'))
  // Exercise Chromium overlay capture AND ffmpeg composition in the packaged service.
  const overlay = await output(await post('/render-composite', {
    plan: { inputs: [{}], overlayInputs: [{ clipId: 'copy1', framesPattern: 'copy/%05d.png', fps: 2 }], filterComplex: '[0:v]scale=128:64[base];[base][1:v]overlay=shortest=1[vout]', vLabel: '[vout]', aLabel: null, profile: { fps: 2, videoBitrate: '200k' } },
    files: [{ b64: readFileSync(videoPath).toString('base64') }],
    overlays: [{ ...copy, clipId: 'copy1', framesPattern: 'copy/%05d.png', requiredCopy: copy.required }]
  }), 'overlay.mp4', 'video/mp4')
  assert.equal(overlay.facts.streams[0].width, 128)
  // A footage-bearing overlay must have a decodable first frame. A black
  // screenshot is not a successful render when the embedded media failed.
  const embeddedVideo = (source, fps = 2, times = [0]) => ({
    plan: { inputs: [{}], overlayInputs: [{ clipId: 'footage', framesPattern: 'footage/%05d.png', fps }], filterComplex: `[0:v]fps=${fps},scale=128:64,drawbox=color=red:t=fill[base];[base][1:v]overlay=shortest=1[vout]`, vLabel: '[vout]', aLabel: null, profile: { format: 'reels_9x16', fps, videoBitrate: '200k' } },
    files: [{ b64: readFileSync(videoPath).toString('base64') }],
    overlays: [{ clipId: 'footage', framesPattern: 'footage/%05d.png', width: 128, height: 64, fps, durationSec: times.length / fps,
      html: `<html><body style="margin:0;background:transparent"><video muted playsinline preload="auto" style="width:128px;height:64px" src="data:video/mp4;base64,${source}"></video><script>const video=document.querySelector('video');const clock=setInterval(()=>{if(video.readyState>=1)video.currentTime=(video.currentTime+0.1)%0.8},1);window.__engagrFrame={ready:true,duration:${times.length / fps},seek(t){clearInterval(clock);video.pause();if(video.readyState>=1)video.currentTime=${JSON.stringify(times)}[Math.round(t*${fps})]}}</script></body></html>` }]
  })
  const embedded = await output(await post('/render-composite', embeddedVideo(readFileSync(videoPath).toString('base64'))), 'embedded-video.mp4', 'video/mp4')
  const firstVideoPixel = ffmpeg(['-i', embedded.path, '-frames:v', '1', '-vf', 'crop=2:2:64:32,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  assert.ok(firstVideoPixel[2] > firstVideoPixel[0] + 100, 'first overlay frame contains blue footage, not the red base')
  assert.equal((await post('/render-composite', embeddedVideo(Buffer.from('invalid-video').toString('base64')))).status, 500, 'failed embedded footage must not become a blank successful export')
  // Long-GOP footage makes a seek asynchronous even though currentTime already
  // reports the destination. The visible patch identifies each requested source time.
  const movingPath = join(dir, 'moving.mp4')
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=960x540:r=30:d=5', '-vf', [
    "drawbox=x=iw/4:y=ih/4:w=iw/2:h=ih/2:color=blue:t=fill:enable='lt(t,1)'",
    "drawbox=x=iw/4:y=ih/4:w=iw/2:h=ih/2:color=lime:t=fill:enable='between(t,1,3)'",
    "drawbox=x=iw/4:y=ih/4:w=iw/2:h=ih/2:color=yellow:t=fill:enable='gt(t,3)'"
  ].join(','), '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '2',
  '-x264-params', 'keyint=300:min-keyint=300:scenecut=0', '-pix_fmt', 'yuv420p', movingPath])
  const moving = embeddedVideo(readFileSync(movingPath).toString('base64'), 4, [0, 4.5, 2.5, 4.5])
  const renderedMotion = await output(await post('/render-composite', moving), 'moving-video.mp4', 'video/mp4')
  const sample = ffmpeg(['-i', renderedMotion.path, '-vf', 'crop=2:2:64:32,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  assert.equal(sample.length, 12, 'four output frames')
  const colors = []
  for (let i = 0; i < sample.length; i += 3) {
    colors.push(Array.from(sample.subarray(i, i + 3), channel => channel > 128 ? 1 : 0).join(''))
  }
  assert.deepEqual(colors, ['001', '110', '010', '110'], 'visible video follows each forward and backward media seek')
  // A managed MP4 with a positive first PTS is held at its first and last
  // frame by a paused browser. Verify the same clock in the FFmpeg base and
  // composite an opaque graphic over the transparent browser capture.
  const { buildCompositePlan } = await import('/app/videoCompositeGraph.mjs')
  const sourceWithOffset = join(dir, 'offset.mp4')
  ffmpeg(['-f', 'lavfi', '-i', 'color=blue:s=1080x1920:r=10:d=0.5',
    '-vf', "drawbox=color=lime:t=fill:enable='gte(t,0.2)'", '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-output_ts_offset', '0.2', sourceWithOffset])
  const clip = { id: 'art', type: 'overlay', timeline_start_sec: 0, duration_sec: 1 }
  const fps = 30
  const source = { r2Key: 'banner-assets/fixture.mp4', zoom: [{ timeSec: 0, scale: 1 }, { timeSec: 1, scale: 1.05 }] }
  const split = buildCompositePlan(
    { tracks: [{ kind: 'overlay', clips: [clip] }, { id: 'voice', kind: 'voiceover', gain_db: 0, clips: [
      { id: 'tone', gain_db: 0, r2_key: 'tone.wav', source_in_sec: 0, source_out_sec: 1, timeline_start_sec: 0 }
    ] }], ducking: [], sample_rate: 48000 },
    { format: 'reels_9x16', width: 1080, height: 1920, fps, videoBitrate: '8M' },
    [{ clipId: clip.id, framesPattern: 'graphics/%05d.png', fps, timeline_start_sec: 0, duration_sec: 1, baseFootage: source }]
  )
  // A fully opaque cut between transparent frames changes Chromium's PNG color
  // type. The audio filter must keep one clock throughout the image sequence.
  const derivedGraphics = `<body style="margin:0;background:transparent"><div style="width:100px;height:100px;background:magenta"></div><script>
    window.__engagrFrame={ready:true,duration:1,seek(t){document.body.style.background=t>=0.33&&t<0.46?'white':'transparent'}}
    </script></body>`
  const unsupported = await post('/render-composite', {
    plan: split, files: [{ b64: readFileSync(movingPath).toString('base64') }]
  })
  assert.equal(unsupported.status, 422)
  assert.equal(unsupported.headers.get('x-reelmotion-base'), 'unsupported')
  const composed = await output(await post('/render-composite', {
    plan: split, files: [{ b64: readFileSync(sourceWithOffset).toString('base64') }, { b64: tone.toString('base64') }],
    overlays: [{ clipId: clip.id, html: derivedGraphics, framesPattern: 'graphics/%05d.png', fps, width: 1080, height: 1920, durationSec: 1 }]
  }), 'split-graphics.mp4', 'video/mp4')
  const packets = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a',
    '-show_packets', '-show_entries', 'packet=duration', '-of', 'json', composed.path], { encoding: 'utf8' })).packets
  assert.ok(packets.length > 40 && packets.slice(0, -1).every(packet => Number(packet.duration) === 1024),
    'transparency changes must preserve the 1024-sample AAC packet clock')
  assert.equal(Number(composed.facts.streams[0].nb_frames), 30, 'exact one-second video frame count')
  const { normalizeOverlayPng } = await import('/app/overlayCapture.mjs')
  for (const format of ['rgb24', 'rgba']) {
    const png = ffmpeg(['-f', 'lavfi', '-i', `color=c=0x1a294c@0.5:s=8x8,format=${format}`,
      '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'])
    const actual = normalizeOverlayPng(png, 8, 8)
    assert.equal(actual[24], 8)
    assert.equal(actual[25], 6, 'FFmpeg always decodes RGBA')
    const decode = input => execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'], { input })
    const expected = decode(png)
    assert.deepEqual(decode(actual), expected, 'every original decoded channel is preserved')
    if (format === 'rgba') {
      assert.ok(expected[3] > 0 && expected[3] < 255)
      assert.deepEqual(actual, png, 'RGBA screenshot bytes pass through unchanged')
    }
    assert.throws(() => normalizeOverlayPng(png, 9, 8), /Unexpected Chromium overlay PNG/)
  }
  const pixel = (time, x, y) => ffmpeg(['-ss', String(time), '-i', composed.path, '-frames:v', '1',
    '-vf', `crop=2:2:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  for (const at of [0, 0.3]) assert.ok(pixel(at, 540, 960)[2] > 200, 'offset footage stays blue until its source transition')
  for (const at of [0.5, 0.9]) assert.ok(pixel(at, 540, 960)[1] > 200, 'the last green footage frame holds to timeline end')
  const graphicPixel = pixel(0.5, 40, 40)
  assert.ok(graphicPixel[0] > 200 && graphicPixel[2] > 200, 'captured upper-layer graphic remains visible')
  const html = '<html><body style="margin:0;background:#e02020;width:64px;height:64px"><script>window.__engagrFrame={ready:true,duration:0.5,seek(t){document.body.style.background=t<0.25?"#e02020":"#2020e0"}}</script></body></html>'
  const banner = await output(await post('/render-banner', { html, width: 64, height: 64, fps: 12, crf: 23, quality: 1 }), 'banner.mp4', 'video/mp4')
  assert.equal(banner.facts.streams[0].codec_name, 'h264')
  assert.equal(Number(banner.facts.streams[0].nb_frames), 6)
  const frame = t => ffmpeg(['-ss', String(t), '-i', banner.path, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  const first = frame(0), last = frame(0.4)
  assert.ok(first[0] > first[2] + 100, 'first frame is red')
  assert.ok(last[2] > last[0] + 100, 'last frame is blue: frame seeking works')
  const deferredSource = 'data:video/mp4;base64,' + readFileSync(videoPath).toString('base64')
  const deferredHtml = `<body style="margin:0;background:red">
    <video muted style="visibility:hidden;width:64px;height:64px"></video>
    <script>
      const clip = document.querySelector('video')
      window.__engagrFrame = { ready: true, duration: 0.5, seek(t) {
        if (t < 0.25) return
        if (!clip.src) {
          clip.src = ${JSON.stringify(deferredSource)}
          clip.currentTime = 0.5
        }
        clip.style.visibility = 'visible'
      } }
    </script></body>`
  const deferred = await output(await post('/render-banner', {
    html: deferredHtml, width: 64, height: 64, fps: 12, crf: 23, quality: 1
  }), 'deferred-video.mp4', 'video/mp4')
  const deferredFrame = t => ffmpeg(['-ss', String(t), '-i', deferred.path, '-frames:v', '1',
    '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  const beforeClip = deferredFrame(0), duringClip = deferredFrame(0.25)
  assert.ok(beforeClip[0] > beforeClip[2] + 100, 'the not-yet-loaded video does not block the first frame')
  assert.ok(duringClip[2] > duringClip[0] + 100, 'the first visible video frame is decoded before capture')
  const jpegInput = { html: deferredHtml, width: 64, height: 64, time: 0.25, quality: 90 }
  const jpeg = await output(await post('/render-banner-jpeg', jpegInput), 'video-frame.jpg', 'image/jpeg')
  assert.equal(jpeg.facts.streams[0].width, 64)
  assert.equal(jpeg.facts.streams[0].height, 64)
  const jpegPixel = ffmpeg(['-i', jpeg.path, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  assert.ok(jpegPixel[2] > jpegPixel[0] + 100, 'the JPEG shows the chosen decoded video frame')
  assert.equal((await post('/render-banner-jpeg', { ...jpegInput, quality: 101 })).status, 400)
  // Verify the packaged /render-banner path consumes the new trim/fade contract.
  const editedSourcePath = join(dir, 'edited-source.wav')
  ffmpeg(['-f', 'lavfi', '-i', 'aevalsrc=if(between(t\\,1\\,2)\\,0.5*sin(2*PI*440*t)\\,0):s=48000:d=3', editedSourcePath])
  const editedSource = 'data:audio/wav;base64,' + readFileSync(editedSourcePath).toString('base64')
  const soundtrack = { version: 2, tracks: [{ src: editedSource, start: 0, end: 3, volume: 0.25, loop: true, mediaStart: 1, mediaEnd: 2, audioFadeIn: 0.5, audioFadeOut: 0.5 }] }
  const editedHtml = `<body style="margin:0;background:green"><audio src="${editedSource}"></audio><script type="application/json" id="banner-audio">${JSON.stringify(soundtrack)}</script><script>window.__engagrFrame={ready:true,duration:3,seek(){}}</script></body>`
  const edited = await output(await post('/render-banner', { html: editedHtml, width: 64, height: 64, fps: 12, crf: 23, quality: 1 }), 'edited-audio.mp4', 'video/mp4')
  const pcm = ffmpeg(['-i', edited.path, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'])
  const rms = (start, end) => {
    let sum = 0
    const first = Math.round(start * 48000), last = Math.round(end * 48000)
    for (let i = first; i < last; i++) sum += pcm.readFloatLE(i * 4) ** 2
    return Math.sqrt(sum / (last - first))
  }
  const level = rms(1.2, 1.4)
  assert.ok(level > 0.07 && level < 0.11, 'quarter-volume tone is encoded')
  assert.ok(rms(2.1, 2.3) > 0.07, 'only the selected tone repeats, excluding source silence')
  assert.ok(rms(0.02, 0.08) / level < 0.2, 'audio fades in')
  assert.ok(rms(2.92, 2.98) / level < 0.2, 'audio fades out')
  // Rejection must leave the service usable for the next job.
  assert.equal((await post('/render', tone)).status, 400)
  assert.equal((await post('/measure-copy', { html: '<script>alert(1)</script>' })).status, 422)
  assert.equal((await fetch(origin + '/missing')).status, 404)
  assert.equal((await fetch(origin + '/health')).status, 200)
  // A rollout sends SIGTERM. An accepted request must finish before the process exits.
  const exited = once(server, 'exit')
  const chromiumRender = post('/render-banner', { html: html.replace('duration:0.5', 'duration:2'), width: 64, height: 64, fps: 24, crf: 23, quality: 1 })
  // Observe the real child process instead of guessing its startup time. Puppeteer's
  // signal handlers are installed before Chromium launches.
  let chromiumActive = false
  for (let n = 0; n < 300; n++) {
    chromiumActive = readdirSync('/proc').some((pid) => {
      if (!/^\d+$/.test(pid)) return false
      try {
        return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('/usr/lib/chromium/chromium')
      } catch {
        return false
      }
    })
    if (chromiumActive) break
    await delay(50)
  }
  assert.ok(chromiumActive, 'Chromium is active before termination')
  const draining = new Promise((resolve, reject) => {
    const req = request(origin + '/render', {
      method: 'POST', headers: { 'content-length': String(tone.length), 'x-audio-profile': JSON.stringify({ format: 'wav', lufs: -16, truePeak: -1, lra: 11 }) }
    }, async (res) => {
      try {
        const chunks = []
        for await (const chunk of res) chunks.push(chunk)
        assert.equal(res.statusCode, 200)
        assert.ok(Buffer.concat(chunks).length > 44)
        resolve()
      } catch (error) { reject(error) }
    })
    req.on('error', reject)
    req.setTimeout(30000, () => req.destroy(new Error('Drain timeout')))
    req.flushHeaders()
    req.write(tone.subarray(0, 100))
    delay(200).then(() => {
      server.kill(drainSignal)
      return delay(100)
    }).then(() => req.end(tone.subarray(100))).catch(reject)
  })
  await draining
  await output(await chromiumRender, 'drained-banner.mp4', 'video/mp4')
  assert.deepEqual(await exited, [0, null], `Graceful shutdown: ${logs}`)
  console.log(`PASS: packaged HTTP media/Chromium acceptance, full decode, rejection/recovery and ${drainSignal} request drain`)
} finally {
  server.kill('SIGKILL')
  rmSync(dir, { recursive: true, force: true })
}
