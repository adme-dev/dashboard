import { computed, reactive, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { BannerProject } from '../../app/types/banner-studio'

vi.stubGlobal('computed', computed)
vi.stubGlobal('reactive', reactive)
vi.stubGlobal('ref', ref)
vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 })
vi.stubGlobal('useBannerProjectBrand', () => ({ kit: ref(null) }))

const { useBannerStudio } = await import('../../app/composables/useBannerStudio')
vi.stubGlobal('useBannerStudio', useBannerStudio)
const { useBannerInsert } = await import('../../app/composables/useBannerInsert')

function loadThreeLayouts() {
  const studio = useBannerStudio()
  studio.loadProject({ id: 'text-insert', name: 'Text insert', canvasData: {
    mrec: { layers: [], slides: [{ id: 'square', name: 'Offer', duration: 4 }] },
    leader: { layers: [], slides: [{ id: 'wide', name: 'Offer', duration: 6 }] },
    custom_1080x1920: { layers: [], slides: [{ id: 'portrait', name: 'Offer', duration: 7 }] },
  } } as BannerProject)
  return studio
}

describe('Insert text', () => {
  it('inserts linked text in every layout as one undoable edit', () => {
    const studio = loadThreeLayouts()
    const { insertElement } = useBannerInsert()
    const layers = () => studio.state.setKeys.map(key => studio.state.sets[key]!.layers[0])
    insertElement('text')

    expect(layers().map(layer => [layer?.slideId, layer?.endTime])).toEqual([
      ['square', 4], ['wide', 6], ['portrait', 7],
    ])
    expect(new Set(layers().map(layer => layer?.id)).size).toBe(3)
    expect(layers().every(layer => layer?.linkId && layer.linkId === layers()[0]?.linkId)).toBe(true)
    expect(studio.state.selectedLayerId).toBe(layers()[0]?.id)

    studio.undo()
    expect(layers()).toEqual([undefined, undefined, undefined])
    studio.redo()
    studio.updateLayer(layers()[0]!.id, { text: 'New offer', animIn: 'slideL' })
    expect(layers().map(layer => layer?.text)).toEqual(['New offer', 'New offer', 'New offer'])
    expect(layers().map(layer => layer?.animIn)).toEqual(['slideL', 'fadeIn', 'fadeIn'])
  })

  it('keeps text in the selected size in Single edit', () => {
    const studio = loadThreeLayouts()
    studio.setLayoutView('single', 'leader')
    useBannerInsert().insertElement('text')

    expect(studio.state.setKeys.map(key => studio.state.sets[key]!.layers.length)).toEqual([0, 1, 0])
    expect(studio.state.sets.leader?.layers[0]?.linkId).toBeUndefined()
  })
})
