import { bannerSlideGroups } from '~~/shared/bannerSlideFade'
import { addBannerTextMotion } from '~~/shared/bannerTextMotion.mjs'
import { stripWipePosition } from '~~/shared/bannerStripWipe.mjs'
import { revealCommands, safeWordEntrance, wordEntranceDelay, wordEntranceSteps } from '~~/shared/bannerImportedMotion'
import { registerTimelineVideo, syncTimelineVideo, pauseTimelineVideo, disposeTimelineVideo } from '~/utils/bannerTimelineVideo'
import { ref, readonly, watch } from 'vue'
import { layerFrameTransform } from '~/utils/banner-transform'
import { bannerAnimationTiming } from '~/utils/banner-animation-timing'
import { applyBannerPlayback, resolveBannerPlayback } from '~/utils/banner-playback'
import gsap from 'gsap'
import { registerTimelineAudio, syncTimelineAudio, pauseTimelineAudio, disposeTimelineAudio } from '~/utils/bannerTimelineAudio'
import { MotionPathPlugin } from 'gsap/MotionPathPlugin'
import { CustomEase } from 'gsap/CustomEase'
import { parseCubicEase, cubicEaseToSvg } from '~/utils/banner-ease'
import type { Layer, Keyframe, KeyframeProperty, BannerPlayback } from '~/types/banner-studio'
import { ANIM_IN, ANIM_OUT } from '~/utils/banner-constants'
import { computeAnimatedClipPath } from '~/utils/banner-mask'
import { registerTimelineMaskUpdate, updateTimelineMasks } from '~/utils/bannerTimelineMasks'

gsap.registerPlugin(MotionPathPlugin, CustomEase)

/** Resolve a stored ease string (GSAP name or `cubic(x1,y1,x2,y2)`) to something gsap accepts */
function resolveEase(ease?: string): string | ((p: number) => number) {
  if (ease === 'step-end') return (p: number) => p < 1 ? 0 : 1
  const p = parseCubicEase(ease)
  if (p) return CustomEase.create('', cubicEaseToSvg(p))
  return ease || 'power2.inOut'
}

let masterTl: gsap.core.Timeline | null = null
let lastArtboardEl: HTMLElement | null = null
let lastLayers: Layer[] = []
let timePoller: ReturnType<typeof setInterval> | null = null
const animationPreviewState = ref<{ layerId: number, start: number, end: number } | null>(null)
let animationPreviewSession: { timeline: gsap.core.Timeline, stop: () => void } | null = null

// Keyframe property → GSAP property mapping
const KF_GSAP_MAP: Record<KeyframeProperty, string> = {
  opacity: 'opacity',
  x: 'x',
  y: 'y',
  z: 'z',
  scaleX: 'scaleX',
  scaleY: 'scaleY',
  rotation: 'rotation',
  rotationX: 'rotationX',
  rotationY: 'rotationY',
  blur: 'filter',
  originY: '--xf-origin-y',
}

// Default values for each keyframe property (layer's resting state)
function getDefaultValue(prop: KeyframeProperty, layer: Layer): number {
  switch (prop) {
    case 'opacity': return layer.opacity
    case 'x': return 0
    case 'y': return 0
    case 'z': return 0
    case 'scaleX': return 1
    case 'scaleY': return 1
    case 'rotation': return layerFrameTransform(layer).rotation
    case 'rotationY':
    case 'blur':
    case 'rotationX': return 0
    case 'originY': return layer.textTilt?.height ?? layer.h / 2
  }
}

function renderInitialFrame(timeline: gsap.core.Timeline) {
  // A new paused timeline is already at zero, so seek(0) alone skips its
  // immediateRender:false sets. Prime it without callbacks, then render zero.
  timeline.totalTime(Math.min(0.0001, timeline.duration()), true)
  timeline.totalTime(0, true)
  updateTimelineMasks(timeline)
}

/** Check if layer uses keyframe animation (at least one property has 2+ keyframes) */
export function hasKeyframes(layer: Layer): boolean {
  if (!layer.keyframes) return false
  return Object.values(layer.keyframes).some(kfs => kfs && kfs.length >= 2)
}

