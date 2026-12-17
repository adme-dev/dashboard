// @vitest-environment happy-dom
import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import * as Vue from 'vue'
import NumericField from '../../app/components/banner/inspector/NumericField.vue'
import Artboard from '../../app/components/banner/Artboard.client.vue'
import TextLayer from '../../app/components/banner/layers/Text.client.vue'
import ImageLayer from '../../app/components/banner/layers/Image.client.vue'
import BgLayer from '../../app/components/banner/layers/Bg.client.vue'
import VideoLayer from '../../app/components/banner/layers/Video.client.vue'
import Position from '../../app/components/banner/inspector/Position.vue'
import { buildBannerHTML } from '../../app/utils/banner-html-builder'
import { useBannerTimeline as createTimelineController } from '../../app/composables/useBannerTimeline'
import type { BannerProject, Layer } from '../../app/types/banner-studio'

let studio: ReturnType<typeof import('../../app/composables/useBannerStudio')['useBannerStudio']>
let useKeyboard: typeof import('../../app/composables/useBannerKeyboard')['useBannerKeyboard']
let host: HTMLElement
let app: Vue.App | undefined
const locked = Vue.ref(false)
const UButton = Vue.defineComponent({ inheritAttrs: false, setup(_, { attrs, slots }) {
  return () => Vue.h('button', attrs, slots.default?.())
} })
const UInput = Vue.defineComponent({ props: ['modelValue'], emits: ['update:modelValue'], setup(props, { attrs, slots, emit }) {
  return () => Vue.h('div', {}, [slots.leading?.(), Vue.h('input', { ...attrs, value: props.modelValue, onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value) })])
} })
const UFormField = Vue.defineComponent({ props: ['label'], setup(props, { slots }) {
  return () => Vue.h('label', {}, [props.label, slots.default?.()])
} })
const USelect = Vue.defineComponent({
  props: ['modelValue', 'items'],
  emits: ['update:modelValue'],
  template: `<select :value="modelValue" @change="$emit('update:modelValue', $event.target.value)"><option v-for="item in items" :value="item.value">{{ item.label }}</option></select>`,
})
const USlider = Vue.defineComponent({ props: ['modelValue'], emits: ['update:modelValue', 'change'], setup(props, { emit }) {
  return () => Vue.h('input', { type: 'range', value: props.modelValue, onInput: (e: Event) => emit('update:modelValue', Number((e.target as HTMLInputElement).value)), onChange: () => emit('change'), onKeydown: () => {
    emit('change')
    emit('update:modelValue', Number(props.modelValue) + 1)
  } })
} })
const blank = Vue.defineComponent({ setup() {
  return () => null
} })
function mount(component: Vue.Component, props = {}) {
  app = Vue.createApp(Vue.defineComponent({ setup() {
    useKeyboard({ showExportModal: Vue.ref(false) })
    return () => Vue.h(component, props)
  } }))
  for (const [name, impl] of Object.entries({ UButton, UInput, UFormField, USlider, USelect, UDropdownMenu: blank, BannerLayersText: TextLayer, BannerLayersRect: blank, BannerLayersImage: ImageLayer, BannerLayersBg: BgLayer, BannerLayersAudio: blank, BannerLayersVideo: VideoLayer, BannerLayersButton: blank }))
    app.component(name, impl)
  app.mount(host)
}
function pointer(type: string, x: number) {
  return new PointerEvent(type, { pointerId: 1, clientX: x, bubbles: true, button: 0 })
}
const layer = () => studio.selectedLayer.value!
beforeAll(async () => {
  for (const [key, value] of Object.entries(Vue))
    vi.stubGlobal(key, value)
  vi.stubGlobal('useBannerRealtime', () => ({ remoteLocks: Vue.ref(new Map()), isLayerLockedByOther: () => locked.value, sendLayerUpdate() {
  } }))
  vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
  vi.stubGlobal('useBannerInspector', () => ({ openEffects() {
  } }))
  vi.stubGlobal('useToast', () => ({ add() {
  } }))
  vi.stubGlobal('useBannerTimeline', () => ({ seekTo() {}, pauseTimeline() {} }))
  useKeyboard = (await import('../../app/composables/useBannerKeyboard')).useBannerKeyboard
  const { useBannerStudio } = await import('../../app/composables/useBannerStudio')
  const { useBannerDrag } = await import('../../app/composables/useBannerDrag')
  vi.stubGlobal('useBannerStudio', useBannerStudio)
  vi.stubGlobal('useBannerDrag', useBannerDrag)
  vi.stubGlobal('useBannerRotation', (await import('../../app/composables/useBannerRotation')).useBannerRotation)
  studio = useBannerStudio()
})
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  locked.value = false
  while (studio.canUndo.value)
    studio.undo()
  studio.state.activeKey = 'mrec'
  studio.state.setKeys = ['mrec']
  studio.state.selectedLayerId = 1
  studio.state.wsScale = 0.22
  studio.state.isPlaying = false
  studio.state.currentTime = 0
  studio.state.sets = { mrec: { layers: [{ id: 1, type: 'text', text: 'Test', x: 40, y: 40, w: 100, h: 80, zIndex: 1, bgColor: '#fff', opacity: 1 } as Layer] } }
})
afterEach(() => {
  app?.unmount()
  app = undefined
  host.remove()
})

