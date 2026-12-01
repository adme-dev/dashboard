import type { Layer } from '../app/types/banner-studio'

/** Give exported audio its own media clock while keeping captured video seekable and silent. */
export function bannerLayersWithVideoAudio(layers: Layer[]) {
  let audioId = Math.min(0, ...layers.map(layer => layer.id))
  const soundtrack: (Layer & { audioVideoSource: true })[] = []
  for (const layer of layers) {
    if (layer.type !== 'video' && !(layer.type === 'bg' && layer.srcType === 'video')) continue
    if (!layer.src || layer.hidden || !Number.isFinite(layer.videoVolume) || layer.videoVolume! <= 0) continue
    soundtrack.push({
      id: --audioId, name: layer.name, type: 'audio', src: layer.src,
      x: 0, y: 0, w: 0, h: 0, zIndex: layer.zIndex, opacity: 1, animIn: 'none', animInDur: 0,
      startTime: layer.startTime, endTime: layer.endTime, mediaStart: layer.mediaStart, mediaEnd: layer.mediaEnd,
      loopAudio: layer.mediaLoop, volume: Math.min(1, layer.videoVolume!), audioVideoSource: true
    })
  }
  return [...layers, ...soundtrack]
}
