import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, reactive, ref } from 'vue'
import type { BannerProject } from '../../app/types/banner-studio'

vi.stubGlobal('computed', computed)
vi.stubGlobal('reactive', reactive)
vi.stubGlobal('ref', ref)
vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 })
const fetchMock = vi.fn()
vi.stubGlobal('$fetch', fetchMock)
const { useBannerStudio } = await import('../../app/composables/useBannerStudio')
const project = (id = 'one') => ({ id, name: id, canvasData: { mrec: { layers: [] } } }) as BannerProject

describe('Banner Studio revisions', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    useBannerStudio().loadProject(project())
  })
  it('keeps edits made during a save dirty', async () => {
    let finish!: () => void
    fetchMock.mockResolvedValue({})
    fetchMock.mockImplementationOnce(() => new Promise<void>((r) => {
      finish = r
    }))
    const studio = useBannerStudio()
    const layer = studio.addLayer({ type: 'text', text: 'First' })
    const saving = studio.saveProject()
    studio.updateLayer(layer.id, { text: 'Second' })
    finish()
    await saving
    expect(studio.state.isDirty).toBe(true)
    expect(fetchMock.mock.calls[0][1].body.canvasData.mrec.layers[0].text).toBe('First')
  })
  it('does not clear a different project when the previous save completes', async () => {
    let finish!: () => void
    fetchMock.mockResolvedValue({})
    fetchMock.mockImplementationOnce(() => new Promise<void>((r) => {
      finish = r
    }))
    const studio = useBannerStudio()
    studio.addLayer({ type: 'text', text: 'First' })
    const saving = studio.saveProject()
    studio.loadProject(project('two'))
    studio.addLayer({ type: 'text', text: 'Other' })
    finish()
    await saving
    expect(studio.state.isDirty).toBe(true)
  })
  it('applies and undoes a multi-format proposal as one revision', async () => {
    fetchMock.mockResolvedValue({})
    const studio = useBannerStudio()
    studio.addLayer({ type: 'text', text: 'Original' })
    const original = studio.getCanvasData()
    const proposed = structuredClone(original)
    proposed.mrec.layers[0].text = 'Revised'
    proposed.fb_sq = { layers: [] }
    studio.applyAssistantCanvas(proposed)
    expect(studio.state.setKeys).toEqual(['mrec', 'fb_sq'])
    await studio.saveProject()
    expect(studio.state.isDirty).toBe(false)
    studio.undo()
    expect(studio.getCanvasData()).toEqual(original)
    expect(studio.state.isDirty).toBe(true)
    studio.redo()
    expect(studio.getCanvasData()).toEqual(proposed)
  })
  it('clears project history and only pastes copied content for the same designer', () => {
    const studio = useBannerStudio()
    studio.addLayer({ type: 'text', text: 'Private text' })
    const token = studio.copyLayer('designer-one')
    studio.loadProject(project('other'))
    expect(studio.canUndo.value).toBe(false)
    expect(studio.pasteLayer('designer-two', token)).toBeUndefined()
    studio.undo()
    expect(studio.activeLayers.value).toEqual([])
    expect(studio.pasteLayer('designer-one', token)?.text).toBe('Private text')
  })
  it('undoes a layer edit on its original artboard after changing tabs', () => {
    const studio = useBannerStudio()
    studio.loadProject({ ...project(), canvasData: { mrec: { layers: [] }, fb_sq: { layers: [] } } })
    studio.addLayer({ type: 'text', text: 'MRec copy' })
    studio.setActiveArtboard('fb_sq')
    studio.undo()
    expect(studio.state.sets.mrec.layers).toEqual([])
  })
  it('updates linked content on every size while keeping its placement and timing', () => {
    const studio = useBannerStudio()
    const first = { id: 1, type: 'text', name: 'Offer', linkId: 'source:offer', text: 'Old', x: 20, y: 30, w: 200, h: 50, zIndex: 1, opacity: 1, startTime: 0, endTime: 4 }
    const second = { ...first, id: 2, x: 85, y: 120, w: 300, startTime: 1 }
    studio.loadProject({ ...project(), canvasData: { mrec: { layers: [first] }, fb_sq: { layers: [second] } } } as BannerProject)
    studio.updateLayer(1, { text: 'New offer', x: 40, startTime: 2 })
    expect(studio.state.sets.mrec.layers[0]).toMatchObject({ text: 'New offer', x: 40, startTime: 2 })
    expect(studio.state.sets.fb_sq.layers[0]).toMatchObject({ text: 'New offer', x: 85, y: 120, w: 300, startTime: 1 })
    studio.undo()
    expect(studio.state.sets.mrec.layers[0].text).toBe('Old')
    expect(studio.state.sets.fb_sq.layers[0].text).toBe('Old')
  })
  it('copies reactive text runs without sharing their mutable array across sizes', () => {
    const studio = useBannerStudio()
    const layer = { id: 1, type: 'text', name: 'Price', linkId: 'source:price', text: '$38,990', textRuns: [{ text: '$38,990' }], x: 0, y: 0, w: 100, h: 30, zIndex: 1, opacity: 1 }
    studio.loadProject({ ...project(), canvasData: { mrec: { layers: [layer] }, fb_sq: { layers: [{ ...layer, id: 2 }] } } } as BannerProject)
    const reactiveRuns = studio.state.sets.mrec.layers[0].textRuns
    studio.updateLayer(1, { textRuns: reactiveRuns })
    expect(studio.state.sets.fb_sq.layers[0].textRuns).toEqual([{ text: '$38,990' }])
    expect(studio.state.sets.fb_sq.layers[0].textRuns).not.toBe(reactiveRuns)
  })
  it('keeps duplicated layers independent of linked source content', () => {
    const studio = useBannerStudio()
    studio.loadProject({ ...project(), canvasData: { mrec: { layers: [{ id: 1, type: 'text', name: 'Offer', linkId: 'source:offer', text: 'Old', x: 0, y: 0, w: 100, h: 20, zIndex: 1, opacity: 1 }] } } } as BannerProject)
    expect(studio.duplicateLayer(1)?.linkId).toBeUndefined()
  })
})

