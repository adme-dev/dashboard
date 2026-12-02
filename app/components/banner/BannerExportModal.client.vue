<script setup lang="ts">
import JSZip from 'jszip'
import { planSlideDownloads } from '~/utils/banner-slide-downloads'
import { resolveSlides, slideAtTime, slidePoster } from '~/utils/banner-slides'
import { apiErrorDescription, apiErrorStatus } from '~/utils/apiError'
import { FORMATS, PLATFORM_META, resolveBannerFormat } from '~/utils/banner-constants'
import { buildBannerHTML } from '~/utils/banner-html-builder'
import { downloadBlob } from '~/utils/banner-download'
import type { Layer, ImageExportResult } from '~/types/banner-studio'
import { exportFormatLabel } from '~/utils/bannerExportPoll'
import type { ExportJob } from '~/utils/bannerExportPoll'
import { describeBannerVideoExportError } from '~/utils/bannerExportError'
import { createBannerVideoExportSession } from '~/utils/bannerVideoExport'
import { bannerRenderSuggestions, snapshotBannerSocialSuggestion } from '~/utils/bannerRenderSuggestions'

const props = defineProps<{ open: boolean, initialType?: 'html5' | 'png' | 'jpg' | 'gif' | 'mp4', socialSuggestion?: { caption?: string, suggestedSchedule?: string } }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const { state, activeLayers, activeSlides, saveProject } = useBannerStudio()
const { estimateSize } = useBannerFileSize()
const { getExportCustomFonts } = useBannerFonts(() => state.project?.clientId ?? null)
const toast = useToast()
const videoExportSession = createBannerVideoExportSession()
const apiFetch = $fetch as <T = unknown>(request: string, options?: {
  method?: string
  headers?: Record<string, string>
  body?: unknown
}) => Promise<T>

const selected = ref<Set<string>>(new Set(state.setKeys))
const imageSlideIndex = ref(String(Math.max(0, activeSlides.value.findIndex(slide => slide.id === slideAtTime(state.sets[state.activeKey], state.currentTime)?.id))))
const imageSlideOptions = computed(() => activeSlides.value.map((slide, index) => ({ label: `${index + 1} · ${slide.name}`, value: String(index) })))
const jpegSlides = computed(() => {
  const layouts = state.setKeys.map(key => resolveSlides(state.sets[key]))
  return layouts.reduce((longest, slides) => slides.length > longest.length ? slides : longest, activeSlides.value)
})
const jpegSelection = ref(new Set(jpegSlides.value.map((_, index) => index)))
const chooseJpegTime = ref(false)
const jpegTimestamp = ref(String(Number(state.currentTime.toFixed(3))))
const jpegTimeValid = computed(() => /^\d{1,3}(?:\.\d{1,3})?$/.test(jpegTimestamp.value) && Number(jpegTimestamp.value) <= 300)
function plannedJpegs(keys: string[]) {
  if (!chooseJpegTime.value) return planSlideDownloads(state.sets, keys, jpegSelection.value)
  if (!jpegTimeValid.value) return []
  const files = planSlideDownloads(state.sets, keys, Number(jpegTimestamp.value))
  return files.length === keys.length ? files : []
}
const jpegFiles = computed(() => plannedJpegs([...selected.value]))
const currentJpegs = computed(() => plannedJpegs([state.activeKey]))

function selectJpegSlide(index: number, checked: boolean) {
  if (checked) jpegSelection.value.add(index)
  else jpegSelection.value.delete(index)
}

const isExporting = ref(false)
const exportProgress = ref(0)
const currentJobs = ref<ExportJob[]>([])
const videoJobsUnavailable = ref(true)
const videoPendingFormats = ref<string[]>([])
const videoJobsBlocked = computed(() => videoJobsUnavailable.value || videoPendingFormats.value.some(key => selected.value.has(key)))
const currentVideoBlocked = computed(() => videoJobsUnavailable.value || videoPendingFormats.value.includes(state.activeKey))

