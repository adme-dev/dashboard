// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false}}
import { computed, createApp, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Layer } from '~~/app/types/banner-studio'
import ButtonLayer from '~~/app/components/banner/layers/Button.client.vue'
import TextLayer from '~~/app/components/banner/layers/Text.client.vue'
import { buildBannerHTML } from '~~/app/utils/banner-html-builder'
import { buildBannerHTML as serverBuilder } from '~~/server/utils/banner/htmlBuilder'
import { DEFAULT_TEXT_DEPTH } from '~~/shared/bannerEffects'

afterEach(() => vi.unstubAllGlobals())

it('requests supported font weights separately in browser and server renders', () => {
  const headline = { id: 1, type: 'text', text: 'HAVAL H6 PHEV', fontFamily: 'Anton', fontWeight: 700, x: 0, y: 0, w: 300, h: 80, zIndex: 1 } as Layer
  const offer = { ...headline, id: 2, text: 'Offer', fontFamily: 'Inter', fontWeight: 400 }
  const singleWeightRun = { ...offer, id: 3, textRuns: [{ text: 'Details', fontFamily: 'Bebas Neue', fontWeight: 600 }] }
  const unlistedFont = { ...headline, id: 4, fontFamily: 'Special Elite', fontWeight: 700 }
  const system = { ...headline, id: 5, fontFamily: 'Arial' }
  for (const build of [buildBannerHTML, serverBuilder]) {
    const html = build('mrec', [headline, offer, singleWeightRun, unlistedFont, system], { includeAnimations: false })
    const links = Array.from(html.matchAll(/<link href="([^"]+)" rel="stylesheet">/g), ([, url]) => new URL(url!).searchParams.get('family'))
    expect(links).toEqual(['Anton:wght@400', 'Inter:wght@400', 'Bebas Neue:wght@400', 'Special Elite', 'Special Elite:wght@700'])
    expect(html).toContain('font-weight:700')
    expect(build('mrec', [{ ...headline, fontWeight: 400 }])).toContain('family=Anton:wght@400&display=swap')
    const uploaded = build('mrec', [headline], {
      customFonts: [{ family: 'Anton', weight: 700, format: 'woff2', url: 'https://media.example.com/anton-bold.woff2' }]
    })
    expect(uploaded).not.toContain('family=Anton:wght')
    expect(uploaded).toContain('https://media.example.com/anton-bold.woff2')
  }
})