/** Convert existing preset animation to keyframe format */
export function presetToKeyframes(layer: Layer): Partial<Record<KeyframeProperty, Keyframe[]>> {
  const preset = ANIM_IN.find(a => a.id === layer.animIn)
  const outPreset = ANIM_OUT.find(a => a.id === layer.animOut) || ANIM_OUT.find(a => a.id === 'fadeOut')!
  const timing = bannerAnimationTiming(layer)
  const startTime = timing.entryStart
  const endTime = layer.endTime || (startTime + 3)
  const animDur = timing.entryDuration
  const ease = layer.ease || preset?.ease || 'power2.out'
  const outDur = timing.exitDuration
  const outEase = layer.animOutEase || 'power1.in'

  const result: Partial<Record<KeyframeProperty, Keyframe[]>> = {}

  // Ken Burns is a special case — just generate opacity keyframes
  if (preset?.special === 'kenBurns') {
    result.opacity = [
      { time: startTime, value: 0, easing: 'power1.out' },
      { time: startTime + 0.4, value: layer.opacity },
      { time: timing.exitStart, value: layer.opacity, easing: outEase },
      { time: endTime, value: 0 },
    ]
    result.scaleX = [
      { time: startTime, value: 1, easing: 'none' },
      { time: endTime, value: 1.08 },
    ]
    result.scaleY = [
      { time: startTime, value: 1, easing: 'none' },
      { time: endTime, value: 1.08 },
    ]
    if (!(layer.motionPath?.length)) {
      result.x = [{ time: startTime, value: 0, easing: 'none' }, { time: endTime, value: -(layer.w || 0) * 0.02 }]
      result.y = [{ time: startTime, value: 0, easing: 'none' }, { time: endTime, value: -(layer.h || 0) * 0.01 }]
    }
    return result
  }

  // Build entrance keyframes from preset.from values
  const fromProps = preset && Object.keys(preset.from).length > 0 ? preset.from : {}

  // Map preset props to keyframe properties
  const propMapping: Record<string, KeyframeProperty> = {
    opacity: 'opacity',
    x: 'x',
    y: 'y',
    scale: 'scaleX', // scale maps to both scaleX and scaleY
    rotation: 'rotation',
  }

  // Always include opacity track
  const opFrom = fromProps.opacity !== undefined ? fromProps.opacity : (Object.keys(fromProps).length > 0 ? 0 : layer.opacity)
  const inTime = startTime + (Object.keys(fromProps).length ? animDur : 0)

  // Exit values
  const outStart = outPreset.id === 'none' ? endTime : timing.exitStart
  const outProps = outPreset && outPreset.id !== 'none' ? outPreset.to : {}

  // Opacity track
  const opacityKfs: Keyframe[] = []
  if (Object.keys(fromProps).length > 0 || opFrom !== layer.opacity) {
    opacityKfs.push({ time: startTime, value: opFrom, easing: ease })
  } else {
    opacityKfs.push({ time: startTime, value: layer.opacity, easing: ease })
  }
  if (inTime > startTime) opacityKfs.push({ time: inTime, value: layer.opacity })
  // Hold visible
  if (outStart > inTime) {
    opacityKfs.push({ time: outStart, value: layer.opacity, easing: outEase })
  }
  // Exit
  const outOpacity = outPreset.id === 'none' ? layer.opacity : outProps.opacity !== undefined ? outProps.opacity : 0
  opacityKfs.push({ time: Math.min(endTime, timing.exitStart + outDur), value: outOpacity })
  result.opacity = opacityKfs

  // X track
  if (fromProps.x !== undefined || outProps.x !== undefined) {
    const xKfs: Keyframe[] = [
      { time: startTime, value: fromProps.x || 0, easing: ease },
      { time: inTime, value: 0 },
    ]
    if (outProps.x !== undefined) {
      xKfs.push({ time: outStart, value: 0, easing: outEase })
      xKfs.push({ time: Math.min(endTime, timing.exitStart + outDur), value: outProps.x })
    }
    result.x = xKfs
  }

  // Y track
  if (fromProps.y !== undefined || outProps.y !== undefined) {
    const yKfs: Keyframe[] = [
      { time: startTime, value: fromProps.y || 0, easing: ease },
      { time: inTime, value: 0 },
    ]
    if (outProps.y !== undefined) {
      yKfs.push({ time: outStart, value: 0, easing: outEase })
      yKfs.push({ time: Math.min(endTime, timing.exitStart + outDur), value: outProps.y })
    }
    result.y = yKfs
  }

  // Scale tracks (presets use unified `scale`, keyframes use scaleX/scaleY)
  if (fromProps.scale !== undefined || outProps.scale !== undefined) {
    const sKfs: Keyframe[] = [
      { time: startTime, value: fromProps.scale ?? 1, easing: ease },
      { time: inTime, value: 1 },
    ]
    if (outProps.scale !== undefined) {
      sKfs.push({ time: outStart, value: 1, easing: outEase })
      sKfs.push({ time: Math.min(endTime, timing.exitStart + outDur), value: outProps.scale })
    }
    result.scaleX = sKfs
    result.scaleY = sKfs.map(kf => ({ ...kf })) // clone for independence
  }

  // Rotation track
  if (fromProps.rotation !== undefined || outProps.rotation !== undefined) {
    const rKfs: Keyframe[] = [
      { time: startTime, value: fromProps.rotation || 0, easing: ease },
      { time: inTime, value: layerFrameTransform(layer).rotation },
    ]
    if (outProps.rotation !== undefined) {
      rKfs.push({ time: outStart, value: layerFrameTransform(layer).rotation, easing: outEase })
      rKfs.push({ time: Math.min(endTime, timing.exitStart + outDur), value: outProps.rotation })
    }
    result.rotation = rKfs
  }

  return result
}

/** Add keyframe-based animation for a single property track to a GSAP timeline */
function addKeyframeTrack(
  tl: gsap.core.Timeline,
  el: HTMLElement,
  prop: KeyframeProperty,
  keyframes: Keyframe[],
  isBg: boolean,
  layer?: Layer,
) {
  if (keyframes.length < 2) return

  if (layer?.textTilt && prop !== 'opacity') el = el.querySelector<HTMLElement>('[data-banner-tilt]') || el
  // Sort keyframes by time
  const sorted = [...keyframes].sort((a, b) => a.time - b.time)

  // Determine GSAP property name — bg layers use autoAlpha instead of opacity
  const gsapProp = (prop === 'opacity' && isBg) ? 'autoAlpha' : KF_GSAP_MAP[prop]

  // Set initial value at the first keyframe's time
  tl.set(el, { [gsapProp]: prop === 'blur' ? `blur(${sorted[0].value}px)` : sorted[0].value, immediateRender: false }, sorted[0].time)

  // Create tweens between consecutive keyframes
  for (let i = 0; i < sorted.length - 1; i++) {
    const from = sorted[i]
    const to = sorted[i + 1]
    const duration = to.time - from.time
    if (duration === 0) {
      // Ordered equal-time frames encode CSS repeat/reset discontinuities.
      tl.set(el, { [gsapProp]: prop === 'blur' ? `blur(${to.value}px)` : to.value, immediateRender: false }, to.time)
      continue
    }

    tl.to(el, {
      [gsapProp]: prop === 'blur' ? `blur(${to.value}px)` : to.value,
      duration,
      ease: resolveEase(from.easing || 'power2.out'),
      immediateRender: false,
    }, from.time)
  }
}