watch(() => props.open, (open) => {
  if (open) {
    chooseJpegTime.value = false
    jpegTimestamp.value = String(Number(state.currentTime.toFixed(3)))
    selected.value = new Set(state.setKeys)
    jpegSelection.value = new Set(jpegSlides.value.map((_, index) => index))
    imageSlideIndex.value = String(Math.max(0, activeSlides.value.findIndex(slide => slide.id === slideAtTime(state.sets[state.activeKey], state.currentTime)?.id)))
    if (props.initialType) exportType.value = props.initialType
  }
})
watch(() => state.project?.id, () => {
  currentJobs.value = []
  videoJobsUnavailable.value = true
  videoPendingFormats.value = []
})

// Export type: html5, png, jpg, gif, mp4
const exportType = ref<'html5' | 'png' | 'jpg' | 'gif' | 'mp4'>(props.initialType || 'html5')
const imageQuality = ref<1 | 2>(1) // 1x or 2x retina
const jpgQuality = ref(90) // 0-100
const gifFps = ref(10) // 5-15
const videoFps = ref(24) // 24, 30, or 60
const videoCrf = ref(23) // 0-51 (lower = better quality)
const videoQuality = ref<1 | 2>(1) // 1x or 2x

const exportTypeOptions = [
  { label: 'HTML5', value: 'html5', icon: 'i-lucide-file-code', desc: 'Animated banner files' },
  { label: 'PNG', value: 'png', icon: 'i-lucide-image', desc: 'Static images (lossless)' },
  { label: 'JPG', value: 'jpg', icon: 'i-lucide-image', desc: 'Static images (compressed)' },
  { label: 'GIF', value: 'gif', icon: 'i-lucide-film', desc: 'Animated images' },
  { label: 'MP4', value: 'mp4', icon: 'i-lucide-video', desc: 'Video files (H.264)' }
]

const isImageExport = computed(() => exportType.value === 'png' || exportType.value === 'jpg')
const isGifExport = computed(() => exportType.value === 'gif')
const isVideoExport = computed(() => exportType.value === 'mp4')
const estimatedGifFrames = computed(() => Math.ceil(state.duration * gifFps.value))
const estimatedVideoFrames = computed(() => Math.ceil(state.duration * videoFps.value))

// Group by platform
const platformGroups = computed(() => {
  const groups: Record<string, string[]> = {}
  state.setKeys.forEach((key) => {
    const fmt = resolveBannerFormat(key)
    if (!fmt) return
    const platform = isVideoExport.value && ['Facebook', 'Instagram'].includes(fmt.platform) ? 'Social formats' : fmt.platform
    if (!groups[platform]) groups[platform] = []
    groups[platform].push(key)
  })
  return groups
})

function togglePlatform(platform: string) {
  const keys = platformGroups.value[platform] || []
  const allSelected = keys.every(k => selected.value.has(k))
  keys.forEach((k) => {
    if (allSelected) selected.value.delete(k)
    else selected.value.add(k)
  })
}

function toggleSize(key: string) {
  if (selected.value.has(key)) selected.value.delete(key)
  else selected.value.add(key)
}

function buildExportHTML(fmtKey: string, layers: Layer[]): string {
  const board = state.sets[fmtKey] || state.sets[state.activeKey]
  const slides = resolveSlides(board)
  if (isImageExport.value && (slides.length > 1 || board?.slides?.length)) {
    const slide = slides[Number(imageSlideIndex.value)]
    if (!slide) throw new Error('A selected layout does not contain this slide. Export matching layouts together.')
    layers = slidePoster({ ...board, layers }, slide.id).layers
  }
  return buildBannerHTML(fmtKey, layers, {
    playback: state.sets[fmtKey]?.playback || state.sets[state.activeKey]?.playback,
    includeAnimations: !isImageExport.value,
    bgColor: state.sets[fmtKey]?.bgColor || state.bgColor || '#0a0a10',
    customFonts: getExportCustomFonts(layers)
  })
}

function getScaledLayers(fmtKey: string): Layer[] {
  // Use existing layers for this size if available
  if (state.sets[fmtKey]?.layers) return state.sets[fmtKey].layers

  // Otherwise proportionally scale from active artboard
  const srcFmt = FORMATS[state.activeKey]
  const tgtFmt = FORMATS[fmtKey]
  if (!srcFmt || !tgtFmt) return []

  const srcLayers = activeLayers.value
  const sx = tgtFmt.w / srcFmt.w
  const sy = tgtFmt.h / srcFmt.h

  return srcLayers.map((l) => {
    const n = { ...JSON.parse(JSON.stringify(l)) }
    n.x = Math.round(l.x * sx)
    n.y = Math.round(l.y * sy)
    n.w = Math.round(l.w * sx)
    n.h = Math.round(l.h * sy)
    if (n.type === 'bg') {
      n.w = tgtFmt.w
      n.h = tgtFmt.h
    }
    if (n.fontSize) n.fontSize = Math.max(7, Math.round(n.fontSize * Math.min(sx, sy)))
    return n
  })
}