it('handles regular copy and paste across all three layouts and respects Single edit', () => {
  const source = { ...layer(), type: 'image', src: '/clip.png' } as Layer
  studio.loadProject({
    id: 'clipboard-test', canvasData: {
      fb_sq: { layers: [source] },
      fb_story: { layers: [] },
      custom_1920x1080: { layers: [] }
    }
  } as BannerProject)
  studio.selectLayer(source.id)
  mount(Artboard, { formatKey: 'fb_sq', isActive: true })
  const clipboardData = new DataTransfer()
  window.dispatchEvent(new ClipboardEvent('copy', { clipboardData, cancelable: true }))
  expect(clipboardData.getData('text/plain')).toMatch(/^xeroflow:banner-layers:/)
  window.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }))
  const pasted = Object.values(studio.state.sets).map(board => board.layers.at(-1)!)
  expect(pasted.map(layer => layer.src)).toEqual(['/clip.png', '/clip.png', '/clip.png'])
  expect(pasted[0]!.id).not.toBe(source.id)
  expect(pasted.map(layer => layer.linkId)).toEqual(Array(3).fill(pasted[0]!.linkId))
  expect(pasted[0]!.linkId).toBeTruthy()

  studio.setLayoutView('single', 'fb_story')
  window.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }))
  expect(Object.values(studio.state.sets).map(board => board.layers.length)).toEqual([2, 2, 1])
})

it.each(['image', 'video'] as const)('edits the %s blend mode and exports the selected value', async (type) => {
  Object.assign(layer(), { type, src: '/media', startTime: 0, endTime: 2 })
  mount(Position)
  const picker = host.querySelector('select')!
  expect(picker.value).toBe('normal')
  expect(picker.options).toHaveLength(16)
  for (const mode of ['multiply', 'screen', 'darken']) {
    picker.value = mode
    picker.dispatchEvent(new Event('change'))
    await Vue.nextTick()
    expect(layer().mixBlendMode).toBe(mode)
    expect(buildBannerHTML('mrec', [layer()])).toContain(`mix-blend-mode:${mode};`)
  }
  studio.undo()
  await Vue.nextTick()
  expect(picker.value).toBe('screen')
  locked.value = true
  await Vue.nextTick()
  expect(picker.disabled).toBe(true)
})

