import type { BannerTextRun } from '../../shared/bannerWordPop'

// Banner Studio Types

export interface BannerFormat {
  key: string
  w: number
  h: number
  name: string
  label: string
  platform: 'Google' | 'Facebook' | 'Instagram' | 'TikTok' | 'LinkedIn' | 'Custom'
  icon: string
}

export type LayerType = 'bg' | 'image' | 'video' | 'text' | 'button' | 'rect' | 'audio'

export const bannerBlendModes = [
  'normal', 'darken', 'multiply', 'color-burn', 'lighten', 'screen', 'color-dodge',
  'overlay', 'soft-light', 'hard-light', 'difference', 'exclusion', 'hue',
  'saturation', 'color', 'luminosity',
] as const

export type BannerBlendMode = typeof bannerBlendModes[number]

export type AnimInType =
  | 'none' | 'fadeIn' | 'slideL' | 'slideR' | 'slideU' | 'slideD'
  | 'zoomIn' | 'zoomOut' | 'spinIn' | 'bounceIn' | 'elastic' | 'kenBurns'

export type AnimOutType =
  | 'none' | 'fadeOut' | 'slideL' | 'slideR' | 'slideU' | 'slideD'
  | 'zoomIn' | 'zoomOut' | 'spinOut'

// Keyframe animation types (Phase 4b)
export type KeyframeProperty = 'opacity' | 'x' | 'y' | 'z' | 'scaleX' | 'scaleY' | 'rotation' | 'rotationX' | 'rotationY' | 'blur' | 'originY'

export interface Keyframe {
  time: number    // seconds on timeline
  value: number   // property value at this time
  easing?: string // easing to NEXT keyframe (GSAP or cubic-bezier)
}

export interface AnimPreset {
  id: AnimInType
  label: string
  icon: string
  from: Record<string, number>
  special?: string
  ease?: string
}

export interface AnimOutPreset {
  id: AnimOutType
  label: string
  icon: string
  to: Record<string, number>
}

export interface MotionPathPoint {
  x: number   // offset from layer.x
  y: number   // offset from layer.y
}

export interface MotionPathTween {
  startTime: number    // absolute time on timeline
  endTime: number      // absolute time on timeline
  pathStart: number    // 0-1, start progress on path
  pathEnd: number      // 0-1, end progress on path
  ease?: string
}