function downloadHTML(html: string, filename: string) {
  downloadBlob(new Blob([html], { type: 'text/html' }), filename)
}

function exportCurrent() {
  if (isVideoExport.value || isGifExport.value || isImageExport.value) {
    // For image/gif/video export of single size, use the bulk flow with just one format
    const keys = new Set([state.activeKey])
    const prevSelected = selected.value
    selected.value = keys
    const exportFn = isVideoExport.value ? exportVideos : isGifExport.value ? exportGifs : exportImages
    exportFn().finally(() => {
      selected.value = prevSelected
    })
    return
  }
  const html = buildExportHTML(state.activeKey, activeLayers.value)
  const fmt = FORMATS[state.activeKey]
  downloadHTML(html, `${state.project?.name || 'banner'}_${fmt.w}x${fmt.h}.html`)
  toast.add({ title: 'Exported', description: `${fmt.w}x${fmt.h} exported as HTML`, color: 'success' })
}

async function exportZip() {
  const keys = [...selected.value]
  if (!keys.length) return

  isExporting.value = true
  exportProgress.value = 0

  try {
    const zip = new JSZip()
    const projectName = state.project?.name || 'banners'

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const fmt = resolveBannerFormat(key)
      if (!fmt) continue
      const layers = getScaledLayers(key)
      const html = buildExportHTML(key, layers)
      zip.file(`${projectName}_${fmt.w}x${fmt.h}.html`, html)
      exportProgress.value = Math.round(((i + 1) / keys.length) * 100)
    }

    const blob = await zip.generateAsync({ type: 'blob' })
    downloadBlob(blob, `${projectName}_export.zip`)

    toast.add({ title: 'Export complete', description: `${keys.length} banners exported as ZIP`, color: 'success' })
    emit('update:open', false)
  } catch {
    toast.add({ title: 'Export failed', description: 'Something went wrong during export', color: 'error' })
  } finally {
    isExporting.value = false
    exportProgress.value = 0
  }
}

async function downloadJpegSlides(projectId: string) {
  const files = jpegFiles.value
  if (!files.length) throw new Error('Choose at least one slide and size.')
  const projectName = (state.project?.name || 'Banner').replace(/[^\p{L}\p{N} ._-]+/gu, '-')
  const scale = imageQuality.value
  const quality = jpgQuality.value
  const timestamp = chooseJpegTime.value ? Number(jpegTimestamp.value) : undefined
  if (state.isDirty || state.isSaving) await saveProject()
  const archives = new Map<string, JSZip>()
  for (const [position, file] of files.entries()) {
    const query = new URLSearchParams({ formatKey: file.key, index: String(file.index), scale: String(scale), quality: String(quality) })
    if (timestamp !== undefined) query.set('time', String(timestamp))
    const label = `${file.folder} slide ${file.index + 1}`
    const blob = await $fetch<Blob>(`/api/agency/banner-studio/projects/${projectId}/slide-image?${query}`, {
      responseType: 'blob',
      timeout: 30000,
      retry: 1,
      retryDelay: 1500,
      retryStatusCodes: [502, 503, 504]
    }).catch((error: unknown) => {
      const detail = apiErrorStatus(error) === null ? 'The renderer did not respond.' : apiErrorDescription(error, 'The renderer returned an error.')
      throw new Error(`Could not render ${label}. ${detail}`)
    })
    if (blob.type !== 'image/jpeg' || !blob.size) throw new Error(`Could not download ${label}. The renderer returned an empty or invalid JPEG.`)
    if (files.length === 1) downloadBlob(blob, `${projectName}-${file.folder}-${file.name}`)
    else {
      const archive = archives.get(file.folder) ?? new JSZip()
      archive.file(file.name, await blob.arrayBuffer())
      archives.set(file.folder, archive)
    }
    exportProgress.value = Math.round(95 * (position + 1) / files.length)
  }
  if (archives.size === 1) {
    const [size, archive] = [...archives][0]!
    downloadBlob(await archive.generateAsync({ type: 'blob' }), `${projectName}-${size}-px.zip`)
  } else if (archives.size > 1) {
    const bundle = new JSZip()
    for (const [size, archive] of archives) {
      bundle.file(`${projectName}-${size}-px.zip`, await archive.generateAsync({ type: 'uint8array' }))
    }
    downloadBlob(await bundle.generateAsync({ type: 'blob' }), `${projectName}-JPG.zip`)
  }
  toast.add({ title: 'Download ready', description: `${files.length} JPEG ${files.length === 1 ? 'file' : 'files'}`, color: 'success' })
}