it('applies video filtering without multiplying animated opacity twice', () => {
  const video = { id: 1, type: 'video', src: '/clip.mp4', opacity: 0.5, visualFilter: 'brightness(1.12)', keyframes: { opacity: [{ time: 0, value: 0.5 }, { time: 2, value: 0.5 }] } } as Layer
  mount(VideoLayer, { layer: video, isActive: false })
  const frame = host.querySelector('video')!.parentElement!
  expect(frame.style.opacity).toBe('')
  expect(frame.style.filter).toBe('brightness(1.12)')
})
it('reveals a text layer with zero resting opacity when scrubbing its authored keyframes', () => {
  Object.assign(layer(), {
    opacity: 0,
    startTime: 0,
    endTime: 15,
    keyframes: { opacity: [{ time: 0, value: 0 }, { time: 6, value: 0 }, { time: 7, value: 1 }, { time: 10, value: 1 }, { time: 11, value: 0 }] }
  })
  studio.state.sets.mrec.playback = { duration: 15, loopCount: 1 }
  mount(Artboard, { formatKey: 'mrec', isActive: true })
  const frame = host.querySelector<HTMLElement>('#lyr-1')!
  const content = frame.querySelector<HTMLElement>('[data-banner-text-body]')!.parentElement!.parentElement!
  const apparentOpacity = () => Number(frame.style.opacity || frame.style.getPropertyValue('--banner-layer-opacity') || 1) * Number(content.style.opacity || 1)
  const timeline = createTimelineController()
  try {
    expect(apparentOpacity()).toBe(0)
    timeline.buildTimeline(host, [layer()])
    timeline.seekTo(8)
    expect(apparentOpacity()).toBe(1)
    timeline.seekTo(5)
    expect(apparentOpacity()).toBe(0)
    timeline.seekTo(8)
    expect(apparentOpacity()).toBe(1)
    timeline.stopTimeline()
    expect(apparentOpacity()).toBe(0)
  } finally {
    timeline.destroyTimeline()
  }
})
it('keeps a delayed image visible when selected and edited at its current keyframe', async () => {
  const image = {
    id: 1, type: 'image', name: 'Truck', src: '/truck.png', x: 20, y: 20, w: 100, h: 80,
    zIndex: 1, opacity: 0, startTime: 6, endTime: 11.7,
    keyframes: { opacity: [{ time: 0, value: 0 }, { time: 5.999, value: 0 }, { time: 6, value: 1 }, { time: 11.699, value: 1 }, { time: 11.7, value: 0 }] }
  } as Layer
  studio.state.sets.mrec = { layers: [image], playback: { duration: 17.8, loopCount: 0 } }
  studio.selectLayer(null)
  mount(Artboard, { formatKey: 'mrec', isActive: true })
  const element = host.querySelector<HTMLElement>('#lyr-1')!
  const timeline = createTimelineController()
  try {
    timeline.buildTimeline(host, studio.activeLayers.value)
    timeline.seekTo(8.5)
    expect(element.style.opacity).toBe('1')
    element.click()
    await Vue.nextTick()
    expect(studio.state.selectedLayerId).toBe(1)
    expect(element.style.opacity).toBe('1')

    studio.updateLayer(1, { fit: 'contain' })
    await Vue.nextTick()
    expect(element.querySelector('img')?.style.objectFit).toBe('contain')
    expect(element.style.opacity).toBe('1')
    expect(layer().opacity).toBe(0)

    timeline.seekTo(12)
    expect(element.style.opacity).toBe('0')
  } finally {
    timeline.destroyTimeline()
  }
})
it('updates animated image opacity on the canvas and export, including after zero and undo', () => {
  const image = { id: 1, type: 'image', name: 'Artwork', src: '/art.png', x: 0, y: 0, w: 100, h: 100,
    zIndex: 1, opacity: 1, startTime: 0, endTime: 2,
    keyframes: { opacity: [{ time: 0, value: 0 }, { time: 1, value: 1 }, { time: 2, value: 1 }] } } as Layer
  studio.state.sets.mrec.layers = [image]
  studio.updateLayer(1, { opacity: 0.5 })
  expect(layer().keyframes?.opacity?.map(frame => frame.value)).toEqual([0, 0.5, 0.5])
  const artboard = document.createElement('div')
  artboard.innerHTML = '<div id="lyr-1"></div>'
  host.append(artboard)
  const timeline = createTimelineController()
  timeline.buildTimeline(artboard, [layer()])
  timeline.seekTo(1)
  expect(Number(artboard.querySelector<HTMLElement>('#lyr-1')!.style.opacity)).toBeCloseTo(0.5)
  timeline.destroyTimeline()
  expect(buildBannerHTML('mrec', [layer()])).toContain('opacity: 0.5')
  studio.updateLayer(1, { opacity: 0 })
  expect(layer().keyframes?.opacity?.map(frame => frame.value)).toEqual([0, 0, 0])
  studio.updateLayer(1, { opacity: 0.25 })
  expect(layer().keyframes?.opacity?.map(frame => frame.value)).toEqual([0, 0.25, 0.25])
  studio.undo()
  expect(layer().opacity).toBe(0)
  studio.undo()
  expect(layer().keyframes?.opacity?.map(frame => frame.value)).toEqual([0, 0.5, 0.5])
})
describe('padding gestures', () => {
  it('protects the layer when Delete belongs to a selected keyframe', () => {
    mount(NumericField, { property: 'paddingH', label: 'Padding', defaultValue: 10 })
    studio.state.selectedKeyframe = { layerId: 1, property: 'opacity', index: 1 }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    expect(studio.activeLayers.value).toHaveLength(1)
    studio.selectLayer(null)
    expect(studio.state.selectedKeyframe).toBeNull()
  })

  it.each(['paddingH', 'paddingV'] as const)('scrubs %s in both directions and commits one undo operation', async (property) => {
    mount(NumericField, { property, label: property, defaultValue: 10 })
    const handle = host.querySelector('button')!
    handle.dispatchEvent(pointer('pointerdown', 100))
    window.dispatchEvent(pointer('pointermove', 130))
    await Vue.nextTick()
    expect(layer()[property]).toBe(40)
    expect(studio.canUndo.value).toBe(false)
    window.dispatchEvent(pointer('pointermove', 90))
    window.dispatchEvent(pointer('pointerup', 90))
    await Vue.nextTick()
    expect(layer()[property]).toBe(0)
    studio.undo()
    expect(layer()[property]).toBeUndefined()
    expect(studio.canUndo.value).toBe(false)
    studio.redo()
    expect(layer()[property]).toBe(0)
  })
  it('commits a slider keyboard change even when change precedes the new value', async () => {
    mount(NumericField, { property: 'paddingH', label: 'Padding', defaultValue: 10 })
    host.querySelector('input[type="range"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await Vue.nextTick()
    expect(layer().paddingH).toBe(11)
    expect(studio.canUndo.value).toBe(true)
    studio.undo()
    expect(layer().paddingH).toBeUndefined()
  })
  it('ends a slider drag with no net change and permits another scrub', async () => {
    layer().paddingH = 10
    mount(NumericField, { property: 'paddingH', label: 'Padding', defaultValue: 10 })
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!
    slider.dispatchEvent(pointer('pointerdown', 100))
    slider.value = '30'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    slider.value = '10'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    // Reka emits no valueCommit when the final value matches its start.
    window.dispatchEvent(pointer('pointerup', 100))
    await Vue.nextTick()
    expect(studio.canUndo.value).toBe(false)
    host.querySelector('button')!.dispatchEvent(pointer('pointerdown', 100))
    window.dispatchEvent(pointer('pointermove', 120))
    window.dispatchEvent(pointer('pointerup', 120))
    expect(layer().paddingH).toBe(30)
    studio.undo()
    expect(layer().paddingH).toBe(10)
  })
  it('cancels slider preview on window blur', async () => {
    mount(NumericField, { property: 'paddingH', label: 'Padding', defaultValue: 10 })
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!
    slider.dispatchEvent(pointer('pointerdown', 100))
    slider.value = '30'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    window.dispatchEvent(new Event('blur'))
    await Vue.nextTick()
    expect(layer().paddingH).toBeUndefined()
    expect(studio.canUndo.value).toBe(false)
  })
  it('cancels a drag on pointer cancellation without saving it', async () => {
    mount(NumericField, { property: 'paddingH', label: 'Padding', defaultValue: 10 })
    host.querySelector('button')!.dispatchEvent(pointer('pointerdown', 100))
    window.dispatchEvent(pointer('pointermove', 150))
    window.dispatchEvent(pointer('pointercancel', 150))
    await Vue.nextTick()
    expect(layer().paddingH).toBeUndefined()
    expect(studio.canUndo.value).toBe(false)
  })
  it('blocks collaborative locks and supports keyboard adjustment', async () => {
    mount(NumericField, { property: 'paddingH', label: 'Padding', defaultValue: 10 })
    const handle = host.querySelector('button')!
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
    await Vue.nextTick()
    expect(layer().paddingH).toBe(20)
    expect(layer().x).toBe(40)
    studio.undo()
    expect(layer().paddingH).toBeUndefined()
    expect(studio.canUndo.value).toBe(false)
    studio.redo()
    locked.value = true
    await Vue.nextTick()
    handle.dispatchEvent(pointer('pointerdown', 100))
    window.dispatchEvent(pointer('pointermove', 150))
    window.dispatchEvent(pointer('pointerup', 150))
    expect(layer().paddingH).toBe(20)
  })
  it('renders explicit zero padding without fallback spacing', async () => {
    layer().paddingH = 0
    layer().paddingV = 0
    mount(TextLayer, { layer: layer(), isActive: true })
    await Vue.nextTick()
    expect((host.firstElementChild as HTMLElement).style.paddingLeft).toBe('0px')
    expect((host.firstElementChild as HTMLElement).style.paddingTop).toBe('0px')
  })
})
describe('canvas resize handles', () => {
  it('rotates with a canvas handle at zoom, rebases imported motion, and commits one undo', async () => {
    layer().rotation = 10
    layer().keyframes = { rotation: [{ time: 0, value: 10 }, { time: 5, value: 30 }], opacity: [{ time: 0, value: 1 }, { time: 5, value: 1 }] }
    studio.state.currentTime = 4
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    await Vue.nextTick()
    const pivot = host.querySelector<HTMLElement>('[data-rotation-pivot]')!
    vi.spyOn(pivot, 'getBoundingClientRect').mockReturnValue({ left: 200, top: 300 } as DOMRect)
    const handle = host.querySelector<HTMLElement>('[aria-label="Rotate selected layer"]')!
    handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, button: 0, clientX: 200, clientY: 250, bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, clientX: 250, clientY: 300 }))
    expect(layer().rotation).toBe(100)
    expect(studio.canUndo.value).toBe(false)
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, clientX: 250, clientY: 300 }))
    expect(layer().keyframes!.rotation!.map(frame => frame.value)).toEqual([100, 120])
    expect(studio.state.currentTime).toBe(4)
    studio.undo()
    expect(layer().rotation).toBe(10)
    expect(layer().keyframes!.rotation!.map(frame => frame.value)).toEqual([10, 30])
    expect(studio.canUndo.value).toBe(false)
    studio.redo()
    expect(layer().rotation).toBe(100)
  })
  it('cancels rotation and supports keyboard steps without moving the object', async () => {
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    const handle = host.querySelector<HTMLElement>('[aria-label="Rotate selected layer"]')!
    handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: -50, bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 50, clientY: 0 }))
    expect(layer().rotation).toBe(90)
    window.dispatchEvent(new Event('blur'))
    expect(layer().rotation).toBeUndefined()
    expect(studio.canUndo.value).toBe(false)
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
    expect(layer().rotation).toBe(15)
    expect(layer().x).toBe(40)
    expect(layer().y).toBe(40)
    studio.undo()
    locked.value = true
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(layer().rotation).toBeUndefined()
  })
  it('keeps flips in canvas, animation rebuilds, export and undo', async () => {
    studio.updateLayer(1, { flipX: true, flipY: true })
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    const element = host.querySelector<HTMLElement>('#lyr-1')!
    expect(element.querySelector<HTMLElement>('[data-layer-content]')!.style.transform).toBe('scale(-1, -1)')
    const controller = createTimelineController()
    controller.buildTimeline(host.firstElementChild as HTMLElement, studio.activeLayers.value)
    controller.seekTo(1)
    expect(element.querySelector<HTMLElement>('[data-layer-content]')!.style.transform).toBe('scale(-1, -1)')
    expect(buildBannerHTML('mrec', studio.activeLayers.value)).toContain('transform:scale(-1, -1);')
    controller.destroyTimeline()
    studio.undo()
    await Vue.nextTick()
    expect(element.querySelector<HTMLElement>('[data-layer-content]')!.style.transform).toBe('')
  })
  it('offers labelled rotation and flip controls in the inspector', async () => {
    mount(Position)
    const fields = [...host.querySelectorAll('label')]
    const rotation = fields.find(field => field.textContent?.startsWith('Rotation'))!.querySelector('input')!
    rotation.value = '25'
    rotation.dispatchEvent(new Event('input', { bubbles: true }))
    expect(layer().rotation).toBe(25)
    const horizontal = host.querySelector<HTMLButtonElement>('button[icon="i-lucide-flip-horizontal-2"]')!
    horizontal.click()
    expect(layer().flipX).toBe(true)
    studio.undo()
    expect(layer().flipX).toBeUndefined()
  })
  it.each(['video', 'bg'] as const)('silently scrubs inactive %s media forward and backward', async (type) => {
    studio.state.sets.mrec!.playback = { duration: 10, loopCount: 0 }
    studio.state.sets.mrec!.layers = [{ id: 1, type, srcType: 'video', src: '/test.mp4',
      x: 0, y: 0, w: 300, h: 250, zIndex: 1, opacity: 1, startTime: 2, endTime: 8
    } as Layer]
    mount(Artboard, { formatKey: 'mrec', isActive: false })
    await Vue.nextTick()
    const video = host.querySelector('video')!
    Object.defineProperty(video, 'duration', { configurable: true, value: 4 })
    const play = vi.spyOn(video, 'play')
    const pause = vi.spyOn(video, 'pause')
    for (const [time, expected] of [[5, 3], [9, 4], [3, 1], [1, 0]]) {
      studio.state.currentTime = time!
      await Vue.nextTick()
      expect(video.currentTime).toBe(expected)
      expect(video.paused).toBe(true)
    }
    expect(pause).toHaveBeenCalledTimes(4)
    expect(play).not.toHaveBeenCalled()
  })
  it('keeps the previous active layout synchronized after the editor switches its timeline owner', async () => {
    const imported = {
      playback: { duration: 10, loopCount: 0 },
      layers: [{ id: 1, type: 'image', name: 'Texture', x: 0, y: 0, w: 100, h: 100,
        zIndex: 1, opacity: 0.15, startTime: 0, endTime: 10, clipToPresence: true,
        keyframes: { opacity: [{ time: 0, value: 0 }, { time: 4, value: 0.4, easing: 'none' }, { time: 10, value: 0.4 }] } } as Layer]
    }
    studio.state.sets = { mrec: JSON.parse(JSON.stringify(imported)), leader: JSON.parse(JSON.stringify(imported)) }
    studio.state.setKeys = ['mrec', 'leader']
    const controller = createTimelineController()
    let rebuilding: Promise<void> = Promise.resolve()
    const wrapper = Vue.defineComponent({ setup() {
      async function rebuild() {
        await Vue.nextTick()
        await new Promise(resolve => setTimeout(resolve, 10))
        controller.buildTimeline(host.querySelector<HTMLElement>(`[data-board="${studio.state.activeKey}"]`)!, studio.activeLayers.value)
      }
      // StudioEditor releases the master in pre-flush, before overview ownership.
      Vue.watch(() => studio.state.activeKey, () => {
        controller.destroyTimeline({ preserveTime: true })
        rebuilding = rebuild()
      })
      Vue.onMounted(() => {
        rebuilding = rebuild()
      })
      Vue.onBeforeUnmount(controller.destroyTimeline)
      return () => Vue.h('div', ['mrec', 'leader'].map(key => Vue.h(Artboard, { key, 'data-board': key, 'formatKey': key, 'isActive': studio.state.activeKey === key })))
    } })
    mount(wrapper)
    await rebuilding
    controller.seekTo(2)
    studio.state.activeKey = 'leader'
    await Vue.nextTick()
    await rebuilding
    expect(studio.state.currentTime).toBe(2)
    expect(controller.masterTl!.time()).toBe(2)
    await Vue.nextTick()
    const previous = host.querySelector<HTMLElement>('[data-board="mrec"] #lyr-1')!
    const firstOpacity = Number(previous.style.opacity)
    controller.seekTo(4)
    await Vue.nextTick()
    expect(Number(previous.style.opacity)).toBeCloseTo(0.4)
    expect(firstOpacity).toBeLessThan(Number(previous.style.opacity))
  })
  it('renders inactive imported layouts at the shared playhead with opacity and presence intact', async () => {
    studio.state.sets.mrec!.playback = { duration: 10, loopCount: 0 }
    studio.state.sets.mrec!.layers = [{
      id: 1, type: 'image', name: 'Background texture', x: 0, y: 0, w: 300, h: 250,
      zIndex: 1, opacity: 0.15, src: '/texture.png', startTime: 0, endTime: 5,
      clipToPresence: true,
      keyframes: { opacity: [{ time: 0, value: 0.15 }, { time: 5, value: 0.15 }] }
    } as Layer, {
      id: 2, type: 'image', name: 'Second slide', x: 0, y: 0, w: 100, h: 100,
      zIndex: 2, opacity: 1, startTime: 5, endTime: 10, clipToPresence: true,
      keyframes: { opacity: [{ time: 5, value: 0 }, { time: 6, value: 1 }, { time: 10, value: 1 }] }
    } as Layer]
    mount(Artboard, { formatKey: 'mrec', isActive: false })
    await Vue.nextTick()
    const element = host.querySelector<HTMLElement>('#lyr-1')!
    expect(host.querySelector<HTMLElement>('#lyr-2')!.style.visibility).toBe('hidden')
    studio.state.currentTime = 3.1
    await Vue.nextTick()
    expect(Number(element.style.opacity)).toBeCloseTo(0.15)
    expect(element.style.visibility).toBe('visible')
    studio.state.currentTime = 6
    await Vue.nextTick()
    expect(element.style.visibility).toBe('hidden')
    studio.state.currentTime = 1
    await Vue.nextTick()
    expect(element.style.visibility).toBe('visible')
    expect(Number(element.style.opacity)).toBeCloseTo(0.15)
  })
  it('retains timeline transforms when the imported playhead updates Vue', async () => {
    Object.assign(layer(), { clipToPresence: true, startTime: 0, endTime: 10 })
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    const element = host.querySelector<HTMLElement>('#lyr-1')!
    element.style.transform = 'translate(20px, 0px) scale(4)'
    studio.state.currentTime = 5.1
    await Vue.nextTick()
    expect(element.style.transform).toBe('translate(20px, 0px) scale(4)')
  })
  it('keeps handles 12 screen pixels at low zoom and outside clipped/overlapping layers', async () => {
    studio.state.sets.mrec!.layers.push({ id: 2, type: 'rect', x: 100, y: 60, w: 100, h: 100, zIndex: 20000 } as Layer)
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    await Vue.nextTick()
    const overlay = host.querySelector('[data-testid="banner-selection"]') as HTMLElement
    expect(overlay.parentElement).toBe(host.firstElementChild)
    expect(Number(overlay.style.zIndex)).toBeGreaterThan(20000)
    const handles = overlay.querySelectorAll<HTMLElement>('[data-resize-handle]')
    expect(handles).toHaveLength(8)
    for (const handle of handles)
      expect(parseFloat(handle.style.width) * studio.state.wsScale).toBeCloseTo(12)
  })
  it('follows retained animation geometry after a timeline seek', async () => {
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    await Vue.nextTick()
    const element = host.querySelector<HTMLElement>('#lyr-1')!
    element.style.transform = 'translate(60px, 20px) rotate(15deg) scale(0.8)'
    element.style.transformOrigin = '0% 100%'
    await new Promise(resolve => setTimeout(resolve, 10))
    await Vue.nextTick()
    const overlay = host.querySelector<HTMLElement>('[data-testid="banner-selection"]')!
    expect(overlay.style.transform).toBe(element.style.transform)
    expect(overlay.style.transformOrigin).toBe(element.style.transformOrigin)
    element.style.transform = ''
    await new Promise(resolve => setTimeout(resolve, 10))
    await Vue.nextTick()
    expect(overlay.style.transform).toBe('')
  })
  it.each([
    ['tl', -11, -8.8, -10, 0], ['tc', 0, -8.8, 15, 0],
    ['tr', 11, -8.8, 40, 0], ['ml', -11, 0, -10, 20],
    ['mr', 11, 0, 40, 20], ['bl', -11, 8.8, -10, 40],
    ['bc', 0, 8.8, 15, 40], ['br', 11, 8.8, 40, 40]
  ] as const)('keeps proportions and the opposite anchor when Shift-resizing %s', (handle, dx, dy, x, y) => {
    Object.assign(layer(), { type: 'rect' })
    studio.state.snapToGrid = false
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    host.querySelector(`[data-resize-handle="${handle}"]`)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: dx, clientY: dy, shiftKey: true }))
    expect(layer().w).toBeCloseTo(150)
    expect(layer().h).toBeCloseTo(120)
    expect(layer().x).toBeCloseTo(x)
    expect(layer().y).toBeCloseTo(y)
    window.dispatchEvent(new MouseEvent('mouseup'))
    studio.undo()
    expect(layer()).toMatchObject({ x: 40, y: 40, w: 100, h: 80 })
  })

  it('keeps the ratio with grid snapping and responds to releasing Shift during a drag', () => {
    studio.state.snapToGrid = true
    studio.state.gridSize = 10
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    try {
      host.querySelector('[data-resize-handle="mr"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 3.9, shiftKey: true }))
      expect(layer()).toMatchObject({ w: 120, h: 96, x: 40, y: 32 })
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: -100, shiftKey: true }))
      expect(layer().w / layer().h).toBeCloseTo(100 / 80)
      expect(layer().h).toBeCloseTo(10)
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 3.9 }))
      expect(layer()).toMatchObject({ w: 120, h: 80, x: 40, y: 40 })
    } finally {
      window.dispatchEvent(new MouseEvent('mouseup'))
      studio.state.snapToGrid = false
    }
  })

  it.each(['tl', 'tc', 'tr', 'ml', 'mr', 'bl', 'bc', 'br'])('resizes %s at canvas zoom and supports undo', async (handle) => {
    mount(Artboard, { formatKey: 'mrec', isActive: true })
    await Vue.nextTick()
    host.querySelector(`[data-resize-handle="${handle}"]`)!.dispatchEvent(new MouseEvent('mousedown', { clientX: 100, clientY: 100, bubbles: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 122, clientY: 111 }))
    await Vue.nextTick()
    expect(layer().w).toBe(handle.includes('l') ? 10 : handle.includes('r') ? 200 : 100)
    expect(layer().h).toBe(handle.includes('t') ? 30 : handle.includes('b') ? 130 : 80)
    window.dispatchEvent(new MouseEvent('mouseup'))
    studio.undo()
    expect(layer().w).toBe(100)
    expect(layer().h).toBe(80)
    expect(studio.canUndo.value).toBe(false)
  })
})

