// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, h } from 'vue'
import { buildBannerHTML as client } from '~~/app/utils/banner-html-builder'
import { buildBannerHTML as server } from '~~/server/utils/banner/htmlBuilder'
import { DEFAULT_IMAGE_DROP_SHADOW } from '~~/shared/bannerEffects'
import { shapeStyle } from '~~/shared/bannerShapePreset'
import type { Layer } from '~~/app/types/banner-studio'
import Rect from '../../app/components/banner/layers/Rect.client.vue'

afterEach(() => vi.unstubAllGlobals())

describe('Banner Studio rectangle shape', () => {
  it('draws an ellipse with its blur in the editor and ignores the corner radius', () => {
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp({ render: () => h(Rect, { isActive: false, layer: { id: 1, type: 'rect', fillColor: '#141414', opacity: 1, borderRadius: 4, rectShape: 'ellipse', visualFilter: 'blur(8px)' } }) })
    try {
      app.mount(host)
      const element = host.firstElementChild as HTMLElement
      expect(element.style.borderRadius).toBe('50%')
      expect(element.style.filter).toBe('blur(8px)')
    } finally {
      app.unmount()
      host.remove()
    }
  })
})

it('casts a shadow outside a rounded shape in the editor, client preview and server export', () => {
  const layer = { id: 1, type: 'rect', name: 'Badge', x: 10, y: 10, w: 90, h: 80, zIndex: 1, opacity: 1,
    fillColor: '#141414', rectShape: 'ellipse', shapeDropShadow: DEFAULT_IMAGE_DROP_SHADOW } as Layer
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
  const host = document.createElement('div')
  const app = createApp({ render: () => h(Rect, { layer, isActive: true }) })
  app.mount(host)
  try {
    const outer = host.firstElementChild as HTMLElement
    expect(outer.style.filter).toBe('drop-shadow(0px 6px 8px #00000080)')
    expect((outer.firstElementChild as HTMLElement).style.borderRadius).toBe('50%')
    expect(outer.style.borderRadius).toBe('')
    for (const render of [client, server]) {
      const html = render('mrec', [layer])
      expect(html).toMatch(/filter:drop-shadow\(0px 6px 8px #00000080\);[^>]*><div style="width:100%;height:100%;[^>]*border-radius:50%/)
      expect(render('mrec', [{ ...layer, shapeDropShadow: { ...DEFAULT_IMAGE_DROP_SHADOW, blur: -1 } }])).not.toContain('drop-shadow(')
    }
    expect(shapeStyle(layer).shapeDropShadow).toEqual(DEFAULT_IMAGE_DROP_SHADOW)
  } finally {
    app.unmount()
  }
})
