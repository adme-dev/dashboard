import { computed, readonly, ref } from 'vue'
import { bannerFontTargets, type BannerFontLayer, bannerFontFamily, matchingBannerFontWeight, parseBannerFontTags as parseFontTags } from '~~/shared/banner/fonts'
import { bannerGoogleFontUrls, collectBannerGoogleFonts, GOOGLE_FONTS, SYSTEM_FONTS, SYSTEM_FONT_FAMILIES, type GoogleFont } from '~~/shared/banner/googleFonts'

// Google Fonts + Custom Font integration for Banner Studio
// Embeds curated list of 120+ popular fonts with on-demand loading
// Supports custom font uploads via R2 with @font-face injection

export type { GoogleFont } from '~~/shared/banner/googleFonts'

export interface CustomFont {
  id: string
  clientId: string | null
  sha256: string | null
  name: string // font-family name (used as font-family in @font-face)
  mimeType: string
  fileSize: number
  r2Key: string
  url: string // R2 public URL for @font-face src
  tags: string[] // TEXT[] from DB: ['font', 'weight:400', 'format:woff2']
  uploadedBy: string
  createdAt: string
}

export { parseBannerFontTags as parseFontTags } from '~~/shared/banner/fonts'

/** Validate URL is safe for CSS injection */
function isSafeUrl(url: string): boolean {
  try {
    const parsed = new URL(url, 'https://placeholder.com')
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || url.startsWith('/api/')
  } catch {
    return false
  }
}

// Module-scope state (singleton)
const loadedFonts = new Map<string, Promise<void>>()
const loadedCustomFonts = new Map<string, HTMLStyleElement>()

function customFontKey(font: CustomFont): string {
  return String(font.id).toLowerCase()
}

function unloadCustomFont(font: CustomFont) {
  const key = customFontKey(font)
  loadedCustomFonts.get(key)?.remove()
  loadedCustomFonts.delete(key)
}
const recentFonts = ref<string[]>([])
const customFonts = ref<CustomFont[]>([])
let recentLoaded = false
const customFontsFetch = new Map<string, Promise<void>>()
let lastCatalogRequest: Promise<void> | null = null

function loadRecentFromStorage() {
  if (recentLoaded) return
  recentLoaded = true
  try {
    const stored = localStorage.getItem('banner-recent-fonts')
    if (stored) {
      const data = JSON.parse(stored)
      if (Array.isArray(data)) recentFonts.value = data
    }
  } catch {
    // Storage may be unavailable; font selection still works in memory.
  }
}

function saveRecent() {
  try {
    localStorage.setItem('banner-recent-fonts', JSON.stringify(recentFonts.value))
  } catch {
    // Storage may be unavailable; font selection still works in memory.
  }
}

export const FONT_CATEGORIES = [
  { label: 'All', value: 'all' },
  { label: 'Custom', value: 'custom' },
  { label: 'Sans', value: 'sans-serif' },
  { label: 'Serif', value: 'serif' },
  { label: 'Display', value: 'display' },
  { label: 'Script', value: 'handwriting' },
  { label: 'Mono', value: 'monospace' },
  { label: 'System', value: 'system' }
] as const

export type FontCategory = typeof FONT_CATEGORIES[number]['value']

