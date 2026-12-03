import { computed, reactive, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import type { BannerProject, Layer } from '../../app/types/banner-studio'
import { bannerGradientCss, readBannerGradient } from '../../app/utils/banner-fill'
import { buildBannerHTML as buildClientHTML } from '../../app/utils/banner-html-builder'
import { buildBannerHTML as buildServerHTML } from '../../server/utils/banner/htmlBuilder'

vi.stubGlobal('computed', computed)
vi.stubGlobal('reactive', reactive)
vi.stubGlobal('ref', ref)
const { useBannerStudio } = await import('../../app/composables/useBannerStudio')

const linear = 'linear-gradient(45deg, #123456 0%, rgba(40, 20, 10, 0.5) 35%, #ffffff 100%)'
const radial = 'radial-gradient(ellipse, #123456 0%, #ffffff 100%)'

it('reopens linear and radial fills while preserving editable stop colours and positions', () => {
  expect(bannerGradientCss(readBannerGradient(linear)!)).toBe(linear)
  expect(bannerGradientCss(readBannerGradient(radial)!)).toBe(radial)
  expect(readBannerGradient('linear-gradient(90deg, url(example) 0%, #ffffff 100%)')).toBeNull()
})

it('persists and undoes artboard fills within the selected layout scope', () => {
  const studio = useBannerStudio()
  studio.loadProject({ id: 'gradient', name: 'Gradient', canvasData: {
    mrec: { layers: [] }, leader: { layers: [] }
  } } as BannerProject)
  studio.setArtboardBackground(linear)
  expect(Object.values(studio.getCanvasData()).map(board => board.bgColor)).toEqual([linear, linear])
  studio.setLayoutView('single', 'leader')
  studio.setArtboardBackground(radial)
  expect(Object.values(studio.getCanvasData()).map(board => board.bgColor)).toEqual([linear, radial])
  studio.undo()
  expect(Object.values(studio.getCanvasData()).map(board => board.bgColor)).toEqual([linear, linear])
})

it('renders backgrounds, button fills and shape fills in both HTML builders', () => {
  const base = { x: 0, y: 0, w: 100, h: 40, startTime: 0, endTime: 3, opacity: 1, animIn: 'none', animInDur: 0 }
  const layers = [
    { ...base, id: 1, zIndex: 1, type: 'bg', bgColor: linear },
    { ...base, id: 2, zIndex: 2, type: 'rect', fillColor: radial },
    { ...base, id: 3, zIndex: 3, type: 'button', bgColor: radial, text: 'Button' },
  ] as Layer[]
  for (const build of [buildClientHTML, buildServerHTML]) {
    const html = build('mrec', layers, { includeAnimations: false, bgColor: linear })
    const fills = [...html.matchAll(/background:\s*([^;]+);/g)].map(match => match[1])
    expect(fills.filter(fill => fill === linear)).toHaveLength(2)
    expect(fills.filter(fill => fill === radial)).toHaveLength(2)
  }
})

it('reuses a saved editable shape on another project and renders it with its original fill and blend', async () => {
  const { shapeStyle } = await import('../../shared/bannerShapePreset')
  const { shapeClip } = await import('../../shared/bannerShapes')
  const { withStopOpacity, stopOpacity } = await import('../../app/utils/banner-stop-color')
  const transparent = withStopOpacity('#aabbcc', 0)
  const half = withStopOpacity('#112233', 50)
  expect(stopOpacity(transparent)).toBe(0)
  expect(stopOpacity(half)).toBe(50)
  const fill = bannerGradientCss({ type: 'linear', angle: 38, stops: [{ position: 0, color: transparent }, { position: 100, color: half }] })
  const style = shapeStyle({ id: 4242, type: 'rect', timelineGroup: { id: 'old', name: 'Old' }, rectShape: 'sunburst', fillColor: fill, w: 70, h: 68, opacity: 0.6, mixBlendMode: 'multiply' } as Layer)
  expect(style).not.toHaveProperty('timelineGroup')
  const studio = useBannerStudio()
  studio.loadProject({ id: 'destination', name: 'New project', canvasData: { mrec: { layers: [] }, leader: { layers: [] } } } as unknown as BannerProject)
  studio.setLayoutView('all')
  studio.addLibraryShape({ name: 'Offer burst', id: 'saved', style })
  for (const [size, board] of Object.entries(studio.getCanvasData())) {
    const layer = board.layers[0]!
    expect(layer).toMatchObject({ name: 'Offer burst', opacity: 0.6, fillColor: fill, rectShape: 'sunburst' })
    expect(layer.id).not.toBe(4242)
    for (const build of [buildClientHTML, buildServerHTML]) {
      const html = build(size, board.layers, { includeAnimations: false })
      expect(html).toContain(shapeClip('sunburst'))
      expect(html).toContain(fill)
      expect(html).toContain('mix-blend-mode:multiply')
    }
  }
})