async function exportImages() {
  const keys = [...selected.value]
  if (!keys.length) return

  if (!state.project?.id) {
    toast.add({ title: 'Save first', description: 'Save the project before exporting images', color: 'warning' })
    return
  }

  isExporting.value = true
  exportProgress.value = 0

  try {
    if (exportType.value === 'jpg') {
      await downloadJpegSlides(state.project.id)
      emit('update:open', false)
      return
    }
    // Build HTML for each selected format (static, no animations)
    const formats = keys.map((key) => {
      const fmt = resolveBannerFormat(key)
      if (!fmt) throw new Error(`Unknown canvas size: ${key}. Add a supported size before exporting.`)
      const layers = getScaledLayers(key)
      const html = buildExportHTML(key, layers)
      return { key, html, width: fmt.w, height: fmt.h }
    }).filter(Boolean)

    exportProgress.value = 20

    // Send to server for rendering
    const results = await apiFetch<ImageExportResult[]>('/api/agency/banner-studio/export-image', {
      method: 'POST',
      body: {
        projectId: state.project.id,
        formats,
        quality: imageQuality.value,
        format: exportType.value,
      }
    })

    exportProgress.value = 80

    if (results.length === 1) {
      // Single image — open in new tab for download
      window.open(results[0].url, '_blank')
    } else if (results.length > 1) {
      // Multiple images — download as ZIP
      const zip = new JSZip()
      const projectName = state.project?.name || 'banners'
      const ext = 'png'

      for (const result of results) {
        const fmt = FORMATS[result.formatKey]
        const filename = `${projectName}_${fmt?.w || 0}x${fmt?.h || 0}.${ext}`
        // Fetch the image blob
        const response = await fetch(result.url)
        const blob = await response.blob()
        zip.file(filename, blob)
      }

      exportProgress.value = 95

      const blob = await zip.generateAsync({ type: 'blob' })
      downloadBlob(blob, `${projectName}_images.zip`)
    }

    exportProgress.value = 100

    const qualityLabel = imageQuality.value === 2 ? '@2x' : ''
    toast.add({
      title: 'Export complete',
      description: `${results.length} ${exportType.value.toUpperCase()}${qualityLabel} images exported`,
      color: 'success'
    })
    emit('update:open', false)
  } catch (err: unknown) {
    const message = apiErrorDescription(err, 'Image export failed')
    toast.add({ title: 'Export failed', description: message, color: 'error' })
  } finally {
    isExporting.value = false
    exportProgress.value = 0
  }
}

