// @vitest-environment happy-dom
import { computed, createApp, h, nextTick, reactive, ref, watch } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import ImageInspector from '~~/app/components/banner/inspector/Image.vue'
import ImageLayer from '~~/app/components/banner/layers/Image.client.vue'
import { buildBannerHTML as client } from '~~/app/utils/banner-html-builder'
import { buildBannerHTML as server } from '~~/server/utils/banner/htmlBuilder'
import type { Layer } from '~~/app/types/banner-studio'
import { DEFAULT_IMAGE_DROP_SHADOW } from '~~/shared/bannerEffects'

const png = { id: 1, type: 'image', name: 'Transparent logo', src: '/logo.png', x: 20, y: 20, w: 100, h: 100, opacity: 1 } as Layer

afterEach(() => vi.unstubAllGlobals())

it('adds, adjusts and removes a saved drop shadow through the image inspector', async () => {
  const layer = reactive({ ...png })
  const updateLayer = vi.fn((_id: number, patch: Partial<Layer>) => Object.assign(layer, patch))
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('useBannerStudio', () => ({ state: {}, selectedLayer: ref(layer), updateLayer }))
  vi.stubGlobal('useBannerTimeline', () => ({}))
  vi.stubGlobal('useBannerRealtime', () => ({ isLayerLockedByOther: () => false }))
  vi.stubGlobal('useBannerProjectBrand', () => ({ kit: ref(null) }))
  vi.stubGlobal('useToast', () => ({}))
  const root = document.createElement('div')
  const editor = createApp(ImageInspector)
  editor.config.warnHandler = () => {}
  editor.config.globalProperties.safeMediaUrl = (src: string) => src
  editor.component('USwitch', {
    props: ['modelValue', 'label'],
    emits: ['update:modelValue'],
    render() { return h('button', { onClick: () => this.$emit('update:modelValue', !this.modelValue) }, this.label) }
  })
  editor.component('UFormField', { props: ['label'], render() { return h('label', [this.label, this.$slots.default?.()]) } })
  editor.component('UInput', {
    inheritAttrs: false,
    props: ['modelValue'],
    render() { return h('input', { ...this.$attrs, value: this.modelValue }) }
  })
  editor.mount(root)
  try {
    const toggle = root.querySelector('button')!
    toggle.click()
    await nextTick()
    expect(layer.imageDropShadow).toEqual(DEFAULT_IMAGE_DROP_SHADOW)
    const blur = [...root.querySelectorAll('label')].find(label => label.textContent === 'Blur (px)')!.querySelector('input')!
    blur.value = '16'
    blur.dispatchEvent(new Event('change'))
    expect(layer.imageDropShadow?.blur).toBe(16)
    toggle.click()
    expect(layer.imageDropShadow).toBeNull()
  } finally { editor.unmount() }
})

it('paints the alpha shadow outside the crop in the editor and both HTML renderers', () => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
  const layer: Layer = {
    ...png, borderRadius: 12, imageCrop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
    imageDropShadow: { ...DEFAULT_IMAGE_DROP_SHADOW, x: -4, color: '#123456' }
  }
  const root = document.createElement('div')
  const editor = createApp(ImageLayer, { layer, isActive: true })
  editor.mount(root)
  try {
    const outer = root.firstElementChild as HTMLElement
    const crop = outer.firstElementChild as HTMLElement
    expect(outer.style.filter).toBe('drop-shadow(-4px 6px 8px #12345680)')
    expect(outer.style.overflow).toBe('')
    expect(crop.style.overflow).toBe('hidden')
    expect(crop.style.borderRadius).toBe('12px')
    expect(crop.querySelector('img')?.style.left).toBe('-20%')
    const html = client('mrec', [layer])
    expect(server('mrec', [layer])).toBe(html)
    root.innerHTML = html
    const exportLayer = root.querySelector<HTMLElement>('.layer')!
    const exportCrop = exportLayer.firstElementChild as HTMLElement
    expect(exportLayer.style.filter).toBe(outer.style.filter)
    expect(exportLayer.style.overflow).toBe('')
    expect(exportCrop.style.overflow).toBe('hidden')
    expect(exportCrop.style.borderRadius).toBe('12px')
    expect(exportCrop.querySelector('img')?.style.left).toBe('-20%')
  } finally { editor.unmount() }
})

it('keeps imported effects and omits disabled or invalid authored shadows', () => {
  const layer = { ...png, imageOuterFilter: 'drop-shadow(1px 2px 3px #000)' }
  const withShadow = server('mrec', [{ ...layer, imageDropShadow: DEFAULT_IMAGE_DROP_SHADOW }])
  expect(withShadow).toContain('filter:drop-shadow(1px 2px 3px #000) drop-shadow(0px 6px 8px #00000080);')
  for (const imageDropShadow of [{ ...DEFAULT_IMAGE_DROP_SHADOW, opacity: 0 }, { ...DEFAULT_IMAGE_DROP_SHADOW, blur: -4 }]) {
    expect(server('mrec', [{ ...layer, imageDropShadow }])).toBe(server('mrec', [layer]))
  }
})