it('keeps textured 3D lettering editable and its decorative glyphs aligned inside padding', async () => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('nextTick', nextTick)
  const updateLayer = vi.fn()
  vi.stubGlobal('useBannerStudio', () => ({ updateLayer }))
  vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
  const layer = { id: 16, type: 'text', text: 'OPEN SUNDAY', x: 0, y: 0, w: 750, h: 60, zIndex: 1, fontFamily: 'Imported Client Bold', fontSize: 44, fontWeight: 800, letterSpacing: '2px', textDepth: DEFAULT_TEXT_DEPTH, textTexture: 'https://assets.example.com/fire.png', textShadow: '0px 2px 2px #111111', bgColor: '#123456', paddingH: 12, paddingV: 8 } as Layer
  const root = document.createElement('div')
  const editor = createApp(TextLayer, { layer, isActive: true })
  editor.mount(root)
  try {
    const face = root.querySelector('[contenteditable]') as HTMLElement
    const back = root.querySelector('[aria-hidden="true"]') as HTMLElement
    expect(back.parentElement).toBe(face.parentElement)
    expect(face.parentElement?.parentElement?.style.padding).toBe('8px 12px')
    expect(face.style.fontFamily).toBe(back.style.fontFamily)
    expect(face.style.fontWeight).toBe(back.style.fontWeight)
    expect(face.style.textShadow).toBe('none')
    expect(back.style.textShadow).toContain('0px 2px 2px #111111')
    expect(back.hasAttribute('contenteditable')).toBe(false)
    root.firstElementChild!.dispatchEvent(new MouseEvent('dblclick'))
    await nextTick()
    expect(face.getAttribute('contenteditable')).toBe('true')
    face.innerText = 'OPEN SATURDAY'
    face.dispatchEvent(new FocusEvent('blur'))
    expect(updateLayer).toHaveBeenCalledWith(16, { text: 'OPEN SATURDAY' })
    expect(layer.textTexture).toBe('https://assets.example.com/fire.png')
  } finally { editor.unmount() }
})
describe('multiline editor/export parity', () => {
  it.each([true, false])('preserves explicit lines, spaces, safe text and wrapping with animation=%s', (includeAnimations) => {
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('nextTick', nextTick)
    vi.stubGlobal('useBannerStudio', () => ({ updateLayer: vi.fn() }))
    vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
    const layer = { id: 1, type: 'text', text: 'First  line\n\nSecond <script>alert(1)</script> & final', x: 0, y: 0, w: 200, h: 150, zIndex: 1 } as Layer
    const root = document.createElement('div')
    const editor = createApp(TextLayer, { layer, isActive: true })
    editor.mount(root)
    const editable = root.querySelector('[contenteditable]') as HTMLElement
    const html = buildBannerHTML('fb_sq', [layer], { includeAnimations })
    expect(serverBuilder('fb_sq', [layer], { includeAnimations })).toBe(html)
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const exported = doc.querySelector('[data-id="1"]') as HTMLElement
    expect(exported.textContent).toBe(editable.textContent)
    expect(exported.style.whiteSpace).toBe(editable.style.whiteSpace)
    expect(exported.style.wordBreak).toBe(editable.style.wordBreak)
    expect(exported.style.lineHeight).toBe(editable.style.lineHeight)
    expect(exported.querySelector('script')).toBeNull()
    editor.unmount()
  })

  it.each(['text', 'button'] as const)('quotes imported %s font aliases with numeric hash tokens identically in the editor and exported thumbnail', (type) => {
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('nextTick', nextTick)
    vi.stubGlobal('useBannerStudio', () => ({ updateLayer: vi.fn() }))
    vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
    const layer = { id: 1, type, text: 'AFL Grand Final Weekend', fontFamily: 'Kia Signature XF 381ca12903c8', fontWeight: 600, fontSize: 80.3, x: 0, y: 0, w: 1012, h: 200, zIndex: 1 } as Layer
    const root = document.createElement('div')
    const editor = createApp(type === 'text' ? TextLayer : ButtonLayer, { layer, isActive: true })
    editor.mount(root)
    const editable = root.querySelector(type === 'text' ? '[contenteditable]' : 'span') as HTMLElement
    const html = buildBannerHTML('custom_1080x1080', [layer], { includeAnimations: false, customFonts: [{ family: layer.fontFamily!, weight: 600, format: 'woff2', url: 'https://media.example.com/kia.woff2' }] })
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const exported = doc.querySelector('[data-id="1"]') as HTMLElement
    expect(editable.style.fontFamily).toBe('"Kia Signature XF 381ca12903c8", sans-serif')
    expect(editable.style.fontFamily).toBe(exported.style.fontFamily)
    expect(editable.style.fontWeight).toBe(exported.style.fontWeight)
    expect(editable.style.fontSize).toBe(exported.style.fontSize)
    editor.unmount()
  })
})

it('keeps imported button borders, line height and case identical in editor and both exports', () => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
  const layer = { id: 1, type: 'button', text: 'Find out more', fontFamily: 'Arial', fontWeight: 600, fontSize: 32, lineHeight: 1.4, textTransform: 'none', letterSpacing: '0px', borderWidth: 4, borderColor: '#fff', borderRadius: 50, bgColor: '#eb0a1e', x: 0, y: 0, w: 524, h: 79, zIndex: 1 } as Layer
  const root = document.createElement('div')
  const editor = createApp(ButtonLayer, { layer, isActive: true })
  editor.mount(root)
  try {
    const html = buildBannerHTML('mrec', [layer], { includeAnimations: false })
    expect(serverBuilder('mrec', [layer], { includeAnimations: false })).toBe(html)
    const exported = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-id="1"]') as HTMLElement
    const outer = root.firstElementChild as HTMLElement
    const label = root.querySelector('span')!
    expect(exported.style.border).toBe(outer.style.border)
    expect(exported.style.boxSizing).toBe(outer.style.boxSizing)
    expect(exported.style.lineHeight).toBe(label.style.lineHeight)
    expect(exported.style.textTransform).toBe(label.style.textTransform)
  } finally { editor.unmount() }
})

