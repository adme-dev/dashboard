// @vitest-environment happy-dom
import * as Vue from 'vue'
import { expect, it, vi } from 'vitest'
import { clipboardImage } from '~/utils/banner-clipboard-image'
import { readTextShadow, writeTextShadow } from '~/utils/banner-text-shadow'
import type { BannerProject } from '~/types/banner-studio'

for (const [name, value] of Object.entries(Vue)) vi.stubGlobal(name, value)
const { useBannerStudio } = await import('~/composables/useBannerStudio')

it('reads the standard shadows and changes colour without losing opacity, offsets or blur', () => {
  const shadow = readTextShadow('2px 2px 6px rgba(0,0,0,0.8)')!
  expect(readTextShadow(writeTextShadow({ ...shadow, color: '#2b8dc2' }))).toEqual({ x: 2, y: 2, blur: 6, color: '#2B8DC2', opacity: 80 })
  expect(readTextShadow('0 0 10px rgba(255,255,255,0.8)')?.blur).toBe(10)
  expect(readTextShadow('0 0 10px #fff, 0 0 2px #aaa')).toBeNull()
})

it('accepts copied image files and Illustrator SVG while leaving ordinary text to its editor', () => {
  const file = new File(['image'], 'example.png', { type: 'image/png' })
  const clip = (files: File[], text: string) => ({ files, getData: (type: string) => type === 'text/plain' ? text : '' }) as unknown as DataTransfer
  expect(clipboardImage(clip([file], ''))).toBe(file)
  expect(clipboardImage(clip([], '<svg xmlns="http://www.w3.org/2000/svg"></svg>'))?.type).toBe('image/svg+xml')
  expect(clipboardImage(clip([], 'Sale now on'))).toBeUndefined()
})

it('copies motion to another layout with its own timing and position, supports undo and ignores ambiguous names', () => {
  vi.stubGlobal('useBannerRealtime', () => ({ sendLayerUpdate: vi.fn(), isLayerLockedByOther: () => false }))
  const studio = useBannerStudio()
  const source = { id: 1, name: 'Offer', type: 'text', x: 10, startTime: 1, endTime: 3, animIn: 'fadeIn', animInDur: 0.5,
    keyframes: { opacity: [{ time: 1, value: 0 }, { time: 2, value: 1 }] } }
  const dest = { ...source, id: 2, x: 30, startTime: 2, endTime: 6, animIn: 'none', keyframes: undefined }
  studio.loadProject({ id: 'qa', canvasData: { mrec: { layers: [source] }, leader: { layers: [dest] }, square: { layers: [dest, { ...dest, id: 3 }] } } } as unknown as BannerProject)
  studio.selectLayer(1)
  expect(studio.copyAnimationToSizes()).toBe(1)
  expect(studio.state.sets.leader!.layers[0]).toMatchObject({ x: 30, animIn: 'fadeIn', startTime: 2, endTime: 6, keyframes: { opacity: [{ time: 2, value: 0 }, { time: 4, value: 1 }] } })
  studio.undo()
  expect(studio.state.sets.leader!.layers[0]?.animIn).toBe('none')
})

it('copies an entire size’s animations to one destination without replacing its artwork or other sizes', () => {
  vi.stubGlobal('useBannerRealtime', () => ({ isLayerLockedByOther: () => false }))
  const studio = useBannerStudio()
  const offer = {
    id: 1, name: 'Offer', linkId: 'offer', type: 'text', x: 10, startTime: 1, endTime: 3,
    animIn: 'slideR', animInDur: 0.5, outDur: 0.4,
    keyframes: { x: [{ time: 1, value: -10 }, { time: 3, value: 0 }] },
  }
  const logo = { id: 2, name: 'Logo', type: 'image', startTime: 0, endTime: 3, animIn: 'fadeIn', animInDur: 0.5 }
  const extra = { ...logo, id: 3, name: 'Additional layer' }
  const locked = { ...logo, id: 4, name: 'Locked layer' }
  const targetOffer = { ...offer, id: 5, x: 90, startTime: 2, endTime: 6, animIn: 'none', keyframes: undefined }
  const targetLogo = { ...logo, id: 6, startTime: 0, endTime: 6, animIn: 'none' }
  const targetLocked = { ...locked, id: 8, locked: true, startTime: 0, endTime: 6, animIn: 'none' }
  studio.loadProject({ id: 'bulk-motion', canvasData: {
    mrec: { layers: [offer, logo, extra, locked] },
    leader: { layers: [targetOffer, targetLogo, targetLocked] },
    square: { layers: [{ ...targetOffer, id: 7 }] },
  } } as unknown as BannerProject)
  const animation = () => studio.state.sets.leader!.layers
  expect(studio.copyLayoutAnimations('leader')).toEqual({ copied: 2, skipped: 2 })
  expect(animation()[0]).toMatchObject({
    x: 90, startTime: 2, endTime: 6, animIn: 'slideR', animInDur: 1, outDur: 0.8,
    keyframes: { x: [{ time: 2, value: -24.266666666666666 }, { time: 6, value: 0 }] },
  })
  expect(animation()[1]?.animIn).toBe('fadeIn')
  expect(animation()[2]?.animIn).toBe('none')
  expect(studio.state.sets.square!.layers[0]?.animIn).toBe('none')
  studio.undo()
  expect(animation().map(layer => layer.animIn)).toEqual(['none', 'none', 'none'])
  studio.redo()
  expect(animation().map(layer => layer.animIn)).toEqual(['slideR', 'fadeIn', 'none'])
  const saved = studio.getCanvasData()
  studio.loadProject({ id: 'bulk-motion', canvasData: saved } as BannerProject)
  expect(animation().map(layer => layer.animIn)).toEqual(['slideR', 'fadeIn', 'none'])
})