it('drags the whole saved group from any member at canvas zoom and undoes it in one step', async () => {
  const original = studio.state.sets.mrec.layers[0]!
  const group = { id: 'logo', name: 'ADME logo' }
  original.timelineGroup = group
  studio.state.sets.mrec.layers.push({ ...original, id: 2, x: 80, timelineGroup: { ...group } }, { ...original, id: 3, x: 130, timelineGroup: null })
  studio.state.wsScale = 0.5
  studio.state.snapToGrid = false
  mount(Artboard, { formatKey: 'mrec', isActive: true })
  const positions = () => studio.activeLayers.value.map(l => l.x)
  const member = host.querySelector('#lyr-2')!
  member.dispatchEvent(pointer('pointerdown', 50))
  window.dispatchEvent(pointer('pointermove', 65))
  await Vue.nextTick()
  expect(studio.selectedGroup.value?.id).toBe('logo')
  expect(positions()).toEqual([40, 80, 130])
  expect(host.querySelector<HTMLElement>('#lyr-1')!.style.translate).toBe('30px 0px')
  window.dispatchEvent(pointer('pointerup', 65))
  expect(positions()).toEqual([70, 110, 130])
  studio.undo()
  expect(positions()).toEqual([40, 80, 130])
  member.dispatchEvent(pointer('pointerdown', 50))
  window.dispatchEvent(pointer('pointermove', 80))
  window.dispatchEvent(pointer('pointercancel', 80))
  expect(positions()).toEqual([40, 80, 130])
})