async function exportGifs() {
  const keys = [...selected.value]
  if (!keys.length) return

  if (!state.project?.id) {
    toast.add({ title: 'Save first', description: 'Save the project before exporting GIFs', color: 'warning' })
    return
  }

  isExporting.value = true
  exportProgress.value = 0

  try {
    // Build HTML for each selected format (WITH animations for GSAP)
    const formats = keys.map((key) => {
      const fmt = resolveBannerFormat(key)
      if (!fmt) throw new Error(`Unknown canvas size: ${key}. Add a supported size before exporting.`)
      const layers = getScaledLayers(key)
      const html = buildBannerHTML(key, layers, {
        playback: state.sets[key]?.playback || state.sets[state.activeKey]?.playback,
        includeAnimations: true,
        bgColor: state.sets[key]?.bgColor || state.bgColor || '#0a0a10',
        customFonts: getExportCustomFonts(layers)
      })
      return { key, html, width: fmt.w, height: fmt.h }
    }).filter(Boolean)

    exportProgress.value = 10

    const results = await apiFetch<ImageExportResult[]>('/api/agency/banner-studio/export-gif', {
      method: 'POST',
      body: {
        projectId: state.project.id,
        formats,
        fps: gifFps.value
      }
    })

    exportProgress.value = 80

    if (results.length === 1) {
      window.open(results[0].url, '_blank')
    } else if (results.length > 1) {
      const zip = new JSZip()
      const projectName = state.project?.name || 'banners'

      for (const result of results) {
        const fmt = FORMATS[result.formatKey]
        const filename = `${projectName}_${fmt?.w || 0}x${fmt?.h || 0}.gif`
        const response = await fetch(result.url)
        const blob = await response.blob()
        zip.file(filename, blob)
      }

      exportProgress.value = 95

      const blob = await zip.generateAsync({ type: 'blob' })
      downloadBlob(blob, `${projectName}_gifs.zip`)
    }

    exportProgress.value = 100
    toast.add({
      title: 'Export complete',
      description: `${results.length} GIF${results.length > 1 ? 's' : ''} exported at ${gifFps.value}fps`,
      color: 'success'
    })
    emit('update:open', false)
  } catch (err: unknown) {
    const message = apiErrorDescription(err, 'GIF export failed')
    toast.add({ title: 'Export failed', description: message, color: 'error' })
  } finally {
    isExporting.value = false
    exportProgress.value = 0
  }
}

async function exportVideos() {
  if (isExporting.value || videoJobsBlocked.value) return
  const keys = [...selected.value]
  if (!keys.length) return

  if (!state.project?.id) {
    toast.add({ title: 'Save first', description: 'Save the project before exporting videos', color: 'warning' })
    return
  }

  isExporting.value = true
  exportProgress.value = 0

  const projectId = state.project.id
  const suggestionClientId = state.project.clientId
  const socialSuggestion = snapshotBannerSocialSuggestion(props.socialSuggestion)

  try {
    const formats = keys.map((key) => {
      const fmt = resolveBannerFormat(key)
      if (!fmt) throw new Error(`Unknown canvas size: ${key}. Add a supported size before exporting.`)
      const layers = getScaledLayers(key)
      const html = buildBannerHTML(key, layers, {
        playback: state.sets[key]?.playback || state.sets[state.activeKey]?.playback,
        includeAnimations: true,
        bgColor: state.sets[key]?.bgColor || state.bgColor || '#0a0a10',
        customFonts: getExportCustomFonts(layers)
      })
      return { key, html, width: fmt.w, height: fmt.h }
    }).filter(Boolean)

    // Enqueue render jobs
    const { jobIds } = await videoExportSession.attempt(async headers =>
      await apiFetch<{ jobIds: string[] }>('/api/agency/banner-studio/export-video', {
        method: 'POST',
        headers,
        body: {
          projectId,
          formats,
          fps: videoFps.value,
          quality: videoQuality.value,
          crf: videoCrf.value
        }
      })
    )

    if (!jobIds.length) throw new Error('No render jobs were created. Try exporting again.')
    bannerRenderSuggestions.remember(projectId, suggestionClientId, jobIds, socialSuggestion)
    if (state.project?.id === projectId) {
      currentJobs.value = jobIds.map((jobId, index) => ({
        jobId, formatKey: formats[index]?.key || '', status: 'queued', url: null, fileSize: null, error: null
      }))
      videoPendingFormats.value = [...new Set([...videoPendingFormats.value, ...keys])]
    }
    toast.add({ title: 'Video exports queued', description: `${jobIds.length} render jobs saved. You can close this dialog and return to check their status.`, color: 'success' })
  } catch (err: unknown) {
    const status = apiErrorStatus(err) ?? (err && typeof err === 'object' && 'status' in err ? err.status : null)
    const message = status === 503
      ? 'MP4 export isn\'t enabled yet — the render queue binding is not active'
      : describeBannerVideoExportError(err)
    toast.add({ title: 'Export failed', description: message, color: 'error' })
  } finally {
    isExporting.value = false
    exportProgress.value = 0
  }
}

function handleExport() {
  if (isVideoExport.value) {
    exportVideos()
  } else if (isGifExport.value) {
    exportGifs()
  } else if (isImageExport.value) {
    exportImages()
  } else {
    exportZip()
  }
}

