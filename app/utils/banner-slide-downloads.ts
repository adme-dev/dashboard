import type { ArtboardState } from '~/types/banner-studio'
import { resolveBannerFormat } from './banner-constants'
import { resolveSlides, slideRanges } from './banner-slides'

export function bannerExportSizeName(key: string): string {
  const format = resolveBannerFormat(key)
  if (!format) return key
  const size = `${format.w}x${format.h}`
  const variant = /__v(\d+)$/.exec(key)?.[1]
  return variant ? `${size}-Variant-${variant}` : size
}

export function planSlideDownloads(boards: Record<string, ArtboardState>, keys: string[], selection: Set<number> | number) {
  const formats = keys.map(key => {
    const format = resolveBannerFormat(key)
    if (!format || !boards[key]) throw new Error('A selected canvas is unavailable.')
    return { key, size: bannerExportSizeName(key), slides: resolveSlides(boards[key]) }
  })
  return formats.flatMap(({ key, size, slides }) => {
    const folder = formats.some(other => other.key !== key && other.size === size) ? `${size}-${key}` : size
    if (typeof selection === 'number') {
      const ranges = slideRanges(slides)
      const slide = ranges.find(range => selection < range.end) ?? ranges.at(-1)
      if (!slide || !Number.isFinite(selection) || selection < 0 || selection > slide.end) return []
      return [{ key, index: ranges.indexOf(slide), folder, name: `Frame-${selection}s.jpg` }]
    }
    return slides.flatMap((_, index) => selection.has(index)
      ? [{ key, index, folder, name: `Slide-${index + 1}.jpg` }]
      : [])
  })
}

export function nameSingleSlideDownloads(files: ReturnType<typeof planSlideDownloads>, projectName: string) {
  if (new Set(files.map(file => file.folder)).size !== files.length) return files
  return files.map(file => ({ ...file, name: `${projectName}-${file.folder}-${file.name}` }))
}
