import { bannerFontTargets, parseBannerFontTags } from '~~/shared/banner/fonts'
import { apiErrorDescription, apiErrorStatus } from '~/utils/apiError'
import type { CustomFont } from './useBannerFonts'
import { readBannerLayers, storeBannerLayers } from '~/utils/banner-layer-clipboard'
import { bannerPosterTime } from '~~/shared/bannerPosterTime'
import { retimeLayerPresence } from '~/utils/banner-timeline-edit'
import { editSlides, layerSlideId, resolveSlides, slideAtTime, slideRanges, type SlideEdit } from '~/utils/banner-slides'
import { copyLayerMotion, hasLayoutAnimation, matchingLayoutLayers } from '~/utils/banner-layout-layers'
import { layerRotationChange } from '~/utils/banner-transform'
import type { Layer, ArtboardState, BannerProject, BannerAsset, BrandKitLogo, UndoAction, BannerBrandKit, AnimInType, AnimOutType, MotionPathPoint, MotionPathTween } from '~/types/banner-studio'
import { toRaw } from 'vue'
import { FORMATS, TEMPLATES, migrateLayer, DEFAULT_BG, loadProjectFormats, resolveBannerFormat } from '~/utils/banner-constants'
import { brandButtonStyle, brandColor, brandFont, brandFontSelection, isLogoLayer, isDarkColor } from '~/utils/banner-brand-kit'
import { buildBrandTemplateLayers, type BrandTemplateVariant } from '~/utils/banner-brand-templates'
import { bannerAssetLayer } from '~/utils/banner-media'
import { brandGuideButtonLayer } from '~/utils/banner-brand-buttons'
import type { BrandButtonVariant } from '~/utils/banner-brand-kit'
import { bannerOfferLayers, type BannerMotorStackOffer } from '~/utils/banner-offer'

// Module-scope singleton state
let _uid = 1
let projectEpoch = 0
let pendingSave: Promise<void> | null = null

// Animation clipboard (module-scope singleton)
const animClipboard = ref<{
  animIn: AnimInType
  animInDur: number
  animInStart?: number
  wordPop?: Layer['wordPop']
  reveal?: Layer['reveal']
  animOutStart?: number
  ease: string
  startTime: number
  endTime: number
  outDur: number
  animOut: AnimOutType
  animOutEase: string
} | null>(null)

const state = reactive({
  project: null as BannerProject | null,
  sets: {} as Record<string, ArtboardState>,
  setKeys: [] as string[],
  activeKey: '',
  layoutView: 'all' as 'all' | 'single',
  selectedLayerId: null as number | null,
  multiSelectedLayerIds: [] as number[],
  selectedGroupId: null as string | null,
  wsScale: 1,
  isDirty: false,
  isSaving: false,
  recoveredFonts: [] as string[],
  accentColor: '#e8c84a',
  bgColor: DEFAULT_BG,
  // Timeline
  isPlaying: false,
  currentTime: 0,
  duration: 5,
  isLooping: false,
  loopIn: null as number | null,
  loopOut: null as number | null,
  playAllActive: false,
  // Grid & snapping
  showGrid: false,
  gridSize: 10,
  snapToGrid: false,
  // Safe zones
  showSafeZones: false,
  activeSafeZone: null as string | null,
  // Tool strip
  activeTool: 'select' as 'select' | 'hand' | 'comment',
  // Keyframe editing (Phase 4b)
  expandedKeyframeLayers: new Set<number>() as Set<number>,
  selectedKeyframe: null as { layerId: number; property: string; index: number } | null,
  // Motion path tween selection (shared by timeline lane, canvas waypoints and inspector)
  selectedTween: null as { layerId: number; tweenIndex: number } | null,
  // Motion path solo preview — plays only the path tween at full opacity
  soloMotionPath: false,
})

function setPrimaryLayer(id: number | null, selection: number[] = []) {
  if (id !== state.selectedLayerId) state.selectedKeyframe = null
  state.selectedLayerId = id
  state.multiSelectedLayerIds = selection.length > 1 ? selection : []
}

// Undo/redo stacks
const undoStack = ref<UndoAction[]>([])
const redoStack = ref<UndoAction[]>([])

function pushUndo(action: UndoAction) {
  undoStack.value.push({ ...action, formatKey: state.activeKey })
  if (undoStack.value.length > 50) undoStack.value.shift()
  redoStack.value = []
  state.isDirty = true
}

