import { shapeClip } from '~~/shared/bannerShapes'
import { bannerLetterSpacing } from '~~/shared/bannerLetterSpacing'
import { bannerCornerRadii } from '~~/shared/bannerCornerRadii'
import { bannerImageBackgroundCss } from '../../../shared/bannerImageBackground.mjs'
import { bannerAudioState } from '~~/shared/bannerAudioClock'
import { isBannerInlineTextGradient } from '~~/shared/bannerTextColor.mjs'
import { addBannerTextMotion } from '~~/shared/bannerTextMotion.mjs'
import { bannerSlideGroups } from '~~/shared/bannerSlideFade'
import { mediaMaskCss, revealCommands, safeWordEntrance, wordEntranceSteps, REVEAL_WRAPPER_STYLE, REVEAL_GLOW_STYLE, revealContentStyle } from '~~/shared/bannerImportedMotion'
import { bannerAnimationTiming } from '~~/app/utils/banner-animation-timing'
import { bannerFontFamily, bannerFontTargets, bannerGoogleFontWeights } from '~~/shared/banner/fonts'
import { buildBannerAudioManifest } from '~~/shared/bannerAudioRender.mjs'
import { bannerLayersWithVideoAudio } from '~~/shared/bannerVideoAudio'
import { bannerVideoMediaTimeScript } from '~~/shared/bannerVideoClock'
import { bannerEffectCss, bannerTextDepthShadow, bannerTextMarkup, safeBannerTextTexture } from '~~/shared/bannerEffects'
import { bannerImageCropCss } from '~~/shared/bannerImageCrop'
import { bannerTextRunCss, bannerWordRuns } from '~~/shared/bannerWordPop'
import { resolveBannerPlayback, bannerPlaybackRepeat } from '~~/app/utils/banner-playback'
import { layerTransformOrigin, layerContentTransform, layerFrameTransform } from '~~/app/utils/banner-transform'
import { ANIM_IN, ANIM_OUT, resolveBannerFormat } from '~~/app/utils/banner-constants'
import type { Layer, KeyframeProperty, Keyframe, BannerPlayback } from '~~/app/types/banner-studio'
import { buildEngagrFrameRuntimeScript, buildVisibleElementManifest, estimateBannerDuration } from '~~/app/utils/banner-render-runtime'
import { computeClipPathPx } from './mask'

/** Ease → JS expression for the exported timeline. `cubic(x1,y1,x2,y2)` becomes an inline CustomEase. */
function easeToExportExpr(ease?: string): string {
  if (ease === 'step-end') return 'function(p) { return p < 1 ? 0 : 1 }'
  const m = ease && /^cubic(?:-bezier)?\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)$/.exec(ease.trim())
  if (m) return `CustomEase.create('', 'M0,0 C${m[1]},${m[2]} ${m[3]},${m[4]} 1,1')`
  return `'${ease || 'power2.inOut'}'`
}
function usesCustomEase(layers: any[]): boolean {
  // Any ease string anywhere in the layer tree (entrance/exit/tweens/keyframes/masks)
  return /"cubic(?:-bezier)?\(/.test(JSON.stringify(layers))
}


const SYSTEM_FONTS = new Set(['Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana', 'Trebuchet MS', 'Impact'])

/** Custom font data for HTML export */
export interface ExportCustomFont {
  id?: string
  family: string
  url: string
  format: string // woff2, woff, truetype, opentype
  weight: number
}

/** Build dynamic Google Fonts <link> based on fonts actually used in layers (excludes custom fonts) */
function buildFontLink(layers: Layer[], customFontFamilies: Set<string>): string {
  const fonts = new Map<string, Set<number>>()
  for (const l of bannerFontTargets(layers)) {
    if (!l.fontFamily || l.fontAssetId || SYSTEM_FONTS.has(l.fontFamily)) continue
    if (customFontFamilies.has(l.fontFamily)) continue // handled by @font-face
    if (!fonts.has(l.fontFamily)) fonts.set(l.fontFamily, new Set())
    fonts.get(l.fontFamily)!.add(l.fontWeight || 400)
    // Also include common weights for flexibility
    fonts.get(l.fontFamily)!.add(700)
  }
  if (fonts.size === 0) return ''
  const families = Array.from(fonts.entries())
    .map(([family, weights]) => {
      const fam = family.replace(/ /g, '+')
      const wts = bannerGoogleFontWeights(family, Array.from(weights).sort((a, b) => a - b)).join(';')
      return `family=${fam}:wght@${wts}`
    })
    .join('&')
  return `<link href="https://fonts.googleapis.com/css2?${families}&display=swap" rel="stylesheet">`
}