/** Add keyframe-based animation for a layer to a GSAP timeline */
function buildLayerKeyframes(tl: gsap.core.Timeline, el: HTMLElement, layer: Layer, cycleEnd?: number) {
  const isBg = layer.type === 'bg' && !layer.clipToPresence
  const kfs = layer.keyframes!
  const { transformPerspective } = layerFrameTransform(layer)
  if (transformPerspective) tl.set(el, { transformPerspective, immediateRender: false }, 0)

  // Preserve zero-time opacity when seeking backwards to the first frame.
  const firstOpacity = [...(kfs.opacity || [])].sort((a, b) => a.time - b.time)[0]
  const initialOpacity = firstOpacity?.time === 0 ? firstOpacity.value : 0
  if (isBg) {
    tl.set(el, { autoAlpha: initialOpacity, immediateRender: false }, 0)
  } else {
    tl.set(el, { opacity: initialOpacity, immediateRender: false }, 0)
  }

  // Build each property track (skip x/y when motion path is active)
  const skipXY = (layer.motionPath?.length ?? 0) >= 2
  for (const [prop, keyframes] of Object.entries(kfs)) {
    if (!keyframes || keyframes.length < 2) continue
    if (skipXY && (prop === 'x' || prop === 'y')) continue
    addKeyframeTrack(tl, el, prop as KeyframeProperty, keyframes, isBg, layer)
  }

  if (layer.clipToPresence) {
    tl.set(el, { visibility: layer.startTime === 0 ? 'visible' : 'hidden', immediateRender: false }, 0)
    if (layer.startTime > 0) tl.set(el, { visibility: 'visible', immediateRender: false }, layer.startTime)
    if (layer.endTime !== cycleEnd) tl.set(el, { visibility: 'hidden', immediateRender: false }, layer.endTime)
  }

  // For properties without keyframes, set the default value at startTime
  const startTime = layer.startTime || 0
  const props: KeyframeProperty[] = ['opacity', 'x', 'y', 'scaleX', 'scaleY', 'rotation']
  for (const prop of props) {
    if (layer.textTilt && prop !== 'opacity') continue
    if (kfs[prop] && kfs[prop]!.length >= 2) continue
    const gsapProp = (prop === 'opacity' && isBg) ? 'autoAlpha' : KF_GSAP_MAP[prop]
    const val = getDefaultValue(prop, layer)
    tl.set(el, { [gsapProp]: val, immediateRender: false }, startTime)
  }
}

/** Add preset-based animation for a layer to a GSAP timeline (existing logic) */
function buildPresetLayer(tl: gsap.core.Timeline, el: HTMLElement, layer: Layer) {
  const isBg = layer.type === 'bg'
  const hasMP = (layer.motionPath?.length ?? 0) >= 2
  const preset = ANIM_IN.find(a => a.id === layer.animIn)
  const timing = bannerAnimationTiming(layer)
  const startTime = timing.entryStart
  const endTime = layer.endTime || (startTime + 3)
  const animDur = timing.entryDuration
  const ease = resolveEase(layer.ease || preset?.ease || 'power2.out')
  const outDur = timing.exitDuration
  const opKey = isBg ? 'autoAlpha' : 'opacity'
  const noEntrance = !preset?.special && (!preset || Object.keys(preset.from).length === 0)

  // Static layers are visible on their first frame, including a paused playhead.
  const init: Record<string, any> = { [opKey]: noEntrance && startTime === 0 ? layer.opacity : 0, scale: 1, ...layerFrameTransform(layer), immediateRender: false }
  if (!hasMP) { init.x = 0; init.y = 0 }
  tl.set(el, init, 0)

  if (preset?.special === 'kenBurns') {
    const presenceDur = endTime - startTime
    const kbFrom: Record<string, any> = { [opKey]: 0, scale: 1 }
    if (!hasMP) { kbFrom.x = 0; kbFrom.y = 0 }
    tl.fromTo(el,
      kbFrom,
      { [opKey]: layer.opacity, duration: 0.4, ease: 'power1.out', immediateRender: false },
      startTime,
    )
    const kbTo: Record<string, any> = { scale: 1.08, duration: presenceDur, ease: 'none' }
    if (!hasMP) { kbTo.x = '-2%'; kbTo.y = '-1%' }
    tl.to(el, kbTo, startTime)
  } else if (preset && Object.keys(preset.from).length > 0) {
    // Strip x/y from preset when motion path drives position
    const fromProps = hasMP
      ? Object.fromEntries(Object.entries(preset.from).filter(([k]) => k !== 'x' && k !== 'y'))
      : { ...preset.from }
    if (Object.keys(fromProps).length > 0) {
      const toProp: Record<string, any> = { [opKey]: layer.opacity, scale: 1, ...layerFrameTransform(layer), duration: animDur, ease, immediateRender: false }
      if (!hasMP) { toProp.x = 0; toProp.y = 0 }
      tl.fromTo(el, fromProps, toProp, startTime)
    } else {
      // Preset only had x/y (e.g. slideL) — do simple opacity reveal
      tl.to(el, { [opKey]: layer.opacity, duration: 0.1 }, startTime)
    }
  } else {
    tl.set(el, { [opKey]: layer.opacity, immediateRender: false }, startTime)
  }

  // Exit animation — strip x/y from exit preset when motion path active
  const outStart = timing.exitStart
  if (outStart < endTime) {
    const outPreset = ANIM_OUT.find(a => a.id === layer.animOut) || ANIM_OUT.find(a => a.id === 'fadeOut')!
    const outEase = resolveEase(layer.animOutEase || 'power1.in')

    if (outPreset.id === 'none' || !Object.keys(outPreset.to).length) {
      tl.to(el, { [opKey]: 0, duration: 0.05 }, endTime - 0.05)
    } else {
      const toProps: Record<string, any> = { ...outPreset.to, duration: outDur, ease: outEase }
      if (hasMP) { delete toProps.x; delete toProps.y }
      if (isBg && 'opacity' in toProps) {
        toProps.autoAlpha = toProps.opacity
        delete toProps.opacity
      }
      tl.to(el, toProps, outStart)
    }
  }
}

