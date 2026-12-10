import type { ArtboardState, Layer } from '~/types/banner-studio'
import { layerSlideId, resolveSlides, slideRanges } from './banner-slides'
import { retimeLayerPresence } from './banner-timeline-edit'

/** Older layouts can match by name and type when there is one candidate in the corresponding slide. */
export function matchingLayoutLayers(source: ArtboardState, destination: ArtboardState): Map<Layer, Layer> {
  function index(board: ArtboardState) {
    const slides = slideRanges(resolveSlides(board))
    const names = new Map<string, Layer[]>()
    const links = new Map<string, Layer[]>()
    const nameKeys = new Map<Layer, string>()
    for (const layer of board.layers) {
      if (layer.slideTransitionFor) continue
      const owner = layerSlideId(board, layer, slides)
      const name = JSON.stringify([layer.type, layer.name, slides.findIndex(slide => slide.id === owner)])
      nameKeys.set(layer, name)
      names.set(name, [...(names.get(name) || []), layer])
      if (layer.linkId) {
        const link = JSON.stringify([layer.type, layer.linkId])
        links.set(link, [...(links.get(link) || []), layer])
      }
    }
    return { names, links, nameKeys }
  }

  const from = index(source)
  const to = index(destination)
  const matches = new Map<Layer, Layer>()
  for (const [layer, name] of from.nameKeys) {
    if (layer.linkId) {
      const link = JSON.stringify([layer.type, layer.linkId])
      const linked = to.links.get(link)
      if (linked?.length) {
        if (linked.length === 1 && from.links.get(link)?.length === 1) matches.set(layer, linked[0]!)
        continue
      }
    }
    const candidates = to.names.get(name)
    const peer = candidates?.[0]
    if (from.names.get(name)?.length === 1 && candidates?.length === 1 && peer && (!layer.linkId || !peer.linkId)) {
      matches.set(layer, peer)
    }
  }

  // A fallback match may encounter a peer already claimed by a source with an explicit link.
  const counts = new Map<Layer, number>()
  for (const peer of matches.values()) counts.set(peer, (counts.get(peer) || 0) + 1)
  for (const [layer, peer] of matches) {
    if (counts.get(peer) === 1) continue
    if (!layer.linkId || layer.linkId !== peer.linkId) matches.delete(layer)
  }
  return matches
}

export function hasLayoutAnimation(layer: Layer): boolean {
  return layer.type !== 'audio' && !layer.slideTransitionFor && (
    (layer.animIn !== 'none' && layer.animInDur > 0)
    || (layer.animOut !== 'none' && (layer.outDur ?? 0) > 0)
    || Object.values(layer.keyframes || {}).some(frames => frames?.length)
    || (layer.motionPath?.length ?? 0) > 1
    || !!(layer.wordPop || layer.reveal || layer.textSweep || layer.textTracking)
  )
}

export function copyLayerMotion(source: Layer, target: Layer, scaleX = 1, scaleY = 1): Partial<Layer> {
  const animation = { ...source, ...retimeLayerPresence(source, target.startTime, target.endTime) }
  const fields = ['animIn', 'animOut', 'ease', 'animOutEase', 'animInStart', 'animInDur', 'animOutStart', 'outDur',
    'dur', 'wordPop', 'reveal', 'keyframes', 'animationClips', 'motionPath', 'motionPathTweens', 'motionPathCurviness', 'motionPathAutoRotate'] as const
  const patch = Object.fromEntries(fields.map(field => [field, animation[field] == null ? undefined : JSON.parse(JSON.stringify(animation[field]))])) as Partial<Layer>
  if (patch.keyframes?.x) patch.keyframes.x.forEach(frame => { frame.value *= scaleX })
  if (patch.keyframes?.y) patch.keyframes.y.forEach(frame => { frame.value *= scaleY })
  if (patch.motionPath) patch.motionPath = patch.motionPath.map(point => ({ x: point.x * scaleX, y: point.y * scaleY }))
  if (target.type === 'text' && target.textRuns?.length) patch.wordPop = undefined

  const ratio = (target.endTime - target.startTime) / Math.max(0.001, source.endTime - source.startTime)
  const targetTime = (time: number) => target.startTime + (time - source.startTime) * ratio
  const sweep = source.textSweep
  const tracking = source.textTracking
  patch.textSweep = sweep && { ...sweep, at: targetTime(sweep.at), duration: sweep.duration * ratio }
  patch.textTracking = tracking && { ...tracking, at: targetTime(tracking.at), duration: tracking.duration * ratio, width: tracking.width * scaleX }
  patch.opacityTrackSource = undefined
  return patch
}