it('single edit isolates linked content and undo follows the original scope', () => {
  const studio = useBannerStudio()
  const layer = { id: 1, type: 'text', name: 'Offer', linkId: 'source:offer', text: 'Original', x: 10, y: 10, w: 100, h: 30, zIndex: 1, opacity: 1 }
  studio.loadProject({ ...project(), canvasData: { mrec: { layers: [layer] }, fb_sq: { layers: [{ ...layer, id: 2 }] } } } as BannerProject)
  studio.setLayoutView('single', 'mrec')
  studio.updateLayer(1, { text: 'Square only' })
  expect(studio.state.sets.fb_sq.layers[0].text).toBe('Original')
  studio.setLayoutView('all')
  studio.undo()
  expect(studio.state.sets.mrec.layers[0].text).toBe('Original')
  studio.redo()
  expect(studio.state.sets.mrec.layers[0].text).toBe('Square only')
  expect(studio.state.sets.fb_sq.layers[0].text).toBe('Original')
  studio.updateLayer(1, { text: 'Shared offer' })
  expect(studio.state.sets.fb_sq.layers[0].text).toBe('Shared offer')
  studio.setLayoutView('single', 'fb_sq')
  studio.undo()
  expect(studio.state.sets.mrec.layers[0].text).toBe('Square only')
  expect(studio.state.sets.fb_sq.layers[0].text).toBe('Original')
})

it('overview selection retains zoom and changing mode never mutates the saved design', () => {
  const studio = useBannerStudio()
  studio.loadProject({ ...project(), canvasData: { mrec: { layers: [] }, fb_sq: { layers: [] } } })
  const original = studio.getCanvasData()
  studio.state.wsScale = 0.27
  studio.setActiveArtboard('fb_sq')
  expect(studio.state.wsScale).toBe(0.27)
  studio.setLayoutView('single')
  studio.setLayoutView('all')
  expect(studio.getCanvasData()).toEqual(original)
  expect(studio.state.isDirty).toBe(false)
  studio.setLayoutView('single', 'missing')
  expect(studio.state.layoutView).toBe('all')
})

it('only marks saved after the bucket snapshot succeeds, and retains changes on storage failure', async () => {
  const studio = useBannerStudio()
  studio.loadProject(project())
  studio.addLayer({ type: 'text', text: 'Needs storage' })
  fetchMock.mockReset().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Bucket unavailable'))
  await expect(studio.saveProject()).rejects.toThrow('Bucket unavailable')
  expect(studio.state.isDirty).toBe(true)
  expect(studio.state.isSaving).toBe(false)
  expect(fetchMock.mock.calls[1][0]).toBe('/api/agency/banner-studio/projects/one/snapshot')
  fetchMock.mockResolvedValue({})
  await studio.saveProject()
  expect(studio.state.isDirty).toBe(false)
})