export interface Layer {
  id: number
  type: LayerType
  name: string
  /** Shared content identity across independently positioned sizes in one design set. */
  linkId?: string
  /** Timeline organisation only; members keep independent canvas transforms. */
  timelineGroup?: { id: string, name: string } | null
  /** Scene ownership; absent layers can span the whole sequence. */
  slideId?: string
  /** Audio explicitly owned by the whole sequence, even when its current timing fits one slide. */
  audioAcrossSlides?: boolean
  /** A source scene fades as one composited group while its layers remain editable. */
  slideFade?: { exit?: { at: number, duration: number, ease: string }, id: string, start: number, end: number, duration: number, ease: string }
  /** Generated, locked fade-through-background overlay. */
  slideTransitionFor?: string
  // Position & size
  x: number
  y: number
  w: number
  h: number
  zIndex: number
  opacity: number
  /** Original opacity track retained while the layer opacity slider rescales it. */
  opacityTrackSource?: { opacity: number, frames: Keyframe[] }
  rotation?: number
  /** Static inner rotation of an imported editable shape, before its frame animation. */
  contentRotation?: number
  /** A centered perspective on an image's editable X-axis flip. */
  textTilt?: { perspective: number, width: number, height: number }
  textSweep?: { wholeRow?: boolean, gradient: string, at: number, duration: number, iterations: number }
  textTracking?: { from: number, to: number, width: number, glyphScale: number, at: number, duration: number, ease: string }
  imageFlipPerspective?: number
  /** Source content scheduled after the authored loop, retained hidden for editing. */
  sourceInactiveTiming?: { start: number, loopEnd: number }
  flipX?: boolean
  flipY?: boolean
  /** Local pixel pivot; may lie outside a split text row. Defaults to CSS centre. */
  transformOrigin?: { x: number, y: number }
  mixBlendMode?: BannerBlendMode
  // Visibility
  locked?: boolean
  hidden?: boolean
  /** Imported hard-cut scenes use an explicit presence window. */
  clipToPresence?: boolean
  // Text properties
  text?: string
  /** Safe inline superscripts; rendered only while their text matches the layer. */
  textRuns?: BannerTextRun[]
  /** Reviewed TheBrief per-word entrance; words remain one editable text layer. */
  wordPop?: import('../../shared/bannerImportedMotion').BannerWordEntrance
  reveal?: import('../../shared/bannerImportedMotion').BannerReveal
  fontSize?: number
  fontWeight?: number
  fontFamily?: string
  /** Exact managed face; family remains the readable label. */
  fontAssetId?: string
  /** Imported text can include a larger whitespace run that determines its baseline. */
  lineBoxFontSize?: number
  textAntialias?: boolean
  color?: string
  textTransform?: string
  letterSpacing?: string
  lineHeight?: number
  textAlign?: string
  // Text effects
  fontStyle?: 'normal' | 'italic'
  textShadow?: string
  textStroke?: string
  textPaintOrder?: 'fill' | 'stroke'
  gradientColors?: string[]
  textDepth?: import('../../shared/bannerEffects').BannerTextDepth
  /** Generated material clipped through the native font, not raster lettering. */
  textTexture?: string
  /** Static CSS filter chain, validated by the shared bounded filter contract. */
  visualFilter?: string
  effectOrigin?: { sourceLayerId: number, text: string, recipe: import('../../shared/bannerEffects').BannerEffectRecipe }
  // Background (for bg layer or text badges)
  bgColor?: string
  // Image/video
  src?: string
  srcType?: 'image' | 'video' // default 'image'
  fit?: 'cover' | 'contain' | 'fill'
  imageOuterFilter?: string
  shapeDropShadow?: import('../../shared/bannerEffects').BannerImageDropShadow | null
  imageDropShadow?: import('../../shared/bannerEffects').BannerImageDropShadow | null
  imageBackground?: { size: string, position: string, repeat: 'repeat' | 'no-repeat' }
  imageCrop?: import('../../shared/bannerImageCrop').BannerImageCrop
  videoCrop?: import('../../shared/bannerImageCrop').BannerImageCrop
  /** Marks an image layer as the brand logo so brand kits can swap it */
  isLogo?: boolean
  /**
   * Set by "Import image as layers". `logoPlaceholder` marks a logo the model redrew,
   * which still needs replacing with the real logo file.
   */
  importedFrom?: { jobId: string, role: 'base' | 'element' | 'text' | 'text-source', kind?: string, logoPlaceholder?: boolean }
  focalX?: number // 0-100, default 50 (center)
  focalY?: number // 0-100, default 50 (center)
  /** Video media clock (see shared/bannerVideoClock): clip in/out points in seconds and clip looping. */
  mediaMask?: 'fadeTop' | 'scallopedCorner'
  mediaStart?: number
  mediaEnd?: number
  mediaLoop?: boolean
  videoVolume?: number // 0–1, defaults to silent for existing clips
  // Button
  /** Style-guide treatment to retain when a brand kit is reapplied. */
  brandButtonVariant?: 'primary' | 'secondary' | 'dark-secondary'
  textColor?: string
  cornerRadii?: [number, number, number, number] // top left, top right, bottom right, bottom left
  borderRadius?: number
  borderWidth?: number
  borderColor?: string
  paddingH?: number
  paddingV?: number
  // Rect
  fillColor?: string
  /** Ellipse inscribed in the layer box (CSS 50% radii); borderRadius applies to rectangles only. */
  rectShape?: import('../../shared/bannerShapes').BannerShape
  // Audio
  volume?: number       // 0-1, default 1
  muted?: boolean       // default false
  loopAudio?: boolean   // loop the audio source within presence range
  audioFadeIn?: number  // seconds, 0 disables the fade
  audioFadeOut?: number // seconds, 0 disables the fade
  // Animation
  animIn: AnimInType
  /** Absolute start of a directly positioned entrance or exit block. */
  animInStart?: number
  animOutStart?: number
  animInDur: number
  startTime: number
  endTime: number
  ease?: string
  animOut?: AnimOutType
  animOutEase?: string
  outDur?: number
  // Keyframe animation (Phase 4b) — overrides preset when present
  keyframes?: Partial<Record<KeyframeProperty, Keyframe[]>>
  /** Labels only for motion deliberately authored in the editor. */
  animationClips?: Array<{ start: number, end: number, label: string }>
  // Feed bindings (Phase 3a)
  feedBindings?: FeedBinding[]
  // Mask properties
  isMask?: boolean
  maskShape?: 'rect' | 'ellipse'
  maskTargetIds?: number[]
  maskInvert?: boolean
  // Motion path (curved trajectory animation)
  motionPath?: MotionPathPoint[]
  motionPathCurviness?: number     // 0 = sharp, 1 = smooth, 2 = very curvy (default 1)
  motionPathAutoRotate?: boolean   // orient layer to follow path direction
  motionPathTweens?: MotionPathTween[]  // chained tweens along the path
  // Legacy aliases (kept for compatibility)
  delay?: number
  dur?: number
}