it('keeps safe coloured superscripts in editor and exports, and ignores stale runs after a plain text edit', () => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('nextTick', nextTick)
  vi.stubGlobal('useBannerStudio', () => ({ updateLayer: vi.fn() }))
  vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
  const layer = { id: 1, type: 'text', text: '2nd Dec', textRuns: [{ text: '2' }, { text: 'nd', fontSize: 14, top: -5, color: '#213456' }, { text: ' Dec' }], x: 0, y: 0, w: 200, h: 40, zIndex: 1 } as Layer
  const root = document.createElement('div')
  const editor = createApp(TextLayer, { layer, isActive: true })
  editor.mount(root)
  try {
    const html = buildBannerHTML('mrec', [layer], { includeAnimations: false })
    expect(serverBuilder('mrec', [layer], { includeAnimations: false })).toBe(html)
    const exported = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-id="1"]') as HTMLElement
    const spans = [...root.querySelectorAll('[contenteditable] span')]
    expect(exported.textContent).toBe('2nd Dec')
    expect([...exported.children].map(el => (el as HTMLElement).style.cssText)).toEqual(spans.map(el => (el as HTMLElement).style.cssText))
    expect(buildBannerHTML('mrec', [{ ...layer, text: 'New date' }], { includeAnimations: false })).not.toContain('top:-5px')
  } finally { editor.unmount() }
})

it('loads the exact managed inline face in the editor and both HTML exports', async () => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('nextTick', nextTick)
  const updateLayer = vi.fn()
  vi.stubGlobal('useBannerStudio', () => ({ updateLayer }))
  vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
  const fontAssetId = 'c307dc16-1eac-4e63-8f28-394639170259'
  const cssAlias = 'XeroFlowFont_c307dc161eac4e638f28394639170259'
  const run = { text: '900', fontFamily: 'Dealer Bold', fontWeight: 800, fontAssetId, fontStyle: 'normal' as const }
  const layer = { id: 1, type: 'text', text: 'SAVE 900', textRuns: [{ text: 'SAVE ' }, run], x: 0, y: 0, w: 300, h: 40, zIndex: 1 } as Layer
  const customFonts = [{ id: fontAssetId, family: run.fontFamily, weight: 800, format: 'woff2', url: 'https://assets.example.com/dealer.woff2' }]
  const root = document.createElement('div')
  const editor = createApp(TextLayer, { layer, isActive: true })
  editor.mount(root)
  try {
    const markup = buildBannerHTML('mrec', [layer], { customFonts, includeAnimations: false })
    expect(serverBuilder('mrec', [layer], { customFonts, includeAnimations: false })).toBe(markup)
    expect(markup).toContain(`@font-face { font-family: '${cssAlias}'`)
    const face = root.querySelector('[contenteditable]') as HTMLElement
    const amount = face.querySelector('[data-banner-run="1"]') as HTMLElement
    expect(amount.style.fontFamily).toContain(cssAlias)
    root.firstElementChild!.dispatchEvent(new MouseEvent('dblclick'))
    await nextTick()
    amount.textContent = '950'
    face.dispatchEvent(new FocusEvent('blur'))
    expect(updateLayer).toHaveBeenCalledWith(1, { text: 'SAVE 950', textRuns: [{ text: 'SAVE ' }, { ...run, text: '950' }] })
  } finally { editor.unmount() }
})

it('exports a new text layer before any text or runs have been set', () => {
  const layer = { id: 1, type: 'text', x: 0, y: 0, w: 200, h: 40, zIndex: 1 } as Layer
  expect(() => buildBannerHTML('mrec', [layer], { includeAnimations: false })).not.toThrow()
  expect(serverBuilder('mrec', [layer], { includeAnimations: false })).toBe(buildBannerHTML('mrec', [layer], { includeAnimations: false }))
})

it.each([undefined, 'fill', 'stroke'] as const)('keeps outline order %j identical in editor, static and animated exports', (textPaintOrder) => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('nextTick', nextTick)
  vi.stubGlobal('useBannerStudio', () => ({ updateLayer: vi.fn() }))
  vi.stubGlobal('useBannerFeeds', () => ({ getFeedOverride: () => undefined }))
  const layer = { id: 1, type: 'text', text: 'EV & Hybrid', textStroke: '2px #112b4e', textPaintOrder, x: 0, y: 0, w: 200, h: 40, zIndex: 1 } as Layer
  const root = document.createElement('div')
  const editor = createApp(TextLayer, { layer, isActive: true })
  editor.mount(root)
  try {
    const editable = root.querySelector('[contenteditable]') as HTMLElement
    expect(editable.style.paintOrder).toBe(textPaintOrder || 'stroke')
    for (const includeAnimations of [true, false]) {
      const html = buildBannerHTML('mrec', [layer], { includeAnimations })
      expect(serverBuilder('mrec', [layer], { includeAnimations })).toBe(html)
      const exported = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-id="1"]') as HTMLElement
      expect(exported.style.paintOrder).toBe(editable.style.paintOrder)
      expect(exported.style.webkitTextStroke).toBe(editable.style.webkitTextStroke)
    }
  } finally { editor.unmount() }
})
