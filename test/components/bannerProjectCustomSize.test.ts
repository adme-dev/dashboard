// @vitest-environment happy-dom
import * as Vue from 'vue'
import { expect, it, vi } from 'vitest'
import Picker from '~/components/banner/BannerSizePicker.vue'
import { FORMATS } from '~/utils/banner-constants'
import type { BannerProject } from '~/types/banner-studio'

it('adds a custom size and an independent same-size variant, then restores both from saved data', async () => {
  for (const [key, value] of Object.entries(Vue)) vi.stubGlobal(key, value)
  const studio = (await import('~/composables/useBannerStudio')).useBannerStudio()
  const source = { type: 'bg', id: 1, x: 0, y: 0, w: 300, h: 250, name: 'Background', opacity: 1, bgColor: '#eee' }
  const project = { id: 'one', canvasData: { mrec: { layers: [source] } } } as BannerProject
  studio.loadProject(project)
  vi.stubGlobal('useBannerStudio', () => studio)
  vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
  const resize = vi.fn(async () => ({ layers: [{ ...source, w: 2400, h: 800 }] }))
  vi.stubGlobal('$fetch', resize)
  const open = Vue.ref(true)
  const host = document.createElement('div')
  const app = Vue.createApp({ setup: () => () => Vue.h(Picker, { open: open.value, 'onUpdate:open': (v: boolean) => { open.value = v } }) })
  app.component('UModal', { template: '<div><slot name="content" /></div>' })
  app.component('UFormField', { props: ['label'], template: '<label>{{ label }}<slot /></label>' })
  app.component('UInput', { props: ['modelValue'], emits: ['update:modelValue'], template: `<input :value="modelValue" @input="$emit('update:modelValue', $event.target.value)">` })
  app.component('UButton', { props: ['label'], template: '<button>{{ label }}</button>' })
  for (const name of ['UCheckbox', 'UBadge', 'UAlert', 'UIcon']) app.component(name, { template: '<span />' })
  app.mount(host)
  try {
    const [width, height] = host.querySelectorAll('input')
    const enter = async (input: HTMLInputElement, value: string) => {
      input.value = value
      input.dispatchEvent(new Event('input'))
      await Vue.nextTick()
    }
    const add = () => [...host.querySelectorAll('button')].find(b => /^Add \d+ size/.test(b.textContent!))!
    await enter(width!, '2400')
    expect(add().disabled).toBe(true)
    await enter(height!, '800.5')
    expect(add().disabled).toBe(true)
    await enter(height!, '800')
    expect(add().textContent).toBe('Add 1 size')
    add().click()
    await vi.waitFor(() => expect(open.value).toBe(false))
    expect(resize).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ body: expect.objectContaining({ tgtWidth: 2400, tgtHeight: 800 }) }))
    expect(studio.activeFormat.value).toMatchObject({ w: 2400, h: 800 })
    const saved = studio.getCanvasData()
    expect(saved.mrec!.layers[0]).toMatchObject(source)
    open.value = true
    await enter(width!, '2400')
    await enter(height!, '800')
    expect(add().disabled).toBe(false)
    expect(host.textContent).toContain('Creates Variant 2')
    add().click()
    await vi.waitFor(() => expect(open.value).toBe(false))
    expect(resize).toHaveBeenCalledTimes(1)
    expect(studio.state.activeKey).toBe('custom_2400x800__v2')
    expect(studio.activeFormat.value).toMatchObject({ w: 2400, h: 800, name: 'Variant 2' })
    const variantLayer = studio.state.sets.custom_2400x800__v2!.layers[0]!
    expect(variantLayer.id).not.toBe(saved.custom_2400x800!.layers[0]!.id)
    studio.updateLayer(variantLayer.id, { bgColor: '#123456' })
    expect(studio.state.sets.custom_2400x800!.layers[0]!.bgColor).toBe('#eee')
    const withVariant = studio.getCanvasData()
    studio.loadProject({ ...project, id: 'two' })
    expect(FORMATS.custom_2400x800).toBeUndefined()
    expect(studio.state.setKeys).toEqual(['mrec'])
    studio.loadProject({ ...project, canvasData: withVariant })
    expect(studio.state.sets.custom_2400x800!.layers[0]).toMatchObject({ w: 2400, h: 800 })
    expect(studio.state.sets.custom_2400x800__v2!.layers[0]!.bgColor).toBe('#123456')
  } finally {
    app.unmount()
    vi.unstubAllGlobals()
  }
})

it('undoes and redoes removing a size without losing its artwork or position', async () => {
  for (const [key, value] of Object.entries(Vue)) vi.stubGlobal(key, value)
  try {
    const studio = (await import('~/composables/useBannerStudio')).useBannerStudio()
    const source = { type: 'text', id: 9, text: 'Size-specific offer', x: 12, y: 30, w: 400, h: 120 }
    const project = {
      id: 'undo-delete',
      canvasData: { mrec: { layers: [] }, custom_2400x800: { layers: [source] }, leaderboard: { layers: [] } },
    } as BannerProject
    studio.loadProject(project)
    studio.setActiveArtboard('custom_2400x800')
    const original = studio.getCanvasData()

    studio.removeSizeFromSet('custom_2400x800')
    expect(studio.state.setKeys).toEqual(['mrec', 'leaderboard'])
    expect(studio.state.activeKey).toBe('mrec')

    studio.undo()
    expect(studio.state.setKeys).toEqual(['mrec', 'custom_2400x800', 'leaderboard'])
    expect(studio.state.activeKey).toBe('custom_2400x800')
    expect(studio.getCanvasData()).toEqual(original)
    expect(studio.activeFormat.value).toMatchObject({ w: 2400, h: 800 })

    studio.redo()
    expect(studio.state.setKeys).toEqual(['mrec', 'leaderboard'])
    expect(studio.getCanvasData()).not.toHaveProperty('custom_2400x800')
    expect(studio.state.activeKey).toBe('mrec')
  } finally {
    vi.unstubAllGlobals()
  }
})
