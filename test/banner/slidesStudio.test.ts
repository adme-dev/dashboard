import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, reactive, ref } from 'vue'
import type { BannerProject, Layer } from '../../app/types/banner-studio'
import { timelineRows } from '../../app/utils/banner-timeline-rows'
import { useBannerTimelineGroups } from '../../app/composables/useBannerTimelineGroups'

vi.stubGlobal('computed', computed)
vi.stubGlobal('reactive', reactive)
vi.stubGlobal('ref', ref)
vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 })
const { useBannerStudio } = await import('../../app/composables/useBannerStudio')
const scene = (id: number, start: number, end: number) => ({ id, type: 'text', name: 'Heading', text: 'Adventure starts here', x: 1, y: 2, w: 100, h: 50, opacity: 1, zIndex: 1, startTime: start, endTime: end, clipToPresence: true, keyframes: { opacity: [{ time: start, value: 1 }, { time: end, value: 1 }] } } as Layer)
const studio = useBannerStudio()
beforeEach(() => {
  vi.stubGlobal('useBannerRealtime', () => ({ remoteUsers: ref([]) }))
  studio.loadProject({ id: 'slides', name: 'Sequence', canvasData: {
    custom_300x250: { playback: { duration: 10, loopCount: 0 }, layers: [scene(1, 0, 6), scene(2, 6, 10)] },
    custom_1080x1920: { playback: { duration: 10, loopCount: 0 }, layers: [scene(3, 0, 6), scene(4, 6, 10)] }
  } } as BannerProject)
  studio.state.currentTime = 7
})