export function useBannerFonts(clientScope?: () => string | null | undefined) {
  const apiFetch = <T = unknown>(request: string, options?: { method?: string, body?: unknown, query?: Record<string, string> }) => ($fetch as (request: string, options?: unknown) => Promise<T>)(request, options)
  loadRecentFromStorage()
  const visibleFonts = computed(() => {
    const clientId = clientScope?.()
    return clientId === undefined
      ? customFonts.value
      : customFonts.value.filter(font => !font.clientId || font.clientId === clientId)
          .sort((a, b) => Number(b.clientId === clientId) - Number(a.clientId === clientId))
  })

  /** Custom fonts as GoogleFont entries for unified search */
  const customFontEntries = computed<GoogleFont[]>(() => {
    const families = new Map<string, Set<number>>()
    for (const font of visibleFonts.value) {
      if (!families.has(font.name)) families.set(font.name, new Set())
      families.get(font.name)!.add(parseFontTags(font.tags).weight)
    }
    return [...families].map(([family, weights]) => ({
      family, category: 'custom', weights: [...weights].sort((a, b) => a - b)
    }))
  })

  const allFonts = computed(() => [...customFontEntries.value, ...GOOGLE_FONTS, ...SYSTEM_FONTS])

  /** Check if a font family is a custom upload */
  function isCustomFont(family: string): boolean {
    return visibleFonts.value.some(cf => cf.name === family)
  }

  /** Get custom font record by family name */
  function getCustomFont(family: string, weight?: number): CustomFont | undefined {
    const familyFaces = visibleFonts.value.filter(face => face.name === family)
    const matchedWeight = matchingBannerFontWeight(familyFaces.map(face => parseFontTags(face.tags).weight), weight)
    return familyFaces.find(face => parseFontTags(face.tags).weight === matchedWeight)
  }

  function searchFonts(query: string, category: FontCategory = 'all'): GoogleFont[] {
    let list: GoogleFont[]
    if (category === 'system') {
      list = SYSTEM_FONTS
    } else if (category === 'custom') {
      list = customFontEntries.value
    } else if (category === 'all') {
      list = allFonts.value
    } else {
      list = allFonts.value.filter(f => f.category === category)
    }

    if (!query) return list

    const q = query.toLowerCase()
    return list.filter(f => f.family.toLowerCase().includes(q))
  }

  function getFont(family: string): GoogleFont | undefined {
    return allFonts.value.find(f => f.family === family)
  }

  function isSystemFont(family: string): boolean {
    return SYSTEM_FONT_FAMILIES.has(family)
  }

  /** Load a custom font by injecting @font-face CSS */
  function loadCustomFont(cf: CustomFont): Promise<void> {
    const family = cf.name
    const key = customFontKey(cf)
    if (!isSafeUrl(cf.url)) return Promise.resolve()
    const { weight, format } = parseFontTags(cf.tags)
    const winner = visibleFonts.value.find(font => font.name === family && parseFontTags(font.tags).weight === weight)
    const names = new Set([bannerFontFamily(family, cf.id)])
    // Legacy layers retain their family lookup; exact faces always have their own alias.
    if (winner?.id === cf.id) names.add(family)
    const css = [...names].map((name) => {
      const escapedFamily = name.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')
      return `@font-face { font-family: '${escapedFamily}'; src: url('${cf.url}') format('${format}'); font-weight: ${weight}; font-display: swap; }`
    }).join('\n')
    const style = loadedCustomFonts.get(key) || document.createElement('style')
    style.textContent = css
    if (!style.parentNode) document.head.appendChild(style)
    loadedCustomFonts.set(key, style)
    return Promise.resolve()
  }

  /** Load a Google Font by injecting a <link> element. Returns a promise that resolves when loaded. */
  function loadFont(family: string, weights?: number[]): Promise<void> {
    // Every recorded weight is needed when the editor changes text weight later.
    const custom = getUsedCustomFonts([{ fontFamily: family }])
    if (custom.length) return Promise.all(custom.map(loadCustomFont)).then(() => {})
    if (SYSTEM_FONT_FAMILIES.has(family)) return Promise.resolve()

    const urls = bannerGoogleFontUrls(family, weights?.length ? weights : [400, 700])
    return Promise.all(urls.map(url => {
      const pending = loadedFonts.get(url)
      if (pending) return pending
      const load = new Promise<void>((resolve) => {
        const link = document.createElement('link')
        link.rel = 'stylesheet'
        link.href = url
        link.onload = () => resolve()
        link.onerror = () => {
          loadedFonts.delete(url)
          link.remove()
          resolve()
        }
        document.head.appendChild(link)
      })
      loadedFonts.set(url, load)
      return load
    })).then(() => {})
  }

  /** Track recently used fonts */
  function trackRecent(family: string) {
    const idx = recentFonts.value.indexOf(family)
    if (idx > -1) recentFonts.value.splice(idx, 1)
    recentFonts.value.unshift(family)
    if (recentFonts.value.length > 10) recentFonts.value.pop()
    saveRecent()
  }

  /** Load + track a font selection */
  function selectFont(family: string) {
    const font = getFont(family)
    if (font) loadFont(family, font.weights)
    else loadFont(family)
    trackRecent(family)
  }

  /** Refresh the shared catalog before import reuse; callers must handle lookup failures. */
  function refreshCustomFonts(clientId = clientScope?.()): Promise<CustomFont[]> {
    const scope = clientId === undefined ? '__all__' : clientId || '__agency__'
    const previous = lastCatalogRequest
    let response: CustomFont[] = []
    const request = (async () => {
      if (previous) await previous.catch(() => undefined)
      response = await apiFetch<CustomFont[]>('/api/agency/banner-studio/fonts', {
        query: clientId === undefined ? undefined : { clientId: clientId || '__agency__' }
      }) || []
      const retained = clientId === undefined ? [] : customFonts.value.filter(font => font.clientId && font.clientId !== clientId)
      customFonts.value = [...response, ...retained.filter(font => !response.some(item => item.id === font.id))]
      for (const [key, style] of loadedCustomFonts) {
        if (!customFonts.value.some(font => String(font.id).toLowerCase() === key)) {
          style.remove()
          loadedCustomFonts.delete(key)
        }
      }
      for (const font of customFonts.value) loadCustomFont(font)
    })()
    lastCatalogRequest = request
    customFontsFetch.set(scope, request)
    void request.catch(() => {
      if (customFontsFetch.get(scope) === request) customFontsFetch.delete(scope)
    })
    return request.then(() => response)
  }

  /** Editor previews share a cached request and degrade gracefully on lookup failure. */
  async function fetchCustomFonts(clientId = clientScope?.()): Promise<void> {
    const scope = clientId === undefined ? '__all__' : clientId || '__agency__'
    try {
      const pending = customFontsFetch.get(scope)
      if (pending) await pending
      else await refreshCustomFonts(clientId)
    } catch (error) {
      console.warn('Failed to fetch custom fonts:', error)
    }
  }

  /** Upload a custom font file */
  async function uploadCustomFont(file: File, familyName?: string, weight?: number, clientId?: string | null): Promise<CustomFont | null> {
    const formData = new FormData()
    formData.append('file', file)
    if (familyName) formData.append('family', familyName)
    if (weight !== undefined) formData.append('weight', String(weight))
    if (clientId) formData.append('clientId', clientId)

    try {
      const result = await apiFetch<CustomFont>('/api/agency/banner-studio/fonts/upload', {
        method: 'POST',
        body: formData
      })
      // An initial catalog request may contain a stale snapshot from before this upload.
      await Promise.allSettled([...customFontsFetch.values()])
      customFonts.value = [result, ...customFonts.value.filter(font => font.id !== result.id)]
      for (const font of customFonts.value) loadCustomFont(font)
      return result
    } catch (e) {
      console.error('Font upload failed:', e)
      throw e
    }
  }

  /** Delete a custom font */
  async function deleteCustomFont(id: string): Promise<void> {
    await apiFetch(`/api/agency/banner-studio/fonts/${id}`, { method: 'DELETE' })
    const idx = customFonts.value.findIndex(f => f.id === id)
    if (idx > -1) {
      const removed = customFonts.value[idx]
      customFonts.value.splice(idx, 1)
      unloadCustomFont(removed)
      const replacement = customFonts.value.find(font => customFontKey(font) === customFontKey(removed))
      if (replacement) loadCustomFont(replacement)
    }
  }

  /** Get custom fonts used in layers (for HTML export @font-face generation) */
  function getUsedCustomFonts(layers: BannerFontLayer[]): CustomFont[] {
    const targets = bannerFontTargets(layers)
    const families = new Set(targets.filter(layer => !layer.fontAssetId).map(layer => layer.fontFamily).filter(Boolean))
    const ids = new Set(targets.map(layer => layer.fontAssetId?.toLowerCase()).filter(Boolean))
    const used: CustomFont[] = []
    const seen = new Set<string>()
    for (const font of visibleFonts.value) {
      const legacyKey = JSON.stringify([font.name, parseFontTags(font.tags).weight])
      if (families.has(font.name) && !seen.has(legacyKey)) {
        used.push(font)
        seen.add(legacyKey)
      }
    }
    for (const font of customFonts.value) {
      if (ids.has(font.id.toLowerCase()) && !used.some(face => face.id === font.id)) used.push(font)
    }
    return used
  }

  /** Get custom fonts used in layers, formatted for HTML export options */
  function getExportCustomFonts(layers: BannerFontLayer[]): { id?: string, family: string, url: string, format: string, weight: number }[] {
    const targets = bannerFontTargets(layers)
    return getUsedCustomFonts(layers)
      .filter(cf => isSafeUrl(cf.url))
      .map((cf) => {
        const { weight, format } = parseFontTags(cf.tags)
        return { ...(targets.some(layer => layer.fontAssetId?.toLowerCase() === cf.id.toLowerCase()) ? { id: cf.id } : {}), family: cf.name, url: cf.url, format, weight }
      })
  }

  /** Build @font-face CSS rules for custom fonts used in layers (for HTML export) */
  function buildCustomFontsCss(layers: BannerFontLayer[]): string {
    const targets = bannerFontTargets(layers)
    const fonts = getUsedCustomFonts(layers).filter(cf => isSafeUrl(cf.url))
    if (fonts.length === 0) return ''

    return fonts.flatMap((cf) => {
      const { weight, format } = parseFontTags(cf.tags)
      const names = new Set<string>()
      if (targets.some(layer => layer.fontAssetId?.toLowerCase() === cf.id.toLowerCase())) names.add(bannerFontFamily(cf.name, cf.id))
      const winner = visibleFonts.value.find(face => face.name === cf.name && parseFontTags(face.tags).weight === weight)
      if (winner?.id === cf.id && targets.some(layer => !layer.fontAssetId && layer.fontFamily === cf.name)) names.add(cf.name)
      return [...names].map((name) => {
        const family = name.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')
        return `@font-face { font-family: '${family}'; src: url('${cf.url}') format('${format}'); font-weight: ${weight}; font-display: swap; }`
      })
    }).join('\n')
  }

  /** Load all fonts used in layers (for editor preview) */
  function loadUsedFonts(layers: BannerFontLayer[]) {
    const fonts = collectBannerGoogleFonts(layers, new Set(visibleFonts.value.map(font => font.name)))
    for (const [family, weights] of fonts) {
      loadFont(family, Array.from(weights))
    }
    // Also load any custom fonts used
    for (const cf of getUsedCustomFonts(layers)) {
      loadCustomFont(cf)
    }
  }

  return {
    allFonts,
    customFonts: readonly(visibleFonts),
    recentFonts: readonly(recentFonts),
    searchFonts,
    getFont,
    isSystemFont,
    isCustomFont,
    getCustomFont,
    loadFont,
    loadCustomFont,
    selectFont,
    trackRecent,
    fetchCustomFonts,
    refreshCustomFonts,
    uploadCustomFont,
    deleteCustomFont,
    getUsedCustomFonts,
    getExportCustomFonts,
    buildCustomFontsCss,
    loadUsedFonts
  }
}