/** Add video sync proxy to timeline */
function addVideoSync(tl: gsap.core.Timeline, el: HTMLElement, layer: Layer, audible: boolean) {
  if ((layer.type === 'bg' && layer.srcType === 'video') || layer.type === 'video') {
    const videoEl = el.querySelector('video') as HTMLVideoElement
    if (videoEl) {
      const startTime = layer.startTime || 0
      const endTime = layer.endTime || startTime + 3
      registerTimelineVideo(tl, videoEl, { ...layer, startTime, endTime, videoVolume: audible ? layer.videoVolume : 0 })
      // Keep the video presence in the timeline; native decoding owns its frames.
      tl.to({}, { duration: endTime - startTime }, startTime)
    }
  }
}

/** Audio follows the timeline clock, with an explicit lifecycle for pause/seek/kill. */
function addAudioSync(tl: gsap.core.Timeline, el: HTMLElement, layer: Layer) {
  const audio = el.querySelector('audio')
  if (!audio) return
  const start = layer.startTime || 0
  const end = layer.endTime || start + 3
  const { state } = useBannerStudio()
  const ownerKey = Object.keys(state.sets).find(key => state.sets[key]?.layers?.includes(layer))
  registerTimelineAudio(tl, audio, {
    start, end, volume: layer.muted || layer.hidden ? 0 : (layer.volume ?? 1), loop: !!layer.loopAudio,
    // Read current settings while playing, including after Undo replaces the board.
    settings: () => ownerKey
      ? state.sets[ownerKey]?.layers.find(current => current.id === layer.id) ?? { muted: true }
      : layer
  })
  // Keep audio-only banners and delayed tracks in the timeline's duration.
  tl.to({}, { duration: Math.max(0, end - start) }, start)
}

function addWordPop(tl: gsap.core.Timeline, el: HTMLElement, layer: Layer) {
  if (!layer.wordPop) return
  const effect = safeWordEntrance(layer.wordPop)
  if (!effect) return
  el.querySelectorAll<HTMLElement>('[data-banner-word]').forEach((word, index) => {
    const at = (layer.animInStart ?? layer.startTime ?? 0) + (effect.offset || 0) + wordEntranceDelay(effect, index)
    for (const step of wordEntranceSteps(effect)) {
      if (step.start === 0) tl.set(word, { [step.property]: step.from, immediateRender: false }, 0)
      tl.to(word, { [step.property]: step.to, duration: step.duration, ease: resolveEase(step.ease || effect.ease), immediateRender: false }, at + step.start)
    }
  })
}

/** Recompute animated clips after timeline transforms have settled. */
function addMaskAnimation(tl: gsap.core.Timeline, el: HTMLElement, layer: Layer, layers: Layer[]) {
  if (!layer.isMask || !layer.maskTargetIds?.length) return

  // Hide mask layer visually during playback
  tl.set(el, { autoAlpha: 0 }, 0)

  const parent = el.parentElement
  const artboard = parent?.hasAttribute('data-banner-slide') ? parent.parentElement : parent
  if (!artboard) return

  const targets = layer.maskTargetIds
    .map(id => ({
      el: artboard.querySelector(`#lyr-${id}`) as HTMLElement,
      layer: layers.find(l => l.id === id)!,
    }))
    .filter(t => t.el && t.layer)

  if (!targets.length) return

  const shape = layer.maskShape || 'rect'
  const invert = layer.maskInvert || false
  // Update only after all child tweens have applied their transforms.
  registerTimelineMaskUpdate(tl, () => {
    // Read GSAP-animated transform values from mask element
    const gx = (gsap.getProperty(el, 'x') as number) || 0
    const gy = (gsap.getProperty(el, 'y') as number) || 0
    const sx = (gsap.getProperty(el, 'scaleX') as number) ?? 1
    const sy = (gsap.getProperty(el, 'scaleY') as number) ?? 1

    for (const t of targets) {
      const tgx = (gsap.getProperty(t.el, 'x') as number) || 0
      const tgy = (gsap.getProperty(t.el, 'y') as number) || 0
      const tsx = (gsap.getProperty(t.el, 'scaleX') as number) ?? 1
      const tsy = (gsap.getProperty(t.el, 'scaleY') as number) ?? 1
      t.el.style.clipPath = computeAnimatedClipPath(
        layer, t.layer,
        { x: gx, y: gy, scaleX: sx, scaleY: sy },
        { x: tgx, y: tgy, scaleX: tsx, scaleY: tsy },
        shape,
        invert,
      )
    }
  })
}