describe('designer slide workflow', () => {
  it('saves a slide change across layouts that carry different obsolete slide IDs', async () => {
    studio.state.sets.custom_300x250!.layers[0]!.slideId = 'old-square-slide'
    studio.state.sets.custom_1080x1920!.layers[1]!.slideId = 'old-portrait-slide'
    studio.changeSlides({ type: 'add', after: 1, id: 'new-slide' })
    studio.changeSlides({ type: 'duration', index: 2, duration: 2 })
    const canvas = studio.getCanvasData()
    vi.stubGlobal('$fetch', vi.fn(async () => ({})))
    await studio.saveProject()
    studio.loadProject({ id: 'slides', name: 'Reloaded', canvasData: canvas } as BannerProject)
    expect(studio.activeSlides.value.map(slide => slide.duration)).toEqual([6, 4, 2])
    expect(canvas.custom_300x250!.layers[0]!.slideId).toBe('slide-1')
    expect(canvas.custom_1080x1920!.layers[1]!.slideId).toBe('slide-2')
    expect(studio.state.isDirty).toBe(false)
  })

  it('applies all-layout slide edits atomically with one undo and redo, including save/reload', async () => {
    const original = studio.getCanvasData()
    studio.changeSlides({ type: 'duplicate', index: 0, id: 'new-copy' })
    const edited = studio.getCanvasData()
    expect(studio.activeSlides.value.map(slide => slide.duration)).toEqual([6, 6, 4])
    expect(edited.custom_1080x1920!.layers.filter(layer => layer.slideId === 'new-copy')).toHaveLength(1)
    studio.undo()
    expect(studio.getCanvasData()).toEqual(original)
    expect(studio.canUndo.value).toBe(false)
    studio.redo()
    expect(studio.getCanvasData()).toEqual(edited)
    const fetch = vi.fn(async () => ({}))
    vi.stubGlobal('$fetch', fetch)
    await studio.saveProject()
    const saved = fetch.mock.calls[0] as unknown as [string, { body: { canvasData: unknown } }]
    expect(saved[1].body.canvasData).toEqual(edited)
    expect(studio.state.isDirty).toBe(false)
    studio.loadProject({ id: 'slides', name: 'Reloaded', canvasData: saved[1].body.canvasData } as BannerProject)
    expect(studio.getCanvasData()).toEqual(edited)
    expect(studio.activeSlides.value.map(slide => slide.duration)).toEqual([6, 6, 4])
  })
  it('keeps duplicated slide groups editable without moving the originals in any layout', () => {
    const group = { id: 'offer-group', name: 'Offer' }
    vi.stubGlobal('useBannerStudio', () => studio)
    vi.stubGlobal('useBannerRealtime', () => ({ remoteUsers: ref([]), isLayerLockedByOther: () => false }))
    for (const board of Object.values(studio.state.sets)) {
      board.layers[0]!.timelineGroup = group
      board.layers.push({ ...scene(board.layers[0]!.id + 10, 0, 6), timelineGroup: group })
    }
    studio.changeSlides({ type: 'duplicate', index: 0, id: 'group-copy' })
    const groups = useBannerTimelineGroups()
    for (const key of studio.state.setKeys) {
      studio.setActiveArtboard(key)
      const originals = studio.activeLayers.value.filter(layer => layer.slideId === 'slide-1')
      const copies = studio.activeLayers.value.filter(layer => layer.slideId === 'group-copy')
      const groupId = copies[0]!.timelineGroup!.id
      expect(copies.map(layer => layer.timelineGroup)).toEqual([
        { id: groupId, name: 'Offer' }, { id: groupId, name: 'Offer' }
      ])
      expect(groups.translateGroup(groupId, 40, 20)).toBe(true)
      expect(copies.map(layer => [layer.x, layer.y])).toEqual([[41, 22], [41, 22]])
      expect(originals.map(layer => [layer.x, layer.y])).toEqual([[1, 2], [1, 2]])
    }
  })
  it('isolates single-layout edits and rejects incompatible all-layout edits without partial changes', () => {
    studio.setLayoutView('single')
    studio.changeSlides({ type: 'duration', index: 0, duration: 2 })
    expect(studio.state.sets.custom_1080x1920!.playback!.duration).toBe(10)
    studio.setLayoutView('all')
    const before = studio.getCanvasData()
    expect(() => studio.changeSlides({ type: 'delete', index: 0 })).toThrow('different slide sequences')
    expect(studio.getCanvasData()).toEqual(before)
  })
  it('puts new elements and pasted artwork on the chosen scene instead of at time zero', () => {
    const layer = studio.addLayer({ type: 'text', name: 'New text', text: 'RSVP now' })
    expect(layer).toMatchObject({ slideId: 'slide-2', startTime: 6, endTime: 10, clipToPresence: true })
    const preset = studio.addLayer({ type: 'text', name: 'Preset', startTime: 0.5, endTime: 3, animInDur: 0.5 })
    expect(preset).toMatchObject({ slideId: 'slide-2', startTime: 6.5, endTime: 9 })
    studio.selectLayer(1)
    studio.copyLayer()
    const pasted = studio.pasteLayer()!
    expect(Number.isFinite(pasted.id)).toBe(true)
    expect(pasted.startTime).toBeGreaterThanOrEqual(6)
    expect(pasted.endTime).toBeLessThanOrEqual(10)
    expect(pasted.keyframes!.opacity!.every(frame => frame.time >= 6 && frame.time <= 10)).toBe(true)
  })
  it('retains scene metadata, looping and transition dimensions when adding and syncing a layout', () => {
    studio.changeSlides({ type: 'transition', index: 0, duration: 0.5 })
    studio.addSizeToSet('custom_600x500')
    expect(studio.state.sets.custom_600x500!.slides).toEqual(studio.state.sets.custom_300x250!.slides)
    expect(studio.state.sets.custom_600x500!.playback!.loopCount).toBe(0)
    expect(studio.state.sets.custom_600x500!.layers.find(layer => layer.slideTransitionFor)).toMatchObject({ w: 600, h: 500 })
    studio.syncAllFromActive()
    expect(studio.state.sets.custom_1080x1920!.slides).toHaveLength(2)
  })
  it('does not allow structural changes while another designer is actively editing', () => {
    vi.stubGlobal('useBannerRealtime', () => ({ remoteUsers: ref([{ userId: 'another-designer' }]) }))
    const before = studio.getCanvasData()
    expect(() => studio.changeSlides({ type: 'move', index: 0, to: 1 })).toThrow('Another designer')
    expect(studio.getCanvasData()).toEqual(before)
  })
})

