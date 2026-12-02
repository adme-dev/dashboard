<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { Layer } from '~/types/banner-studio'
import type { BannerPreviewSoundtrack } from '~/utils/banner-preview-audio'
import { bannerAudioState } from '~~/shared/bannerAudioClock'

const props = defineProps<{ layers: Layer[], muted: boolean }>()
const emit = defineEmits<{ error: [message: string] }>()
const root = ref<HTMLElement>()
const tracks = computed(() => props.layers.filter(l => l.type === 'audio' && l.src && !l.hidden && !l.muted && (l.volume ?? 1) > 0))
interface TrackPlayback {
  active: boolean
  time: number
  sourceTime: number
  target?: number
  pending?: Promise<void>
  priming?: boolean
  failed?: boolean
}
const playback = new WeakMap<HTMLAudioElement, TrackPlayback>()

function seekTrack(audio: HTMLAudioElement, track: TrackPlayback) {
  if (track.target === undefined || audio.seeking || track.pending) return
  if (Math.abs(audio.currentTime - track.target) > 0.005) {
    if (audio.readyState === 0) return
    audio.currentTime = track.target
  }
  track.target = undefined
}

function completeSeek(event: Event) {
  const audio = event.currentTarget as HTMLAudioElement
  const track = playback.get(audio)
  if (track) seekTrack(audio, track)
}

// Called directly from the Play button, then by the selected artwork's timeline.
const sync: BannerPreviewSoundtrack['sync'] = (time, playing, { gesture, seek, muted = props.muted } = {}) => {
  const starting: Promise<void>[] = []
  root.value?.querySelectorAll('audio').forEach((audio, index) => {
    const layer = tracks.value[index]
    if (!layer) return
    const start = layer.startTime || 0
    const end = layer.endTime || start + 3
    const sample = bannerAudioState(time - start, end - start, layer, audio.duration)
    const active = playing && sample.active
    const track = playback.get(audio) ?? { active: false, time, sourceTime: sample.time }
    playback.set(audio, track)
    const wrapped = time < track.time || sample.time < track.sourceTime
    if (seek || (active && (!track.active || wrapped))) track.target = sample.time
    track.active = active
    track.time = time
    track.sourceTime = sample.time
    if (gesture) track.failed = false
    audio.volume = sample.volume
    audio.muted = muted || !active

    if (!active && (!track.priming || !playing)) {
      audio.pause()
      track.pending = undefined
      track.priming = false
    }
    // Let the decoder advance continuously. Timeline updates only seek at a clip
    // entrance or loop boundary. Scrubs and replay supply an explicit position.
    seekTrack(audio, track)
    const priming = !!gesture && playing && time < start
    const waitForStart = gesture && active && !muted
    if (waitForStart && track.pending) starting.push(track.pending)
    if ((!active && !priming) || !audio.paused || track.pending || track.failed) return
    track.priming = priming
    const attempt = audio.play()
    track.pending = attempt
    if (waitForStart) starting.push(attempt)
    void attempt.then(() => {
      if (track.pending !== attempt || !audio.isConnected) return
      if (!track.active) audio.pause()
      // If loading delayed the start, align once after playback begins.
      else if (Math.abs(audio.currentTime - track.sourceTime) > 0.25) track.target = track.sourceTime
    }, (error: Error) => {
      if (track.pending !== attempt || error.name === 'AbortError' || !audio.isConnected) return
      track.failed = true
      emit('error', error.name === 'NotAllowedError' ? 'Sound was blocked. Press Replay to try again.' : 'The soundtrack could not load. Press Replay to try again.')
    }).finally(() => {
      if (track.pending !== attempt) return
      track.pending = undefined
      track.priming = false
      if (audio.isConnected) seekTrack(audio, track)
    })
  })
  return starting.length ? Promise.allSettled(starting) : undefined
}
onBeforeUnmount(() => root.value?.querySelectorAll('audio').forEach(audio => audio.pause()))
defineExpose({ sync })
</script>

<template>
  <div ref="root" hidden>
    <audio
      v-for="track in tracks"
      :key="track.id + ':' + track.src"
      :src="track.src"
      preload="auto"
      muted
      @loadedmetadata="completeSeek"
      @seeked="completeSeek"
    />
  </div>
</template>
