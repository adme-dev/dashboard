import { isBannerInlineTextColor } from '~~/shared/bannerTextColor.mjs'

export type BannerGradient = {
  type: 'linear' | 'radial'
  angle: number
  radialShape?: 'circle' | 'ellipse'
  stops: { color: string, position: number }[]
}

export function readBannerGradient(fill: string): BannerGradient | null {
  const match = /^(linear|radial)-gradient\((.+)\)(?: border-box)?$/i.exec(fill.trim())
  if (!match) return null
  const type = match[1]!.toLowerCase() as BannerGradient['type']
  const parts = match[2]!.split(/,(?![^()]*\))/).map(part => part.trim())
  const angle = /^(-?\d+(?:\.\d+)?)deg$/i.exec(parts[0] ?? '')
  const shape = type === 'radial' && /^(?:circle|ellipse)$/i.test(parts[0] ?? '')
    ? parts.shift()!.toLowerCase() as BannerGradient['radialShape']
    : undefined
  if (type === 'linear' && angle) parts.shift()
  if (parts.length < 2 || parts.length > 6) return null
  const stops = parts.map((part) => {
    const stop = /^(.*?)(?:\s+([\d.]+)%)?$/.exec(part)!
    return { color: stop[1]!, explicit: stop[2] !== undefined, position: Number(stop[2]) }
  })
  const explicit = stops[0]!.explicit
  if (stops.some((stop, i) => !isBannerInlineTextColor(stop.color) || stop.explicit !== explicit
    || (explicit && (!Number.isFinite(stop.position) || stop.position > 100 || (i > 0 && stop.position < stops[i - 1]!.position))))) return null
  return {
    type, angle: angle ? Number(angle[1]) : 180, radialShape: shape,
    stops: stops.map(({ color, position }, i) => ({ color, position: explicit ? position : i * 100 / (stops.length - 1) }))
  }
}

export function bannerGradientCss(gradient: BannerGradient) {
  const direction = gradient.type === 'linear' ? `${gradient.angle}deg` : gradient.radialShape || 'ellipse'
  const stops = [...gradient.stops].sort((a, b) => a.position - b.position)
  return `${gradient.type}-gradient(${direction}, ${stops.map(stop => `${stop.color} ${stop.position}%`).join(', ')})`
}