it('retains inferred boundaries when moving the last owned object to all slides, and undoes the operation', () => {
  const before = studio.getCanvasData()
  studio.setLayerSlide(1, null)
  expect(studio.activeSlides.value.map(slide => slide.duration)).toEqual([6, 4])
  expect(studio.activeLayers.value.find(layer => layer.id === 1)).toMatchObject({ startTime: 0, endTime: 10, clipToPresence: false })
  studio.undo()
  expect(studio.getCanvasData()).toEqual(before)
})

it('adds a single soundtrack from the second slide and keeps it above individual slide layers', () => {
  const soundtrack = studio.addLayer({ type: 'audio', name: 'Music bed', audioAcrossSlides: true })
  expect(soundtrack).toMatchObject({ startTime: 0, endTime: 10, audioAcrossSlides: true, clipToPresence: false })
  expect(soundtrack.slideId).toBeUndefined()
  const sceneAudio = studio.addLayer({ type: 'audio', name: 'Offer voiceover' })
  expect(sceneAudio).toMatchObject({ slideId: 'slide-2', startTime: 6, endTime: 10 })
  expect(timelineRows(studio.activeLayers.value).slice(0, 2).map(row => row.id)).toEqual(['soundtrack', `layer:${soundtrack.id}`])
  studio.state.currentTime = 1
  expect(studio.slideLayers.value.map(layer => layer.id)).toContain(soundtrack.id)
  expect(studio.slideLayers.value.map(layer => layer.id)).not.toContain(sceneAudio.id)
})

it('keeps a trimmed soundtrack separate through save, duplicate, delete, and duration edits', () => {
  studio.setLayoutView('single')
  const soundtrack = studio.addLayer({ type: 'audio', name: 'Music bed', audioAcrossSlides: true, mediaStart: 2 })
  studio.changeSlides({ type: 'duration', index: 0, duration: 8 })
  expect(studio.activeLayers.value.find(layer => layer.id === soundtrack.id)).toMatchObject({ startTime: 0, endTime: 12, mediaStart: 2 })
  studio.updateLayer(soundtrack.id, { startTime: 1, endTime: 3 })
  const saved = studio.getCanvasData()
  studio.loadProject({ id: 'slides', name: 'Reloaded', canvasData: saved } as BannerProject)
  studio.setLayoutView('single')
  studio.changeSlides({ type: 'duplicate', index: 0, id: 'scene-copy' })
  studio.changeSlides({ type: 'delete', index: 0 })
  const shared = studio.activeLayers.value.filter(layer => layer.type === 'audio')
  expect(shared).toHaveLength(1)
  expect(shared[0]).toMatchObject({ id: soundtrack.id, audioAcrossSlides: true, startTime: 1, endTime: 3, mediaStart: 2 })
  expect(shared[0]!.slideId).toBeUndefined()
  studio.setLayerSlide(soundtrack.id, 'scene-copy')
  expect(studio.activeLayers.value.find(layer => layer.id === soundtrack.id)).toMatchObject({ slideId: 'scene-copy', startTime: 0, endTime: 8 })
  studio.undo()
  expect(studio.activeLayers.value.find(layer => layer.id === soundtrack.id)).toMatchObject({ audioAcrossSlides: true, startTime: 1, endTime: 3 })
})

it('bounds property edits to the assigned scene and keeps all retimed frames inside it', () => {
  studio.updateLayer(2, { startTime: 0, endTime: 300 })
  const layer = studio.activeLayers.value.find(layer => layer.id === 2)!
  expect(layer.startTime).toBe(6)
  expect(layer.endTime).toBe(10)
  expect(layer.keyframes!.opacity!.every(frame => frame.time >= 6 && frame.time <= 10)).toBe(true)
  expect(studio.activeSlides.value.map(slide => slide.duration)).toEqual([6, 4])
  studio.updateLayer(2, { keyframes: { x: [{ time: -2, value: 0 }, { time: 100, value: 10 }] } })
  expect(studio.activeLayers.value.find(layer => layer.id === 2)!.keyframes!.x!.map(frame => frame.time)).toEqual([6, 10])
})

