import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { buildBannerHTML as buildBrowserHTML } from '../../app/utils/banner-html-builder'
import { buildBannerHTML as buildServerHTML } from '../../server/utils/banner/htmlBuilder'
import type { Layer } from '../../app/types/banner-studio'
import { buildBannerAudioMixArgs, readBannerAudioManifest } from '../../shared/bannerAudioRender.mjs'
import { probeVideoSoundtrack } from '../../workers/audio-jobs/container/bannerCapture.mjs'

const video: Layer = {
  id: 1, name: 'Footage', type: 'video', src: 'https://assets.example.com/footage.mp4',
  x: 0, y: 0, w: 300, h: 250, zIndex: 1, opacity: 1, startTime: 1, endTime: 2,
  animIn: 'none', animInDur: 0, mediaStart: 0.1, mediaEnd: 0.6, mediaLoop: true
}

it('exports video sound only when enabled and preserves the clip clock in both HTML builders', () => {
  for (const build of [buildBrowserHTML, buildServerHTML]) {
    expect(readBannerAudioManifest(build('mrec', [video]))).toEqual([])
    expect(readBannerAudioManifest(build('mrec', [{ ...video, videoVolume: 0.45, hidden: true }]))).toEqual([])
    const html = build('mrec', [{ ...video, videoVolume: 0.45 }])
    expect(html).toMatch(/<video [^>]+ muted playsinline/)
    expect(readBannerAudioManifest(html)).toEqual([{
      src: video.src, start: 1, end: 2, volume: 0.45, loop: true,
      mediaStart: 0.1, mediaEnd: 0.6, videoSource: true
    }])
    const background = { ...video, type: 'bg', srcType: 'video', videoVolume: 0.45 } as const
    expect(readBannerAudioManifest(build('mrec', [background]))).toEqual(readBannerAudioManifest(html))
  }
})

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { timeout: 5000 }).status === 0
it.skipIf(!ffmpegAvailable)('detects a silent clip and mixes recorded video audio at the configured level', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'banner-video-soundtrack-'))
  const ffmpeg = (args: string[]) => {
    const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: 10000, maxBuffer: 2_000_000 })
    expect(result.status, result.stderr.toString()).toBe(0)
    return result.stdout
  }
  try {
    const silent = join(directory, 'silent.mp4')
    const recorded = join(directory, 'recorded.mp4')
    const visual = ['-f', 'lavfi', '-i', 'color=s=32x32:r=10:d=2']
    ffmpeg([...visual, '-c:v', 'libx264', silent])
    ffmpeg([...visual, '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=48000:duration=2', '-c:v', 'libx264', '-c:a', 'aac', recorded])
    expect(await probeVideoSoundtrack(silent)).toBeNull()
    expect(await probeVideoSoundtrack(recorded)).toBeCloseTo(2)
    const rms = (volume: number, start: number, end: number) => {
      const mix = buildBannerAudioMixArgs([{
        src: video.src, start: 0.5, end: 1.5, volume, loop: true,
        mediaStart: 0.1, mediaEnd: 0.3, videoSource: true
      }], [recorded], 2)
      const output = join(directory, 'mixed.mp4')
      ffmpeg([...visual, ...mix.inputs, ...mix.output, '-c:v', 'libx264', '-t', '2', output])
      const pcm = ffmpeg(['-i', output, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'])
      let energy = 0
      for (let i = start * 48000; i < end * 48000; i++) energy += pcm.readFloatLE(i * 4) ** 2
      return Math.sqrt(energy / ((end - start) * 48000))
    }
    const full = rms(1, 0.85, 1.15)
    expect(full).toBeGreaterThan(0.02)
    expect(rms(0.5, 0.85, 1.15) / full).toBeCloseTo(0.5, 1)
    expect(rms(1, 0.1, 0.4)).toBeLessThan(0.0001)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}, 30000)
