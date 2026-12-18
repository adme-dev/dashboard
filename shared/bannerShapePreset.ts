import { isSafeBannerImageFilter } from './bannerImageFilters.mjs'
import { z } from 'zod'
import { bannerDropShadowSchema } from './bannerEffects'
import type { Layer } from '../app/types/banner-studio'
import { bannerBlendModes } from '../app/types/banner-studio'
import { readBannerGradient } from '../app/utils/banner-fill'
import { isBannerInlineTextColor } from './bannerTextColor.mjs'
import { shapeOptions, type BannerShape } from './bannerShapes'

const radius = z.number().min(0).max(100000)
export const shapePresetSchema = z.object({
  w: z.number().positive().max(100000), h: z.number().positive().max(100000),
  rectShape: z.custom<BannerShape>(value => shapeOptions.some(option => option.value === value)).optional(),
  fillColor: z.string().max(1000).refine(value => isBannerInlineTextColor(value) || !!readBannerGradient(value)).optional(),
  borderRadius: radius.optional(), cornerRadii: z.tuple([radius, radius, radius, radius]).transform(([tl, tr, br, bl]): [number, number, number, number] => [tl, tr, br, bl]).optional(),
  shapeDropShadow: bannerDropShadowSchema.nullish(),
  visualFilter: z.string().max(500).refine(isSafeBannerImageFilter).optional(),
  rotation: z.number().finite().optional(), flipX: z.boolean().optional(), flipY: z.boolean().optional(),
  opacity: z.number().min(0).max(1), mixBlendMode: z.enum(bannerBlendModes).optional()
})
export type ShapeStyle = z.infer<typeof shapePresetSchema>
export interface SavedBannerShape { id: string, name: string, style: ShapeStyle }
export function shapeStyle(layer: Layer) {
  // The schema picks only reusable appearance. The destination supplies IDs, timing and position.
  return shapePresetSchema.parse(layer)
}