export interface BannerPlayback {
  /** Seconds per cycle. 0 loops means continuous; otherwise total plays. */
  duration: number
  loopCount: number
}

export interface BannerSlide {
  id: string
  name: string
  duration: number
  /** Transition after this slide; its duration is contained within the sequence. */
  transition?: { type: 'fade', duration: number }
}

export interface ArtboardState {
  motorstackSource?: { kitId: string, offerId: string, checkedAt: string }
  posterTime?: number
  slides?: BannerSlide[]
  playback?: BannerPlayback
  layers: Layer[]
  bgColor?: string
}

export interface BannerFolder {
  id: string
  name: string
  parentId: string | null
  position: number
  sourcePath?: string[] | null
}

export interface BannerProject {
  folderId?: string | null
  id: string
  name: string
  clientId: string | null
  clientName?: string
  canvasData: Record<string, ArtboardState>
  thumbnailUrl: string | null
  status: 'draft' | 'published'
  tags: string[]
  createdBy: string
  createdAt: string
  updatedAt: string
}

/** Library reads carry dimensions and populated keys, without editable layer data. */
export type BannerProjectSummary = Omit<BannerProject, 'canvasData'> & {
  formats: string[]
  populatedFormats?: string[]
}

export interface BannerAsset {
  id: string
  name: string
  mimeType: string
  fileSize: number
  r2Key: string
  url: string
  thumbnailUrl: string | null
  tags: string[]
  uploadedBy: string
  createdAt: string
}

export interface BannerTemplate {
  id: string
  name: string
  category: string
  thumbnail?: string
  layers: (fmt: { w: number; h: number }) => Partial<Layer>[]
}

export interface BannerExportRecord {
  id: string
  projectId: string
  formatKey: string
  r2Key: string
  url: string
  fileSize: number | null
  exportType: 'html5' | 'png' | 'jpg' | 'gif'
  quality: number
  exportedBy: string
  exportedAt: string
}

// Brand Kit
export type BrandColorRole = 'primary' | 'secondary' | 'accent' | 'background' | 'text' | 'extra'
export type BrandFontRole = 'heading' | 'body' | 'extra'

export interface BrandKitColor {
  role: BrandColorRole
  hex: string
  /** Optional human name, e.g. "Leapmotor Green" */
  label?: string
}