function addSlideFades(tl: gsap.core.Timeline, artboard: HTMLElement, layers: Layer[]) {
  for (const group of bannerSlideGroups(layers)) if (group.fade) {
    const el = artboard.querySelector<HTMLElement>(`[data-banner-slide="${group.key}"]`)
    if (!el) continue
    const fade = group.fade
    tl.set(el, { opacity: fade.duration > 0 ? 0 : 1, immediateRender: false }, 0)
    if (fade.exit) {
      tl.set(el, { zIndex: 100000, immediateRender: false }, fade.exit.at)
      tl.to(el, { opacity: 0, duration: fade.exit.duration, ease: resolveEase(fade.exit.ease), immediateRender: false }, fade.exit.at)
    }
    if (fade.duration > 0) tl.to(el, { opacity: 1, duration: fade.duration, ease: resolveEase(fade.ease), immediateRender: false }, fade.start)
  }
}

/** Add a layer's animation to a GSAP timeline (keyframes or preset) */
function addLayerToTimeline(tl: gsap.core.Timeline, el: HTMLElement, layer: Layer, soloPathLayerId?: number | null, cycleEnd?: number, syncVideo = true, audible = true) {
  if (layer.type === 'audio') {
    // Audio layers skip visual animation — only sync playback
    addAudioSync(tl, el, layer)
    return
  }

  const isSoloPath = soloPathLayerId === layer.id && (layer.motionPath?.length ?? 0) >= 2

  if (isSoloPath) {
    // Solo motion path preview — show at full opacity, skip entrance/exit
    const isBg = layer.type === 'bg'
    const opKey = isBg ? 'autoAlpha' : 'opacity'
    tl.set(el, { [opKey]: layer.opacity }, layer.startTime || 0)
    tl.set(el, { [opKey]: 0 }, layer.endTime || ((layer.startTime || 0) + 3))
  } else if (hasKeyframes(layer)) {
    buildLayerKeyframes(tl, el, layer, cycleEnd)
  } else {
    buildPresetLayer(tl, el, layer)
    if (layer.clipToPresence) {
      tl.set(el, { visibility: layer.startTime === 0 ? 'visible' : 'hidden', immediateRender: false }, 0)
      if (layer.startTime > 0) tl.set(el, { visibility: 'visible', immediateRender: false }, layer.startTime)
      if (layer.endTime !== cycleEnd) tl.set(el, { visibility: 'hidden', immediateRender: false }, layer.endTime)
    }
  }

  addWordPop(tl, el, layer)
  if (layer.textSweep || layer.textTracking) addBannerTextMotion(tl, el, layer.textTracking, layer.textSweep, layer.w, layer.endTime, resolveEase(layer.textTracking?.ease || 'linear'))
  const reveals = revealCommands(layer.reveal, layer.h)
  for (const command of reveals) {
    const target = el.querySelector(command.target === 'effect' ? '[data-banner-reveal]' : command.target === 'content' ? '[data-banner-reveal-content]' : '[data-banner-reveal-glow]')
    if (!target) continue
    const at = layer.animInStart ?? layer.startTime ?? 0
    // Every property's first value is explicit, including delayed segments.
    if (!reveals.some(previous => previous !== command && previous.target === command.target && previous.property === command.property && previous.start < command.start)) tl.set(target, { [command.property]: command.from, immediateRender: false }, 0)
    tl.to(target, { [command.property]: command.to, duration: command.duration, ease: resolveEase(command.ease), immediateRender: false }, at + command.start)
  }

  // Motion path animation — drives position along a curved trajectory
  if (layer.motionPath && layer.motionPath.length >= 2) {
    const startTime = layer.startTime || 0
    const endTime = layer.endTime || (startTime + 3)
    const tweens = layer.motionPathTweens?.length
      ? layer.motionPathTweens
      : [{ startTime, endTime, pathStart: 0, pathEnd: 1, ease: layer.ease || 'power2.inOut' }]
    for (const tw of tweens) {
      const dur = tw.endTime - tw.startTime
      if (dur <= 0) continue
      tl.to(el, {
        motionPath: {
          path: layer.motionPath.map(p => ({ x: p.x, y: p.y })),
          curviness: layer.motionPathCurviness ?? 1,
          autoRotate: layer.motionPathAutoRotate || false,
          start: tw.pathStart,
          end: tw.pathEnd,
        },
        duration: dur,
        ease: resolveEase(tw.ease),
        immediateRender: false,
      }, tw.startTime)
    }
  }

  if (syncVideo) addVideoSync(tl, el, layer, audible)
  else if (layer.type === 'video' || (layer.type === 'bg' && layer.srcType === 'video')) tl.to({}, { duration: layer.endTime || 3 }, 0)
}