it('starts a fresh draft without autosaving into the previous project identity', () => {
  const studio = useBannerStudio()
  studio.loadProject(project('previous-client-project'))
  studio.addLayer({ type: 'text', text: 'Previous client copy' })
  studio.initDefault()
  expect(studio.state.project?.id).toBeUndefined()
  expect(studio.state.project?.name).toBe('Untitled Banner')
  expect(studio.state.isDirty).toBe(false)
  expect(studio.canUndo.value).toBe(false)
  expect(JSON.stringify(studio.getCanvasData())).not.toContain('Previous client copy')
})

describe('Banner Studio font save recovery', () => {
  const failure = { statusCode: 400, data: { statusMessage: 'Font asset does not match the project client, family or weight' } }
  const source = { fontFamily: 'Brand', fontWeight: 700, fontAssetId: 'source' }
  const destination = { id: 'destination', name: 'Brand', tags: ['weight:700'], clientId: 'B' }
  beforeEach(() => {
    fetchMock.mockReset()
    const studio = useBannerStudio()
    studio.loadProject({ ...project('src'), clientId: 'A' })
    studio.addLayer({ type: 'text', ...source, text: 'Offer', textRuns: [
      { ...source, text: 'Off' }, { fontFamily: 'Shared', fontAssetId: 'shared', text: 'er' }
    ] })
    const token = studio.copyLayer('designer')
    studio.loadProject({ ...project('dst'), clientId: 'B' })
    studio.addLayer({ type: 'text', text: 'Existing' })
    studio.pasteLayer('designer', token)
  })

  it('repairs pasted layers and runs with an exact destination match and preserves shared fonts', async () => {
    const studio = useBannerStudio()
    fetchMock.mockRejectedValueOnce(failure).mockResolvedValueOnce([
      destination, { id: 'shared', name: 'Shared', clientId: null, tags: [] }
    ]).mockResolvedValue({})
    await studio.saveProject()
    expect(fetchMock.mock.calls[0]![1].body.canvasData.mrec.layers[1].fontAssetId).toBe('source')
    expect(fetchMock.mock.calls[1]).toEqual(['/api/agency/banner-studio/fonts', { query: { clientId: 'B' } }])
    const saved = fetchMock.mock.calls[2]![1].body.canvasData
    expect(saved.mrec.layers[0].text).toBe('Existing')
    expect(saved.mrec.layers[1]).toMatchObject({
      fontAssetId: 'destination', textRuns: [{ fontAssetId: 'destination' }, { fontAssetId: 'shared' }]
    })
    expect(studio.getCanvasData()).toEqual(saved)
    expect(studio.state.isDirty).toBe(false)
    expect(studio.state.recoveredFonts).toEqual(['Brand'])
  })

  it('can create a project without carrying foreign references or changing the copy', async () => {
    const studio = useBannerStudio()
    studio.state.project!.id = ''
    fetchMock.mockResolvedValueOnce([{ ...destination, clientId: 'A' }])
    const write = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce({ id: 'new' })
    const { snapshot } = await studio.writeCanvas(write)
    const layer = JSON.parse(snapshot).mrec.layers[1]
    expect(layer).toMatchObject({ text: 'Offer', fontFamily: 'Brand', fontWeight: 700 })
    expect(layer.fontAssetId).toBeUndefined()
    expect(layer.textRuns[0].fontAssetId).toBeUndefined()
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('never overwrites edits made during lookup', async () => {
    const studio = useBannerStudio()
    fetchMock.mockRejectedValueOnce(failure).mockImplementationOnce(async () => {
      studio.addLayer({ type: 'text', text: 'Newer' })
      return []
    })
    await expect(studio.saveProject()).rejects.toBe(failure)
    expect(studio.activeLayers.value.some(layer => layer.text === 'Newer')).toBe(true)
    expect(studio.state.isDirty).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('leaves unrelated errors alone and never retries a rejected repair twice', async () => {
    const studio = useBannerStudio()
    fetchMock.mockRejectedValueOnce({ statusCode: 403 })
    await expect(studio.saveProject()).rejects.toMatchObject({ statusCode: 403 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fetchMock.mockRejectedValueOnce(failure).mockResolvedValueOnce([]).mockRejectedValueOnce(failure)
    await expect(studio.saveProject()).rejects.toBe(failure)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(studio.state.isDirty).toBe(true)
  })
})
