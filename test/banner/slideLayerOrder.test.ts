import { computed, reactive, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import type { BannerProject, Layer } from '../../app/types/banner-studio'

vi.stubGlobal('computed', computed)
vi.stubGlobal('reactive', reactive)
vi.stubGlobal('ref', ref)
vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 })
const { useBannerStudio } = await import('../../app/composables/useBannerStudio')

it('orders the current slide including shared layers and handles imported ties in a single undo step', () => {
  const studio = useBannerStudio()
  function layer(id: number, zIndex: number, props: Partial<Layer>) {
    return { id, zIndex, name: String(id), type: 'image', startTime: 0, endTime: 6, ...props }
  }
  studio.loadProject({ id: 'slide-order', canvasData: { mrec: {
    slides: [{ id: 'a', name: 'First', duration: 3 }, { id: 'b', name: 'Second', duration: 3 }],
    layers: [
      layer(1, 1, { slideId: 'a', locked: true }), layer(2, 2, { clipToPresence: true, endTime: 3 }),
      layer(3, 2, { slideId: 'a', hidden: true }), layer(4, 8, { slideId: 'b' }),
      layer(5, 0, { type: 'bg' }), layer(6, 99, { slideTransitionFor: 'a' })
    ]
  } } } as BannerProject)
  const ids = () => studio.slideLayers.value.map(layer => layer.id)
  expect(ids()).toEqual([3, 2, 1, 5])
  studio.moveSlideLayer(1, 3)
  studio.moveSlideLayer(3, 4)
  expect(ids()).toEqual([3, 2, 1, 5])
  studio.moveSlideLayer(2, 3)
  expect(ids()).toEqual([2, 3, 1, 5])
  expect(studio.activeLayers.value.find(layer => layer.id === 4)?.zIndex).toBe(8)
  studio.undo()
  expect(ids()).toEqual([3, 2, 1, 5])
  studio.redo()
  expect(ids()).toEqual([2, 3, 1, 5])
  studio.state.currentTime = 3
  expect(ids()).toEqual([4, 5])
})

it('reorders matching layers in the corresponding slide across layouts and supports a local exception', () => {
  const studio = useBannerStudio()
  const layer = (id: number, zIndex: number, name: string, slideId: string, linkId?: string) => ({
    id, zIndex, name, type: 'image', slideId, linkId, startTime: 0, endTime: 3,
  })
  const board = (first: string, second: string, layers: unknown[]) => ({
    slides: [{ id: first, name: 'First', duration: 3 }, { id: second, name: 'Second', duration: 3 }],
    layers,
  })
  studio.loadProject({ id: 'cross-size-order', canvasData: {
    mrec: board('a', 'b', [layer(1, 2, 'Logo', 'a', 'logo'), layer(2, 1, 'Offer', 'a'), layer(3, 8, 'Offer', 'b')]),
    leader: board('c', 'd', [layer(4, 5, 'Brand logo', 'c', 'logo'), layer(5, 3, 'Offer', 'c'), layer(6, 4, 'Wide layout only', 'c'), layer(7, 8, 'Offer', 'd')]),
  } } as unknown as BannerProject)
  studio.state.currentTime = 0
  const order = (key: string) => [...studio.state.sets[key]!.layers].sort((a, b) => b.zIndex - a.zIndex).map(item => item.id)
  studio.moveSlideLayer(2, 1)
  expect(order('mrec')).toEqual([3, 2, 1])
  expect(order('leader')).toEqual([7, 5, 4, 6])
  studio.undo()
  expect(order('leader')).toEqual([7, 4, 6, 5])
  studio.redo()
  expect(order('leader')).toEqual([7, 5, 4, 6])
  studio.setLayoutView('single', 'mrec')
  studio.sendToBack(2)
  expect(order('mrec')).toEqual([3, 1, 2])
  expect(order('leader')).toEqual([7, 5, 4, 6])
})
