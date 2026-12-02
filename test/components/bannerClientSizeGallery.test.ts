// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue'
import { expect, it, vi } from 'vitest'
import PreviewSoundtrack from '~/components/banner/PreviewSoundtrack.client.vue'
import Gallery from '~/components/banner/ClientSizeGallery.client.vue'
import type { ArtboardState } from '~/types/banner-studio'
import type { BannerPreviewSoundtrack } from '~/utils/banner-preview-audio'

it('plays all sizes together with one audible track and opens a specific size', async () => {
  const docs = { custom_300x250: '<body></body>', custom_728x90: '<body></body>' }
  const board = { layers: [{ type: 'audio', src: '/music.mp3' }] } as ArtboardState
  const focus = vi.fn()
  const app = createApp(Gallery, { documents: docs, canvas: { custom_300x250: board, custom_728x90: board }, onFocus: focus })
  app.component('BannerPreviewSoundtrack', PreviewSoundtrack)
  app.component('BannerSavedViewerFrame', { render: () => h('iframe') })
  app.component('UButton', { props: ['label'], setup: props => () => h('button', props.label) })
  const host = document.body.appendChild(document.createElement('div'))
  app.mount(host)
  try {
    const frames = [...host.querySelectorAll('iframe')]
    expect(frames).toHaveLength(2)
    const send = frames.map((frame, i) => {
      const source = frame.contentWindow!
      window.dispatchEvent(new MessageEvent('message', { source, data: { type: 'banner-preview-playback', frameId: i + 1, commandId: 0, state: 'paused', duration: 3, current: 0, iteration: 1, repeat: 0 } }))
      return vi.spyOn(source, 'postMessage')
    })
    await nextTick()
    const play = [...host.querySelectorAll('button')].find(b => b.textContent === 'Play all')!
    expect(play.disabled).toBe(false)
    const tracks = host.querySelectorAll('audio')
    expect(tracks).toHaveLength(1)
    const audio = tracks[0]!
    let finishAudio!: () => void
    const startAudio = vi.spyOn(audio, 'play').mockImplementation(() => new Promise((resolve) => {
      finishAudio = resolve
    }))
    play.click()
    expect(startAudio).toHaveBeenCalledOnce()
    expect(audio.muted).toBe(false)
    expect(send[0]).not.toHaveBeenCalled()
    finishAudio()
    await vi.waitFor(() => {
      for (const [i, post] of send.entries()) {
        expect(post).toHaveBeenCalledWith(expect.objectContaining({ action: 'play', commandId: 1, frameId: i + 1 }), '*')
      }
    })
    host.querySelector<HTMLButtonElement>('[aria-label="View 728 × 90"]')!.click()
    expect(focus).toHaveBeenCalledWith('custom_728x90')
  } finally {
    app.unmount()
    host.remove()
    vi.restoreAllMocks()
  }
})

it('lets the decoder run through clock updates and serializes explicit seeks', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const app = createApp(PreviewSoundtrack, {
    layers: [{ id: 1, type: 'audio', src: '/music.mp3', startTime: 0, endTime: 12, mediaStart: 1 }],
    muted: false
  })
  const player = app.mount(host) as unknown as BannerPreviewSoundtrack
  const audio = host.querySelector('audio')!
  let readyState = 0
  let playing = false
  let seeking = false
  let currentTime = 0
  const seek = vi.fn((time: number) => {
    currentTime = time
    seeking = true
  })
  Object.defineProperties(audio, {
    paused: { get: () => !playing },
    readyState: { get: () => readyState },
    seeking: { get: () => seeking },
    currentTime: { get: () => currentTime, set: seek }
  })
  let finishPlay!: () => void
  const play = vi.spyOn(audio, 'play').mockImplementation(() => {
    playing = true
    return new Promise((resolve) => {
      finishPlay = resolve
    })
  })
  vi.spyOn(audio, 'pause').mockImplementation(() => {
    playing = false
  })

  try {
    player.sync(0, true, { gesture: true })
    player.sync(0.5, true)
    readyState = 1
    audio.dispatchEvent(new Event('loadedmetadata'))
    player.sync(0.8, true)
    expect(play).toHaveBeenCalledOnce()
    expect(seek).not.toHaveBeenCalled()

    finishPlay()
    await Promise.resolve()
    await Promise.resolve()
    expect(seek.mock.calls).toEqual([[1.8]])

    seeking = false
    audio.dispatchEvent(new Event('seeked'))
    player.sync(1.5, true)
    player.sync(2.1, true)
    expect(seek.mock.calls).toEqual([[1.8]])

    player.sync(3, false, { seek: true })
    player.sync(4, false, { seek: true })
    expect(seek.mock.calls).toEqual([[1.8], [4]])
    seeking = false
    audio.dispatchEvent(new Event('seeked'))
    expect(seek.mock.calls).toEqual([[1.8], [4], [5]])

    seeking = false
    audio.dispatchEvent(new Event('seeked'))
    player.sync(0, true, { gesture: true, seek: true })
    expect(seek).toHaveBeenLastCalledWith(1)
    expect(play).toHaveBeenCalledTimes(2)
  } finally {
    app.unmount()
    host.remove()
    vi.restoreAllMocks()
  }
})