it('syncs duplicated scene artwork without reusing layer identities, and scales animated offsets for new layouts', () => {
  studio.updateLayer(1, { keyframes: { x: [{ time: 0, value: -100 }, { time: 6, value: 100 }] } })
  studio.changeSlides({ type: 'duplicate', index: 0, id: 'copy' })
  studio.syncAllFromActive()
  for (const board of Object.values(studio.state.sets)) expect(new Set(board.layers.map(layer => layer.id)).size).toBe(board.layers.length)
  studio.addSizeToSet('custom_600x500')
  const frames = studio.state.sets.custom_600x500!.layers[0]!.keyframes!.x!
  expect(frames.map(frame => frame.value)).toEqual([-200, 200])
  expect(frames.map(frame => frame.time)).toEqual([0, 6])
})

it('rejects a linked slide assignment atomically when another layout has no corresponding scene', () => {
  studio.activeLayers.value.find(layer => layer.id === 1)!.linkId = 'shared-heading'
  studio.state.sets.custom_1080x1920!.layers = [scene(3, 0, 10)]
  studio.state.sets.custom_1080x1920!.layers[0]!.linkId = 'shared-heading'
  const before = studio.getCanvasData()
  expect(() => studio.setLayerSlide(1, 'slide-2')).toThrow('missing this slide')
  expect(studio.getCanvasData()).toEqual(before)
})

it('saves a clear client poster in the editing scope and restores it with undo', async () => {
  const studio = useBannerStudio()
  studio.setProofPosterTime(1.5)
  expect(Object.values(studio.getCanvasData()).every(board => board.posterTime === 1.5)).toBe(true)
  studio.undo()
  expect(Object.values(studio.getCanvasData()).every(board => board.posterTime === undefined)).toBe(true)
  studio.redo()
  studio.setLayoutView('single')
  studio.setProofPosterTime(2)
  expect(studio.state.sets[studio.state.activeKey].posterTime).toBe(2)
  expect(studio.state.sets.custom_1080x1920.posterTime).toBe(1.5)
  const saved = studio.getCanvasData()
  studio.loadProject({ id: 'poster', canvasData: saved } as BannerProject)
  expect(studio.getCanvasData()).toEqual(saved)
})

it('pastes an editable group across jobs with independent IDs, masks, paint order and one undo', () => {
  const source = studio.activeLayers.value
  const group = { id: 'logo-group', name: 'Dealer logo' }
  Object.assign(source[0]!, { timelineGroup: group, linkId: 'source-link', isMask: true, maskTargetIds: [2, 99] })
  Object.assign(source[1]!, { timelineGroup: group, zIndex: 3, text: 'KNOX LDV' })
  studio.selectGroup(group.id)
  const token = studio.copyLayer('tina')!
  studio.loadProject({ id: 'another-job', canvasData: { custom_300x250: { layers: [scene(12, 0, 10)] } } } as BannerProject)
  expect(studio.pasteLayer('someone-else', token)).toBeUndefined()
  studio.pasteLayer('tina', token)
  const [, mask, text] = studio.activeLayers.value
  expect(mask!.maskTargetIds).toEqual([text!.id])
  expect(mask!.linkId).toBeUndefined()
  expect(mask!.timelineGroup!.name).toBe('Dealer logo')
  expect(mask!.timelineGroup!.id).not.toBe(group.id)
  expect(text!.timelineGroup).toEqual(mask!.timelineGroup)
  expect(text!.text).toBe('KNOX LDV')
  expect(text!.zIndex).toBeGreaterThan(mask!.zIndex)
  expect(studio.selectedGroup.value?.id).toBe(mask!.timelineGroup!.id)
  studio.undo()
  expect(studio.activeLayers.value.map(l => l.id)).toEqual([12])
  studio.redo()
  expect(studio.activeLayers.value).toHaveLength(3)
})