/** Get the latest end time from a layer's keyframes */
function getKeyframeEndTime(layer: Layer): number {
  if (!layer.keyframes) return layer.endTime || (layer.startTime || 0) + 3
  let maxTime = 0
  for (const kfs of Object.values(layer.keyframes)) {
    if (!kfs) continue
    for (const kf of kfs) {
      maxTime = Math.max(maxTime, kf.time)
    }
  }
  return maxTime || layer.endTime || (layer.startTime || 0) + 3
}

export function useBannerTimeline() {
  function currentLayerValue(layer: Layer, property: KeyframeProperty): number {
    const element = lastArtboardEl?.querySelector<HTMLElement>(`#lyr-${layer.id}`)
    const value = element ? Number(gsap.getProperty(element, property)) : NaN
    return Number.isFinite(value) ? value : getDefaultValue(property, layer)
  }

  const { state, activeLayers } = useBannerStudio()

  function stopAnimationPreview() {
    animationPreviewSession?.stop()
  }

  /** Play one layer on a temporary canvas snapshot; the project transport stays paused. */
  function previewAnimation(layerId: number, range?: { start: number, end: number }): boolean {
    stopAnimationPreview()
    if (!masterTl || !lastArtboardEl) return false
    const layer = lastLayers.find(layer => layer.id === layerId)
    if (!layer) return false
    const start = Math.max(0, range?.start ?? layer.startTime ?? 0)
    const end = range?.end ?? layer.endTime ?? getKeyframeEndTime(layer)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false
    pauseTimeline()

    const artboard = lastArtboardEl
    const overlay = artboard.cloneNode(true) as HTMLElement
    overlay.removeAttribute('id')
    overlay.setAttribute('aria-hidden', 'true')
    overlay.inert = true
    overlay.dataset.bannerAnimationPreview = String(layerId)
    Object.assign(overlay.style, {
      position: 'absolute', left: '0', top: '0', margin: '0', pointerEvents: 'none',
      zIndex: String(Math.max(20000, ...lastLayers.map(layer => layer.zIndex + 2)))
    })
    overlay.querySelectorAll('[data-testid="banner-selection"], [data-banner-animation-preview], [data-slide-transition]').forEach(element => element.remove())
    const sourceVideos = [...artboard.querySelectorAll('video')]
    const positionVideos: Array<() => void> = []
    overlay.querySelectorAll('video').forEach((video, index) => {
      video.removeAttribute('autoplay')
      video.muted = true
      video.pause()
      const time = sourceVideos[index]?.currentTime ?? 0
      const position = () => {
        if (!overlay.isConnected) return
        try {
          video.currentTime = time
        } catch { /* Metadata can still be loading. */ }
      }
      video.addEventListener('loadedmetadata', position, { once: true })
      positionVideos.push(position)
    })
    overlay.querySelectorAll('audio').forEach((audio) => {
      audio.removeAttribute('autoplay')
      audio.pause()
    })
    const element = overlay.querySelector<HTMLElement>(`#lyr-${layerId}`)
    if (!element) return false
    artboard.append(overlay)
    // Seed clone transform caches from the paused source, including mask targets.
    // This also preserves percentage offsets without relying on matrix reparsing.
    for (const contextLayer of lastLayers) {
      const source = artboard.querySelector<HTMLElement>(`#lyr-${contextLayer.id}`)
      const copy = overlay.querySelector<HTMLElement>(`#lyr-${contextLayer.id}`)
      if (!source || !copy || contextLayer.type === 'audio') continue
      const frame: Record<string, number> = {}
      for (const property of ['x', 'y', 'z', 'xPercent', 'yPercent', 'scaleX', 'scaleY', 'rotation', 'rotationX', 'rotationY', 'transformPerspective', 'opacity']) {
        const value = Number(gsap.getProperty(source, property))
        if (Number.isFinite(value)) frame[property] = value
      }
      gsap.set(copy, { clearProps: 'transform' })
      gsap.set(copy, frame)
    }
    positionVideos.forEach(position => position())
    gsap.set(element, { clearProps: 'transform,opacity,visibility,clipPath' })
    gsap.set(element, { x: 0, y: 0, scaleX: 1, scaleY: 1, ...layerFrameTransform(layer) })
    let stopWatching = () => {}
    const timeline = gsap.timeline({
      paused: true,
      onUpdate() {
        if (animationPreviewSession?.timeline === timeline && timeline.time() >= end) finish()
      },
      onComplete() { finish() }
    })
    function finish() {
      if (animationPreviewSession?.timeline !== timeline) return
      animationPreviewSession = null
      animationPreviewState.value = null
      stopWatching()
      timeline.pause(Math.min(timeline.time(), end), true)
      disposeTimelineAudio(timeline)
      disposeTimelineVideo(timeline)
      timeline.kill()
      overlay.querySelectorAll('audio, video').forEach(media => (media as HTMLMediaElement).pause())
      overlay.remove()
    }
    animationPreviewSession = { timeline, stop: finish }
    animationPreviewState.value = { layerId, start, end }
    addSlideFades(timeline, overlay, lastLayers)
    addLayerToTimeline(timeline, element, layer, null, state.sets[state.activeKey]?.playback?.duration, false)
    // Keep masks in the frozen scene, updating only their clipping calculations.
    for (const mask of lastLayers.filter(mask => mask.isMask && (mask.id === layerId || mask.maskTargetIds?.includes(layerId)))) {
      const maskElement = overlay.querySelector<HTMLElement>(`#lyr-${mask.id}`)
      if (maskElement) addMaskAnimation(timeline, maskElement, mask, lastLayers)
    }
    timeline.to({}, { duration: end }, 0)
    timeline.addPause(end, finish)
    renderInitialFrame(timeline)
    timeline.seek(start, true)
    updateTimelineMasks(timeline)
    stopWatching = watch(() => [state.activeKey, state.selectedLayerId, state.project?.id, activeLayers.value], finish, { deep: true })
    timeline.play()
    syncTimelineAudio(timeline, true)
    syncTimelineVideo(timeline)
    return true
  }

  /** Clear all GSAP influence from layer elements so they return to natural Vue-rendered state */
  function clearGsap(artboardEl: HTMLElement, layers: Layer[]) {
    layers.forEach(layer => {
      const el = artboardEl.querySelector(`#lyr-${layer.id}`) as HTMLElement
      if (el) {
        el.querySelectorAll('[data-banner-word], [data-banner-reveal], [data-banner-reveal-content], [data-banner-reveal-glow]').forEach((child) => {
          gsap.killTweensOf(child)
          gsap.set(child, { clearProps: 'transform,opacity,filter,maskPosition,webkitMaskPosition' })
          if (layer.reveal?.type === 'tvExpand') gsap.set(child, { clearProps: 'maskSize,webkitMaskSize' })
          if (layer.reveal?.type === 'stripWipe' && child.hasAttribute('data-banner-reveal-content')) {
            gsap.set(child, { maskPosition: stripWipePosition(5), webkitMaskPosition: stripWipePosition(5) })
          }
          if (child.hasAttribute('data-banner-reveal-glow')) gsap.set(child, { opacity: 0 })
        })
        const tilt = el.querySelector<HTMLElement>('[data-banner-tilt]')
        if (tilt && layer.textTilt) {
          gsap.killTweensOf(tilt)
          gsap.set(tilt, { clearProps: 'transform' })
          gsap.set(tilt, { x: 0, y: 0, rotationX: 0, scaleX: 1, scaleY: 1, '--xf-origin-y': layer.textTilt.height })
        }
        gsap.killTweensOf(el)
        // Clear animated transforms, then restore the model's resting transform
        // through GSAP so both its cache and the inline style agree. Vue does not
        // reapply unchanged rotation bindings after an imperative style reset.
        gsap.set(el, { clearProps: 'transform' })
        gsap.set(el, { x: 0, y: 0, scaleX: 1, scaleY: 1, ...layerFrameTransform(layer) })
        // The layer element owns both resting and animated opacity.
        el.style.opacity = String(layer.opacity ?? 1)
        if (layer.clipToPresence) el.style.visibility = layer.hidden || state.currentTime < layer.startTime || (state.currentTime >= layer.endTime && layer.endTime !== state.sets[state.activeKey]?.playback?.duration) ? 'hidden' : 'visible'
        else el.style.removeProperty('visibility')
        el.style.removeProperty('clip-path')
        // Pause and reset audio elements
        const audioEl = el.querySelector('audio') as HTMLAudioElement
        if (audioEl) { audioEl.pause(); audioEl.currentTime = 0 }
      }
    })
  }

  function startTimePoller() {
    stopTimePoller()
    timePoller = setInterval(() => {
      if (masterTl && state.isPlaying) {
        state.currentTime = masterTl.time()
        // Loop range: if playhead exceeds loopOut, jump back to loopIn
        if (state.loopIn != null && state.loopOut != null && state.isLooping && !resolveBannerPlayback(state.sets[state.activeKey]?.playback)) {
          if (state.currentTime >= state.loopOut) {
            masterTl.seek(state.loopIn)
            updateTimelineMasks(masterTl)
            syncTimelineAudio(masterTl, true)
            syncTimelineVideo(masterTl)
            state.currentTime = state.loopIn
          }
        }
      }
    }, 50) // 20fps for UI updates — enough for playhead smoothness
  }

  function stopTimePoller() {
    if (timePoller) { clearInterval(timePoller); timePoller = null }
  }

  function buildTimeline(artboardEl: HTMLElement, layers: Layer[]) {
    // Rebuilding edits or changing layout must not rewind the shared playhead.
    // Release the previous DOM/audio owner, then render the new owner at that time.
    destroyTimeline({ preserveTime: true })
    const previousTime = state.currentTime
    clearGsap(artboardEl, layers)

    lastArtboardEl = artboardEl
    lastLayers = layers

    const playback = resolveBannerPlayback(state.sets[state.activeKey]?.playback)
    masterTl = gsap.timeline({
      paused: true,
      onComplete() {
        stopTimePoller()
        if (masterTl) pauseTimelineAudio(masterTl)
        if (masterTl) pauseTimelineVideo(masterTl)
        state.currentTime = state.duration
        if (!playback && state.isLooping) {
          const loopStart = state.loopIn != null ? state.loopIn : 0
          masterTl?.seek(loopStart)
          if (masterTl) updateTimelineMasks(masterTl)
          masterTl?.play()
          if (masterTl) syncTimelineAudio(masterTl, true)
          if (masterTl) syncTimelineVideo(masterTl)
          startTimePoller()
        } else {
          state.isPlaying = false
          if (!playback && lastArtboardEl) clearGsap(lastArtboardEl, lastLayers)
        }
      },
    })

    addSlideFades(masterTl, artboardEl, layers)
    let naturalEnd = 0

    layers.forEach(layer => {
      const el = artboardEl.querySelector(`#lyr-${layer.id}`) as HTMLElement
      if (!el) return

      const endTime = hasKeyframes(layer)
        ? getKeyframeEndTime(layer)
        : (layer.endTime || (layer.startTime || 0) + 3)
      naturalEnd = Math.max(naturalEnd, endTime)

      const soloId = state.soloMotionPath ? state.selectedLayerId : null
      addLayerToTimeline(masterTl!, el, layer, soloId, playback?.duration)
      addMaskAnimation(masterTl!, el, layer, layers)
    })

    applyBannerPlayback(masterTl, playback)
    renderInitialFrame(masterTl)
    state.duration = Math.max(naturalEnd, playback?.duration || 0) || 5
    seekTo(Math.min(previousTime, state.duration))
    return masterTl
  }

  function playTimeline() {
    stopAnimationPreview()
    if (!masterTl) return
    if (masterTl.repeat() !== -1 && masterTl.totalProgress() >= 1) {
      masterTl.totalTime(0)
      updateTimelineMasks(masterTl)
    }
    state.isPlaying = true
    masterTl.play()
    syncTimelineAudio(masterTl, true)
    syncTimelineVideo(masterTl)
    startTimePoller()
  }

  function pauseTimeline() {
    stopAnimationPreview()
    if (!masterTl) return
    stopTimePoller()
    state.isPlaying = false
    state.currentTime = masterTl.time()
    masterTl.pause()
    pauseTimelineAudio(masterTl)
    pauseTimelineVideo(masterTl)
    syncTimelineAudio(masterTl, true)
    syncTimelineVideo(masterTl)
  }

  function togglePlay() {
    if (animationPreviewSession) {
      stopAnimationPreview()
      return
    }
    if (state.isPlaying) {
      pauseTimeline()
    } else {
      playTimeline()
    }
  }

  function seekTo(time: number) {
    if (!masterTl) return
    pauseTimeline()
    masterTl.seek(time)
    syncTimelineAudio(masterTl, true)
    syncTimelineVideo(masterTl)
    updateTimelineMasks(masterTl)
    state.currentTime = time
  }

  function scrubTo(fraction: number) {
    if (!masterTl) return
    const time = fraction * state.duration
    seekTo(time)
  }

  /** Stop: pause, rewind to 0 and return the canvas to its editable (un-animated) state */
  function stopTimeline() {
    stopAnimationPreview()
    stopTimePoller()
    state.isPlaying = false
    state.currentTime = 0
    if (masterTl) {
      masterTl.pause(0)
      pauseTimelineAudio(masterTl)
      pauseTimelineVideo(masterTl)
      syncTimelineAudio(masterTl, true)
      syncTimelineVideo(masterTl)
    }
    if (lastArtboardEl) clearGsap(lastArtboardEl, lastLayers)
  }

  function restartTimeline() {
    stopAnimationPreview()
    if (!masterTl) return
    pauseTimelineAudio(masterTl)
    pauseTimelineVideo(masterTl)
    masterTl.restart()
    syncTimelineAudio(masterTl, true)
    syncTimelineVideo(masterTl)
    state.isPlaying = true
    startTimePoller()
  }

  function destroyTimeline({ preserveTime = false }: { preserveTime?: boolean } = {}) {
    stopAnimationPreview()
    stopTimePoller()
    // Running transport can lead the poller. Paused UI seeks may instead be
    // beyond the old clock while a newly extended sequence awaits its rebuild.
    const time = state.isPlaying ? masterTl?.time() ?? state.currentTime : state.currentTime
    state.isPlaying = false
    state.currentTime = preserveTime ? time : 0
    if (masterTl) {
      disposeTimelineAudio(masterTl)
      disposeTimelineVideo(masterTl)
      masterTl.kill()
      masterTl = null
    }
    if (lastArtboardEl) clearGsap(lastArtboardEl, lastLayers)
    lastArtboardEl = null
    lastLayers = []
  }

  // Build a standalone timeline for a specific artboard key (for PlayAll)
  function buildTimelineForKey(artboardEl: HTMLElement, layers: Layer[], playback?: BannerPlayback, audible = true, syncVideo = true): gsap.core.Timeline {
    const tl = gsap.timeline({
      paused: true,
      onComplete() {
        if (!resolveBannerPlayback(playback) && state.isLooping) {
          tl.restart()
        }
      },
    })

    addSlideFades(tl, artboardEl, layers)
    layers.forEach(layer => {
      const el = artboardEl.querySelector(`#lyr-${layer.id}`) as HTMLElement
      if (!el) return
      if (layer.type !== 'audio' || audible) addLayerToTimeline(tl, el, layer, null, playback?.duration, syncVideo, audible)
      else tl.to({}, { duration: layer.endTime || 3 }, 0)
      addMaskAnimation(tl, el, layer, layers)
    })

    applyBannerPlayback(tl, playback)
    renderInitialFrame(tl)
    return tl
  }

  return {
    animationPreview: readonly(animationPreviewState),
    previewAnimation,
    stopAnimationPreview,
    get animationPreviewTimeline() { return animationPreviewSession?.timeline ?? null },
    currentLayerValue,
    buildTimeline,
    playTimeline,
    pauseTimeline,
    togglePlay,
    seekTo,
    scrubTo,
    restartTimeline,
    stopTimeline,
    buildTimelineForKey,
    destroyTimeline,
    get masterTl() { return masterTl },
  }
}