export interface BrandKitFont {
  role: BrandFontRole
  family: string
  weights: number[]
  defaultWeight?: number
  assets?: Array<{ id: string, weight: number }>
}

export interface BrandKitLogo {
  name: string
  url: string
  r2Key: string
  /** Which backgrounds this mark is designed for */
  variant?: 'light' | 'dark' | 'any'
}

export interface BannerBrandKit {
  id: string
  clientId: string | null
  clientName?: string
  clientLogoUrl?: string | null
  name: string
  colors: BrandKitColor[]
  fonts: BrandKitFont[]
  logos: BrandKitLogo[]
  guidelines: string | null
  isDefault: boolean
  sourceUrl?: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface BrandKitVersion {
  id: string
  brandKitId: string
  version: number
  note: string | null
  createdBy: string | null
  createdAt: string
  snapshot: Pick<BannerBrandKit, 'name' | 'colors' | 'fonts' | 'logos' | 'guidelines'>
}

/** What "Extract from website" returns before the user confirms */
export interface BrandKitExtraction {
  draft?: boolean
  warnings?: string[]
  stylesheetsRead?: number
  name: string
  sourceUrl: string
  colors: BrandKitColor[]
  fonts: BrandKitFont[]
  logos: BrandKitLogo[]
}

// Image Export
export interface ImageExportFormat {
  key: string
  html: string
  width: number
  height: number
}

export interface ImageExportOptions {
  projectId: string
  formats: ImageExportFormat[]
  quality: 1 | 2
  format: 'png' | 'jpg'
  jpgQuality?: number
}

export interface GifExportOptions {
  projectId: string
  formats: ImageExportFormat[]
  fps?: number // default 10
}

export interface ImageExportResult {
  formatKey: string
  url: string
  fileSize: number
}

export interface DragState {
  type: 'move' | 'resize'
  layerId: number
  startX: number
  startY: number
  origX: number
  origY: number
  origW?: number
  origH?: number
  resizeHandle?: string
  scale: number
}

export interface SelectionState {
  layerId: number | null
  multiSelect: number[]
}

export interface UndoAction {
  formatKey?: string
  type: string
  before: any
  after: any
}

export interface BannerSetDef {
  id: string
  name: string
  keys: string[]
  desc: string
}

export interface ElementDef {
  name: string
  layer: (fmt: { w: number; h: number }) => Partial<Layer>
  extra?: (fmt: { w: number; h: number }) => Partial<Layer>[]
}

export interface ElementCategory {
  cat: string
  items: ElementDef[]
}

export interface PlatformMeta {
  color: string
  bg: string
  label: string
}

// Phase 1b: Published Banners & Ad Tags
export interface BannerPublished {
  id: string
  projectId: string
  formatKey: string
  version: number
  r2Key: string
  url: string
  clickUrl: string | null
  impressionPixel: string | null
  clickPixel: string | null
  width: number
  height: number
  fileSize: number | null
  isLive: boolean
  publishedBy: string
  publishedAt: string
  updatedAt: string
}

export type AdTagType = 'iframe' | 'javascript' | 'amphtml'

export interface AdTagConfig {
  type: AdTagType
  clickUrl?: string
  impressionPixel?: string
  clickPixel?: string
}

export interface AdTagResult {
  type: AdTagType
  code: string
  formatKey: string
  width: number
  height: number
}

// Phase 2b: Template Marketplace
export interface BannerTemplateDB {
  id: string
  name: string
  category: string
  description: string | null
  canvasData: Record<string, ArtboardState>
  thumbnailUrl: string | null
  previewUrl: string | null
  isSystem: boolean
  tags: string[]
  formats: string[]
  usageCount: number
  createdBy: string
  createdAt: string
}

// Phase 3a: Data Feeds
export interface FeedColumn {
  name: string
  type: 'text' | 'number' | 'url' | 'color'
}

export interface BannerFeed {
  id: string
  projectId: string
  name: string
  sourceType: 'csv' | 'json'
  columns: FeedColumn[]
  rowCount: number
  r2Key: string | null
  dataUrl: string | null
  sampleData: Record<string, string>[]
  uploadedBy: string
  createdAt: string
  updatedAt: string
}

export interface FeedBinding {
  feedId: string
  column: string
  property: string
}

// Phase 3b: DCO (Dynamic Creative Optimization)
export interface BannerVariant {
  id: string
  projectId: string
  feedId: string
  formatKey: string
  rowIndex: number
  rowData: Record<string, string>
  r2Key: string
  url: string
  width: number
  height: number
  fileSize: number | null
  clickUrl: string | null
  isLive: boolean
  generatedBy: string
  generatedAt: string
}

export interface DCOGenerateRequest {
  projectId: string
  feedId: string
  formatKey: string
  html: string
  width: number
  height: number
  rowIndex: number
  rowData: Record<string, string>
  clickUrl?: string
}

export interface DCOGenerateResult {
  total: number
  generated: number
  errors: number
  variants: BannerVariant[]
}

// ── Custom HTML Templates ──

export interface CustomTemplateVariable {
  name: string
  label: string
  type: 'text' | 'color' | 'url' | 'number'
  default: string
  group?: string
}

export interface CustomTemplate {
  id: string
  name: string
  category: string
  description: string | null
  tags: string[]
  html: string
  css: string
  js: string
  variables: CustomTemplateVariable[]
  width: number
  height: number
  thumbnailUrl: string | null
  previewUrl: string | null
  externalScripts: string[]
  externalStyles: string[]
  isSystem: boolean
  usageCount: number
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface CustomTemplateInstance {
  id: string
  templateId: string
  templateName?: string
  templateCategory?: string
  name: string
  htmlOverride: string | null
  cssOverride: string | null
  jsOverride: string | null
  variableValues: Record<string, string>
  width: number | null
  height: number | null
  publishedUrl: string | null
  r2Key: string | null
  isPublished: boolean
  clickUrl: string | null
  impressionPixel: string | null
  clickPixel: string | null
  clientId: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

// ── Banner Dissector Types ──

export type TokenType =
  | 'price' | 'price_label' | 'model_name' | 'brand'
  | 'campaign_label' | 'color' | 'font_size' | 'disclaimer'
  | 'cta_label' | 'image_asset'

export interface DesignToken {
  id: string
  type: TokenType
  value: string
  label: string
  editable: boolean
  required: boolean
  validation?: {
    maxLength?: number
    pattern?: string
    allowedValues?: string[]
  }
  affects_layers: string[]
}

export type DissectorLayerType = 'graphic_text' | 'live_text' | 'vehicle' | 'logo' | 'background'

export interface DissectorLayer {
  id: string
  type: DissectorLayerType
  description: string
  z_index: number
  editable: boolean
  export_as_png: boolean
  region: { x: number; y: number; width: number; height: number }
  asset_path?: string
  r2_url?: string
  render_as?: 'html'
  token_bindings?: string[]
  typography?: Record<string, { font_weight: string; font_size: string; color: string }>
  font_notes?: string
  mask?: string // Gemini segmentation mask (base64 PNG)
}

export interface DissectorManifest {
  jobId: string
  version: '2.0'
  brand: string
  campaign_type: string
  banner_size: string
  processed_at: string
  status: 'analyzing' | 'segmenting' | 'complete' | 'failed'
  error?: string
  tokens: Record<string, DesignToken>
  layers: DissectorLayer[]
}

// ── AI Layer Edit Types ──

export interface EditLayerResult {
  url: string
  r2Key: string
  seed: number | null
}

// ── AI Image Generation Types ──

export interface GenerateImageResult {
  status?: 'ready' | 'review_blocked'
  modelId?: string
  url: string
  r2Key: string
  seed: number | null
}