it('pastes linked editable layers across three sizes on their matching slides and undoes them together', async () => {
  const group = { id: 'artwork', name: 'Artwork' }
  const [mask, artwork] = studio.activeLayers.value
  Object.assign(mask!, { timelineGroup: group, isMask: true, maskTargetIds: [2, 99] })
  Object.assign(artwork!, { timelineGroup: group, type: 'image', src: '/vehicle.png', zIndex: 3 })
  studio.selectGroup(group.id)
  const token = studio.copyLayer('tina')!
  const canvasData = {
    fb_sq: { slides: [{ id: 'square-1', name: 'Intro', duration: 6 }, { id: 'square-2', name: 'Offer', duration: 4 }], layers: [scene(10, 0, 10)] },
    fb_story: { slides: [{ id: 'story-1', name: 'Intro', duration: 5 }, { id: 'story-2', name: 'Offer', duration: 5 }], layers: [scene(20, 0, 10)] },
    custom_1920x1080: { slides: [{ id: 'wide-1', name: 'Intro', duration: 4 }, { id: 'wide-2', name: 'Offer', duration: 6 }], layers: [scene(30, 0, 10)] }
  }
  const sendLayerAdd = vi.fn()
  vi.stubGlobal('useBannerRealtime', () => ({ sendLayerAdd }))
  studio.loadProject({ id: 'destination', canvasData } as BannerProject)
  studio.state.currentTime = 7
  const before = studio.getCanvasData()
  const selected = studio.pasteLayer('tina', token)!
  const boards = Object.values(studio.state.sets)
  const pasted = boards.map(board => board.layers.slice(1))
  expect(pasted.map(layers => layers.length)).toEqual([2, 2, 2])
  expect(new Set(pasted.flat().map(layer => layer.id)).size).toBe(6)
  expect(new Set(pasted.map(layers => layers[1]!.timelineGroup!.id)).size).toBe(3)
  expect(new Set(pasted.map(layers => layers[1]!.linkId)).size).toBe(1)
  expect(selected.linkId).toBeTruthy()
  expect(pasted.map(layers => layers[1]!.slideId)).toEqual(['square-2', 'story-2', 'wide-2'])
  for (const [localMask, localArtwork] of pasted) {
    expect(localMask!.maskTargetIds).toEqual([localArtwork!.id])
    expect(localArtwork!.src).toBe('/vehicle.png')
  }
  expect(studio.state.activeKey).toBe('fb_sq')
  expect(studio.selectedGroup.value?.id).toBe(selected.timelineGroup?.id)
  expect(sendLayerAdd.mock.calls.map(([, key]) => key)).toEqual(['fb_sq', 'fb_sq', 'fb_story', 'fb_story', 'custom_1920x1080', 'custom_1920x1080'])
  const after = studio.getCanvasData()
  studio.undo()
  expect(studio.getCanvasData()).toEqual(before)
  studio.redo()
  expect(studio.getCanvasData()).toEqual(after)
  vi.stubGlobal('$fetch', vi.fn(async () => ({})))
  await studio.saveProject()
  studio.loadProject({ id: 'destination', canvasData: after } as BannerProject)
  expect(studio.getCanvasData()).toEqual(after)

  studio.setLayoutView('single', 'fb_story')
  const single = studio.pasteLayer('tina', token)!
  expect(single.linkId).toBeUndefined()
  expect(Object.values(studio.state.sets).map(board => board.layers.length)).toEqual([3, 5, 3])
})

it('replaces a legacy photo background across matching layouts in one undo while preserving layout-specific crop and timing', () => {
  vi.stubGlobal('useBannerRealtime', () => ({ isLayerLockedByOther: () => false, sendLayerUpdate: vi.fn() }))
  for (const board of Object.values(studio.state.sets)) {
    const layer = board.layers[1]!
    Object.assign(layer, { type: 'bg', name: 'Vehicle photo', srcType: 'image', src: 'old.jpg', focalY: layer.id })
  }
  const before = studio.getCanvasData()
  expect(studio.replaceBackgroundImage(2, 'new.jpg', true)).toBe(2)
  const layers = Object.values(studio.state.sets).map(board => board.layers[1]!)
  expect(layers.map(layer => [layer.src, layer.focalY, layer.startTime])).toEqual([['new.jpg', 2, 6], ['new.jpg', 4, 6]])
  studio.undo()
  expect(studio.getCanvasData()).toEqual(before)
  studio.state.sets.custom_1080x1920!.layers.pop()
  expect(() => studio.replaceBackgroundImage(2, 'missing.jpg', true)).toThrow('matching background')
  expect(studio.activeLayers.value[1]!.src).toBe('old.jpg')
  expect(studio.replaceBackgroundImage(2, 'single.jpg', false)).toBe(1)
})
