// @vitest-environment happy-dom
import * as Vue from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useBannerTimelineGroups } from '~/composables/useBannerTimelineGroups'
import { timelineRows } from '~/utils/banner-timeline-rows'
for (const [name, value] of Object.entries(Vue)) vi.stubGlobal(name, value)
const { useBannerStudio } = await import('~/composables/useBannerStudio')
let locked = false
beforeEach(() => { locked = false; vi.stubGlobal('useBannerStudio', useBannerStudio); vi.stubGlobal('useBannerRealtime', () => ({ isLayerLockedByOther: () => locked, sendLayerUpdate: vi.fn(), remoteUsers: Vue.ref([]) })) })
afterEach(() => vi.restoreAllMocks())
function setup() {
  const studio = useBannerStudio()
  studio.loadProject({ id: 'groups', canvasData: { mrec: { playback: { duration: 10, loopCount: 1 }, slides: [{ id: 'slide', name: 'Slide', duration: 10 }], layers: [1, 2, 3].map(id => ({ id, slideId: 'slide', type: 'image', name: `Image ${id}`, x: id * 10, y: 0, w: 100, h: 100, zIndex: id, opacity: 1, animIn: 'none', startTime: id, endTime: id + 2, keyframes: { opacity: [{ time: id, value: 1 }, { time: id + 2, value: 0 }] } })) } } } as any)
  return { studio, groups: useBannerTimelineGroups() }
}
it('groups, collapses and ungroups layers without flattening artwork, with atomic undo', () => {
  const { studio, groups } = setup()
  const id = groups.groupLayers([1, 2])!
  expect(id).toBeTruthy()
  expect(studio.activeLayers.value[0]!.x).toBe(10)
  const rows = timelineRows(studio.activeLayers.value)
  expect(rows.map(row => row.kind)).toEqual(['layer', 'group', 'layer', 'layer'])
  expect(timelineRows(studio.activeLayers.value, new Set([id])).map(row => row.kind)).toEqual(['layer', 'group'])
  const canvas = studio.getCanvasData()
  studio.loadProject({ id: 'groups', canvasData: canvas } as any)
  expect(studio.activeLayers.value[0]!.timelineGroup?.id).toBe(id)
  groups.ungroupLayers(id)
  expect(studio.activeLayers.value[0]!.timelineGroup).toBeNull()
  studio.undo()
  expect(studio.activeLayers.value[0]!.timelineGroup?.id).toBe(id)
})
it('moves group timing and keyframes together and respects slide boundaries', () => {
  const { studio, groups } = setup()
  const id = groups.groupLayers([1, 2])!
  groups.moveGroup(id, 1)
  expect(studio.activeLayers.value.slice(0, 2).map(layer => [layer.startTime, layer.endTime])).toEqual([[2, 4], [3, 5]])
  expect(studio.activeLayers.value[0]!.keyframes!.opacity![0]!.time).toBe(2)
  expect(studio.activeLayers.value[0]!.x).toBe(10)
  studio.undo()
  expect(studio.activeLayers.value[0]!.startTime).toBe(1)
  groups.moveGroup(id, -100)
  expect(studio.activeLayers.value[0]!.startTime).toBe(0)
  expect(studio.activeLayers.value[1]!.startTime).toBe(1)
})
it('refuses all group mutations when any member is locked', () => {
  const { studio, groups } = setup()
  locked = true
  expect(groups.groupLayers([1, 2])).toBeNull()
  expect(studio.canUndo.value).toBe(false)
  locked = false
  const id = groups.groupLayers([1, 2])!
  studio.activeLayers.value[0]!.locked = true
  expect(groups.moveGroup(id, 1)).toBe(false)
  expect(groups.ungroupLayers(id)).toBe(false)
})
it('renames a saved group across its members and refuses partial moves when a member is locked', () => {
  const { studio, groups } = setup()
  const id = groups.groupLayers([1, 2])!
  expect(groups.renameGroup(id, ' ADME logo ')).toBe(true)
  const canvas = studio.getCanvasData()
  studio.loadProject({ id: 'groups', canvasData: canvas } as any)
  expect(studio.activeLayers.value.slice(0, 2).map(l => l.timelineGroup?.name)).toEqual(['ADME logo', 'ADME logo'])
  studio.activeLayers.value[1]!.locked = true
  expect(groups.translateGroup(id, 15, 35)).toBe(false)
  expect(groups.renameGroup(id, 'Changed')).toBe(false)
  expect(studio.activeLayers.value.map(l => l.x)).toEqual([10, 20, 30])
})

it('shares a temporary layer selection between the canvas and timeline', () => {
  const { studio } = setup()
  const before = studio.getCanvasData()
  studio.selectLayer(1)
  studio.selectLayer(2, true)
  expect(studio.state.multiSelectedLayerIds).toEqual([1, 2])
  studio.selectLayer(3, true)
  studio.selectLayer(3, true)
  expect(studio.state.selectedLayerId).toBe(2)
  studio.selectLayer(1, true)
  expect(studio.state.multiSelectedLayerIds).toEqual([])
  expect(studio.state.selectedLayerId).toBe(2)
  studio.selectLayer(2, true)
  expect(studio.state.selectedLayerId).toBeNull()
  expect(studio.getCanvasData()).toEqual(before)
  studio.selectLayer(1, true)
  studio.selectLayer(2, true)
  studio.selectLayer(3)
  expect(studio.state.multiSelectedLayerIds).toEqual([])
  studio.selectLayer(1, true)
  studio.setActiveArtboard('mrec')
  expect(studio.state.selectedLayerId).toBeNull()
  expect(studio.state.multiSelectedLayerIds).toEqual([])
})

it('scales an ungrouped selection together and applies entrance and exit to independent timelines', () => {
  const { studio, groups } = setup()
  const selected = studio.activeLayers.value.slice(0, 2)
  expect(groups.resizeSelection(selected, 2)).toBe(true)
  expect(selected.map(({ x, w, timelineGroup }) => [x, w, !!timelineGroup])).toEqual([[10, 200, false], [30, 200, false]])
  expect(groups.animateSelection(selected, 'in', 'slideL')).toBe(true)
  expect(selected.map(layer => layer.animationClips![0]!.start)).toEqual([1, 2])
  expect(groups.animateSelection(selected, 'out', 'fadeOut')).toBe(true)
  expect(selected.map(layer => layer.animationClips!.at(-1)!.end)).toEqual([3, 4])
  expect(studio.activeLayers.value[2]!.w).toBe(100)
  locked = true
  expect(groups.resizeSelection(selected, 2)).toBe(false)
})

it('moves separate layers together on the canvas and shifts their timing without grouping them', () => {
  const { studio, groups } = setup()
  const [first, second, other] = studio.activeLayers.value
  const members = [first!, second!]
  expect(groups.translateSelection(members, 40, -7)).toBe(true)
  expect(members.map(layer => [layer.x, layer.y, layer.timelineGroup])).toEqual([[50, -7, undefined], [60, -7, undefined]])
  expect(groups.moveSelectionTiming(members, -10)).toBe(true)
  expect(members.map(layer => [layer.startTime, layer.endTime, layer.keyframes!.opacity![0]!.time])).toEqual([[0, 2, 0], [1, 3, 1]])
  expect([other!.x, other!.startTime]).toEqual([30, 3])
  studio.undo()
  expect(studio.activeLayers.value.slice(0, 2).map(layer => layer.startTime)).toEqual([1, 2])
})
