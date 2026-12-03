import { applyTimelineEntrance } from '~/utils/banner-timeline-presets'
import { addEndAnimation } from '~/utils/banner-timeline-edit'
import type { AnimInType, AnimOutType, Layer } from '~/types/banner-studio'
import { retimeLayerPresence } from '~/utils/banner-timeline-edit'
import { layerSlideId, resolveSlides, slideRanges } from '~/utils/banner-slides'

export function useBannerTimelineGroups() {
  const { state, activeLayers, withCanvasUndo } = useBannerStudio()
  const realtime = useBannerRealtime()
  const editable = (layers: Layer[]) => layers.length > 0 && layers.every(layer => !layer.locked && !layer.slideTransitionFor && !realtime.isLayerLockedByOther(layer.id))
  function apply(layers: Layer[], changes: Partial<Layer>[]) {
    if (!editable(layers)) return false
    withCanvasUndo(() => layers.forEach((layer, index) => Object.assign(layer, changes[index])))
    layers.forEach((layer, index) => {
      try {
        realtime.sendLayerUpdate?.(layer.id, state.activeKey, changes[index])
      } catch { /* Local edits remain available offline. */ }
    })
    return true
  }
  function groupLayers(ids: number[]) {
    const layers = activeLayers.value.filter(layer => ids.includes(layer.id))
    if (layers.length < 2 || !editable(layers) || layers.some(layer => layer.type === 'audio' && layer.audioAcrossSlides)) return null
    const id = crypto.randomUUID()
    const names = new Set(activeLayers.value.map(layer => layer.timelineGroup?.name))
    let number = 1
    while (names.has(`Group ${number}`)) number++
    apply(layers, layers.map(() => ({ timelineGroup: { id, name: `Group ${number}` } })))
    return id
  }
  function ungroupLayers(id: string) {
    const layers = activeLayers.value.filter(layer => layer.timelineGroup?.id === id)
    return apply(layers, layers.map(() => ({ timelineGroup: null })))
  }
  function moveGroup(id: string, seconds: number) {
    const layers = activeLayers.value.filter(layer => layer.timelineGroup?.id === id)
    return moveSelectionTiming(layers, seconds)
  }
  function moveSelectionTiming(layers: Layer[], seconds: number) {
    if (!editable(layers) || !Number.isFinite(seconds) || !seconds) return false
    const board = state.sets[state.activeKey]
    const slides = slideRanges(resolveSlides(board))
    const limits = layers.map((layer) => {
      const slide = layer.audioAcrossSlides ? undefined : slides.find(slide => slide.id === layerSlideId(board, layer))
      return { min: (slide?.start ?? 0) - layer.startTime, max: (slide?.end ?? state.duration) - layer.endTime }
    })
    const delta = Math.max(Math.max(...limits.map(limit => limit.min)), Math.min(Math.min(...limits.map(limit => limit.max)), seconds))
    if (!delta) return false
    return apply(layers, layers.map(layer => retimeLayerPresence(layer, layer.startTime + delta, layer.endTime + delta)))
  }
  function renameGroup(id: string, value: string) {
    const name = value.trim()
    const members = activeLayers.value.filter(layer => layer.timelineGroup?.id === id)
    if (!name || members.every(layer => layer.timelineGroup?.name === name)) return false
    return apply(members, members.map(() => ({ timelineGroup: { id, name } })))
  }

  function translateGroup(id: string, dx: number, dy: number) {
    return translateSelection(activeLayers.value.filter(layer => layer.timelineGroup?.id === id), dx, dy)
  }

  function translateSelection(members: Layer[], dx: number, dy: number) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return false
    return apply(members, members.map(layer => ({ x: layer.x + dx, y: layer.y + dy })))
  }

  function resizeSelection(layers: Layer[], factor: number) {
    if (!editable(layers) || !Number.isFinite(factor) || factor < 0.01 || factor > 10 || factor === 1) return false
    const left = Math.min(...layers.map(layer => layer.x))
    const top = Math.min(...layers.map(layer => layer.y))
    const changes = layers.map(layer => {
      const change: Partial<Layer> = {
        x: Math.round(left + (layer.x - left) * factor), y: Math.round(top + (layer.y - top) * factor),
        w: Math.max(1, Math.round(layer.w * factor)), h: Math.max(1, Math.round(layer.h * factor))
      }
      for (const key of ['fontSize', 'lineBoxFontSize', 'borderRadius', 'borderWidth'] as const) {
        if (layer[key] !== undefined) change[key] = layer[key]! * factor
      }
      if (layer.cornerRadii) change.cornerRadii = layer.cornerRadii.map(value => value * factor) as Layer['cornerRadii']
      if (layer.motionPath) change.motionPath = layer.motionPath.map(point => ({ x: point.x * factor, y: point.y * factor }))
      if (layer.keyframes) {
        change.keyframes = { ...layer.keyframes }
        for (const axis of ['x', 'y'] as const) {
          if (layer.keyframes[axis]) change.keyframes[axis] = layer.keyframes[axis]!.map(frame => ({ ...frame, value: frame.value * factor }))
        }
      }
      return change
    })
    return apply(layers, changes)
  }

  function animateSelection(layers: Layer[], direction: 'in' | 'out', preset: string) {
    const changes = layers.map(layer => direction === 'in'
      ? applyTimelineEntrance(layer, preset as AnimInType)
      : addEndAnimation(layer, preset as AnimOutType))
    return changes.every(change => Object.keys(change).length) && apply(layers, changes)
  }

  return { translateSelection, moveSelectionTiming, resizeSelection, animateSelection, groupLayers, ungroupLayers, moveGroup, translateGroup, renameGroup, canEditGroup: editable }
}