/** Validate URL is safe for CSS injection */
function isSafeCssUrl(url: string): boolean {
  try {
    const parsed = new URL(url, 'https://placeholder.com')
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

/** Build @font-face CSS rules for custom fonts */
function buildCustomFontFaces(layers: Layer[], customFonts: ExportCustomFont[]): string {
  if (!customFonts.length) return ''
  const targets = bannerFontTargets(layers)
  const usedFamilies = new Set(targets.filter(l => !l.fontAssetId && l.fontFamily).map(l => l.fontFamily!))
  const usedIds = new Set(targets.map(l => l.fontAssetId?.toLowerCase()).filter(Boolean))
  const used = customFonts.filter(cf => (usedFamilies.has(cf.family) || (cf.id && usedIds.has(cf.id.toLowerCase()))) && isSafeCssUrl(cf.url))
  if (!used.length) return ''
  return used.flatMap(cf => {
    const names = new Set<string>()
    if (cf.id && usedIds.has(cf.id.toLowerCase())) names.add(bannerFontFamily(cf.family, cf.id))
    const legacyWinner = used.find(face => !face.id && face.family === cf.family && face.weight === cf.weight)
      || used.find(face => face.family === cf.family && face.weight === cf.weight)
    if (usedFamilies.has(cf.family) && legacyWinner === cf) names.add(cf.family)
    return [...names].map(name => {
      const family = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
      const format = ['woff2', 'woff', 'truetype', 'opentype'].includes(cf.format) ? cf.format : 'woff2'
      return `@font-face { font-family: '${family}'; src: url('${cf.url}') format('${format}'); font-weight: ${cf.weight}; font-display: swap; }`
    })
  }).join('\n')
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Check if layer uses keyframe-based animation */
function layerHasKeyframes(l: Layer): boolean {
  if (!l.keyframes) return false
  return Object.values(l.keyframes).some(kfs => kfs && kfs.length >= 2)
}

/** GSAP property name for keyframe property (bg layers use autoAlpha for opacity) */
function kfGsapProp(prop: KeyframeProperty, isBg: boolean): string {
  if (prop === 'opacity' && isBg) return 'autoAlpha'
  if (prop === 'blur') return 'filter'
  return prop === 'originY' ? '"--xf-origin-y"' : prop
}

/** Generate GSAP animation JS lines for a keyframe-based layer */
function buildKeyframeAnimLines(l: Layer, cycleEnd?: number): string[] {
  const lines: string[] = []
  const isBg = l.type === 'bg' && !l.clipToPresence
  const sel = `'[data-id="${l.id}"]'`
  const kfs = l.keyframes!
  const { transformPerspective } = layerFrameTransform(l)
  if (transformPerspective) lines.push(`  tl.set(${sel}, { transformPerspective: ${transformPerspective} }, 0);`)
  const skipXY = (l.motionPath?.length ?? 0) >= 2

  // A zero-time hold must restore its first opacity when scrubbing backwards.
  // Hiding first at the same timestamp otherwise wins GSAP's reverse seek.
  const firstOpacity = [...(kfs.opacity || [])].sort((a, b) => a.time - b.time)[0]
  const initialOpacity = firstOpacity?.time === 0 ? firstOpacity.value : 0
  if (isBg) {
    lines.push(`  tl.set(${sel}, { autoAlpha: ${initialOpacity} }, 0);`)
  } else {
    lines.push(`  tl.set(${sel}, { opacity: ${initialOpacity} }, 0);`)
  }

  // Build each property track (skip x/y when motion path active)
  for (const [prop, keyframes] of Object.entries(kfs)) {
    if (!keyframes || keyframes.length < 2) continue
    if (skipXY && (prop === 'x' || prop === 'y')) continue
    const sorted = [...keyframes].sort((a, b) => a.time - b.time)
    const gProp = kfGsapProp(prop as KeyframeProperty, isBg)
    const target = l.textTilt && prop !== 'opacity' ? `'[data-id="${l.id}"] [data-banner-tilt]'` : sel
      const first = sorted[0]
    if (!first) continue

    const value = (n: number) => prop === 'blur' ? JSON.stringify(`blur(${n}px)`) : n
    // Set initial value
    lines.push(`  tl.set(${target}, { ${gProp}: ${value(first.value)} }, ${first.time});`)

    // Tweens between keyframes
    for (let i = 0; i < sorted.length - 1; i++) {
      const from = sorted[i]
      const to = sorted[i + 1]
      if (!from || !to) continue
      const dur = to.time - from.time
      if (dur === 0) {
        lines.push(`  tl.set(${target}, { ${gProp}: ${value(to.value)}, immediateRender: false }, ${to.time});`)
        continue
      }
      const ease = from.easing || 'power2.out'
      const exactDuration = Number(dur.toFixed(3)) === dur ? dur.toFixed(3) : String(dur)
      lines.push(`  tl.to(${target}, { ${gProp}: ${value(to.value)}, duration: ${exactDuration}, ease: ${easeToExportExpr(ease)} }, ${from.time});`)
    }
  }

  if (l.clipToPresence) {
    lines.push(`  tl.set(${sel}, { visibility: '${l.startTime === 0 ? 'visible' : 'hidden'}' }, 0);`)
    if (l.startTime > 0) lines.push(`  tl.set(${sel}, { visibility: 'visible' }, ${l.startTime});`)
    if (l.endTime !== cycleEnd) lines.push(`  tl.set(${sel}, { visibility: 'hidden' }, ${l.endTime});`)
  }

  // Motion path tweens (chained)
  if (l.motionPath && l.motionPath.length >= 2) {
    const startTime = l.startTime || 0
    const endTime = l.endTime || (startTime + 3)
    const pathJson = JSON.stringify(l.motionPath.map(p => ({ x: p.x, y: p.y })))
    const curviness = l.motionPathCurviness ?? 1
    const autoRotate = l.motionPathAutoRotate ? ', autoRotate: true' : ''
    const tweens = l.motionPathTweens?.length
      ? l.motionPathTweens
      : [{ startTime, endTime, pathStart: 0, pathEnd: 1, ease: l.ease || 'power2.inOut' }]
    for (const tw of tweens) {
      const dur = tw.endTime - tw.startTime
      if (dur <= 0) continue
      const startEnd = tw.pathStart !== 0 || tw.pathEnd !== 1
        ? `, start: ${tw.pathStart}, end: ${tw.pathEnd}`
        : ''
      lines.push(`  tl.to(${sel}, { motionPath: { path: ${pathJson}, curviness: ${curviness}${autoRotate}${startEnd} }, duration: ${dur.toFixed(3)}, ease: ${easeToExportExpr(tw.ease)} }, ${tw.startTime});`)
    }
  }

  return lines
}

function buildTextMotionLines(l: Layer): string[] {
  if (!l.textTracking && !l.textSweep) return []
  const sweep = l.textSweep && isBannerInlineTextGradient(l.textSweep.gradient) ? l.textSweep : null
  return [`(${addBannerTextMotion.toString()})(tl, document.querySelector('[data-id="${Number(l.id)}"]'), ${JSON.stringify(l.textTracking || null).replace(/</g, '\\u003c')}, ${JSON.stringify(sweep).replace(/</g, '\\u003c')}, ${Number(l.w)}, ${Number(l.endTime)}, ${easeToExportExpr(l.textTracking?.ease || 'linear')});`]
}

function buildWordPopAnimLines(l: Layer): string[] {
  if (!l.wordPop) return []
  const effect = safeWordEntrance(l.wordPop)
  if (!effect) return []
  const at = l.animInStart ?? l.startTime ?? 0
  const steps = wordEntranceSteps(effect).map(step => `${step.start === 0 ? `tl.set(word, {${JSON.stringify(step.property)}:${JSON.stringify(step.from)}}, 0);` : ''} tl.to(word, {${JSON.stringify(step.property)}:${JSON.stringify(step.to)},duration:${step.duration},ease:${easeToExportExpr(step.ease || effect.ease)}}, at + ${step.start});`).join(' ')
  return [`  (function() { var words = document.querySelectorAll('[data-id="${l.id}"] [data-banner-word]'); var delays = ${JSON.stringify(effect.delays || [])}; words.forEach(function(word, index) { var at = ${at + (effect.offset || 0)} + (delays[index] !== undefined ? delays[index] : delays.length ? delays[delays.length - 1] + (index - delays.length + 1) * Math.max(0, delays.length > 1 ? (delays[delays.length - 1] - delays[0]) / (delays.length - 1) : ${effect.stagger}) : index * ${effect.stagger}); ${steps} }); })();`]
}

function buildRevealAnimLines(l: Layer): string[] {
  const commands = revealCommands(l.reveal, l.h)
  return commands.map((command, index) => {
    const selector = command.target === 'effect' ? '[data-banner-reveal]' : command.target === 'content' ? '[data-banner-reveal-content]' : '[data-banner-reveal-glow]'
    const target = JSON.stringify(`[data-id="${l.id}"] ${selector}`)
    const first = !commands.slice(0, index).some(previous => previous.target === command.target && previous.property === command.property)
    return `${first ? `tl.set(${target}, {${JSON.stringify(command.property)}:${JSON.stringify(command.from)}}, 0);` : ''} tl.to(${target}, {${JSON.stringify(command.property)}:${JSON.stringify(command.to)},duration:${command.duration},ease:${easeToExportExpr(command.ease)}}, ${(l.animInStart ?? l.startTime ?? 0) + command.start});`
  })
}

export interface BuildBannerOptions {
  playback?: BannerPlayback
  includeAnimations?: boolean
  /** Render a real timeline frame without starting playback (saved/client previews). */
  pausedAt?: number
  /** For a fixed still, keep layer geometry and timing without loading invisible media. */
  loadOnlyFrameMedia?: boolean
  bgColor?: string
  feedUrl?: string
  feedBindings?: Record<number, { column: string; property: string }[]>
  customFonts?: ExportCustomFont[]
  baseUrl?: string
}

function absSrc(src: string | undefined, baseUrl?: string): string {
  if (!src) return ''
  if (/^https?:\/\//i.test(src) || src.startsWith('data:')) return src
  return baseUrl ? `${baseUrl.replace(/\/$/, '')}/${src.replace(/^\//, '')}` : src
}

export function buildBannerHTML(
  fmtKey: string,
  layers: Layer[],
  options: BuildBannerOptions = {},
): string {
  const { includeAnimations = true, bgColor = '#0a0a10', feedUrl, feedBindings, customFonts = [] } = options
  const pausedAt = options.pausedAt
  if (pausedAt !== undefined && (!includeAnimations || !Number.isFinite(pausedAt) || pausedAt < 0)) {
    throw new Error('Paused previews require animations and a non-negative finite time')
  }
  if (includeAnimations) layers = bannerLayersWithVideoAudio(layers)
  const playback = resolveBannerPlayback(options.playback)
  const cycleEnd = playback?.duration ?? estimateBannerDuration(layers)
  const customFontFamilies = new Set(customFonts.map(cf => cf.family))
  const fmt = resolveBannerFormat(fmtKey)
  if (!fmt) return ''

  const layerMarkup = new Map<number, string>()
  const orderedLayers = [...layers].sort((a, b) => Number(!!a.slideTransitionFor) - Number(!!b.slideTransitionFor) || a.zIndex - b.zIndex)
  const renderedLayers = orderedLayers
    .map((l) => {
      function visualLayer(style: string, content = '') {
        if (l.reveal) {
          const contentStyle = l.reveal.type === 'softWipe' ? 'width:100%;height:100%;mask-image:linear-gradient(90deg,black 0%,black 50%,transparent 74%);-webkit-mask-image:linear-gradient(90deg,black 0%,black 50%,transparent 74%);mask-repeat:no-repeat;-webkit-mask-repeat:no-repeat;mask-size:200% 100%;-webkit-mask-size:200% 100%;' : revealContentStyle(l.reveal.type)
          content = `<div data-banner-reveal style="${REVEAL_WRAPPER_STYLE}"><div data-banner-reveal-content style="${contentStyle}${style.slice(frameStyle.length)}">${content}</div>${l.reveal.type === 'tvExpand' ? `<div data-banner-reveal-glow style="${REVEAL_GLOW_STYLE}"></div>` : ''}</div>`
          style = frameStyle
        }
        const contentTransform = !l.isMask && layerContentTransform(l)
        if (contentTransform) {
          content = `<div data-layer-content style="width:100%;height:100%;box-sizing:border-box;${style.slice(frameStyle.length)}transform:${contentTransform};">${content}</div>`
          style = frameStyle
        }
        if (l.textTilt) content = `<div data-banner-tilt style="width:${l.textTilt.width}px;height:${l.textTilt.height}px;transform-origin:${l.textTilt.width / 2}px calc(var(--xf-origin-y, ${l.textTilt.height}) * 1px);">${content}</div>`
        return `<div class="layer" data-id="${l.id}" style="${style}">${content}</div>`
      }
      let style = `position:absolute;left:${l.x}px;top:${l.y}px;width:${l.w}px;height:${l.h}px;opacity:${l.opacity};`
      const transformOrigin = layerTransformOrigin(l.transformOrigin)
      if (transformOrigin) style += `transform-origin:${transformOrigin};`
      if (l.hidden) style += 'display:none!important;'
      if (l.clipToPresence && l.startTime > 0) style += 'visibility:hidden;'
      const frame = layerFrameTransform(l)
      if (frame.rotation) style += `transform:rotate(${frame.rotation}deg);`
      if (l.textTilt) style += `perspective:${l.textTilt.perspective}px;perspective-origin:${l.textTilt.width / 2}px ${l.textTilt.height / 2}px;`
      if (frame.transformPerspective) style += 'backface-visibility:hidden;'
      if (l.mixBlendMode && /^(normal|multiply|screen|overlay|darken|lighten|color-dodge|color-burn|hard-light|soft-light|difference|exclusion|hue|saturation|color|luminosity)$/.test(l.mixBlendMode)) {
        style += `mix-blend-mode:${l.mixBlendMode};`
      }
      // Invisible geometry keeps mask keyframes and motion paths on the same timeline.
      if (l.isMask) return `<div class="layer" data-id="${l.id}" style="${style}visibility:hidden!important;pointer-events:none;"></div>`

      // Apply initial clip-path from mask layer targeting this layer
      const maskLayer = layers.find(m => m.isMask && m.maskTargetIds?.includes(l.id))
      if (maskLayer) {
        style += `clip-path:${computeClipPathPx(maskLayer, l, maskLayer.maskShape || 'rect', maskLayer.maskInvert || false)};`
      }

      const frameStyle = style
      if (options.loadOnlyFrameMedia && pausedAt !== undefined && l.src
        && (l.hidden || (l.clipToPresence && (pausedAt < l.startTime || pausedAt > l.endTime)))) {
        return visualLayer(style)
      }
      if (l.type === 'bg') {
        if (l.src && l.srcType === 'video') {
          const objPos = `${l.focalX ?? 50}% ${l.focalY ?? 50}%`
          return visualLayer(`${style}background:${l.bgColor || '#000'};`, `<video src="${escapeHtml(absSrc(l.src, options.baseUrl))}" muted playsinline preload="auto" style="width:100%;height:100%;object-fit:${l.fit || 'cover'};object-position:${objPos};display:block;" />`)
        }
        if (l.src) {
          const objPos = `${l.focalX ?? 50}% ${l.focalY ?? 50}%`
          return visualLayer(`${style}background:${l.bgColor || '#000'};`, `<img src="${escapeHtml(absSrc(l.src, options.baseUrl))}" style="width:100%;height:100%;object-fit:${l.fit || 'cover'};object-position:${objPos};display:block;" />`)
        }
        return visualLayer(`${style}background:${l.bgColor || '#000'};`)
      }
      if (l.type === 'rect') {
        const clip = shapeClip(l.rectShape)
        if (clip) style += `clip-path:${clip};`
        style += `background:${l.fillColor || 'transparent'};`
        if (l.rectShape === 'ellipse') style += 'border-radius:50%;'
        else if (bannerCornerRadii(l.cornerRadii)) style += `border-radius:${bannerCornerRadii(l.cornerRadii)};`
        else if (l.borderRadius) style += `border-radius:${l.borderRadius}px;`
        style += bannerEffectCss({ visualFilter: l.visualFilter })
        return visualLayer(style)
      }
      if (l.type === 'text') {
        style += 'white-space:pre-wrap;word-break:break-word;'
        if (l.textAntialias) style += '-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;'
        style += `font-size:${l.fontSize || 16}px;font-weight:${l.fontWeight || 400};font-family:'${bannerFontFamily(l.fontFamily, l.fontAssetId)}',sans-serif;color:${l.color || '#fff'};`
        if (l.textTransform) style += `text-transform:${l.textTransform};`
        if (l.letterSpacing) style += `letter-spacing:${bannerLetterSpacing(l.letterSpacing)};`
        style += `line-height:${l.lineHeight || 1.2};`
        if (l.textAlign) style += `text-align:${l.textAlign};`
        if (l.bgColor) style += `background:${l.bgColor};padding:${l.paddingV ?? 4}px ${l.paddingH ?? 10}px;`
        if (l.fontStyle === 'italic') style += 'font-style:italic;'
        if (l.textStroke) style += `paint-order:${l.textPaintOrder === 'fill' ? 'fill' : 'stroke'};`
        if (!bannerTextDepthShadow(l as unknown as Record<string, unknown>) && !safeBannerTextTexture(l.textTexture)) style += bannerEffectCss(l as unknown as Record<string, unknown>)
        const lineStrut = Number.isFinite(l.lineBoxFontSize) && l.lineBoxFontSize! > (l.fontSize || 16)
          ? `<span aria-hidden="true" style="font-size:${l.lineBoxFontSize}px">&#160;</span>`
          : ''
        const textMarkup = l.wordPop
          ? bannerWordRuns(l.text || '', l.wordPop?.unit, l.textRuns).map((token) => {
              const markup = token.runs.map(run => `<span style="${bannerTextRunCss(run)}">${escapeHtml(run.text)}</span>`).join('')
              return token.wordIndex === null ? markup : `<span data-banner-word="${token.wordIndex}" style="display:inline-block;transform-origin:center center">${markup}</span>`
            }).join('')
          : l.textRuns?.length && l.textRuns.map(run => run.text).join('') === l.text
            ? l.textRuns.map(run => `<span style="${bannerTextRunCss(run)}">${escapeHtml(run.text)}</span>`).join('')
            : escapeHtml(l.text || '')
        const glyphs = l.textSweep && !l.textSweep.wholeRow ? `<span data-banner-sweep>${textMarkup}</span>` : textMarkup
        const content = l.textSweep || l.textTracking ? `<div data-banner-text-body${l.textSweep?.wholeRow ? ' data-banner-sweep' : ''} style="position:relative;width:100%">${glyphs}${lineStrut}</div>` : `${textMarkup}${lineStrut}`
        return visualLayer(style, bannerTextMarkup(content, l as unknown as Record<string, unknown>))
      }
      if (l.type === 'button') {
        style += bannerEffectCss({ visualFilter: l.visualFilter })
        style += `font-size:${l.fontSize || 12}px;font-weight:${l.fontWeight || 700};font-family:'${bannerFontFamily(l.fontFamily, l.fontAssetId)}',sans-serif;`
        style += `background:${l.bgColor || '#e8c84a'};color:${l.textColor || '#000'};`
        style += `display:flex;align-items:center;justify-content:center;cursor:pointer;box-sizing:border-box;white-space:nowrap;line-height:${l.lineHeight || 1};`
        if (l.borderWidth !== undefined) style += `border:${l.borderWidth}px solid ${l.borderColor || 'transparent'};`
        if (l.rectShape === 'ellipse') style += 'border-radius:50%;'
        else if (l.borderRadius) style += `border-radius:${l.borderRadius}px;`
        if (l.textTransform) style += `text-transform:${l.textTransform};`
        if (l.letterSpacing) style += `letter-spacing:${bannerLetterSpacing(l.letterSpacing)};`
        return visualLayer(style, escapeHtml(l.text || ''))
      }
      if (l.type === 'image') {
        if (l.rectShape === 'ellipse') style += 'border-radius:50%;'
        const sourceBackground = bannerImageBackgroundCss(l.imageBackground)
        if (l.imageOuterFilter && l.borderRadius) {
          style += bannerEffectCss({ visualFilter: l.imageOuterFilter })
          const originalImageStyle = `width:100%;height:100%;border-radius:${l.borderRadius}px;overflow:hidden;` + bannerEffectCss({ visualFilter: l.visualFilter })
          const originalSrc = absSrc(l.src, options.baseUrl)
          const image = sourceBackground
            ? `<div style="${escapeHtml('width:100%;height:100%;background-image:url(' + JSON.stringify(originalSrc) + ');' + sourceBackground)}"></div>`
            : `<img src="${escapeHtml(originalSrc)}" style="width:100%;height:100%;object-fit:${l.fit || 'cover'};" />`
          return visualLayer(style, `<div style="${originalImageStyle}">${image}</div>`)
        }
        if (sourceBackground) {
          if (l.borderRadius) style += `border-radius:${l.borderRadius}px;`
          style += 'overflow:hidden;' + bannerEffectCss({ visualFilter: l.visualFilter })
          return visualLayer(style, `<div style="${escapeHtml('width:100%;height:100%;background-image:url(' + JSON.stringify(absSrc(l.src, options.baseUrl)) + ');' + sourceBackground)}"></div>`)
        }
        if (l.borderRadius) style += `border-radius:${l.borderRadius}px;`
        style += 'overflow:hidden;' + bannerEffectCss({ visualFilter: l.visualFilter })
        return visualLayer(style, `<img src="${escapeHtml(absSrc(l.src, options.baseUrl))}" style="${bannerImageCropCss(l.imageCrop) || `width:100%;height:100%;object-fit:${l.fit || 'cover'};`}" />`)
      }
      if (l.type === 'video') {
        style += mediaMaskCss(l.mediaMask)
        const objPos = `${l.focalX ?? 50}% ${l.focalY ?? 50}%`
        style += bannerEffectCss({ visualFilter: l.visualFilter })
        const crop = bannerImageCropCss(l.videoCrop)
        if (crop) style += 'overflow:hidden;'
        const videoStyle = crop ? `${crop}object-fit:cover;` : `width:100%;height:100%;object-fit:${l.fit || 'cover'};object-position:${objPos};`
        return visualLayer(style, `<video src="${escapeHtml(absSrc(l.src, options.baseUrl))}" muted playsinline preload="auto" style="${videoStyle}" />`)
      }
      if (l.type === 'audio') {
        if (!l.src) return ''
        return `<audio data-id="${l.id}" data-banner-audible="${!(l.muted || l.hidden) && (l.volume ?? 1) > 0}" src="${escapeHtml(absSrc(l.src, options.baseUrl))}" preload="auto"${l.loopAudio ? ' loop' : ''} style="display:none;"></audio>`
      }
      return ''
    })
  renderedLayers.forEach((markup, index) => layerMarkup.set(orderedLayers[index]!.id, markup))
  const slideGroups = bannerSlideGroups(layers)
  const layerDivs = slideGroups.map((group) => {
    const markup = group.layers.map(layer => layerMarkup.get(layer.id) || '').join('\n')
    return group.fade ? `<div data-banner-slide="${escapeHtml(group.key)}" style="position:absolute;inset:0;z-index:${group.zIndex};opacity:${includeAnimations && group.fade.duration > 0 ? 0 : 1};">${markup}</div>` : markup
  }).join('\n    ')

  // Build GSAP animation script
  let animLines = ''
  if (includeAnimations) {
    const sortedByTime = [...layers].sort((a, b) => (a.startTime || 0) - (b.startTime || 0))

    const lines: string[] = []
    for (const group of slideGroups) if (group.fade) {
      const f = group.fade, target = `'[data-banner-slide="${group.key}"]'`
      lines.push(`tl.set(${target}, {opacity:${f.duration > 0 ? 0 : 1}}, 0);`)
      if (f.exit) lines.push(`tl.set(${target},{zIndex:100000},${Number(f.exit.at)}); tl.to(${target},{opacity:0,duration:${Number(f.exit.duration)},ease:${easeToExportExpr(f.exit.ease)}},${Number(f.exit.at)});`)
      if (f.duration > 0) lines.push(`tl.to(${target}, {opacity:1,duration:${f.duration},ease:${easeToExportExpr(f.ease)}}, ${f.start});`)
    }

    sortedByTime.forEach((l) => {
      // Audio layers only need sync script — no visual animation
      if (l.type === 'audio') {
        const startTime = l.startTime || 0
        const endTime = l.endTime || (startTime + 3)
        if (l.src) {
          const presenceDur = endTime - startTime
          const clock = JSON.stringify({ mediaStart: l.mediaStart, mediaEnd: l.mediaEnd, loopAudio: l.loopAudio, volume: l.volume, muted: l.muted, hidden: l.hidden, audioFadeIn: l.audioFadeIn, audioFadeOut: l.audioFadeOut }).replace(/</g, '\\u003c')
          lines.push(`  (function() { var a = document.querySelector('[data-id="${l.id}"]'); if (a) { var sampleAudio = ${bannerAudioState.toString()}; var clock = ${clock}; a.pause(); a.loop = false; a.volume = sampleAudio(0, ${presenceDur}, clock, a.duration).volume; var p = { t: 0 }; function sync() { var sample = sampleAudio(p.t, ${presenceDur}, clock, a.duration); a.volume = sample.volume; if (Math.abs(a.currentTime - sample.time) > 0.1) { try { a.currentTime = sample.time; } catch(e) {} } if (tl.paused() || !sample.active) a.pause(); else if (a.paused) a.play().catch(function() {}); } tl.to(p, { t: ${presenceDur.toFixed(2)}, duration: ${presenceDur.toFixed(2)}, ease: 'none', onStart: sync, onUpdate: sync, onComplete: function() { a.pause(); } }, ${startTime}); } })();`)
        }
        return
      }

      // Keyframe-based layers use dedicated builder
      if (layerHasKeyframes(l)) {
        lines.push(...buildKeyframeAnimLines(l, cycleEnd))
        lines.push(...buildTextMotionLines(l), ...buildWordPopAnimLines(l), ...buildRevealAnimLines(l))
        // Video sync for keyframe layers
        if ((l.type === 'bg' && l.srcType === 'video') || l.type === 'video') {
          const startTime = l.startTime || 0
          const endTime = l.endTime || (startTime + 3)
          const presenceDur = endTime - startTime
          lines.push(`  (function() { var vid = document.querySelector('[data-id="${l.id}"] video'); if (vid) { vid.pause(); var p = { t: 0 }; tl.to(p, { t: ${presenceDur.toFixed(2)}, duration: ${presenceDur.toFixed(2)}, ease: 'none', onUpdate: function() { vid.currentTime = ${bannerVideoMediaTimeScript(l)}(p.t); } }, ${startTime}); } })();`)
        }
        return
      }

      const isBg = l.type === 'bg'
      if (l.clipToPresence) {
        const target = `'[data-id="${l.id}"]'`
        lines.push(`  tl.set(${target}, { visibility: '${l.startTime === 0 ? 'visible' : 'hidden'}' }, 0);`)
        if (l.startTime > 0) lines.push(`  tl.set(${target}, { visibility: 'visible' }, ${l.startTime});`)
        if (l.endTime !== cycleEnd) lines.push(`  tl.set(${target}, { visibility: 'hidden' }, ${l.endTime});`)
      }
      const sel = `'[data-id="${l.id}"]'`
      const timing = bannerAnimationTiming(l)
      const startTime = timing.entryStart
      const endTime = l.endTime || ((l.startTime || 0) + 3)
      const animDur = timing.entryDuration
      const outDur = timing.exitDuration
      const preset = ANIM_IN.find((a: any) => a.id === l.animIn)
      const ease = l.ease || preset?.ease || 'power2.out'
      const hasMP = (l.motionPath?.length ?? 0) >= 2

      // Static layers must also be visible when the renderer requests frame zero.
      const initialOpacity = (l.animIn === 'none' || !l.animIn) && startTime === 0 ? l.opacity : 0
      if (isBg) {
        lines.push(`  tl.set(${sel}, { autoAlpha: ${initialOpacity} }, 0);`)
      } else {
        lines.push(`  tl.set(${sel}, { opacity: ${initialOpacity}, visibility: '${startTime === 0 ? 'visible' : 'hidden'}' }, 0);`)
        if (startTime > 0) lines.push(`  tl.set(${sel}, { visibility: 'visible' }, ${startTime});`)
      }

      // Animate in
      if (preset?.special === 'kenBurns') {
        const presenceDur = endTime - startTime
        if (isBg) {
          lines.push(`  tl.to(${sel}, { autoAlpha: ${l.opacity}, duration: 0.4, ease: 'power1.out' }, ${startTime});`)
        } else {
          lines.push(`  tl.to(${sel}, { opacity: ${l.opacity}, duration: 0.4, ease: 'power1.out' }, ${startTime});`)
        }
        if (hasMP) {
          lines.push(`  tl.to(${sel}, { scale: 1.08, duration: ${presenceDur}, ease: 'none' }, ${startTime});`)
        } else {
          lines.push(`  tl.to(${sel}, { scale: 1.08, x: '-2%', y: '-1%', duration: ${presenceDur}, ease: 'none' }, ${startTime});`)
        }
      } else if (preset && Object.keys(preset.from).length > 0) {
        // Strip x/y from preset when motion path drives position
        const fromEntries = Object.entries(preset.from)
          .filter(([k]) => !hasMP || (k !== 'x' && k !== 'y'))
        if (fromEntries.length > 0) {
          const fromProps = fromEntries.map(([k, v]) => `${k}: ${v}`).join(', ')
          if (isBg) {
            lines.push(`  tl.from(${sel}, { ${fromProps}, autoAlpha: 0, duration: ${animDur}, ease: ${easeToExportExpr(ease)} }, ${startTime});`)
          } else {
            lines.push(`  tl.from(${sel}, { ${fromProps}, duration: ${animDur}, ease: ${easeToExportExpr(ease)} }, ${startTime});`)
          }
        } else {
          // Preset only had x/y (e.g. slideL) — do simple opacity reveal
          const opReveal = isBg ? 'autoAlpha' : 'opacity'
          lines.push(`  tl.to(${sel}, { ${opReveal}: ${l.opacity}, duration: 0.1 }, ${startTime});`)
        }
      } else if (l.animIn === 'none' || !l.animIn) {
        const opKey = isBg ? 'autoAlpha' : 'opacity'
        lines.push(`  tl.set(${sel}, { ${opKey}: ${l.opacity} }, ${startTime});`)
      }

      // Exit animation — use ANIM_OUT presets
      const outStart = timing.exitStart
      if (outStart < endTime) {
        const outPreset = ANIM_OUT.find((a: any) => a.id === l.animOut) || ANIM_OUT.find((a: any) => a.id === 'fadeOut')!
        const outEase = l.animOutEase || 'power1.in'
        const opKey = isBg ? 'autoAlpha' : 'opacity'

        if (outPreset.id === 'none' || !Object.keys(outPreset.to).length) {
          // No exit means a cut at a shorter presence boundary, never an
          // implicit fade on the final frame of a complete reading hold.
          if (endTime < cycleEnd) lines.push(`  tl.set(${sel}, { visibility: 'hidden' }, ${endTime});`)
        } else {
          const toEntries = Object.entries(outPreset.to)
            .filter(([k]) => !hasMP || (k !== 'x' && k !== 'y'))
            .map(([k, v]) => {
              if (isBg && k === 'opacity') return `autoAlpha: ${v}`
              return `${k}: ${v}`
            })
            .join(', ')
          lines.push(`  tl.to(${sel}, { ${toEntries}, duration: ${outDur}, ease: ${easeToExportExpr(outEase)} }, ${outStart});`)
        }
      }

      // Video sync
      if ((l.type === 'bg' && l.srcType === 'video') || l.type === 'video') {
        const presenceDur = endTime - startTime
        lines.push(`  (function() { var vid = document.querySelector('[data-id="${l.id}"] video'); if (vid) { vid.pause(); var p = { t: 0 }; tl.to(p, { t: ${presenceDur.toFixed(2)}, duration: ${presenceDur.toFixed(2)}, ease: 'none', onUpdate: function() { vid.currentTime = ${bannerVideoMediaTimeScript(l)}(p.t); } }, ${startTime}); } })();`)
      }

      // Motion path tweens (chained) for preset-based layers
      if (l.motionPath && l.motionPath.length >= 2) {
        const pathJson = JSON.stringify(l.motionPath.map(p => ({ x: p.x, y: p.y })))
        const curviness = l.motionPathCurviness ?? 1
        const autoRotate = l.motionPathAutoRotate ? ', autoRotate: true' : ''
        const tweens = l.motionPathTweens?.length
          ? l.motionPathTweens
          : [{ startTime, endTime, pathStart: 0, pathEnd: 1, ease: ease || 'power2.inOut' }]
        for (const tw of tweens) {
          const dur = tw.endTime - tw.startTime
          if (dur <= 0) continue
          const startEnd = tw.pathStart !== 0 || tw.pathEnd !== 1
            ? `, start: ${tw.pathStart}, end: ${tw.pathEnd}`
            : ''
          lines.push(`  tl.to(${sel}, { motionPath: { path: ${pathJson}, curviness: ${curviness}${autoRotate}${startEnd} }, duration: ${dur.toFixed(3)}, ease: ${easeToExportExpr(tw.ease)} }, ${tw.startTime});`)
        }
      }

      lines.push(...buildTextMotionLines(l), ...buildWordPopAnimLines(l), ...buildRevealAnimLines(l))
    })

    // Animated mask clip-path proxy scripts
    const maskLayers = sortedByTime.filter(l => l.isMask && l.maskTargetIds?.length)
    maskLayers.forEach((mask) => {
      const shape = mask.maskShape || 'rect'
      const invert = mask.maskInvert || false

      // Build target selectors and initial data
      const targets = mask.maskTargetIds!
        .map(id => layers.find(t => t.id === id))
        .filter(Boolean) as Layer[]
      if (!targets.length) return

      const sels = targets.map(t => `'[data-id="${t.id}"]'`).join(',')
      const tData = targets.map(t => `{x:${t.x},y:${t.y},w:${t.w},h:${t.h}}`).join(',')

      lines.push(`  (function() {
    var sels = [${sels}];
    var tData = [${tData}];
    var maskEl = document.querySelector('[data-id="${mask.id}"]');
    var origin = { x: ${mask.x}, y: ${mask.y}, w: ${mask.w}, h: ${mask.h} };
    function bounds(el, base) {
      var sx = Number(gsap.getProperty(el, 'scaleX')), sy = Number(gsap.getProperty(el, 'scaleY'));
      sx = isFinite(sx) ? sx : 1; sy = isFinite(sy) ? sy : 1;
      return { x: base.x + (Number(gsap.getProperty(el, 'x')) || 0) + base.w * (1-sx)/2, y: base.y + (Number(gsap.getProperty(el, 'y')) || 0) + base.h * (1-sy)/2, w: base.w * sx, h: base.h * sy, sx: sx, sy: sy };
    }
    function clip(m, t) {
      ${shape === 'ellipse'
        ? `var rx=m.w/2, ry=m.h/2, cx=(m.x-t.x)+rx, cy=(m.y-t.y)+ry; return 'ellipse('+rx+'px '+ry+'px at '+cx+'px '+cy+'px)';`
        : invert
          ? `var il=Math.max(0,Math.min(t.w,m.x-t.x)), it=Math.max(0,Math.min(t.h,m.y-t.y)), ir=Math.max(0,Math.min(t.w,m.x-t.x+m.w)), ib=Math.max(0,Math.min(t.h,m.y-t.y+m.h)); return 'polygon(0px 0px,'+t.w+'px 0px,'+t.w+'px '+t.h+'px,0px '+t.h+'px,0px 0px,'+il+'px '+it+'px,'+il+'px '+ib+'px,'+ir+'px '+ib+'px,'+ir+'px '+it+'px,'+il+'px '+it+'px)';`
          : `var tp=Math.max(0,m.y-t.y), rt=Math.max(0,t.w-(m.x-t.x+m.w)), bt=Math.max(0,t.h-(m.y-t.y+m.h)), lt=Math.max(0,m.x-t.x); return 'inset('+tp+'px '+rt+'px '+bt+'px '+lt+'px)';`}
    }
    function upd() { if (!maskEl) return; var mask = bounds(maskEl, origin); sels.forEach(function(s, i) {
      var el=document.querySelector(s); if (!el) return; var t=bounds(el, tData[i]);
      if (!t.sx || !t.sy) { el.style.clipPath='inset(50%)'; return; }
      var x1=(mask.x-t.x)/t.sx, x2=(mask.x+mask.w-t.x)/t.sx, y1=(mask.y-t.y)/t.sy, y2=(mask.y+mask.h-t.y)/t.sy;
      el.style.clipPath=clip({ x:Math.min(x1,x2),y:Math.min(y1,y2),w:Math.abs(x2-x1),h:Math.abs(y2-y1) }, { x:0,y:0,w:tData[i].w,h:tData[i].h });
    }); }
    maskUpdates.push(upd);
  })();`)
    })

    lines.push(`  tl.to({}, { duration: ${cycleEnd} }, 0);`)
    animLines = lines.join('\n')
  }

  const gsapScript = includeAnimations
    ? `<script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.2/gsap.min.js"><\/script>`
    : ''

  const needsMotionPath = includeAnimations && layers.some(l => (l.motionPath?.length ?? 0) >= 2)
  const motionPathScript = needsMotionPath
    ? `<script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.2/MotionPathPlugin.min.js"><\/script>`
    : ''

  const needsCustomEase = includeAnimations && usesCustomEase(layers)
  const customEaseScript = needsCustomEase
    ? `<script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.2/CustomEase.min.js"><\/script>`
    : ''

  const registerMotionPath = [needsMotionPath && 'MotionPathPlugin', needsCustomEase && 'CustomEase'].filter(Boolean).length
    ? `\n  gsap.registerPlugin(${[needsMotionPath && 'MotionPathPlugin', needsCustomEase && 'CustomEase'].filter(Boolean).join(', ')});`
    : ''
  const animScript =
    includeAnimations && (animLines || pausedAt !== undefined)
      ? `<script>${registerMotionPath}\n  const tl = gsap.timeline(${pausedAt !== undefined ? `{ paused: true, repeat: ${playback ? bannerPlaybackRepeat(playback) : 0} }` : playback ? `{ repeat: ${bannerPlaybackRepeat(playback)} }` : ''});\n  const maskUpdates = [];\n  window.__engagrTimeline = tl;\n${animLines}\n  window.__engagrUpdateMasks = function() { maskUpdates.forEach(function(update) { update(); }); };\n  tl.eventCallback('onUpdate', window.__engagrUpdateMasks);\n<\/script>`
      : ''
  const runtimeScript = includeAnimations
    ? buildEngagrFrameRuntimeScript({
        durationSec: playback ? Math.max(playback.duration, estimateBannerDuration(layers)) : estimateBannerDuration(layers),
        fixedCycleDuration: Boolean(playback),
        visibleElements: buildVisibleElementManifest(layers),
      })
    : ''

  const initialFrameScript = pausedAt !== undefined
    ? `<script>
(function() {
  var canvas = document.querySelector('.ad');
  try {
    if (!window.__engagrTimeline || !window.__engagrFrame) throw new Error('Timeline unavailable');
    // Force initial zero-time sets: a fresh paused timeline is already at time zero.
    window.__engagrTimeline.render(${pausedAt}, true, true);
    window.__engagrFrame.seek(${pausedAt});
  } catch (_) {
    canvas.textContent = 'Preview unavailable. Reload to try again.';
    canvas.style.color = '#fff';
    canvas.style.padding = '24px';
    canvas.style.font = '16px sans-serif';
  }
  canvas.style.opacity = '1';
})();
<\/script>`
    : ''

  // Feed runtime script — fetches feed JSON and substitutes layer content at runtime
  let feedScript = ''
  if (feedUrl && feedBindings && Object.keys(feedBindings).length) {
    const bindingsJson = JSON.stringify(feedBindings)
    feedScript = `<script>
(function(){
  var feedUrl='${escapeHtml(feedUrl)}';
  var bindings=${bindingsJson};
  var params=new URLSearchParams(window.location.search);
  var rowIdx=params.has('row')?parseInt(params.get('row')):-1;
  fetch(feedUrl).then(function(r){return r.json()}).then(function(rows){
    if(!rows.length)return;
    var row=rowIdx>=0&&rowIdx<rows.length?rows[rowIdx]:rows[Math.floor(Math.random()*rows.length)];
    Object.keys(bindings).forEach(function(layerId){
      var el=document.querySelector('[data-id="'+layerId+'"]');
      if(!el)return;
      bindings[layerId].forEach(function(b){
        var val=row[b.column];
        if(val===undefined)return;
        if(b.property==='text'){el.textContent=val;}
        else if(b.property==='src'){var m=el.querySelector('img')||el.querySelector('video');if(m)m.src=val;}
        else if(b.property==='color'){el.style.color=val;}
        else if(b.property==='bgColor'||b.property==='fillColor'){el.style.background=val;}
        else if(b.property==='fontSize'){el.style.fontSize=val+'px';}
      });
    });
  }).catch(function(){});
})();
<\/script>`
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="ad.size" content="width=${fmt.w},height=${fmt.h}">
${gsapScript}
${motionPathScript}${customEaseScript}
${buildFontLink(layers, customFontFamilies)}
<style>
${buildCustomFontFaces(layers, customFonts)}
* { margin: 0; padding: 0; box-sizing: border-box; }
.ad { position: relative; width: ${fmt.w}px; height: ${fmt.h}px; overflow: hidden; background: ${bgColor}; }
.layer { position: absolute; }
</style>
</head>
<body>
<div class="ad"${pausedAt !== undefined ? ' style="opacity:0"' : ''}>
    ${layerDivs}
</div>
${includeAnimations ? buildBannerAudioManifest(layers.map(l => l.src ? { ...l, src: absSrc(l.src, options.baseUrl) } : l)) : ''}
${animScript}
${runtimeScript}
${initialFrameScript}${feedScript}
</body>
</html>`
}