const exportButtonLabel = computed(() => {
  if (isVideoExport.value) {
    return `Export ${selected.value.size} as MP4`
  }
  if (isGifExport.value) {
    return `Export ${selected.value.size} as GIF`
  }
  if (exportType.value === 'jpg') return `Download ${jpegFiles.value.length} JPEG${jpegFiles.value.length === 1 ? '' : 's'}`
  if (isImageExport.value) {
    const qualityLabel = imageQuality.value === 2 ? ' @2x' : ''
    return `Export ${selected.value.size} as ${exportType.value.toUpperCase()}${qualityLabel}`
  }
  return `Export ${selected.value.size} as ZIP`
})
</script>

<template>
  <UModal :open="props.open" @update:open="emit('update:open', $event)">
    <template #content>
      <div class="p-4 max-h-[90dvh] overflow-y-auto">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-semibold">
            Export Banners
          </h3>
          <UButton
            icon="i-lucide-x"
            variant="ghost"
            size="xs"
            @click="emit('update:open', false)"
          />
        </div>

        <!-- Export type selector -->
        <div class="flex gap-1.5 mb-4 p-1 bg-(--ui-bg) rounded-lg">
          <UButton
            v-for="opt in exportTypeOptions"
            :key="opt.value"
            color="neutral"
            variant="ghost"
            class="flex-1 justify-center"
            :class="exportType === opt.value
              ? 'bg-(--ui-bg-elevated) text-(--ui-text) shadow-sm'
              : 'text-(--ui-text-muted) hover:text-(--ui-text)'"
            @click="() => { exportType = opt.value as any }"
          >
            <UIcon :name="opt.icon" class="w-3.5 h-3.5" />
            {{ opt.label }}
          </UButton>
        </div>

        <!-- Image export options -->
        <div v-if="isImageExport" class="space-y-3 mb-4 p-3 bg-(--ui-bg) rounded-lg">
          <template v-if="exportType === 'jpg'">
            <UCheckbox v-model="chooseJpegTime" label="Export at a specific timestamp" />
            <UFormField v-if="chooseJpegTime" label="Timeline time (seconds)"
              description="Exports one frame per size at this point in the animation.">
              <input v-model="jpegTimestamp" type="number" min="0" max="300" step="0.001" aria-label="Timeline time (seconds)"
                class="w-full rounded-md border border-default bg-default px-3 py-2 text-sm" />
              <p v-if="!jpegTimeValid || (selected.size && !jpegFiles.length)" class="mt-1 text-xs text-error">
                Enter a time within the duration of each size you want to download.
              </p>
            </UFormField>
          </template>
          <UFormField v-if="exportType === 'jpg' && !chooseJpegTime && jpegSlides.length > 1" label="Slides">
            <UCheckbox label="All slides" :model-value="jpegSelection.size === jpegSlides.length ? true : jpegSelection.size ? 'indeterminate' : false"
              @update:model-value="jpegSelection = new Set($event === true ? jpegSlides.map((_, index) => index) : [])" />
            <div class="mt-2 grid grid-cols-2 gap-2 max-h-40 overflow-y-auto">
              <UCheckbox v-for="(slide, index) in jpegSlides" :key="index" :label="`${index + 1} · ${slide.name}`"
                :model-value="jpegSelection.has(index)" @update:model-value="selectJpegSlide(index, $event === true)" />
            </div>
          </UFormField>
          <UFormField v-else-if="exportType === 'png' && activeSlides.length > 1" label="Slide">
            <USelect v-model="imageSlideIndex" :items="imageSlideOptions" class="w-full" />
          </UFormField>
          <!-- Resolution -->
          <UFormField label="Resolution">
            <div class="flex gap-2">
              <UButton
                color="neutral"
                variant="outline"
                class="flex-1 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors"
                :class="imageQuality === 1
                  ? 'border-(--ui-primary) bg-(--ui-primary)/10 text-(--ui-primary)'
                  : 'border-(--ui-border) text-(--ui-text-muted) hover:border-(--ui-text-muted)'"
                @click="() => { imageQuality = 1 }"
              >
                Standard (1x)
              </UButton>
              <UButton
                color="neutral"
                variant="outline"
                class="flex-1 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors"
                :class="imageQuality === 2
                  ? 'border-(--ui-primary) bg-(--ui-primary)/10 text-(--ui-primary)'
                  : 'border-(--ui-border) text-(--ui-text-muted) hover:border-(--ui-text-muted)'"
                @click="() => { imageQuality = 2 }"
              >
                Retina (2x)
              </UButton>
            </div>
          </UFormField>

          <!-- JPG quality slider -->
          <UFormField v-if="exportType === 'jpg'" :label="`Quality · ${jpgQuality}%`">
            <USlider v-model="jpgQuality" :min="60" :max="100" :step="5" class="w-full" />
          </UFormField>
        </div>

        <!-- GIF export options -->
        <div v-if="isGifExport" class="space-y-3 mb-4 p-3 bg-(--ui-bg) rounded-lg">
          <UFormField :label="`Frame rate · ${gifFps} fps`">
            <USlider v-model="gifFps" :min="5" :max="15" :step="1" class="w-full" />
          </UFormField>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-(--ui-text-muted)">
              Est. frames: <span class="font-mono">{{ estimatedGifFrames }}</span>
            </span>
            <span v-if="estimatedGifFrames > 50" class="text-amber-500 flex items-center gap-1">
              <UIcon name="i-lucide-alert-triangle" class="w-3 h-3" />
              May take a while
            </span>
          </div>
        </div>

        <!-- MP4 export options -->
        <div v-if="isVideoExport" class="space-y-3 mb-4 p-3 bg-(--ui-bg) rounded-lg">
          <!-- Frame rate -->
          <UFormField label="Frame rate">
            <div class="flex gap-2">
              <UButton
                v-for="fps in [24, 30, 60]"
                :key="fps"
                color="neutral"
                variant="outline"
                class="flex-1 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors"
                :class="videoFps === fps
                  ? 'border-(--ui-primary) bg-(--ui-primary)/10 text-(--ui-primary)'
                  : 'border-(--ui-border) text-(--ui-text-muted) hover:border-(--ui-text-muted)'"
                @click="() => { videoFps = fps }"
              >
                {{ fps }}fps
              </UButton>
            </div>
          </UFormField>

          <!-- Resolution -->
          <UFormField label="Resolution">
            <div class="flex gap-2">
              <UButton
                color="neutral"
                variant="outline"
                class="flex-1 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors"
                :class="videoQuality === 1
                  ? 'border-(--ui-primary) bg-(--ui-primary)/10 text-(--ui-primary)'
                  : 'border-(--ui-border) text-(--ui-text-muted) hover:border-(--ui-text-muted)'"
                @click="() => { videoQuality = 1 }"
              >
                Standard (1x)
              </UButton>
              <UButton
                color="neutral"
                variant="outline"
                class="flex-1 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors"
                :class="videoQuality === 2
                  ? 'border-(--ui-primary) bg-(--ui-primary)/10 text-(--ui-primary)'
                  : 'border-(--ui-border) text-(--ui-text-muted) hover:border-(--ui-text-muted)'"
                @click="() => { videoQuality = 2 }"
              >
                Retina (2x)
              </UButton>
            </div>
          </UFormField>

          <!-- CRF quality -->
          <UFormField :label="`Quality (CRF) · ${videoCrf}`">
            <USlider v-model="videoCrf" :min="15" :max="35" :step="1" class="w-full" />
            <div class="flex justify-between text-[10px] text-(--ui-text-dimmed) mt-0.5">
              <span>Higher quality</span>
              <span>Smaller file</span>
            </div>
          </UFormField>

          <!-- Estimated frames -->
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-(--ui-text-muted)">
              Est. frames: <span class="font-mono">{{ estimatedVideoFrames }}</span>
            </span>
            <span v-if="estimatedVideoFrames > 300" class="text-amber-500 flex items-center gap-1">
              <UIcon name="i-lucide-alert-triangle" class="w-3 h-3" />
              May take a while
            </span>
          </div>
        </div>

        <!-- Platform checkboxes -->
        <div class="space-y-3 mb-4 max-h-[280px] overflow-y-auto">
          <div v-for="(keys, platform) in platformGroups" :key="platform">
            <div class="flex items-center gap-2 mb-1.5">
              <UCheckbox
                :model-value="keys.every(k => selected.has(k))"
                @update:model-value="togglePlatform(platform)"
              />
              <span
                class="w-2.5 h-2.5 rounded-full"
                :style="{ backgroundColor: PLATFORM_META[platform]?.color || '#888' }"
              />
              <span class="text-sm font-semibold">{{ PLATFORM_META[platform]?.label || platform }}</span>
            </div>
            <div class="ml-6 space-y-1">
              <div
                v-for="key in keys"
                :key="key"
                class="flex items-center gap-2"
              >
                <UCheckbox
                  :model-value="selected.has(key)"
                  @update:model-value="toggleSize(key)"
                />
                <span class="text-xs">{{ exportFormatLabel(key, FORMATS[key]?.name) }}</span>
                <span class="text-[11px] font-mono text-(--ui-text-muted)">{{ FORMATS[key]?.w }}x{{ FORMATS[key]?.h }}</span>
                <span v-if="isImageExport && imageQuality === 2" class="text-[10px] text-(--ui-text-dimmed)">
                  ({{ (FORMATS[key]?.w || 0) * 2 }}x{{ (FORMATS[key]?.h || 0) * 2 }})
                </span>
                <BannerFileSizeMeter
                  v-if="exportType === 'html5' && state.sets[key]"
                  :total="estimateSize(key).total"
                  compact
                  class="flex-1"
                />
              </div>
            </div>
          </div>
        </div>

        <!-- Platform validation -->
        <div v-if="state.project?.id && exportType === 'html5'" class="mb-4 p-3 bg-(--ui-bg) rounded-lg">
          <div class="text-xs font-medium text-(--ui-text-muted) mb-2">
            HTML5 display-ad compliance
          </div>
          <BannerValidationBadges :project-id="state.project.id" />
        </div>

        <!-- Progress -->
        <div v-if="isExporting && !isVideoExport" class="mb-4">
          <div class="flex items-center justify-between mb-1">
            <span class="text-xs text-(--ui-text-muted)">
              {{ isGifExport ? 'Generating GIFs...' : isImageExport ? 'Rendering images...' : 'Exporting...' }}
            </span>
            <span class="text-xs font-mono text-(--ui-text-muted)">{{ exportProgress }}%</span>
          </div>
          <div class="h-1.5 bg-(--ui-bg) rounded-full overflow-hidden">
            <div
              class="h-full bg-(--ui-primary) rounded-full transition-all duration-200"
              :style="{ width: `${exportProgress}%` }"
            />
          </div>
        </div>

        <p v-if="isExporting && isVideoExport" role="status" class="mb-4 text-xs text-muted">
          Submitting render jobs…
        </p>

        <BannerVideoResults
          v-if="state.project?.id && isVideoExport"
          :key="state.project.id"
          :project-id="state.project.id"
          :project-name="state.project.name"
          :client-id="state.project.clientId"
          :completed="currentJobs"
          :social-suggestion="props.socialSuggestion"
          :open="props.open"
          @blocked="videoJobsUnavailable = $event"
          @pending-formats="videoPendingFormats = $event"
        />

        <!-- Actions -->
        <div class="flex gap-2 pt-3 border-t border-(--ui-border)">
          <UButton
            :label="isVideoExport ? 'Export Current as MP4' : isGifExport ? 'Export Current as GIF' : isImageExport ? `Export Current as ${exportType.toUpperCase()}` : 'Export Current Size'"
            :icon="isVideoExport ? 'i-lucide-video' : isGifExport ? 'i-lucide-film' : isImageExport ? 'i-lucide-image' : 'i-lucide-file-code'"
            variant="outline"
            size="sm"
            :disabled="isExporting || (exportType === 'jpg' && !currentJpegs.length) || (isVideoExport && currentVideoBlocked)"
            @click="exportCurrent"
          />
          <UButton
            :label="exportButtonLabel"
            :icon="isVideoExport ? 'i-lucide-video' : isGifExport ? 'i-lucide-film' : isImageExport ? 'i-lucide-images' : 'i-lucide-archive'"
            size="sm"
            class="flex-1"
            :disabled="selected.size === 0 || (exportType === 'jpg' && !jpegFiles.length) || isExporting || (isVideoExport && videoJobsBlocked)"
            :loading="isExporting"
            @click="handleExport"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