export function useBannerStudio() {
  // ── Computed ──────────────────────────
  const activeLayers = computed(() => {
    return state.sets[state.activeKey]?.layers ?? []
  })

  const activeSlides = computed(() => slideRanges(resolveSlides(state.sets[state.activeKey])))
  const currentSlide = computed(() => slideAtTime(state.sets[state.activeKey], state.currentTime, activeSlides.value))
  const slideLayers = computed(() => {
    const board = state.sets[state.activeKey]
    const slide = currentSlide.value
    if (!slide || !board) return []
    return layersOnSlide(board, slide, activeSlides.value)
  })

  function layersOnSlide(board: ArtboardState, slide: ReturnType<typeof slideRanges>[number], ranges: ReturnType<typeof slideRanges>) {
    return board.layers.filter(layer => {
      if (layer.slideTransitionFor) return false
      const owner = layerSlideId(board, layer, ranges)
      if (owner) return owner === slide.id
      return !layer.clipToPresence || (layer.startTime < slide.end && layer.endTime > slide.start)
    }).sort((a, b) => a.zIndex - b.zIndex).reverse()
  }

  function changeSlides(edit: SlideEdit) {
    const peers = typeof useBannerRealtime === 'function' ? useBannerRealtime().remoteUsers?.value : []
    if (peers?.length) throw new Error('Another designer is editing this project. Finish that session before changing the slide sequence.')
    const keys = state.layoutView === 'all' ? state.setKeys : [state.activeKey]
    const sequence = JSON.stringify(activeSlides.value.map(slide => [slide.name, slide.duration]))
    if (keys.some(key => JSON.stringify(resolveSlides(state.sets[key]).map(slide => [slide.name, slide.duration])) !== sequence)) {
      throw new Error('Layouts have different slide sequences. Choose Single edit to change this layout.')
    }
    const replacements = Object.fromEntries(keys.map((key) => {
      const format = resolveBannerFormat(key)
      if (!format) throw new Error('This layout has no valid dimensions.')
      return [key, editSlides(state.sets[key], edit, nextId, format)]
    }))
    withCanvasUndo(() => {
      Object.assign(state.sets, replacements)
    })
    if (!activeLayers.value.some(layer => layer.id === state.selectedLayerId)) setPrimaryLayer(null)
  }

  function setLayerSlide(id: number, slideId: string | null) {
    const layer = activeLayers.value.find(layer => layer.id === id)
    if (!layer || layer.slideTransitionFor) return
    const peers = typeof useBannerRealtime === 'function' ? useBannerRealtime().remoteUsers?.value : []
    if (peers?.length) throw new Error('Another designer is editing this project. Finish that session before changing slide ownership.')
    const index = slideId === null ? -1 : activeSlides.value.findIndex(slide => slide.id === slideId)
    if (slideId !== null && index < 0) return
    const replacements: Record<string, ArtboardState> = {}
    for (const key of state.layoutView === 'all' && layer.linkId ? state.setKeys : [state.activeKey]) {
      const board: ArtboardState = JSON.parse(JSON.stringify(state.sets[key]))
      const items = board.layers.filter(item => key === state.activeKey ? item.id === id : item.linkId === layer.linkId)
      if (!items.length) continue
      const ranges = slideRanges(resolveSlides(board))
      board.slides ||= JSON.parse(JSON.stringify(resolveSlides(board)))
      const target = ranges[index]
      if (index >= 0 && !target) throw new Error('A linked layout is missing this slide. Choose Single edit to change this layout.')
      for (const item of items) {
        Object.assign(item, retimeLayerPresence(item, target?.start || 0, target?.end || ranges.at(-1)!.end), { slideId: target?.id, clipToPresence: !!target })
        if (item.type === 'audio') {
          item.audioAcrossSlides = target ? undefined : true
          if (!target) delete item.timelineGroup
        }
      }
      replacements[key] = board
    }
    withCanvasUndo(() => {
      Object.assign(state.sets, replacements)
    })
  }

  const activeFormat = computed(() => {
    return FORMATS[state.activeKey] || null
  })

  const selectedLayer = computed(() => {
    if (!state.selectedLayerId) return null
    return activeLayers.value.find(l => l.id === state.selectedLayerId) || null
  })

  const allFormats = computed(() => {
    return state.setKeys.map(k => ({ key: k, ...FORMATS[k] })).filter(f => f.w)
  })

  const canUndo = computed(() => undoStack.value.length > 0)
  const canRedo = computed(() => redoStack.value.length > 0)

  // ── Layer operations ──────────────────

  function nextId(): number {
    return _uid++
  }

  function addLayer(partial: Partial<Layer>): Layer {
    const board = state.sets[state.activeKey]
    const soundtrack = partial.type === 'audio' && partial.audioAcrossSlides
    if (board && !board.slides?.length && (soundtrack || activeSlides.value.length > 1)) {
      let added: Layer
      withCanvasUndo(() => {
        board.slides = JSON.parse(JSON.stringify(resolveSlides(board)))
        added = addLayer(partial)
      })
      return added!
    }
    const slide = board?.slides?.length || activeSlides.value.length > 1 ? currentSlide.value : undefined
    const layer = buildInsertedLayer(partial, activeLayers.value, activeSlides.value, slide)

    if (!state.sets[state.activeKey]) {
      state.sets[state.activeKey] = { layers: [] }
    }
    state.sets[state.activeKey].layers.push(layer)
    setPrimaryLayer(layer.id)
    state.isDirty = true
    pushUndo({ type: 'addLayer', before: null, after: { ...layer } })

    // Broadcast to collaborators
    try { useBannerRealtime().sendLayerAdd(layer, state.activeKey) } catch {}

    return layer
  }

  function buildInsertedLayer(
    partial: Partial<Layer>,
    existingLayers: Layer[],
    ranges: ReturnType<typeof slideRanges>,
    slide?: ReturnType<typeof slideRanges>[number]
  ) {
    const soundtrack = partial.type === 'audio' && partial.audioAcrossSlides
    const sequenceEnd = ranges.at(-1)?.end ?? state.duration
    const soundtrackStart = soundtrack ? Math.max(0, Math.min(sequenceEnd - 0.1, partial.startTime ?? 0)) : 0
    const layer = migrateLayer({
      ...(!soundtrack && slide ? { slideId: slide.id, startTime: slide.start, endTime: slide.end, clipToPresence: true } : {}),
      zIndex: existingLayers.length ? Math.max(0, ...existingLayers.filter(l => !l.slideTransitionFor).map(l => l.zIndex)) + 1 : 1,
      opacity: 1,
      x: 0,
      y: 0,
      w: 100,
      h: 40,
      ...partial,
      ...(soundtrack ? {
        slideId: undefined,
        timelineGroup: undefined,
        clipToPresence: false,
        startTime: soundtrackStart,
        endTime: Math.max(soundtrackStart + 0.1, Math.min(sequenceEnd, partial.endTime ?? sequenceEnd))
      } : {}),
      id: partial.id ?? nextId(),
    })
    if (slide && !soundtrack) {
      const localStart = partial.slideId ? 0 : partial.startTime ?? partial.delay ?? 0
      const start = slide.start + Math.min(Math.max(0, localStart), Math.max(0, slide.duration - 0.1))
      const end = partial.endTime === undefined ? slide.end : Math.min(slide.end, start + Math.max(0.1, partial.endTime - (partial.startTime || 0)))
      Object.assign(layer, retimeLayerPresence(layer, start, end), { slideId: slide.id, clipToPresence: true })
    }

    return layer
  }

  /** Place one linked MotorStack image on every canvas size, regardless of edit view. */
  function addMotorStackImageToAllLayouts(asset: BannerAsset): number {
    if (!asset.url || !asset.mimeType.startsWith('image/')) throw new Error('Choose an available vehicle image.')
    return addMediaToLayouts(asset, state.activeKey, undefined, true)
  }

  function addMediaToLayouts(asset: BannerAsset, targetKey = state.activeKey, point?: { x: number, y: number }, allLayouts = state.layoutView === 'all'): number {
    if (!asset.url) throw new Error('Choose available media.')
    return placeLayer(targetKey, allLayouts, format => bannerAssetLayer(asset, format), point)
  }

  function addLibraryShape(shape: import('~~/shared/bannerShapePreset').SavedBannerShape) {
    placeLayer(state.activeKey, state.layoutView === 'all', format => {
      const scale = Math.min(1, format.w / shape.style.w, format.h / shape.style.h)
      const w = Math.max(1, Math.round(shape.style.w * scale))
      const h = Math.max(1, Math.round(shape.style.h * scale))
      return { ...shape.style, type: 'rect', name: shape.name, w, h, x: Math.round((format.w - w) / 2), y: Math.round((format.h - h) / 2) }
    })
  }

  function addTextToLayouts(text: Partial<Layer>) {
    return placeLayer(state.activeKey, true, (format) => {
      const w = Math.min(format.w, text.w ?? 200)
      const h = Math.min(format.h, text.h ?? 40)
      return { ...text, type: 'text', w, h, x: (format.w - w) / 2, y: (format.h - h) / 2 }
    })
  }

  function addBrandLogoToAllLayouts(logo: BrandKitLogo, width: number, height: number) {
    if (!(width > 0 && height > 0) || !logo.url) throw new Error('Choose an available logo.')
    return placeLayer(state.activeKey, true, format => {
      const scale = Math.min(format.w * 0.4 / width, format.h * 0.3 / height, 1)
      const w = width * scale, h = height * scale
      return { type: 'image', isLogo: true, name: logo.name, src: logo.url, fit: 'contain',
        w, h, x: (format.w - w) / 2, y: (format.h - h) / 2, animIn: 'none', animOut: 'none' }
    })
  }

  function placeLayer(targetKey: string, allLayouts: boolean, makeLayer: (format: { w: number, h: number }) => Partial<Layer>, point?: { x: number, y: number }) {
    const origin = resolveBannerFormat(targetKey)
    if (!origin || !state.setKeys.includes(targetKey)) throw new Error('Choose an available canvas.')
    const keys = allLayouts ? [...state.setKeys] : [targetKey]
    if (!keys.length) throw new Error('Open a banner design before adding a layer.')
    const activeRanges = slideRanges(resolveSlides(state.sets[state.activeKey]))
    const activeSlideIndex = Math.max(0, activeRanges.findIndex(slide => slide.id === currentSlide.value?.id))
    const targets = keys.map((key) => {
      const board = state.sets[key]
      const format = resolveBannerFormat(key)
      if (!board || !format) throw new Error('One canvas size has invalid dimensions. Retry after reopening the design.')
      const ranges = slideRanges(resolveSlides(board))
      const slide = ranges[Math.min(activeSlideIndex, ranges.length - 1)]
      return { key, board, format, slide, hasMultipleSlides: ranges.length > 1 || !!board.slides?.length }
    })
    const linkId = `insert:${nextId()}`
    const added: Array<{ key: string, layer: Layer }> = []
    withCanvasUndo(() => {
      for (const { key, board, format, slide, hasMultipleSlides } of targets) {
        if (hasMultipleSlides && !board.slides?.length) board.slides = JSON.parse(JSON.stringify(resolveSlides(board)))
        const partial = makeLayer(format)
        if (point && partial.type !== 'audio') {
          partial.x = Math.max(0, Math.min(format.w - partial.w!, point.x / origin.w * format.w - partial.w! / 2))
          partial.y = Math.max(0, Math.min(format.h - partial.h!, point.y / origin.h * format.h - partial.h! / 2))
        }
        let endTime: number | undefined = hasMultipleSlides ? slide.end : Math.max(state.duration, slide.end)
        if (!hasMultipleSlides && partial.type === 'text') {
          endTime = (board.layers.length || board.playback?.duration) ? slide.end : undefined
        }
        const layer = migrateLayer({
          ...partial,
          id: nextId(), linkId,
          zIndex: Math.max(0, ...board.layers.filter(item => !item.slideTransitionFor).map(item => item.zIndex)) + 1,
          opacity: partial.opacity ?? 1,
          startTime: hasMultipleSlides ? slide.start : 0,
          endTime,
          ...(hasMultipleSlides ? { slideId: slide.id, clipToPresence: true } : {})
        })
        board.layers.push(layer)
        added.push({ key, layer })
        if (key === targetKey) setPrimaryLayer(layer.id)
      }
      state.activeKey = targetKey
    })
    state.activeTool = 'select'
    for (const { key, layer } of added) {
      try {
        useBannerRealtime().sendLayerAdd(layer, key)
      } catch {
        // An offline collaborator will receive the saved project on reconnect.
      }
    }
    return added.length
  }

  /**
   * Add related layers to one canvas as a single undo step, stacked above what is
   * there in the order given (back to front). Used by "Import image as layers".
   */
  function addLayerSet(partials: Partial<Layer>[], targetKey = state.activeKey): Layer[] {
    const board = state.sets[targetKey]
    if (!board || !resolveBannerFormat(targetKey)) throw new Error('Choose an available canvas.')
    if (!partials.length) return []
    const ranges = slideRanges(resolveSlides(board))
    const slide = (targetKey === state.activeKey && ranges.find(range => range.id === currentSlide.value?.id)) || ranges[0]
    const hasMultipleSlides = ranges.length > 1 || !!board.slides?.length
    const added: Layer[] = []
    withCanvasUndo(() => {
      if (hasMultipleSlides && !board.slides?.length) board.slides = JSON.parse(JSON.stringify(resolveSlides(board)))
      let zIndex = Math.max(0, ...board.layers.filter(item => !item.slideTransitionFor).map(item => item.zIndex))
      for (const partial of partials) {
        const layer = migrateLayer({
          opacity: 1, x: 0, y: 0, w: 100, h: 40,
          ...partial,
          id: nextId(), zIndex: ++zIndex,
          startTime: hasMultipleSlides ? slide.start : 0,
          endTime: hasMultipleSlides ? slide.end : Math.max(state.duration, slide.end),
          ...(hasMultipleSlides ? { slideId: slide.id, clipToPresence: true } : {})
        })
        board.layers.push(layer)
        added.push(layer)
      }
      state.activeKey = targetKey
      setPrimaryLayer([...added].reverse().find(layer => !layer.hidden)?.id ?? null)
    })
    state.activeTool = 'select'
    for (const layer of added) {
      try {
        useBannerRealtime().sendLayerAdd(layer, targetKey)
      } catch {
        // An offline collaborator receives the saved project on reconnect.
      }
    }
    return added
  }

  /** Add an offer's editable image, copy and supplied terms as one undoable design-set edit. */
  function addMotorStackOfferToAllLayouts(offer: BannerMotorStackOffer, kit: BannerBrandKit, image?: BannerAsset): number {
    if (image && (!image.url || !image.mimeType.startsWith('image/'))) throw new Error('The offer artwork is not an available image.')
    const keys = [...state.setKeys]
    if (!keys.length || !keys.includes(state.activeKey)) throw new Error('Open a banner design before adding an offer.')
    const activeRanges = slideRanges(resolveSlides(state.sets[state.activeKey]))
    const activeSlideIndex = Math.max(0, activeRanges.findIndex(slide => slide.id === currentSlide.value?.id))
    const targets = keys.map((key) => {
      const board = state.sets[key]
      const format = resolveBannerFormat(key)
      if (!board || !format) throw new Error('One canvas size has invalid dimensions. Retry after reopening the design.')
      const ranges = slideRanges(resolveSlides(board))
      const slide = ranges[Math.min(activeSlideIndex, ranges.length - 1)]
      return { key, board, slide, pieces: bannerOfferLayers(offer, kit, format, image), hasMultipleSlides: ranges.length > 1 || !!board.slides?.length }
    })
    const linkBase = `motorstack-offer:${nextId()}`
    const added: Array<{ key: string, layer: Layer }> = []
    withCanvasUndo(() => {
      for (const { key, board, slide, pieces, hasMultipleSlides } of targets) {
        if (hasMultipleSlides && !board.slides?.length) board.slides = JSON.parse(JSON.stringify(resolveSlides(board)))
        let zIndex = Math.max(0, ...board.layers.filter(item => !item.slideTransitionFor).map(item => item.zIndex))
        for (const { role, layer: partial } of pieces) {
          const layer = migrateLayer({
            ...partial, id: nextId(), linkId: `${linkBase}:${role}`, zIndex: ++zIndex, opacity: 1,
            startTime: hasMultipleSlides ? slide.start : 0,
            endTime: hasMultipleSlides ? slide.end : Math.max(state.duration, slide.end),
            ...(hasMultipleSlides ? { slideId: slide.id, clipToPresence: true } : {})
          })
          board.layers.push(layer)
          added.push({ key, layer })
          if (key === state.activeKey && role === 'headline') setPrimaryLayer(layer.id)
        }
      }
    })
    state.activeTool = 'select'
    for (const { key, layer } of added) {
      try {
        useBannerRealtime().sendLayerAdd(layer, key)
      } catch {
        // An offline collaborator receives the saved project on reconnect.
      }
    }
    return keys.length
  }

  function addBrandGuideButton(kit: BannerBrandKit, variant: BrandButtonVariant, formatKey = state.activeKey, point?: { x: number, y: number }): Layer | null {
    const format = resolveBannerFormat(formatKey)
    if (!state.sets[formatKey] || !format) return null
    const partial = brandGuideButtonLayer(kit, variant, format, point)
    if (!partial) return null
    if (state.activeKey !== formatKey) setActiveArtboard(formatKey)
    const layer = addLayer({ ...partial, startTime: 0, endTime: state.duration })
    state.activeTool = 'select'
    return layer
  }

  function removeLayer(id: number) {
    const layers = state.sets[state.activeKey]?.layers
    if (!layers) return
    const idx = layers.findIndex(l => l.id === id)
    if (idx < 0) return
    const removed = layers[idx]
    const peers = removed.linkId ? state.setKeys.filter(key => key !== state.activeKey).flatMap(key =>
      (state.sets[key]?.layers || []).filter(layer => layer.linkId === removed.linkId && layer.type === removed.type).map(layer => ({ key, layer }))
    ) : []
    if (peers.length) {
      withCanvasUndo(() => {
        layers.splice(idx, 1)
        for (const { key, layer } of peers) {
          const board = state.sets[key]!
          board.layers = board.layers.filter(item => item.id !== layer.id)
          try { useBannerRealtime().sendLayerRemove(layer.id, key) } catch {}
        }
      })
    } else {
      pushUndo({ type: 'removeLayer', before: { ...removed }, after: null })
      layers.splice(idx, 1)
    }
    if (state.multiSelectedLayerIds.includes(id)) {
      const remaining = state.multiSelectedLayerIds.filter(other => other !== id)
      setPrimaryLayer(remaining.at(-1) ?? null, remaining)
    } else if (state.selectedLayerId === id) setPrimaryLayer(null)
    state.isDirty = true

    // Broadcast to collaborators
    try { useBannerRealtime().sendLayerRemove(id, state.activeKey) } catch {}
  }

  function duplicateLayer(id: number): Layer | null {
    const source = activeLayers.value.find(l => l.id === id)
    if (!source) return null
    const copy: Layer = {
      ...JSON.parse(JSON.stringify(source)),
      id: nextId(),
      name: source.name + ' copy',
      x: source.x + 12,
      y: source.y + 12,
    }
    // Clear mask relationships on copy — mask behavior shouldn't auto-duplicate
    delete copy.isMask
    delete copy.maskShape
    delete copy.maskTargetIds
    delete copy.maskInvert
    // A duplicate is independent content, even when its source was linked
    // across the sizes in a design set.
    delete copy.linkId
    state.sets[state.activeKey].layers.push(copy)
    setPrimaryLayer(copy.id)
    state.isDirty = true
    return copy
  }

  function replaceBackgroundImage(id: number, src: string, allLayouts: boolean) {
    const source = activeLayers.value.find(layer => layer.id === id && layer.type === 'bg')
    if (!source || !src) throw new Error('Select a background photo.')
    const board = state.sets[state.activeKey]!
    const owner = layerSlideId(board, source)
    const slideIndex = resolveSlides(board).findIndex(slide => slide.id === owner)
    const realtime = useBannerRealtime()
    const targets = (allLayouts ? state.setKeys : [state.activeKey]).map(key => {
      const targetBoard = state.sets[key]!
      const backgrounds = targetBoard.layers.filter(layer => layer.type === 'bg')
      const linked = source.linkId ? backgrounds.filter(layer => layer.linkId === source.linkId) : []
      // Older design sets can have distinct layer IDs in each layout. Match the
      // named background on its corresponding slide, never an arbitrary layer.
      const targetSlide = resolveSlides(targetBoard)[slideIndex]
      const peers = linked.length ? linked : backgrounds.filter(layer =>
        (!source.linkId || !layer.linkId) && layer.name === source.name
        && (!owner || targetSlide) && layerSlideId(targetBoard, layer) === targetSlide?.id)
      const target = key === state.activeKey ? source : peers.length === 1 ? peers[0] : undefined
      if (!target) throw new Error(`The matching background could not be identified in ${resolveBannerFormat(key)?.label || key}. Select this layout only or add the matching slide.`)
      if (realtime.isLayerLockedByOther(target.id)) throw new Error('Another designer is editing the background.')
      return { key, target }
    })
    const patch = { src, srcType: 'image' as const }
    withCanvasUndo(() => {
      for (const { target } of targets) Object.assign(target, patch)
    })
    for (const { key, target } of targets) realtime.sendLayerUpdate(target.id, key, patch)
    return targets.length
  }

  function updateLayer(id: number, props: Partial<Layer>) {
    const layer = activeLayers.value.find(l => l.id === id)
    if (!layer) return
    if (props.opacity !== undefined && !Object.prototype.hasOwnProperty.call(props, 'keyframes') && layer.keyframes?.opacity?.length >= 2) {
      const source = layer.opacityTrackSource || {
        opacity: layer.opacity,
        frames: layer.keyframes.opacity.map(frame => ({ ...frame }))
      }
      const reference = source.opacity > 0 ? source.opacity : 1
      const scale = Math.max(0, Math.min(1, props.opacity)) / reference
      props = {
        ...props,
        opacityTrackSource: source,
        keyframes: {
          ...layer.keyframes,
          opacity: source.frames.map(frame => ({ ...frame, value: Math.max(0, Math.min(1, frame.value * scale)) }))
        }
      }
    } else if (Object.prototype.hasOwnProperty.call(props, 'keyframes') && layer.opacityTrackSource && !Object.prototype.hasOwnProperty.call(props, 'opacityTrackSource')) {
      props = { ...props, opacityTrackSource: undefined }
    }
    const board = state.sets[state.activeKey]
    if (board && !board.slides && activeSlides.value.length > 1 && (props.startTime !== undefined || props.endTime !== undefined || props.keyframes)) {
      withCanvasUndo(() => {
        board.slides = JSON.parse(JSON.stringify(resolveSlides(board)))
        updateLayer(id, props)
      })
      return
    }
    const owner = board && (board.slides?.length || activeSlides.value.length > 1)
      ? activeSlides.value.find(slide => slide.id === layerSlideId(board, layer))
      : undefined
    const bounds = owner ?? (layer.type === 'audio' && layer.audioAcrossSlides
      ? { start: 0, end: activeSlides.value.at(-1)?.end ?? state.duration }
      : undefined)
    if (bounds) {
      props = { ...props }
      if (props.startTime !== undefined || props.endTime !== undefined) {
        const start = Math.max(bounds.start, Math.min(bounds.end - 0.1, Number.isFinite(props.startTime) ? props.startTime! : layer.startTime))
        const end = Math.max(start + 0.1, Math.min(bounds.end, Number.isFinite(props.endTime) ? props.endTime! : layer.endTime))
        if (!props.keyframes) Object.assign(props, retimeLayerPresence(layer, start, end))
        else Object.assign(props, { startTime: start, endTime: end })
      }
      if (props.keyframes) props.keyframes = Object.fromEntries(Object.entries(props.keyframes).map(([key, frames]) => [key, frames?.map(frame => ({ ...frame, time: Math.max(bounds.start, Math.min(bounds.end, frame.time)) })).sort((a, b) => a.time - b.time)]))
    }
    if (props.rotation !== undefined && Number.isFinite(props.rotation)
      && !Object.prototype.hasOwnProperty.call(props, 'keyframes')) {
      props = { ...props, ...layerRotationChange(layer, props.rotation) }
    }
    if (!Object.prototype.hasOwnProperty.call(props, 'fontAssetId')
      && ((props.fontFamily !== undefined && props.fontFamily !== layer.fontFamily)
        || (props.fontWeight !== undefined && props.fontWeight !== layer.fontWeight))) {
      props = { ...props, fontAssetId: undefined }
    }
    const sharedFields: (keyof Layer)[] = [
      'text', 'textRuns', 'fontFamily', 'fontAssetId', 'fontWeight', 'fontStyle', 'color',
      'textTransform', 'letterSpacing', 'lineHeight', 'textAlign',
      'textShadow', 'textStroke', 'textPaintOrder', 'imageDropShadow', 'shapeDropShadow', 'src', 'fit', 'mixBlendMode', 'volume', 'muted', 'loopAudio',
      'audioFadeIn', 'audioFadeOut',
      'bgColor', 'fillColor', 'borderColor', 'borderWidth', 'borderRadius',
    ]
    // Source replacement clears the previous crop in every linked layout.
    // Crop-only edits remain local because layout frame ratios can differ.
    if (Object.prototype.hasOwnProperty.call(props, 'src')) {
      props = { imageCrop: undefined, ...props }
      sharedFields.push('imageCrop')
      // A replacement source must not inherit an out-of-range trim in another size.
      // Trimming by itself stays local, like image crop, because sources can differ.
      if (layer.type === 'video' || layer.type === 'audio') {
        props = { ...props, mediaStart: 0, mediaEnd: undefined }
        sharedFields.push('mediaStart', 'mediaEnd')
        if (layer.type === 'video') {
          props = { ...props, videoCrop: undefined }
          sharedFields.push('videoCrop')
        }
      }
    }
    if (layer.type === 'video' && props.fit !== undefined && !Object.prototype.hasOwnProperty.call(props, 'videoCrop')) {
      props = { ...props, videoCrop: undefined }
      sharedFields.push('videoCrop')
    }
    const shared = Object.fromEntries(sharedFields
      .filter(key => Object.prototype.hasOwnProperty.call(props, key))
      .map(key => [key, props[key]])) as Partial<Layer>
    const targets = state.layoutView === 'all' && layer.linkId && Object.keys(shared).length
      ? state.setKeys.flatMap(key => key === state.activeKey ? [] :
        (state.sets[key]?.layers || []).filter(other => other.linkId === layer.linkId && other.type === layer.type).map(other => ({ key, other })))
      : []
    if (targets.length) {
      withCanvasUndo(() => {
        Object.assign(layer, props)
        for (const { key, other } of targets) {
          const copy = Object.fromEntries(Object.entries(shared).map(([field, value]) => [
            field, value && typeof value === 'object' ? structuredClone(toRaw(value)) : value,
          ]))
          Object.assign(other, copy)
          try { useBannerRealtime().sendLayerUpdate(other.id, key, shared) } catch {}
        }
      })
      try { useBannerRealtime().sendLayerUpdate(id, state.activeKey, props) } catch {}
      return
    }
    const before = { ...layer }
    // Undo must clear newly introduced properties, not leave them on the layer.
    for (const key of Object.keys(props)) {
      if (!Object.prototype.hasOwnProperty.call(before, key)) (before as Record<string, unknown>)[key] = undefined
    }
    Object.assign(layer, props)
    pushUndo({ type: 'updateLayer', before, after: { ...layer } })
    state.isDirty = true

    // Broadcast to collaborators
    try { useBannerRealtime().sendLayerUpdate(id, state.activeKey, props) } catch {}
  }

  function moveLayerInStack(stack: Layer[], id: number, targetId: number, slideIndex: number) {
    const from = stack.findIndex(layer => layer.id === id)
    const to = stack.findIndex(layer => layer.id === targetId)
    const layer = stack[from]
    const realtime = typeof useBannerRealtime === 'function' ? useBannerRealtime() : undefined
    if (!layer || to < 0 || from === to || layer.locked || realtime?.isLayerLockedByOther(id)) return
    const forward = to < from
    const changes: { key: string, layer: Layer, zIndex: number }[] = []

    function planOrder(key: string, ordered: Layer[], moved: Layer, anchor: Layer) {
      const before = ordered.indexOf(moved)
      const at = ordered.indexOf(anchor)
      if (before < 0 || at < 0 || moved === anchor || (key !== state.activeKey && (forward ? before < at : before > at))) return
      const slots = ordered.map(item => item.zIndex).reverse()
      const reordered = ordered.filter(item => item !== moved)
      reordered.splice(reordered.indexOf(anchor) + (forward ? 0 : 1), 0, moved)
      let previous = -Infinity
      reordered.reverse().forEach((item, index) => {
        const zIndex = Math.max(slots[index]!, previous + 1)
        previous = zIndex
        if (item.zIndex !== zIndex) changes.push({ key, layer: item, zIndex })
      })
    }

    const anchor = stack[to]!
    planOrder(state.activeKey, stack, layer, anchor)
    if (state.layoutView === 'all') {
      const source = state.sets[state.activeKey]!
      // If the exact drop target is absent, use another layer crossed by this move.
      const crossed = stack.slice(Math.min(from, to), Math.max(from, to) + 1).filter(item => item !== layer)
      if (!forward) crossed.reverse()
      for (const key of state.setKeys) {
        const board = state.sets[key]
        if (!board || key === state.activeKey) continue
        const ranges = slideRanges(resolveSlides(board))
        const slide = ranges[slideIndex]
        if (!slide) continue
        const ordered = layersOnSlide(board, slide, ranges)
        const matches = matchingLayoutLayers(source, board)
        const peer = matches.get(layer)
        const reference = crossed.map(item => matches.get(item)).find(item => item && ordered.includes(item))
        if (peer && reference && !peer.locked && !realtime?.isLayerLockedByOther(peer.id)) {
          planOrder(key, ordered, peer, reference)
        }
      }
    }
    if (!changes.length) return
    withCanvasUndo(() => changes.forEach(change => { change.layer.zIndex = change.zIndex }))
    changes.forEach(change => realtime?.sendLayerReorder(change.layer.id, change.key, change.zIndex))
  }

  function moveSlideLayer(id: number, targetId: number) {
    const stack = slideLayers.value.filter(layer => layer.type !== 'audio' || !layer.audioAcrossSlides)
    moveLayerInStack(stack, id, targetId, activeSlides.value.findIndex(slide => slide.id === currentSlide.value?.id))
  }

  function moveLayerToEdge(id: number, front: boolean) {
    const board = state.sets[state.activeKey]
    const layer = activeLayers.value.find(item => item.id === id)
    if (!board || !layer || layer.slideTransitionFor || (layer.type === 'audio' && layer.audioAcrossSlides)) return
    const owner = layerSlideId(board, layer, activeSlides.value)
    const slide = activeSlides.value.find(item => item.id === owner) ?? currentSlide.value
    if (!slide) return
    const stack = layersOnSlide(board, slide, activeSlides.value).filter(item => item.type !== 'audio' || !item.audioAcrossSlides)
    const anchor = front ? stack[0] : stack.at(-1)
    if (anchor) moveLayerInStack(stack, id, anchor.id, activeSlides.value.indexOf(slide))
  }

  function bringToFront(id: number) {
    moveLayerToEdge(id, true)
  }

  function sendToBack(id: number) {
    moveLayerToEdge(id, false)
  }

  const selectedGroup = computed(() => {
    if (!state.selectedGroupId || state.selectedLayerId != null) return null
    return activeLayers.value.find(layer => layer.timelineGroup?.id === state.selectedGroupId)?.timelineGroup ?? null
  })

  function selectGroup(id: string) {
    selectLayer(null)
    state.selectedGroupId = id
  }

  function selectLayer(id: number | null, toggle = false) {
    let selection: number[] = []
    if (toggle && id !== null) {
      let current = state.multiSelectedLayerIds
      if (state.selectedGroupId) {
        current = activeLayers.value.filter(layer => layer.timelineGroup?.id === state.selectedGroupId
          && !layer.locked && !layer.hidden && !['audio', 'bg'].includes(layer.type)).map(layer => layer.id)
      } else if (!current.length && state.selectedLayerId !== null) {
        current = [state.selectedLayerId]
      }
      selection = current.includes(id) ? current.filter(other => other !== id) : [...current, id]
      id = selection.at(-1) ?? null
    }
    state.selectedGroupId = null
    setPrimaryLayer(id, selection)

    // Broadcast selection (acquires/releases soft lock)
    try { useBannerRealtime().sendLayerSelect(id, state.activeKey) } catch {}
  }

  // ── Artboard operations ───────────────

  function setArtboardBackground(color: string) {
    const updates = (state.layoutView === 'all' ? state.setKeys : [state.activeKey]).flatMap((key) => {
      const board = state.sets[key]
      if (!board) return []
      const background = board.layers.filter(layer => layer.type === 'bg').sort((a, b) => a.startTime - b.startTime)[0]
      return board.bgColor === color && (!background || background.bgColor === color) ? [] : [{ key, board, background }]
    })
    if (!updates.length) return
    withCanvasUndo(() => {
      for (const { board, background } of updates) {
        board.bgColor = color
        if (background) background.bgColor = color
      }
    })
    for (const { key, background } of updates) {
      if (background) {
        try { useBannerRealtime().sendLayerUpdate(background.id, key, { bgColor: color }) } catch {}
      }
    }
  }

  function zoomToFitFormat(fmtKey: string, viewport?: { width: number; height: number }, maxScale = 1) {
    const fmt = FORMATS[fmtKey]
    if (typeof window === 'undefined' || !fmt) return
    // Prefer the mounted canvas: sidebars and the timeline can be resized.
    const availW = viewport ? viewport.width - 64 : window.innerWidth - 64 - 256 - 40 - 288
    const availH = viewport ? viewport.height - 104 : window.innerHeight - 64 - 40 - 200
    if (availW <= 0 || availH <= 0) return
    const scale = Math.min(availW / fmt.w, availH / fmt.h) * 0.95
    state.wsScale = Math.max(0.05, Math.min(maxScale, Math.floor(scale * 100) / 100))
  }

  function setActiveArtboard(key: string) {
    if (!state.sets[key]) return
    state.selectedGroupId = null
    setPrimaryLayer(null)
    state.activeKey = key
    if (state.layoutView === 'single') zoomToFitFormat(key)
  }

  function setLayoutView(view: 'all' | 'single', key = state.activeKey) {
    if (!state.sets[key]) return
    setActiveArtboard(key)
    state.layoutView = view
  }

  function addSizeToSet(key: string, duplicateFrom?: string) {
    if (state.sets[key]) {
      setActiveArtboard(key)
      return
    }
    // Proportionally scale from active artboard
    const sourceKey = duplicateFrom ?? state.activeKey
    const source = state.sets[sourceKey]
    const srcFmt = FORMATS[sourceKey]
    const tgtFmt = resolveBannerFormat(key)
    if (!source || !srcFmt || !tgtFmt) return
    FORMATS[key] = tgtFmt

    const srcLayers = source.layers
    const idMap = new Map<number, number>()
    const scaled = srcLayers.map(l => {
      const newId = nextId()
      idMap.set(l.id, newId)
      const n: Layer = { ...JSON.parse(JSON.stringify(l)), id: newId }
      if (duplicateFrom) {
        delete n.linkId
        if (n.timelineGroup) n.timelineGroup.id += `:${key}`
        return n
      }
      const sx = tgtFmt.w / srcFmt.w
      const sy = tgtFmt.h / srcFmt.h
      n.x = Math.round(l.x * sx)
      n.y = Math.round(l.y * sy)
      n.w = Math.round(l.w * sx)
      n.h = Math.round(l.h * sy)
      if (n.keyframes) {
        if (n.keyframes.x) n.keyframes.x = n.keyframes.x.map(frame => ({ ...frame, value: frame.value * sx }))
        if (n.keyframes.y) n.keyframes.y = n.keyframes.y.map(frame => ({ ...frame, value: frame.value * sy }))
      }
      if (n.type === 'bg') { n.w = tgtFmt.w; n.h = tgtFmt.h }
      if (n.fontSize) n.fontSize = Math.max(7, Math.round(n.fontSize * Math.min(sx, sy)))
      // Scale motion path offsets proportionally
      if (n.motionPath?.length) {
        n.motionPath = n.motionPath.map((pt: MotionPathPoint) => ({
          x: Math.round(pt.x * sx),
          y: Math.round(pt.y * sy),
        }))
      }
      return n
    })
    // Remap mask target IDs
    scaled.forEach(n => {
      if (n.isMask && n.maskTargetIds?.length) {
        n.maskTargetIds = n.maskTargetIds.map(oldId => idMap.get(oldId) ?? oldId)
      }
      if (duplicateFrom && n.effectOrigin) {
        const sourceLayerId = idMap.get(n.effectOrigin.sourceLayerId)
        if (sourceLayerId === undefined) delete n.effectOrigin
        else n.effectOrigin.sourceLayerId = sourceLayerId
      }
    })

    state.sets[key] = { ...JSON.parse(JSON.stringify(source)), layers: scaled }
    state.setKeys.push(key)
    setActiveArtboard(key)
    state.isDirty = true
  }

  /** Add a size with pre-built layers (e.g. from AI smart resize) */
  function addSizeWithLayers(key: string, layers: Partial<Layer>[]) {
    if (state.sets[key]) {
      setActiveArtboard(key)
      return
    }
    const format = resolveBannerFormat(key)
    if (!format) return
    FORMATS[key] = format
    const migrated = layers.map(l => migrateLayer({ ...l, id: nextId() }))
    state.sets[key] = { layers: migrated }
    state.setKeys.push(key)
    setActiveArtboard(key)
    state.isDirty = true
  }

  function removeSizeFromSet(key: string) {
    if (state.setKeys.length <= 1) return
    const idx = state.setKeys.indexOf(key)
    if (idx < 0) return
    withCanvasUndo(() => {
      state.setKeys.splice(idx, 1)
      delete state.sets[key]
      if (state.activeKey === key) {
        setActiveArtboard(state.setKeys[Math.max(0, idx - 1)]!)
      }
    })
  }

  function syncAllFromActive() {
    const srcFmt = resolveBannerFormat(state.activeKey)
    if (!srcFmt || state.setKeys.length < 2) return
    withCanvasUndo(() => syncLinkedSizes(srcFmt))
  }

  function syncLinkedSizes(srcFmt: { w: number, h: number }) {
    const srcLayers = state.sets[state.activeKey]?.layers ?? []
    const originalLinks = new Map(srcLayers.map(layer => [layer.id, layer.linkId]))
    for (const layer of srcLayers) layer.linkId ||= `sync:${nextId()}`
    state.setKeys.forEach(key => {
      if (key === state.activeKey) return
      const tgtFmt = resolveBannerFormat(key)
      if (!tgtFmt) return
      const sx = tgtFmt.w / srcFmt.w
      const sy = tgtFmt.h / srcFmt.h
      const idMap = new Map<number, number>()
      const usedIds = new Set<number>()
      const scaled = srcLayers.map(l => {
        const existing = state.sets[key]?.layers?.find(x => !usedIds.has(x.id) && (originalLinks.get(l.id) ? x.linkId === l.linkId : x.type === l.type && x.name === l.name && x.slideId === l.slideId))
        const newId = existing?.id ?? nextId()
        usedIds.add(newId)
        idMap.set(l.id, newId)
        const n: Layer = { ...JSON.parse(JSON.stringify(l)), id: newId }
        n.x = Math.round(l.x * sx)
        n.y = Math.round(l.y * sy)
        n.w = Math.round(l.w * sx)
        n.h = Math.round(l.h * sy)
        if (n.keyframes) {
          if (n.keyframes.x) n.keyframes.x = n.keyframes.x.map(frame => ({ ...frame, value: frame.value * sx }))
          if (n.keyframes.y) n.keyframes.y = n.keyframes.y.map(frame => ({ ...frame, value: frame.value * sy }))
        }
        if (n.type === 'bg') { n.w = tgtFmt.w; n.h = tgtFmt.h }
        if (n.fontSize) n.fontSize = Math.max(7, Math.round(n.fontSize * Math.min(sx, sy)))
        // Scale motion path offsets proportionally
        if (n.motionPath?.length) {
          n.motionPath = n.motionPath.map((pt: MotionPathPoint) => ({
            x: Math.round(pt.x * sx),
            y: Math.round(pt.y * sy),
          }))
        }
        return n
      })
      // Remap mask target IDs
      scaled.forEach(n => {
        if (n.isMask && n.maskTargetIds?.length) {
          n.maskTargetIds = n.maskTargetIds.map(oldId => idMap.get(oldId) ?? oldId)
        }
      })
      state.sets[key] = { ...JSON.parse(JSON.stringify(state.sets[state.activeKey])), layers: scaled }
    })
    state.isDirty = true
  }

  function loadBannerSet(setDef: { keys: string[]; name: string }) {
    const tpl = TEMPLATES[0]
    state.sets = {}
    state.setKeys = []

    setDef.keys.forEach(key => {
      const fmt = FORMATS[key]
      if (!fmt) return
      const layers = tpl.layers(fmt).map(l => migrateLayer({ ...l, id: nextId() }))
      state.sets[key] = { layers }
      state.setKeys.push(key)
    })

    state.activeKey = setDef.keys[0]
    state.selectedGroupId = null
    setPrimaryLayer(null)
    zoomToFitFormat(setDef.keys[0])
    state.isDirty = true
  }

  function loadTemplate(templateId: string) {
    const tpl = TEMPLATES.find(t => t.id === templateId)
    if (!tpl) return

    state.setKeys.forEach(key => {
      const fmt = FORMATS[key]
      if (!fmt) return
      state.sets[key] = {
        layers: tpl.layers(fmt).map(l => migrateLayer({ ...l, id: nextId() })),
      }
    })
    state.selectedGroupId = null
    setPrimaryLayer(null)
    state.isDirty = true
  }

  function loadBrandTemplate(kit: BannerBrandKit, variant: BrandTemplateVariant, vehicleImageUrl?: string | null, dealerName = '') {
    const before = JSON.parse(JSON.stringify(state.sets))
    const beforeAccent = state.accentColor
    const beforeBg = state.bgColor
    state.setKeys.forEach(key => {
      const fmt = FORMATS[key]
      if (!fmt) return
      state.sets[key] = { layers: buildBrandTemplateLayers(kit, fmt, variant, vehicleImageUrl, dealerName).map(layer => migrateLayer({ ...layer, id: nextId() })) }
    })
    state.accentColor = brandColor(kit, 'accent') || state.accentColor
    state.bgColor = state.sets[state.activeKey]?.layers.find(layer => layer.type === 'bg')?.bgColor || state.bgColor
    state.selectedGroupId = null
    setPrimaryLayer(null)
    state.isDirty = true
    pushUndo({
      type: 'applyBrandKit',
      before: { sets: before, accentColor: beforeAccent, bgColor: beforeBg },
      after: { sets: JSON.parse(JSON.stringify(state.sets)), accentColor: state.accentColor, bgColor: state.bgColor }
    })
    try {
      const { loadUsedFonts } = useBannerFonts(() => state.project?.clientId ?? null)
      loadUsedFonts(state.setKeys.flatMap(key => state.sets[key]?.layers || []))
    } catch {}
  }

  // ── Background layer operations ──────
  function addBgLayer(): Layer {
    const fmt = activeFormat.value
    const bgLayers = activeLayers.value.filter(l => l.type === 'bg')
    const bgCount = bgLayers.length
    const lastBg = bgLayers.sort((a, b) => (a.startTime || 0) - (b.startTime || 0)).pop()
    const lastEnd = lastBg?.endTime ?? 3

    const layer = addLayer({
      type: 'bg',
      name: `Background ${bgCount + 1}`,
      bgColor: DEFAULT_BG,
      x: 0,
      y: 0,
      w: fmt?.w || 300,
      h: fmt?.h || 250,
      zIndex: 0,
      opacity: 1,
      locked: true,
      animIn: 'fadeIn' as AnimInType,
      animInDur: 0.5,
      startTime: activeSlides.value.length > 1 ? 0 : bgCount > 0 ? lastEnd - 0.5 : 0,
      endTime: activeSlides.value.length > 1 ? currentSlide.value!.duration : bgCount > 0 ? lastEnd + 2.5 : 3,
    })

    // Don't auto-select bg layers — keep current selection
    if (bgCount > 0) {
      state.selectedGroupId = null
      setPrimaryLayer(null)
    }

    return layer
  }

  // ── Animation clipboard ─────────────
  function copyAnimation() {
    const l = selectedLayer.value
    if (!l) return
    animClipboard.value = {
      animIn: l.animIn,
      animInDur: l.animInDur,
      animInStart: l.animInStart,
      wordPop: l.wordPop ? { ...l.wordPop, ...(l.wordPop.delays ? { delays: [...l.wordPop.delays] } : {}) } : undefined,
      reveal: l.reveal ? { ...l.reveal } : undefined,
      animOutStart: l.animOutStart,
      ease: l.ease || 'power2.out',
      startTime: l.startTime,
      endTime: l.endTime,
      outDur: l.outDur || 0.3,
      animOut: l.animOut || 'fadeOut',
      animOutEase: l.animOutEase || 'power1.in',
    }
  }

  function copyAnimationToSizes() {
    const source = selectedLayer.value
    const sourceBoard = state.sets[state.activeKey]
    if (!source || !sourceBoard || source.type === 'audio' || source.slideTransitionFor) return 0
    const realtime = useBannerRealtime()
    const changes = state.setKeys.filter(key => key !== state.activeKey).flatMap(key => {
      const target = matchingLayoutLayers(sourceBoard, state.sets[key]!).get(source)
      if (!target) return []
      if (target.locked || realtime.isLayerLockedByOther(target.id)) throw new Error('Unlock the matching layers before copying their animation.')
      return [{ key, target, patch: copyLayerMotion(source, target) }]
    })
    if (!changes.length) return 0
    withCanvasUndo(() => changes.forEach(({ target, patch }) => Object.assign(target, patch)))
    changes.forEach(({ key, target, patch }) => realtime.sendLayerUpdate(target.id, key, patch))
    return changes.length
  }

  function copyLayoutAnimations(targetKey: string) {
    const source = state.sets[state.activeKey]
    const target = state.sets[targetKey]
    const sourceFormat = resolveBannerFormat(state.activeKey)
    const targetFormat = resolveBannerFormat(targetKey)
    if (!source || !target || !sourceFormat || !targetFormat || targetKey === state.activeKey) return { copied: 0, skipped: 0 }
    const realtime = useBannerRealtime()
    if (realtime.remoteUsers?.value.length) throw new Error('Try again when the other designer has finished editing this project.')
    const matches = matchingLayoutLayers(source, target)
    const animated = source.layers.filter(hasLayoutAnimation)
    const changes = animated.flatMap(layer => {
      const peer = matches.get(layer)
      if (!peer || peer.locked || realtime.isLayerLockedByOther(peer.id)) return []
      const patch = copyLayerMotion(layer, peer, targetFormat.w / sourceFormat.w, targetFormat.h / sourceFormat.h)
      return [{ peer, patch }]
    })
    if (changes.length) withCanvasUndo(() => changes.forEach(({ peer, patch }) => Object.assign(peer, patch)))
    return { copied: changes.length, skipped: animated.length - changes.length }
  }

  function pasteAnimation() {
    const l = selectedLayer.value
    if (!l || !animClipboard.value) return
    updateLayer(l.id, { ...animClipboard.value, wordPop: l.type === 'text' && !l.textRuns?.length ? animClipboard.value.wordPop : undefined, reveal: ['rect', 'button'].includes(l.type) ? animClipboard.value.reveal : undefined })
  }

  // ── Clipboard ─────────────────────────

  function selectedClipboardLayers() {
    const selected = new Set(state.multiSelectedLayerIds.length ? state.multiSelectedLayerIds : [state.selectedLayerId])
    return activeLayers.value.filter(layer => !layer.slideTransitionFor && (selectedGroup.value
      ? layer.timelineGroup?.id === selectedGroup.value.id : selected.has(layer.id)))
      .sort((a, b) => a.zIndex - b.zIndex)
  }

  function copyLayer(owner: string | null = null) {
    const selected = selectedClipboardLayers()
    if (!selected.length || !state.project) return
    const token = 'xeroflow:banner-layers:' + crypto.randomUUID()
    const layers: Layer[] = JSON.parse(JSON.stringify(selected))
    const slides = activeSlides.value
    for (const layer of layers) {
      const start = slides.find(slide => slide.id === layer.slideId)?.start
      if (start) Object.assign(layer, retimeLayerPresence(layer, layer.startTime - start, layer.endTime - start))
      delete layer.slideId
      delete layer.slideFade
    }
    storeBannerLayers(owner, { token, projectId: state.project.id, format: state.activeKey, grouped: !!selectedGroup.value, layers })
    return token
  }

  function cutLayer(owner: string | null = null) {
    const selected = selectedClipboardLayers()
    if (selected.some(layer => layer.locked || useBannerRealtime().isLayerLockedByOther?.(layer.id))) return
    const token = copyLayer(owner)
    if (token) {
      withCanvasUndo(() => selected.forEach(layer => removeLayer(layer.id)))
      selectLayer(null)
    }
    return token
  }

  function pasteLayer(owner: string | null = null, token?: string) {
    const copied = readBannerLayers(owner, token)
    if (!copied?.layers.length || !state.project || !state.sets[state.activeKey]) return
    const activeKey = state.activeKey
    const keys = state.layoutView === 'all' ? state.setKeys : [activeKey]
    const slideIndex = Math.max(0, activeSlides.value.findIndex(slide => slide.id === currentSlide.value?.id))
    const links = new Map(copied.layers.map(layer => [layer.id, keys.length > 1 ? `paste:${crypto.randomUUID()}` : undefined]))
    const minX = Math.min(...copied.layers.map(layer => layer.x))
    const minY = Math.min(...copied.layers.map(layer => layer.y))
    const added: Array<{ key: string, layer: Layer }> = []
    let pasted: Layer | undefined
    withCanvasUndo(() => {
      for (const key of keys) {
        const board = state.sets[key]
        const ranges = slideRanges(resolveSlides(board))
        const sameCanvas = copied.projectId === state.project?.id && copied.format === key
        const offset = sameCanvas ? 20 : 0
        const format = resolveBannerFormat(key)
        const dx = format && minX + offset >= format.w ? -minX : offset
        const dy = format && minY + offset >= format.h ? -minY : offset
        const ids = new Map(copied.layers.map(layer => [layer.id, nextId()]))
        const groups = new Map<string, string>()
        const isSequence = ranges.length > 1 || !!board.slides?.length
        if (!board.slides?.length && (isSequence || copied.layers.some(layer => layer.type === 'audio' && layer.audioAcrossSlides))) {
          board.slides = resolveSlides(board)
        }
        const slide = isSequence ? ranges[Math.min(slideIndex, ranges.length - 1)] : undefined
        const layers: Layer[] = JSON.parse(JSON.stringify(copied.layers))
        for (const layer of layers) {
          if (layer.timelineGroup) {
            const { id, name } = layer.timelineGroup
            if (!groups.has(id)) groups.set(id, crypto.randomUUID())
            layer.timelineGroup = { id: groups.get(id)!, name }
          }
          if (layer.maskTargetIds) layer.maskTargetIds = layer.maskTargetIds.flatMap(id => ids.has(id) ? [ids.get(id)!] : [])
          if (layer.effectOrigin) {
            const source = ids.get(layer.effectOrigin.sourceLayerId)
            if (source !== undefined) layer.effectOrigin.sourceLayerId = source
            else delete layer.effectOrigin
          }
          delete layer.linkId
          const linkId = links.get(layer.id)
          const inserted = buildInsertedLayer({
            ...layer,
            id: ids.get(layer.id),
            ...(linkId ? { linkId } : {}),
            name: layer.name + ' paste',
            x: layer.x + dx,
            y: layer.y + dy
          }, board.layers, ranges, slide)
          board.layers.push(inserted)
          added.push({ key, layer: inserted })
          if (key === activeKey) pasted = inserted
        }
        if (key === activeKey) {
          if (copied.grouped && groups.size === 1) selectGroup([...groups.values()][0]!)
          else {
            state.selectedGroupId = null
            setPrimaryLayer(pasted!.id, [...ids.values()])
          }
        }
      }
    })
    for (const { key, layer } of added) {
      try { useBannerRealtime().sendLayerAdd(layer, key) } catch {}
    }
    return pasted
  }

  // ── Undo / Redo ───────────────────────

  function undo() {
    const action = undoStack.value.pop()
    if (!action) return
    redoStack.value.push(action)
    state.isDirty = true

    if (action.type === 'assistantCanvas') {
      restoreCanvasData(action.before.canvasData)
      if (state.sets[action.before.activeKey]) state.activeKey = action.before.activeKey
    } else if (action.type === 'addLayer' && action.after) {
      const layers = state.sets[action.formatKey || state.activeKey]?.layers
      if (layers) {
        const idx = layers.findIndex(l => l.id === action.after.id)
        if (idx >= 0) layers.splice(idx, 1)
      }
    } else if (action.type === 'removeLayer' && action.before) {
      state.sets[action.formatKey || state.activeKey]?.layers.push(action.before)
    } else if (action.type === 'updateLayer' && action.before) {
      const layer = state.sets[action.formatKey || state.activeKey]?.layers.find(l => l.id === action.before.id)
      if (layer) Object.assign(layer, action.before)
    } else if (action.type === 'applyBrandKit' && action.before) {
      // Restore all artboard states and global colors
      state.sets = JSON.parse(JSON.stringify(action.before.sets))
      state.accentColor = action.before.accentColor
      state.bgColor = action.before.bgColor
    }
  }

  function redo() {
    const action = redoStack.value.pop()
    if (!action) return
    undoStack.value.push(action)
    state.isDirty = true

    if (action.type === 'assistantCanvas') {
      restoreCanvasData(action.after.canvasData)
      if (state.sets[action.after.activeKey]) state.activeKey = action.after.activeKey
    } else if (action.type === 'addLayer' && action.after) {
      state.sets[action.formatKey || state.activeKey]?.layers.push(action.after)
    } else if (action.type === 'removeLayer' && action.before) {
      const layers = state.sets[action.formatKey || state.activeKey]?.layers
      if (layers) {
        const idx = layers.findIndex(l => l.id === action.before.id)
        if (idx >= 0) layers.splice(idx, 1)
      }
    } else if (action.type === 'updateLayer' && action.after) {
      const layer = state.sets[action.formatKey || state.activeKey]?.layers.find(l => l.id === action.after.id)
      if (layer) Object.assign(layer, action.after)
    } else if (action.type === 'applyBrandKit' && action.after) {
      state.sets = JSON.parse(JSON.stringify(action.after.sets))
      state.accentColor = action.after.accentColor
      state.bgColor = action.after.bgColor
    }
  }

  // ── Project I/O ───────────────────────

  function loadProject(project: BannerProject) {
    projectEpoch++
    undoStack.value = []
    redoStack.value = []
    animClipboard.value = null
    state.project = project
    state.layoutView = 'all'
    state.sets = JSON.parse(JSON.stringify(project.canvasData || {}))
    state.setKeys = Object.keys(state.sets)
    loadProjectFormats(state.setKeys)
    state.activeKey = state.setKeys[0] || ''
    state.wsScale = 1
    zoomToFitFormat(state.activeKey)
    state.selectedGroupId = null
    setPrimaryLayer(null)
    state.isDirty = false
    // Migrate all layers
    state.setKeys.forEach(key => {
      state.sets[key].layers = state.sets[key].layers.map(l => migrateLayer(l))
    })
    // Reset uid to be higher than any existing layer
    const maxId = state.setKeys.reduce((max, key) => {
      const layerMax = state.sets[key].layers.reduce((m, l) => Math.max(m, l.id), 0)
      return Math.max(max, layerMax)
    }, 0)
    _uid = maxId + 1
  }

  function setProofPosterTime(time?: number) {
    if (time !== undefined && !Number.isFinite(time)) return
    const keys = state.layoutView === 'all' ? state.setKeys : [state.activeKey]
    withCanvasUndo(() => {
      for (const key of keys) {
        const board = state.sets[key]
        if (!board) continue
        if (time === undefined) delete board.posterTime
        else board.posterTime = bannerPosterTime(resolveSlides(board).reduce((sum, slide) => sum + slide.duration, 0), time)
      }
    })
  }

  function getCanvasData(): Record<string, ArtboardState> {
    return JSON.parse(JSON.stringify(state.sets))
  }

  function restoreCanvasData(canvasData: Record<string, ArtboardState>) {
    state.sets = JSON.parse(JSON.stringify(canvasData || {}))
    state.setKeys = Object.keys(state.sets)
    loadProjectFormats(state.setKeys)
    state.activeKey = state.setKeys[0] || ''
    state.selectedGroupId = null
    setPrimaryLayer(null)
    state.isDirty = true
    // Migrate all layers
    state.setKeys.forEach(key => {
      state.sets[key].layers = state.sets[key].layers.map(l => migrateLayer(l))
    })
    // Reset uid
    const maxId = state.setKeys.reduce((max, key) => {
      const layerMax = state.sets[key].layers.reduce((m, l) => Math.max(m, l.id), 0)
      return Math.max(max, layerMax)
    }, 0)
    _uid = maxId + 1
  }

  function applyAssistantCanvas(canvasData: Record<string, ArtboardState>) {
    const before = { canvasData: getCanvasData(), activeKey: state.activeKey }
    restoreCanvasData(canvasData)
    if (state.sets[before.activeKey]) state.activeKey = before.activeKey
    pushUndo({ type: 'assistantCanvas', before, after: { canvasData: getCanvasData(), activeKey: state.activeKey } })
  }

  /** Treat related layer changes as one reversible canvas edit. */
  function withCanvasUndo(change: () => void) {
    const before = { canvasData: getCanvasData(), activeKey: state.activeKey }
    const previousActions = undoStack.value.slice()
    change()
    undoStack.value = previousActions
    pushUndo({ type: 'assistantCanvas', before, after: { canvasData: getCanvasData(), activeKey: state.activeKey } })
  }

  // Only recover explicit font validation failures. All retries go through the
  // same server validation, including the destination client's access checks.
  async function writeCanvas<T>(write: (canvas: Record<string, ArtboardState>) => Promise<T>) {
    const project = state.project
    const epoch = projectEpoch
    const clientId = project?.clientId
    let canvas = getCanvasData()
    let snapshot = JSON.stringify(canvas)
    try {
      const result = await write(canvas)
      return { result, snapshot }
    } catch (error) {
      if (apiErrorStatus(error) !== 400 || ![
        'Invalid font asset reference',
        'Font asset does not match the project client, family or weight'
      ].includes(apiErrorDescription(error))) throw error

      const fonts = await $fetch<CustomFont[]>('/api/agency/banner-studio/fonts', {
        query: { clientId: clientId || '__agency__' }
      })
      // Never replace a newer edit or carry a repair across a project switch.
      if (epoch !== projectEpoch || project !== state.project || state.project?.clientId !== clientId
        || JSON.stringify(state.sets) !== snapshot) throw error
      const changed = new Set<string>()
      for (const target of bannerFontTargets(Object.values(state.sets).flatMap(board => board.layers ?? []))) {
        if (target.fontAssetId === undefined) continue
        const matches = fonts.filter(font => (font.clientId === null || font.clientId === clientId)
          && font.name === target.fontFamily && parseBannerFontTags(font.tags).weight === (target.fontWeight ?? 400))
        if (matches.some(font => font.id.toLowerCase() === String(target.fontAssetId).toLowerCase())) continue
        // Preserve family and weight. Without a unique match use the existing
        // family-only font path, never a source client's file or URL.
        if (matches.length === 1) target.fontAssetId = matches[0]!.id
        else delete target.fontAssetId
        changed.add(target.fontFamily || 'Unnamed font')
      }
      if (!changed.size) throw error
      state.recoveredFonts = [...changed]
      canvas = getCanvasData()
      snapshot = JSON.stringify(canvas)
      const result = await write(canvas)
      return { result, snapshot }
    }
  }

  async function saveProject(): Promise<void> {
    // Serialize saves so a slower older request cannot overwrite a newer one.
    if (pendingSave) {
      await pendingSave
      if (state.isDirty) return saveProject()
      return
    }
    if (!state.project?.id) return
    const projectId = state.project.id
    const epoch = projectEpoch
    const name = state.project.name
    state.isSaving = true
    const operation = (async () => {
      const { snapshot } = await writeCanvas(canvasData => $fetch(`/api/agency/banner-studio/projects/${projectId}`, {
        method: 'PATCH', body: { canvasData, name }
      }))
      await $fetch(`/api/agency/banner-studio/projects/${projectId}/snapshot`, { method: 'POST' })
      if (epoch === projectEpoch && state.project?.id === projectId) {
        state.isDirty = JSON.stringify(getCanvasData()) !== snapshot || state.project.name !== name
      }
    })()
    pendingSave = operation
    try {
      await operation
    } catch (error) {
      if (epoch === projectEpoch && state.project?.id === projectId) state.isDirty = true
      throw error
    } finally {
      if (pendingSave === operation) pendingSave = null
      state.isSaving = false
    }
  }

  // ── Brand Kit application ─────────────
  /**
   * Apply a brand kit across every artboard. Role-based:
   *   primary   → headline text colour (largest text layer per artboard)
   *   secondary → other text layers
   *   reviewed CTA profile → button fill, text, corners, case and font when available
   *   accent    → fallback button background when there is no reviewed profile
   *   background→ artboard + bg layers
   *   heading font → headlines; body font → other text and reviewed CTA defaults
   *   logo      → replaces image layers flagged/named as logo; inserts one top-left if none
   * Fully undoable as a single step.
   */
  function applyBrandKit(kit: BannerBrandKit, opts: { insertLogo?: boolean } = {}) {
    const before = JSON.parse(JSON.stringify(state.sets))
    const beforeAccent = state.accentColor
    const beforeBg = state.bgColor

    const primary = brandColor(kit, 'primary')
    const secondary = brandColor(kit, 'secondary')
    const accent = brandColor(kit, 'accent')
    const background = brandColor(kit, 'background')
    const text = brandColor(kit, 'text')
    const headingFont = brandFont(kit, 'heading')
    const bodyFont = brandFont(kit, 'body')
    const logo = kit.logos.find(l => (isDarkColor(background) ? l.variant !== 'light' : l.variant !== 'dark')) || kit.logos[0]

    if (accent) state.accentColor = accent
    if (background) state.bgColor = background

    state.setKeys.forEach((key) => {
      const artboard = state.sets[key]
      if (!artboard) return
      if (background) artboard.bgColor = background

      const textLayers = artboard.layers.filter(l => l.type === 'text')
      const headline = textLayers.length
        ? textLayers.reduce((a, b) => ((b.fontSize || 0) > (a.fontSize || 0) ? b : a))
        : null

      let logoApplied = false
      artboard.layers.forEach((layer) => {
        if (layer.slideTransitionFor) {
          layer.fillColor = artboard.bgColor || state.bgColor
          return
        }
        if (layer.type === 'bg' && background) layer.bgColor = background
        if (layer.type === 'text') {
          const isHeadline = layer === headline
          if (isHeadline && primary) layer.color = primary
          else if (!isHeadline && (secondary || text)) layer.color = (secondary || text)!
          const f = isHeadline ? headingFont : bodyFont
          if (f) Object.assign(layer, brandFontSelection(f))
        }
        if (layer.type === 'button') Object.assign(layer, brandButtonStyle(kit, layer.brandButtonVariant || 'primary'))
        if (logo && isLogoLayer(layer)) {
          layer.src = logo.url
          layer.isLogo = true
          layer.fit = layer.fit || 'contain'
          logoApplied = true
        }
      })

      if (logo && !logoApplied && opts.insertLogo !== false) {
        const fmt = FORMATS[key]
        const w = fmt ? Math.round(Math.min(fmt.w * 0.3, 160)) : 120
        const h = Math.round(w * 0.4)
        const top = Math.max(...artboard.layers.map(l => l.zIndex), 0) + 1
        artboard.layers.push(migrateLayer({
          id: nextId(),
          type: 'image',
          name: `${kit.name} logo`,
          isLogo: true,
          src: logo.url,
          fit: 'contain',
          x: 12, y: 12, w, h,
          zIndex: top, opacity: 1,
        } as Partial<Layer>))
      }
    })

    state.isDirty = true
    pushUndo({
      type: 'applyBrandKit',
      before: { sets: before, accentColor: beforeAccent, bgColor: beforeBg },
      after: { sets: JSON.parse(JSON.stringify(state.sets)), accentColor: state.accentColor, bgColor: state.bgColor },
    })

    // Make sure the kit's fonts are actually loaded so the canvas re-renders with them
    try {
      const { loadUsedFonts } = useBannerFonts(() => state.project?.clientId ?? null)
      loadUsedFonts(state.setKeys.flatMap(key => state.sets[key]?.layers || []))
    } catch {}
  }

  // ── Mask operations ─────────────────
  function toggleMask(layerId: number) {
    const layer = activeLayers.value.find(l => l.id === layerId)
    if (!layer) return
    if (layer.isMask) {
      // Disable mask
      updateLayer(layerId, { isMask: undefined, maskShape: undefined, maskTargetIds: undefined, maskInvert: undefined } as any)
    } else {
      // Enable mask — auto-select layers below (lower zIndex, excluding bg/audio/other masks)
      const targets = activeLayers.value
        .filter(l => l.id !== layerId && l.zIndex < layer.zIndex && l.type !== 'bg' && l.type !== 'audio' && !l.isMask)
        .map(l => l.id)
      updateLayer(layerId, { isMask: true, maskShape: 'rect', maskTargetIds: targets, maskInvert: false })
    }
  }

  function setMaskTargets(maskLayerId: number, targetIds: number[]) {
    updateLayer(maskLayerId, { maskTargetIds: targetIds })
  }

  // ── Motion path operations ────────────

  function toggleMotionPath(layerId: number) {
    const layer = activeLayers.value.find(l => l.id === layerId)
    if (!layer) return
    if (layer.motionPath?.length) {
      // Disable
      updateLayer(layerId, {
        motionPath: undefined,
        motionPathCurviness: undefined,
        motionPathAutoRotate: undefined,
        motionPathTweens: undefined,
      } as any)
    } else {
      // Enable — convert existing x/y keyframes to path points if available
      let points: MotionPathPoint[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }]
      if (layer.keyframes?.x?.length && layer.keyframes?.y?.length) {
        const xKfs = [...layer.keyframes.x].sort((a, b) => a.time - b.time)
        const yKfs = [...layer.keyframes.y].sort((a, b) => a.time - b.time)
        // Pair by index (simplest approach)
        const len = Math.min(xKfs.length, yKfs.length)
        points = []
        for (let i = 0; i < len; i++) {
          points.push({ x: xKfs[i].value, y: yKfs[i].value })
        }
        if (points.length < 2) points = [{ x: 0, y: 0 }, { x: 0, y: 0 }]
      }
      updateLayer(layerId, {
        motionPath: points,
        motionPathCurviness: 1,
      })
    }
  }

  function addPathPoint(layerId: number, x: number, y: number, insertIndex?: number) {
    const layer = activeLayers.value.find(l => l.id === layerId)
    if (!layer?.motionPath) return
    const path = [...layer.motionPath]
    const pt: MotionPathPoint = { x, y }
    if (insertIndex !== undefined && insertIndex >= 0 && insertIndex <= path.length) {
      path.splice(insertIndex, 0, pt)
    } else {
      // Insert before last point
      path.splice(Math.max(0, path.length - 1), 0, pt)
    }
    updateLayer(layerId, { motionPath: path })
  }

  function updatePathPoint(layerId: number, pointIndex: number, x: number, y: number) {
    const layer = activeLayers.value.find(l => l.id === layerId)
    if (!layer?.motionPath?.[pointIndex]) return
    const path = [...layer.motionPath]
    path[pointIndex] = { x, y }
    updateLayer(layerId, { motionPath: path })
  }

  function removePathPoint(layerId: number, pointIndex: number) {
    const layer = activeLayers.value.find(l => l.id === layerId)
    if (!layer?.motionPath || layer.motionPath.length <= 2) return
    const path = [...layer.motionPath]
    path.splice(pointIndex, 1)
    updateLayer(layerId, { motionPath: path })
  }

  // ── Motion path tween operations ──────

  /** Get resolved tweens — returns existing tweens or a default spanning the full presence */
  function getMotionPathTweens(layer: Layer): MotionPathTween[] {
    if (layer.motionPathTweens?.length) return layer.motionPathTweens
    const start = layer.startTime || 0
    const end = layer.endTime || (start + 3)
    return [{ startTime: start, endTime: end, pathStart: 0, pathEnd: 1, ease: 'power2.inOut' }]
  }

  function addMotionPathTween(layerId: number) {
    const layer = activeLayers.value.find(l => l.id === layerId)
    if (!layer?.motionPath?.length) return
    const tweens = [...getMotionPathTweens(layer)]
    const last = tweens[tweens.length - 1]
    const end = layer.endTime || ((layer.startTime || 0) + 3)
    const gap = end - last.endTime
    if (gap >= 0.2) {
      // Free time after the last tween: append there, covering the remaining path
      const newEnd = Math.min(last.endTime + 1, end)
      tweens.push({ startTime: last.endTime, endTime: newEnd, pathStart: last.pathEnd, pathEnd: 1, ease: 'power2.inOut' })
    } else {
      // No room: split the last tween in half (time + path), like inserting a keyframe mid-tween
      const midTime = Math.round((last.startTime + last.endTime) / 2 * 20) / 20
      const midPath = (last.pathStart + last.pathEnd) / 2
      if (midTime - last.startTime < 0.05) return
      tweens[tweens.length - 1] = { ...last, endTime: midTime, pathEnd: midPath }
      tweens.push({ startTime: midTime, endTime: last.endTime, pathStart: midPath, pathEnd: last.pathEnd, ease: last.ease || 'power2.inOut' })
    }
    updateLayer(layerId, { motionPathTweens: tweens } as any)
  }

  function updateMotionPathTween(layerId: number, tweenIndex: number, updates: Partial<MotionPathTween>) {
    const layer = activeLayers.value.find(l => l.id === layerId)
    if (!layer?.motionPath?.length) return
    const tweens = [...getMotionPathTweens(layer)]
    if (!tweens[tweenIndex]) return
    tweens[tweenIndex] = { ...tweens[tweenIndex], ...updates }
    updateLayer(layerId, { motionPathTweens: tweens } as any)
  }

  function removeMotionPathTween(layerId: number, tweenIndex: number) {
    const layer = activeLayers.value.find(l => l.id === layerId)
    if (!layer?.motionPathTweens || layer.motionPathTweens.length <= 1) return
    const tweens = [...layer.motionPathTweens]
    tweens.splice(tweenIndex, 1)
    updateLayer(layerId, { motionPathTweens: tweens } as any)
  }

  // ── Alignment operations ─────────────
  type AlignDir = 'left' | 'center-h' | 'right' | 'top' | 'center-v' | 'bottom'

  function alignLayers(direction: AlignDir, layerIds?: number[]) {
    const ids = layerIds?.length ? layerIds : (state.selectedLayerId ? [state.selectedLayerId] : [])
    if (!ids.length) return
    const fmt = FORMATS[state.activeKey]
    if (!fmt) return
    const layers = activeLayers.value.filter(l => ids.includes(l.id))

    layers.forEach(l => {
      let props: Partial<Layer> = {}
      switch (direction) {
        case 'left': props = { x: 0 }; break
        case 'center-h': props = { x: Math.round((fmt.w - l.w) / 2) }; break
        case 'right': props = { x: fmt.w - l.w }; break
        case 'top': props = { y: 0 }; break
        case 'center-v': props = { y: Math.round((fmt.h - l.h) / 2) }; break
        case 'bottom': props = { y: fmt.h - l.h }; break
      }
      updateLayer(l.id, props)
    })
  }

  type DistDir = 'horizontal' | 'vertical'

  function distributeLayers(direction: DistDir, layerIds: number[]) {
    if (layerIds.length < 3) return
    const layers = activeLayers.value
      .filter(l => layerIds.includes(l.id))
      .sort((a, b) => direction === 'horizontal' ? a.x - b.x : a.y - b.y)

    if (direction === 'horizontal') {
      const first = layers[0].x
      const last = layers[layers.length - 1].x + layers[layers.length - 1].w
      const totalItemWidth = layers.reduce((sum, l) => sum + l.w, 0)
      const gap = (last - first - totalItemWidth) / (layers.length - 1)
      let cx = first
      layers.forEach(l => {
        updateLayer(l.id, { x: Math.round(cx) })
        cx += l.w + gap
      })
    } else {
      const first = layers[0].y
      const last = layers[layers.length - 1].y + layers[layers.length - 1].h
      const totalItemHeight = layers.reduce((sum, l) => sum + l.h, 0)
      const gap = (last - first - totalItemHeight) / (layers.length - 1)
      let cy = first
      layers.forEach(l => {
        updateLayer(l.id, { y: Math.round(cy) })
        cy += l.h + gap
      })
    }
  }

  type MatchDir = 'width' | 'height' | 'both'

  function matchSize(direction: MatchDir, layerIds: number[]) {
    if (layerIds.length < 2) return
    const source = activeLayers.value.find(l => l.id === layerIds[0])
    if (!source) return
    layerIds.slice(1).forEach(id => {
      const props: Partial<Layer> = {}
      if (direction === 'width' || direction === 'both') props.w = source.w
      if (direction === 'height' || direction === 'both') props.h = source.h
      updateLayer(id, props)
    })
  }

  function initDefault() {
    // A new route must never keep the previous project's singleton identity.
    loadProject({ name: 'Untitled Banner', canvasData: {} } as BannerProject)
    const defaultSet = { keys: ['mrec'], name: 'Default' }
    loadBannerSet(defaultSet)
    // Apply first template
    loadTemplate('automotive')
    undoStack.value = []
    redoStack.value = []
    state.isDirty = false
    // Auto-zoom to fit the default artboard
    zoomToFitFormat(state.activeKey)
  }

  return {
    state,
    // Computed
    activeLayers,
    activeFormat,
    selectedLayer,
    allFormats,
    activeSlides,
    slideLayers,
    moveSlideLayer,
    currentSlide,
    changeSlides,
    setLayerSlide,
    canUndo,
    canRedo,
    // Layer ops
    addLayer,
    addMotorStackImageToAllLayouts,
    addMediaToLayouts,
    addLibraryShape,
    addTextToLayouts,
    setArtboardBackground,
    addBrandLogoToAllLayouts,
    addMotorStackOfferToAllLayouts,
    addLayerSet,
    addBrandGuideButton,
    removeLayer,
    duplicateLayer,
    updateLayer,
    replaceBackgroundImage,
    bringToFront,
    sendToBack,
    selectLayer,
    selectGroup,
    selectedGroup,
    // Artboard ops
    setActiveArtboard,
    setLayoutView,
    zoomToFitFormat,
    addSizeToSet,
    addSizeWithLayers,
    removeSizeFromSet,
    syncAllFromActive,
    loadBannerSet,
    loadTemplate,
    loadBrandTemplate,
    // Background
    addBgLayer,
    // Animation clipboard
    copyAnimation,
    pasteAnimation,
    copyAnimationToSizes,
    copyLayoutAnimations,
    animClipboard,
    // Clipboard
    copyLayer,
    cutLayer,
    pasteLayer,
    // Undo/Redo
    undo,
    redo,
    // Project I/O
    loadProject,
    getCanvasData,
    writeCanvas,
    setProofPosterTime,
    restoreCanvasData,
    applyAssistantCanvas,
    withCanvasUndo,
    saveProject,
    initDefault,
    nextId,
    // Brand kit
    applyBrandKit,
    // Alignment
    alignLayers,
    distributeLayers,
    matchSize,
    // Mask
    toggleMask,
    setMaskTargets,
    // Motion path
    toggleMotionPath,
    addPathPoint,
    updatePathPoint,
    removePathPoint,
    // Motion path tweens
    getMotionPathTweens,
    addMotionPathTween,
    updateMotionPathTween,
    removeMotionPathTween,
  }
}
