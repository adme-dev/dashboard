<script setup lang="ts">
import { FORMAT_SAFE_ZONE_MAP, SAFE_ZONE_MAP } from '~/utils/banner-safe-zones'
import { motorstackBrandId } from '~~/shared/bannerBrandGuides'
import { FORMATS } from '~/utils/banner-constants'
import { buildBannerHTML } from '~/utils/banner-html-builder'
import { isAmbiguousApiFailure } from '~/utils/apiError'
import { useElementSize, useLocalStorage } from '@vueuse/core'
import { timelineDockSize } from '~/utils/banner-workspace'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const projectId = computed(() => route.params.id as string)
const apiFetch = $fetch as <T = unknown>(request: string) => Promise<T>
let createProjectIdempotencyKey = crypto.randomUUID()

const {
  state,
  applyBrandKit,
  activeLayers,
  activeFormat,
  selectedLayer,
  allFormats,
  canUndo,
  canRedo,
  selectLayer,
  addLayer,
  removeLayer,
  duplicateLayer,
  updateLayer,
  setActiveArtboard,
  loadProject,
  writeCanvas,
  saveProject,
  initDefault,
  undo,
  redo,
  syncAllFromActive,
  loadBannerSet,
  loadTemplate,
  copyLayer,
  cutLayer,
  pasteLayer,
  bringToFront,
  sendToBack,
} = useBannerStudio()

// Load the matched MotorStack/client kit and its actual font faces on project open.
const { kit: currentBrandKit } = useBannerProjectBrand(true)

// Timeline integration
const { togglePlay, restartTimeline, stopTimeline, buildTimeline, destroyTimeline, pauseTimeline, animationPreview } = useBannerTimeline()
const canvasRef = ref<any>(null)

// Realtime collaboration
const { connect: connectRealtime, disconnect: disconnectRealtime, remoteUsers } = useBannerRealtime()

// Timeline resize
const editorRoot = ref<HTMLElement | null>(null)
const { width: editorWidth, height: editorHeight } = useElementSize(editorRoot)
const preferredTimelineHeight = useLocalStorage('banner-studio-timeline-height', 0)
const timelineDock = computed(() => timelineDockSize(editorHeight.value, preferredTimelineHeight.value))
const tlCollapsed = ref(false)
const tlResizing = ref(false)
let tlResizeStartY = 0
let tlResizeStartH = 0

function onTlResizeStart(e: PointerEvent) {
  if (e.button !== 0) return
  e.preventDefault()
  tlResizing.value = true
  tlResizeStartY = e.clientY
  tlResizeStartH = tlCollapsed.value ? 0 : timelineDock.value.height
  window.addEventListener('pointermove', onTlResizeMove)
  window.addEventListener('pointerup', onTlResizeEnd)
  window.addEventListener('pointercancel', onTlResizeEnd)
}
function resizeTimeline(height: number) {
  const { min, max } = timelineDock.value
  preferredTimelineHeight.value = Math.min(max, Math.max(min, height))
  tlCollapsed.value = false
}
function onTlResizeMove(e: PointerEvent) {
  const delta = tlResizeStartY - e.clientY
  if (tlCollapsed.value && delta <= 0) return
  resizeTimeline(tlResizeStartH + delta)
}
function onTlResizeEnd() {
  tlResizing.value = false
  window.removeEventListener('pointermove', onTlResizeMove)
  window.removeEventListener('pointerup', onTlResizeEnd)
  window.removeEventListener('pointercancel', onTlResizeEnd)
}
function toggleTimeline() {
  tlCollapsed.value = !tlCollapsed.value
}
function onTimelineResizeKey(event: KeyboardEvent) {
  switch (event.key) {
    case 'ArrowUp':
      resizeTimeline(tlCollapsed.value ? timelineDock.value.height : timelineDock.value.height + 24)
      break
    case 'ArrowDown':
      resizeTimeline(timelineDock.value.height - 24)
      break
    case 'Home':
      resizeTimeline(timelineDock.value.min)
      break
    case 'End':
      resizeTimeline(timelineDock.value.max)
      break
    case 'Enter':
      toggleTimeline()
      break
    default:
      return
  }
  event.preventDefault()
  event.stopPropagation()
}
onBeforeUnmount(onTlResizeEnd)

let disposed = false
let rebuildTimer: ReturnType<typeof setTimeout> | null = null
function rebuildTimeline() {
  if (state.isPlaying) return
  // Debounce rebuilds — layers fire many reactive changes during init
  if (rebuildTimer) clearTimeout(rebuildTimer)
  rebuildTimer = setTimeout(() => {
    nextTick(() => {
      if (state.isPlaying || disposed) return
      const el = canvasRef.value?.getActiveArtboardEl?.()
      if (el) {
        buildTimeline(el, activeLayers.value)
      }
    })
  }, 50)
}

// Rebuild timeline when active artboard or layers change. Deep watch is required:
// updateLayer() mutates layers in place (Object.assign), so nested edits like
// motionPath / motionPathTweens / keyframes never fire a shallow watch and play
// would run a stale timeline. rebuildTimeline() is debounced and skipped while playing.
watch(() => state.activeKey, () => { destroyTimeline({ preserveTime: true }); rebuildTimeline() })
watch(() => state.layoutView, () => { pauseTimeline(); rebuildTimeline() })
watch(activeLayers, rebuildTimeline, { deep: true })
watch(() => state.sets[state.activeKey]?.playback, rebuildTimeline, { deep: true })
watch(() => state.soloMotionPath, rebuildTimeline)
onMounted(() => nextTick(rebuildTimeline))

// Feed preview state
const { feedsState } = useBannerFeeds()

// Load fonts used in the project (including custom uploads)
const { loadUsedFonts, fetchCustomFonts, getExportCustomFonts } = useBannerFonts(() => state.project?.clientId ?? null)
watch(() => state.project?.clientId, async () => {
  await fetchCustomFonts()
  loadUsedFonts(state.setKeys.flatMap(key => state.sets[key]?.layers || []))
}, { immediate: true })
watch(() => activeLayers.value, (layers) => {
  if (layers.length) loadUsedFonts(layers)
}, { immediate: true })

const assetMediaType = ref<'all' | 'image' | 'video' | 'audio'>('all')

// Left panel tab state
const leftTab = ref<'sets' | 'templates' | 'elements' | 'assets' | 'feeds' | 'brand' | 'history' | 'slides' | 'layers'>('elements')
const leftPanelCollapsed = useCookie<boolean>('banner-studio-sidebar-collapsed', {
  default: () => false,
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax'
})
const sidebarWidth = useCookie<number>('banner-studio-sidebar-width', {
  default: () => 320,
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax'
})
const MIN_SIDEBAR_WIDTH = 240
const MAX_SIDEBAR_WIDTH = 560
let resizeStartX = 0
let resizeStartWidth = 0
function clampSidebarWidth(width: number) {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width))
}
function resizeSidebar(event: PointerEvent) {
  sidebarWidth.value = clampSidebarWidth(resizeStartWidth + event.clientX - resizeStartX)
}
function stopSidebarResize() {
  window.removeEventListener('pointermove', resizeSidebar)
  window.removeEventListener('pointerup', stopSidebarResize)
  window.removeEventListener('pointercancel', stopSidebarResize)
}
function startSidebarResize(event: PointerEvent) {
  if (leftPanelCollapsed.value) return
  event.preventDefault()
  resizeStartX = event.clientX
  resizeStartWidth = clampSidebarWidth(Number(sidebarWidth.value) || 320)
  window.addEventListener('pointermove', resizeSidebar)
  window.addEventListener('pointerup', stopSidebarResize)
  window.addEventListener('pointercancel', stopSidebarResize)
}
function onSidebarResizeKey(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  sidebarWidth.value = clampSidebarWidth((Number(sidebarWidth.value) || 320) + (event.key === 'ArrowRight' ? 24 : -24))
}
onBeforeUnmount(stopSidebarResize)

const toolsSidebar = ref<HTMLElement | null>(null)
const { width: toolsSidebarWidth } = useElementSize(toolsSidebar)
const preferredInspectorWidth = useLocalStorage('banner-studio-inspector-width', 0)
const MIN_INSPECTOR_WIDTH = 240
const maxInspectorWidth = computed(() => {
  const available = editorWidth.value - toolsSidebarWidth.value - 40 - 240 // Toolbar and canvas space
  return Math.max(MIN_INSPECTOR_WIDTH, Math.min(520, Math.floor(available)))
})
const inspectorWidth = computed(() => clampInspectorWidth(preferredInspectorWidth.value || (editorWidth.value >= 1280 ? 256 : 240)))
const inspectorDrag = shallowRef<{ pointerId: number, startX: number, startWidth: number } | null>(null)

function clampInspectorWidth(width: number) {
  return Math.min(maxInspectorWidth.value, Math.max(MIN_INSPECTOR_WIDTH, Math.round(width)))
}
function startInspectorResize(event: PointerEvent) {
  if (event.button !== 0 || inspectorDrag.value) return
  event.preventDefault()
  const handle = event.currentTarget as HTMLElement
  handle.focus({ preventScroll: true })
  handle.setPointerCapture(event.pointerId)
  inspectorDrag.value = { pointerId: event.pointerId, startX: event.clientX, startWidth: inspectorWidth.value }
}
function moveInspectorResize(event: PointerEvent) {
  const drag = inspectorDrag.value
  if (drag?.pointerId !== event.pointerId) return
  preferredInspectorWidth.value = clampInspectorWidth(drag.startWidth + drag.startX - event.clientX)
}
function stopInspectorResize(event: PointerEvent) {
  if (inspectorDrag.value?.pointerId === event.pointerId) inspectorDrag.value = null
}
function onInspectorResizeKey(event: KeyboardEvent) {
  const width = inspectorWidth.value
  switch (event.key) {
    case 'ArrowLeft':
      preferredInspectorWidth.value = clampInspectorWidth(width + 24)
      break
    case 'ArrowRight':
      preferredInspectorWidth.value = clampInspectorWidth(width - 24)
      break
    case 'Home':
      preferredInspectorWidth.value = MIN_INSPECTOR_WIDTH
      break
    case 'End':
      preferredInspectorWidth.value = maxInspectorWidth.value
      break
    default:
      return
  }
  event.preventDefault()
  event.stopPropagation()
}

const leftTabItems = [
  { id: 'elements' as const, label: 'Insert', icon: 'i-lucide-circle-plus' },
  { id: 'brand' as const, label: 'Brand kit', icon: 'i-lucide-palette' },
  { id: 'sets' as const, label: 'Sets', icon: 'i-lucide-panels-top-left' },
  { id: 'templates' as const, label: 'Templates', icon: 'i-lucide-layout-template' },
  { id: 'assets' as const, label: 'Assets', icon: 'i-lucide-image' },
  { id: 'feeds' as const, label: 'Feeds', icon: 'i-lucide-database' },
  { id: 'layers' as const, label: 'Layers', icon: 'i-lucide-layers' },
  { id: 'slides' as const, label: 'Slides', icon: 'i-lucide-gallery-horizontal-end' },
  { id: 'history' as const, label: 'History', icon: 'i-lucide-history' },
]
const visibleTabItems = computed(() => leftPanelCollapsed.value ? leftTabItems : leftTabItems.filter(tab => tab.id !== 'layers'))
const brandPanelTab = ref<'logos' | 'variants' | 'offers'>('logos')
function openLeftPanel(tab: string, brandTab: 'logos' | 'variants' | 'offers' = 'logos') {
  assetMediaType.value = ['image', 'video', 'audio'].includes(tab) ? tab as 'image' | 'video' | 'audio' : 'all'
  if (assetMediaType.value !== 'all') tab = 'assets'
  const item = leftTabItems.find(item => item.id === tab)
  if (!item) return
  if (tab === 'brand') brandPanelTab.value = brandTab
  leftTab.value = item.id
  leftPanelCollapsed.value = false
}
function openBrandResource(tab: 'logos' | 'variants' | 'offers') {
  openLeftPanel('brand', tab)
}

// Modals
const showSizePicker = ref(false)
const showExportModal = ref(false)
const showDesignAssistant = ref(false)
const initialMotorstackOffer = ref<string>()
function createMotorstackOfferSet(offerId: string) {
  initialMotorstackOffer.value = offerId
  showDesignAssistant.value = true
}
const exportInitialType = ref<'html5' | 'mp4'>('html5')
function openVideoExports() {
  exportInitialType.value = 'mp4'
  showExportModal.value = true
}
const socialSuggestion = ref<{ caption?: string, suggestedSchedule?: string } | undefined>()
const { openGenerate: openGenerateImage } = useAiImageGenerate()
async function prepareAssistantSocial(suggestion: { caption?: string, suggestedSchedule?: string }) {
  const sourceProjectId = state.project?.id
  const sourceCanvas = JSON.stringify(state.sets)
  const sourceClient = state.project?.clientId
  if (!sourceProjectId) return
  try {
    await saveProject()
    if (state.project?.id !== sourceProjectId) return
    if (state.isDirty || JSON.stringify(state.sets) !== sourceCanvas || state.project?.clientId !== sourceClient) {
      toast.add({ title: 'Project changed', description: 'Review the latest canvas and prepare the export again.', color: 'warning' })
      showDesignAssistant.value = true
      return
    }
    socialSuggestion.value = suggestion
    exportInitialType.value = 'mp4'
    showExportModal.value = true
  } catch {
    if (state.project?.id !== sourceProjectId) return
    toast.add({ title: 'Could not save project', description: 'Your applied design is still on the canvas. Try preparing the export again.', color: 'error' })
    showDesignAssistant.value = true
  }
}
watch(showExportModal, (open) => {
  if (open) pauseTimeline()
  if (!open) {
    exportInitialType.value = 'html5'
    socialSuggestion.value = undefined
  }
})
const showPlayAll = ref(false)
const showGenerateUrl = ref(false)
const showDissector = ref(false)
const showPublishModal = ref(false)
const showSaveTemplate = ref(false)
const showProofPoster = ref(false)
const showDCOModal = ref(false)
const showAnalytics = ref(false)
const showABTests = ref(false)
const showAdPublish = ref(false)
const showPreview = ref(false)
watch(showPreview, (open) => { if (open) pauseTimeline() })
const previewFmt = computed(() => FORMATS[state.activeKey])
const previewHtml = computed(() => {
  if (!showPreview.value) return ''
  const layers = state.sets[state.activeKey]?.layers
  if (!layers?.length) return ''
  return buildBannerHTML(state.activeKey, layers, {
    playback: state.sets[state.activeKey]?.playback,
    includeAnimations: true,
    bgColor: state.sets[state.activeKey]?.bgColor || state.bgColor || '#0a0a10',
    customFonts: getExportCustomFonts(layers),
  })
})
const showSaveVersion = ref(false)
const versionLabel = ref('')
const isSavingVersion = ref(false)
const commentMode = computed({
  get: () => state.activeTool === 'comment',
  set: (v: boolean) => { state.activeTool = v ? 'comment' : 'select' },
})

// Provide comment mode for Canvas → CommentOverlay
provide('commentMode', commentMode)

// Show DCO button only when project has feeds with bindings
const hasFeedBindings = computed(() => {
  for (const key of state.setKeys) {
    const layers = state.sets[key]?.layers || []
    for (const l of layers) {
      if (l.feedBindings?.length) return true
    }
  }
  return false
})

// Safe zone zones for the current active format
const safeZoneKeys = computed(() => FORMAT_SAFE_ZONE_MAP[state.activeKey] || [])

function toggleSafeZone() {
  const keys = safeZoneKeys.value
  if (keys.length === 0) return
  // Single zone — toggle directly
  if (state.showSafeZones && state.activeSafeZone === keys[0]) {
    state.showSafeZones = false
    state.activeSafeZone = null
  } else {
    state.activeSafeZone = keys[0]
    state.showSafeZones = true
  }
}

// Provide showSizePicker for BannerSetsPanel
provide('showSizePicker', showSizePicker)

// Keyboard shortcuts
const { user: clipboardUser } = useAuth()
useBannerKeyboard({ showExportModal, clipboardOwner: () => clipboardUser.value?.id ?? null })

// Load project from API (or init default for "new")
const { data: projectData, error: projectLoadError } = await useFetch(`/api/agency/banner-studio/projects/${projectId.value}`, {
  immediate: projectId.value !== 'new',
})

onMounted(() => {
  if (projectId.value !== 'new' && !projectData.value) return
  if (projectId.value === 'new') {
    initDefault()
  } else {
    loadProject(projectData.value as any)
    // Queued from the Brand Kits page ("Apply to project") — apply once, then drop the query param
    const applyKitId = route.query.applyKit
    if (typeof applyKitId === 'string' && applyKitId) {
      nextTick(async () => {
        try {
          const kit = await ($fetch as any)(`/api/agency/banner-studio/brand-kits/${applyKitId}`)
          applyBrandKit(kit)
          toast.add({ title: 'Brand applied', description: `"${kit.name}" applied — ⌘Z to undo, then Save`, color: 'success' })
        } catch {
          toast.add({ title: 'Brand kit not found', color: 'error' })
        }
        router.replace({ query: { ...route.query, applyKit: undefined } })
      })
    } else {
      // Freshly created client project (never saved since creation): offer the client's default kit
      const pd = projectData.value as any
      const fresh = pd?.createdAt && pd?.updatedAt && Math.abs(new Date(pd.updatedAt).getTime() - new Date(pd.createdAt).getTime()) < 60_000
      if (pd?.clientId && fresh) offerDefaultBrandKit(pd.clientId)
    }
  }

  // Connect realtime collaboration for existing projects
  if (projectId.value !== 'new') {
    connectRealtime(projectId.value)
  }
})

onBeforeUnmount(() => {
  disposed = true
  if (rebuildTimer) clearTimeout(rebuildTimer)
  destroyTimeline()
  disconnectRealtime()
})

// ── Project settings (name + client) ─────────────────────────────────
const showProjectSettings = ref(false)
const settingsName = ref('')
const settingsClientId = ref<string>('none')
const settingsSaving = ref(false)
const { data: clientsForSettings } = await useFetch<Array<{ id: string; name: string }>>('/api/agency/clients', { default: () => [] })
const clientSelectItems = computed(() => [
  { label: 'No client', value: 'none' },
  ...(clientsForSettings.value || []).map(c => ({ label: c.name, value: c.id })),
])
watch(showProjectSettings, (open) => {
  if (!open) return
  settingsName.value = state.project?.name || ''
  settingsClientId.value = state.project?.clientId || 'none'
})
watch(settingsName, (name) => {
  if (!showProjectSettings.value || !state.project || !name.trim() || name === state.project.name) return
  state.project.name = name.trim()
  state.isDirty = true
})
async function saveProjectSettings() {
  const nextClient = settingsClientId.value === 'none' ? null : settingsClientId.value
  const clientName = clientsForSettings.value?.find(c => c.id === nextClient)?.name
  if (!state.project?.id) {
    const prevClient = state.project?.clientId
    state.project = { ...(state.project as any), name: settingsName.value.trim(), clientId: nextClient, clientName }
    state.isDirty = true
    showProjectSettings.value = false
    if (nextClient && nextClient !== prevClient) offerDefaultBrandKit(nextClient)
    return
  }
  settingsSaving.value = true
  const prevClient = state.project.clientId
  try {
    if (nextClient !== prevClient && state.isDirty) {
      await saveProject()
      if (state.isDirty) throw new Error('Artwork changed while saving. Save it before changing the client.')
    }
    const updated = await $fetch(`/api/agency/banner-studio/projects/${state.project.id}`, {
      method: 'PATCH',
      body: { name: settingsName.value.trim() || state.project.name, clientId: nextClient },
    }) as any
    const nextProject = { ...state.project, ...updated, name: updated?.name ?? settingsName.value, clientId: nextClient, clientName }
    if (nextClient !== prevClient && updated?.canvasData) {
      const activeKey = state.activeKey
      loadProject(nextProject)
      if (state.sets[activeKey]) setActiveArtboard(activeKey)
    } else state.project = nextProject
    state.isDirty = nextClient === prevClient
    showProjectSettings.value = false
    if (nextClient && nextClient !== prevClient) offerDefaultBrandKit(nextClient)
  } catch (error: unknown) {
    const cause = error as { data?: { statusMessage?: string, message?: string }, message?: string }
    toast.add({ title: 'Error', description: cause?.data?.statusMessage || cause?.data?.message || cause?.message || 'Failed to update project', color: 'error' })
  } finally {
    settingsSaving.value = false
  }
}

/** If the client has a default brand kit, offer to apply it (one click, undoable). */

async function offerDefaultBrandKit(clientId: string) {
  try {
    const kits = await $fetch<any[]>('/api/agency/banner-studio/brand-kits', { query: { clientId } })
    const kit = kits.find(k => k.isDefault && k.clientId === clientId) || kits.find(k => k.isDefault)
    if (!kit) return
    toast.add({
      title: `Apply "${kit.name}"?`,
      description: 'This client has a default brand kit. Colours, fonts and logo will be applied to every artboard (undoable).',
      color: 'info',
      duration: 12000,
      actions: [{ label: 'Apply brand kit', color: 'primary', variant: 'solid', onClick: () => { applyBrandKit(kit); toast.add({ title: 'Brand applied', description: `"${kit.name}" applied — ⌘Z to undo`, color: 'success' }) } }],
    })
  } catch {}
}

watch(() => state.recoveredFonts, (families) => {
  toast.add({
    title: 'Check custom fonts before exporting',
    description: `Some font files were unavailable for this client. Check the appearance of ${families.join(', ')} and reselect the brand font if needed.`,
    color: 'warning',
    duration: 12000
  })
})

// Canvas edits and title changes save after two idle seconds (ten seconds max).
const autosave = useBannerAutosave(state, async () => {
  if (projectLoadError.value) throw new Error('Project has not loaded')
  if (state.project?.id) {
    await saveProject()
    if (projectId.value === 'new' && !state.isDirty) {
      await navigateTo(`${route.path.startsWith('/creative/') ? '/creative/banner-studio' : '/agency/banner-studio'}/${state.project.id}`, { replace: true })
    }
  } else if (await handleSave() === false) throw new Error('First save failed')
})
onBeforeRouteLeave(async (to) => {
  // First-save navigation is part of the in-flight create operation.
  if (projectId.value === 'new' && state.project?.id && to.path.endsWith(`/${state.project.id}`)) return true
  try {
    await autosave.flush()
    if (!state.isDirty) return true
  } catch {}
  toast.add({ title: 'Changes still need saving', description: 'Keep this editor open and retry Save before leaving.', color: 'error' })
  return false
})

useEventListener(window, 'beforeunload', (event) => {
  if (!state.isDirty && !state.isSaving) return
  event.preventDefault()
  event.returnValue = ''
})

// Auto-save indicator
const saveStatus = computed(() => {
  if (state.isSaving) return 'Saving...'
  if (autosave.error.value && state.isDirty) return 'Save failed · retrying'
  if (state.isDirty) return 'Unsaved changes'
  return 'Saved'
})

// Review status
const reviewData = ref<any | null>(null)

async function refreshReview() {
  if (projectId.value === 'new') {
    reviewData.value = null
    return
  }
  reviewData.value = await apiFetch<any>(`/api/agency/banner-studio/reviews/${projectId.value}`).catch(() => null)
}

watch(projectId, () => {
  refreshReview()
}, { immediate: true })

const reviewStatus = computed(() => reviewData.value?.reviewStatus || 'draft')
type UiColor = 'error' | 'info' | 'success' | 'primary' | 'secondary' | 'warning' | 'neutral'

const REVIEW_STATUS_COLORS: Record<string, UiColor> = {
  draft: 'neutral',
  in_review: 'warning',
  changes_requested: 'error',
  approved: 'success',
  published: 'primary',
}
const REVIEW_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  in_review: 'In Review',
  changes_requested: 'Changes Requested',
  approved: 'Approved',
  published: 'Published',
}

async function handleSave() {
  if (state.isSaving) return // ignore double-clicks while a save is in flight
  state.isSaving = true
  try {
    // Auto-create project on first save when route is "new"
    if (!state.project?.id) {
      const initialName = state.project?.name || 'Untitled Banner'
      let retry = false
      const { result: created, snapshot: initialCanvas } = await writeCanvas((canvasData) => {
        if (retry) createProjectIdempotencyKey = crypto.randomUUID()
        retry = true
        return $fetch('/api/agency/banner-studio/projects', {
          method: 'POST',
          headers: { 'Idempotency-Key': createProjectIdempotencyKey },
          body: {
            name: initialName,
            folderId: typeof route.query?.folder === 'string' ? route.query.folder : undefined,
            clientId: state.project?.clientId || null,
            canvasData
          }
        })
      })
      const editedDuringCreate = JSON.stringify(state.sets) !== initialCanvas || (state.project?.name || 'Untitled Banner') !== initialName
      state.project = { ...(created as any), ...(editedDuringCreate ? { name: state.project?.name || (created as any).name } : {}) }
      await $fetch(`/api/agency/banner-studio/projects/${(created as any).id}/snapshot`, { method: 'POST' })
      state.isDirty = JSON.stringify(state.sets) !== initialCanvas || state.project.name !== initialName
      if (state.isDirty) {
        await saveProject()
        if (state.isDirty) return true // Keep later edits on this canvas; autosave will follow up.
      }
      toast.add({ title: 'Created', description: 'Project created successfully', color: 'success' })
      // Redirect from /new to the real project ID
      await navigateTo(`${route.path.startsWith('/creative/') ? '/creative/banner-studio' : '/agency/banner-studio'}/${(created as any).id}`, { replace: true })
      return true
    }
    await saveProject()
    toast.add({ title: 'Saved', description: 'Project saved successfully', color: 'success' })
    return true
  } catch (error) {
    state.isDirty = true
    if (!isAmbiguousApiFailure(error)) createProjectIdempotencyKey = crypto.randomUUID()
    toast.add({ title: 'Could not save project', description: (error as { data?: { statusMessage?: string } })?.data?.statusMessage || 'Failed to save project', color: 'error' })
    return false
  } finally {
    state.isSaving = false
  }
}

// Save version
async function handleSaveVersion() {
  if (!state.project?.id) return
  isSavingVersion.value = true
  try {
    const result = await $fetch('/api/agency/banner-studio/versions', {
      method: 'POST',
      body: {
        projectId: state.project.id,
        label: versionLabel.value || undefined,
        canvasData: state.sets,
      },
    }) as any
    toast.add({ title: 'Version Saved', description: `Version ${result.versionNumber}: ${result.label}`, color: 'success' })
    showSaveVersion.value = false
    versionLabel.value = ''
  } catch {
    toast.add({ title: 'Error', description: 'Failed to save version', color: 'error' })
  } finally {
    isSavingVersion.value = false
  }
}

// Zoom controls
function zoomIn() {
  canvasRef.value?.zoomBy?.(1.2)
}
function resetZoom() {
  canvasRef.value?.zoomTo?.(1)
}
function zoomOut() {
  canvasRef.value?.zoomBy?.(1 / 1.2)
}
function zoomFit() {
  canvasRef.value?.fitWorkspace?.()
}

const zoomPercent = computed(() => Math.round(state.wsScale * 100))

// Secondary actions live in an overflow menu so the toolbar stays scannable
const moreMenuItems = computed(() => [[
  { label: 'Create with AI', icon: 'i-lucide-wand-sparkles', onSelect: () => { showDesignAssistant.value = true } },
  { label: 'From URL', icon: 'i-lucide-globe', onSelect: () => { showGenerateUrl.value = true } },
  { label: 'Dissect artwork', icon: 'i-lucide-scan-line', onSelect: () => { showDissector.value = true } }
], [
  { label: 'Client proof poster', icon: 'i-lucide-image', onSelect: () => {
    pauseTimeline()
    showProofPoster.value = true
  } },
  { label: 'Preview in ad placements', icon: 'i-lucide-eye', onSelect: () => { showPreview.value = true } },
  { label: 'Ad tags & embed code', icon: 'i-lucide-code', onSelect: () => { showPublishModal.value = true } },
  { label: 'Publish to Meta Ads', icon: 'i-lucide-megaphone', onSelect: () => { showAdPublish.value = true } },
  ...(hasFeedBindings.value ? [{ label: 'Generate DCO variants', icon: 'i-lucide-layers', onSelect: () => { showDCOModal.value = true } }] : [])
], [
  { label: 'Save version', icon: 'i-lucide-bookmark-plus', onSelect: () => { showSaveVersion.value = true } },
  { label: 'Save as template', icon: 'i-lucide-bookmark', onSelect: () => { showSaveTemplate.value = true } },
], [
  { label: 'Analytics', icon: 'i-lucide-bar-chart-3', onSelect: () => { showAnalytics.value = true } },
  { label: 'A/B tests', icon: 'i-lucide-split', onSelect: () => { showABTests.value = true } },
], [
  { label: 'Play all formats', icon: 'i-lucide-layout-grid', onSelect: () => { showPlayAll.value = true } },
]])

// File size estimation
const { activeSize } = useBannerFileSize()
</script>

<template>
  <UAlert v-if="projectLoadError" color="error" title="Could not load this banner" description="Return to the library and reopen the project." class="m-6" />
  <div v-else ref="editorRoot" class="@container flex h-dvh max-h-full min-h-0 min-w-0 flex-col overflow-hidden bg-default text-default">
    <!-- Top Toolbar -->
    <div class="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-default bg-default shrink-0">
      <UButton
        :to="route.path.startsWith('/creative/') ? '/creative/banner-studio' : '/agency/banner-studio'"
        icon="i-lucide-arrow-left"
        aria-label="Back to banner library"
        color="neutral"
        variant="ghost"
        size="xs"
      />
      <UButton
        v-if="projectId !== 'new' && !state.isDirty && !route.path.startsWith('/creative/')"
        :to="`/creative/banner-studio/${projectId}`"
        icon="i-lucide-expand"
        aria-label="Open full-screen editor"
        color="neutral"
        variant="ghost"
        size="xs"
      />
      <!-- Project name -->
      <div class="flex items-center gap-2 shrink-0">
        <UIcon name="i-lucide-palette" class="text-(--ui-text-muted) shrink-0" />
        <!-- Project settings: name + client. Name text hidden on narrow viewports (tab title carries it) -->
        <UPopover v-model:open="showProjectSettings">
          <UTooltip text="Project settings — name & client">
            <UButton aria-label="Project settings" color="neutral" variant="ghost" size="xs" class="min-w-0">
              <span class="hidden @2xl:inline text-sm font-semibold truncate max-w-[12rem]">{{ state.project?.name || 'New Banner' }}</span>
              <UBadge
                v-if="state.project?.clientName"
                variant="subtle"
                color="neutral"
                size="xs"
                class="hidden @4xl:inline-flex max-w-[9rem] truncate"
              >
                {{ state.project.clientName }}
              </UBadge>
              <UIcon name="i-lucide-chevron-down" class="w-3 h-3 text-(--ui-text-dimmed) shrink-0" />
            </UButton>
          </UTooltip>
          <template #content>
            <div class="p-4 w-80 space-y-4">
              <UFormField label="Project name" help="Saves automatically as you type.">
                <UInput v-model="settingsName" class="w-full" @keydown.enter="saveProjectSettings" />
              </UFormField>
              <UFormField label="Client" help="Sets which brand kit, feeds and billing this banner belongs to.">
                <USelectMenu v-model="settingsClientId" :items="clientSelectItems" value-key="value" class="w-full" searchable />
              </UFormField>
              <div class="flex justify-end gap-2">
                <UButton label="Close"
                         variant="ghost"
                         size="sm"
                         @click="() => { showProjectSettings = false }" />
                <UButton label="Apply client" size="sm" :loading="settingsSaving" @click="saveProjectSettings" />
              </div>
            </div>
          </template>
        </UPopover>
        <UBadge :color="state.isDirty ? 'warning' : 'success'" variant="subtle" size="xs">
          {{ saveStatus }}
        </UBadge>
        <!-- Collaboration presence -->
        <BannerCollaborationPresence />

        <UBadge
          v-if="reviewStatus !== 'draft'"
          :color="REVIEW_STATUS_COLORS[reviewStatus] || 'neutral'"
          variant="subtle"
          size="xs"
        >
          {{ REVIEW_STATUS_LABELS[reviewStatus] || reviewStatus }}
        </UBadge>
      </div>

      <!-- Essential actions remain visible; secondary actions also live in the menu. -->
      <div class="ml-auto flex items-center gap-1 shrink-0">
        <BannerThemeToggle />
        <UButton v-if="state.project?.id" :to="`/creative/banner-studio/view/${state.project.id}`" target="_blank" icon="i-lucide-eye" color="neutral" variant="ghost" size="xs">Saved viewer</UButton>
        <UTooltip :text="state.isDirty ? 'Save — unsaved changes' : 'Save'" :kbds="['meta', 'S']">
          <UButton
            icon="i-lucide-save"
            aria-label="Save banner"
            variant="ghost"
            size="xs"
            class="relative"
            :loading="state.isSaving"
            @click="handleSave"
          >
            <span
              v-if="state.isDirty && !state.isSaving"
              class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-warning ring-2 ring-default"
            />
          </UButton>
        </UTooltip>
        <div class="hidden @5xl:flex items-center gap-1">
          <UButton
            label="Create with AI"
            icon="i-lucide-wand-sparkles"
            variant="soft"
            size="xs"
            @click="() => { showDesignAssistant = true }"
          />
          <UButton
            label="Publish"
            icon="i-lucide-megaphone"
            variant="soft"
            size="xs"
            @click="() => { showAdPublish = true }"
          />
        </div>
        <UButton
          label="Export"
          icon="i-lucide-download"
          size="xs"
          @click="() => { showExportModal = true }"
        />
        <UDropdownMenu :items="moreMenuItems" :content="{ align: 'end' }">
          <UTooltip text="Create, preview, publish and manage this banner">
            <UButton
              label="Actions"
              icon="i-lucide-ellipsis"
              variant="soft"
              color="neutral"
              size="xs"
            />
          </UTooltip>
        </UDropdownMenu>
      </div>
    </div>

    <!-- Canvas controls wrap independently of project actions. -->
    <div aria-label="Canvas controls" class="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-default bg-elevated shrink-0">
      <!-- Undo / Redo -->
      <div class="flex gap-0.5">
        <UTooltip text="Undo" :kbds="['meta', 'Z']">
          <UButton icon="i-lucide-undo-2" variant="ghost" size="xs" :disabled="!canUndo" @click="undo" />
        </UTooltip>
        <UTooltip text="Redo" :kbds="['meta', 'shift', 'Z']">
          <UButton icon="i-lucide-redo-2" variant="ghost" size="xs" :disabled="!canRedo" @click="redo" />
        </UTooltip>
      </div>

      <div class="h-4 w-px bg-accented" />

      <BannerLayoutControls />

      <!-- File size indicator -->
      <BannerFileSizeMeter :total="activeSize.total" class="w-24 hidden @4xl:block" />

      <div class="h-4 w-px bg-accented" />

      <!-- Grid / Snap -->
      <div class="flex items-center gap-0.5">
        <UTooltip text="Show grid">
          <UButton
            icon="i-lucide-grid-3x3"
            variant="ghost"
            size="xs"
            :class="state.showGrid ? 'text-(--ui-primary)' : ''"
            @click="() => { state.showGrid = !state.showGrid }"
          />
        </UTooltip>
        <UTooltip text="Snap to grid">
          <UButton
            icon="i-lucide-magnet"
            variant="ghost"
            size="xs"
            :class="state.snapToGrid ? 'text-(--ui-primary)' : ''"
            @click="() => { state.snapToGrid = !state.snapToGrid }"
          />
        </UTooltip>
        <UPopover v-if="safeZoneKeys.length > 1">
          <UButton
            icon="i-lucide-shield"
            variant="ghost"
            size="xs"
            :class="state.showSafeZones && safeZoneKeys.includes(state.activeSafeZone) ? 'text-(--ui-primary)' : ''"
            title="Safe zones"
          />
          <template #content>
            <BannerSafeZoneSelector :zone-keys="safeZoneKeys" />
          </template>
        </UPopover>
        <UTooltip v-else-if="safeZoneKeys.length === 1" :text="`Safe zone — ${SAFE_ZONE_MAP[safeZoneKeys[0]]?.label || 'platform overlay'}`">
          <UButton
            icon="i-lucide-shield"
            variant="ghost"
            size="xs"
            :class="state.showSafeZones && safeZoneKeys.includes(state.activeSafeZone) ? 'text-(--ui-primary)' : ''"
            @click="toggleSafeZone"
          />
        </UTooltip>
        <!-- Formats with no safe-zone data: hide rather than show a permanently disabled icon -->
      </div>

      <!-- Zoom -->
      <div class="flex items-center gap-1">
        <UTooltip text="Zoom out · Option/Alt + scroll">
          <UButton
            icon="i-lucide-zoom-out"
            aria-label="Zoom out"
            variant="ghost"
            size="xs"
            @click="zoomOut"
          />
        </UTooltip>
        <UTooltip text="Actual size (100%)">
          <UButton :label="`${zoomPercent}%`" aria-label="Reset zoom to actual size (100%)" variant="ghost" color="neutral" size="xs" class="w-14 justify-center font-mono tabular-nums" @click="resetZoom" />
        </UTooltip>
        <UTooltip text="Zoom in · Option/Alt + scroll">
          <UButton
            icon="i-lucide-zoom-in"
            aria-label="Zoom in"
            variant="ghost"
            size="xs"
            @click="zoomIn"
          />
        </UTooltip>
        <UTooltip text="Fit to view">
          <UButton
            icon="i-lucide-scan"
            aria-label="Fit to view"
            variant="ghost"
            size="xs"
            @click="zoomFit"
          />
        </UTooltip>
        <UTooltip text="Fit all layouts"><UButton icon="i-lucide-layout-grid" variant="ghost" size="xs" aria-label="Fit all layouts" @click="canvasRef?.fitAllArtboards?.()" /></UTooltip>
      </div>

      <div class="h-4 w-px bg-accented" />

      <UButton :label="tlCollapsed ? 'Show timeline' : 'Hide timeline'" icon="i-lucide-panel-bottom" variant="ghost" color="neutral" size="xs"
        :aria-expanded="!tlCollapsed" @click="toggleTimeline" />

      <!-- Timeline controls -->
      <div class="flex gap-0.5">
        <UTooltip :text="animationPreview ? 'Stop animation preview' : state.isPlaying ? 'Pause' : 'Play'" :kbds="['space']">
          <UButton
            :aria-label="animationPreview ? 'Stop animation preview' : state.isPlaying ? 'Pause playback' : 'Play playback'"
            :icon="animationPreview ? 'i-lucide-square' : state.isPlaying ? 'i-lucide-pause' : 'i-lucide-play'"
            :variant="state.isPlaying ? 'solid' : 'ghost'"
            size="xs"
            @click="togglePlay"
          />
        </UTooltip>
        <UTooltip text="Stop — rewind and reset the canvas">
          <UButton icon="i-lucide-square" variant="ghost" size="xs" @click="stopTimeline" />
        </UTooltip>
        <UTooltip text="Restart from the beginning">
          <UButton icon="i-lucide-rotate-ccw" variant="ghost" size="xs" @click="restartTimeline" />
        </UTooltip>
      </div>

    </div>

    <!-- Main Content -->
    <div class="flex flex-1 min-h-0 overflow-hidden">
      <!-- Left Sidebar -->
      <aside
        ref="toolsSidebar"
        aria-label="Banner tools"
        class="relative shrink-0 min-h-0 border-r border-default flex flex-col bg-elevated"
        :class="leftPanelCollapsed ? 'w-12' : ''"
        :style="leftPanelCollapsed ? undefined : { width: `min(${clampSidebarWidth(Number(sidebarWidth) || 320)}px, calc(100vw - 7rem))` }"
      >
        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-default p-1.5">
          <span v-if="!leftPanelCollapsed" class="mr-auto pl-1.5 text-xs font-medium text-muted">Tools & resources</span>
          <UButton
            v-if="!leftPanelCollapsed" label="Layers" icon="i-lucide-layers" size="xs"
            :color="leftTab === 'layers' ? 'primary' : 'neutral'" :variant="leftTab === 'layers' ? 'soft' : 'ghost'"
            :aria-pressed="leftTab === 'layers'" aria-controls="banner-tools-content" @click="openLeftPanel('layers')"
          />
          <UTooltip :text="leftPanelCollapsed ? 'Expand sidebar' : 'Collapse sidebar'">
            <UButton
              :icon="leftPanelCollapsed ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'"
              :aria-label="leftPanelCollapsed ? 'Expand sidebar' : 'Collapse sidebar'"
              :aria-expanded="!leftPanelCollapsed"
              aria-controls="banner-tools-content"
              variant="ghost"
              color="neutral"
              size="sm"
              class="shrink-0"
              @click="() => { leftPanelCollapsed = !leftPanelCollapsed }"
            />
          </UTooltip>
        </div>
        <!-- Left tabs (icon-only with tooltips) -->
        <div
          class="flex bg-default"
          :class="leftPanelCollapsed ? 'flex-col items-center gap-1 overflow-y-auto py-2' : 'shrink-0 items-center border-b border-default'"
        >
          <UTooltip v-for="tab in visibleTabItems" :key="tab.id" :text="tab.label" :delay-duration="300">
            <UButton
              :icon="tab.icon"
              :aria-label="tab.label"
              :aria-pressed="leftTab === tab.id && !leftPanelCollapsed"
              aria-controls="banner-tools-content"
              :variant="leftTab === tab.id ? 'soft' : 'ghost'"
              :color="leftTab === tab.id ? 'primary' : 'neutral'"
              size="sm"
              class="justify-center shrink-0"
              :class="leftPanelCollapsed ? 'size-9' : 'flex-1 rounded-none py-2.5'"
              @click="openLeftPanel(tab.id)"
            />
          </UTooltip>
        </div>

        <!-- Left panel content -->
        <div v-show="!leftPanelCollapsed" id="banner-tools-content" class="flex-1 min-h-0 overflow-y-auto">
          <BannerSetsPanel v-if="leftTab === 'sets'" />
          <BannerLayersPanel v-else-if="leftTab === 'layers'" />
          <BannerSlidesPanel v-else-if="leftTab === 'slides'" />
          <BannerTemplatesPanel v-else-if="leftTab === 'templates'" />
          <BannerInsertPanel v-else-if="leftTab === 'elements'" :visible="!leftPanelCollapsed" @browse-brand="openBrandResource" />
          <BannerAssetsPanel
            v-else-if="leftTab === 'assets'"
            :media-type="assetMediaType"
            :visible="!leftPanelCollapsed"
            :motorstack-brand-id="motorstackBrandId(currentBrandKit?.sourceUrl) || undefined"
            inline-motorstack
            @browse-motorstack="openBrandResource('variants')"
          />
          <BannerFeedsPanel v-else-if="leftTab === 'feeds'" />
          <BannerBrandPanel
            v-else-if="leftTab === 'brand'"
            :initial-tab="brandPanelTab"
            @browse-assets="openLeftPanel('assets')"
            @create-offer="createMotorstackOfferSet"
          />
          <BannerVersionHistoryPanel v-else-if="leftTab === 'history'" :project-id="projectId" />
        </div>
        <div
          v-if="!leftPanelCollapsed"
          role="separator"
          tabindex="0"
          aria-label="Resize tools sidebar"
          aria-orientation="vertical"
          :aria-valuemin="MIN_SIDEBAR_WIDTH"
          :aria-valuemax="MAX_SIDEBAR_WIDTH"
          :aria-valuenow="clampSidebarWidth(Number(sidebarWidth) || 320)"
          class="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none hover:bg-primary/20 focus-visible:bg-primary/20 focus-visible:outline-2 focus-visible:outline-primary"
          @pointerdown="startSidebarResize"
          @keydown="onSidebarResizeKey"
        />
      </aside>

      <!-- Vertical Toolbar -->
      <BannerToolbar @switch-tab="openLeftPanel" />

      <!-- Canvas -->
      <div class="flex-1 flex flex-col min-w-0">
        <!-- Feed Preview Bar -->
        <BannerFeedPreviewBar v-if="feedsState.isPreviewMode" />

        <!-- Canvas workspace -->
        <div class="flex-1 min-h-0 overflow-hidden relative bg-muted">
          <BannerCanvas ref="canvasRef" :project-id="projectId" />
        </div>
      </div>

      <!-- Right Inspector -->
      <aside class="relative flex min-h-0 shrink-0 border-l border-default bg-elevated" :style="{ width: `${inspectorWidth}px` }">
        <div
          v-if="maxInspectorWidth > MIN_INSPECTOR_WIDTH"
          role="separator"
          tabindex="0"
          aria-label="Resize inspector sidebar"
          aria-orientation="vertical"
          aria-controls="banner-inspector-content"
          :aria-valuemin="MIN_INSPECTOR_WIDTH"
          :aria-valuemax="maxInspectorWidth"
          :aria-valuenow="inspectorWidth"
          class="group absolute inset-y-0 -left-1 z-10 flex w-2 cursor-col-resize touch-none items-center justify-center hover:bg-primary/20 focus-visible:bg-primary/20 focus-visible:outline-2 focus-visible:outline-primary"
          :class="inspectorDrag ? 'bg-primary/20' : ''"
          @pointerdown="startInspectorResize"
          @pointermove="moveInspectorResize"
          @pointerup="stopInspectorResize"
          @pointercancel="stopInspectorResize"
          @lostpointercapture="stopInspectorResize"
          @keydown="onInspectorResizeKey"
        >
          <span aria-hidden="true" class="h-8 w-0.5 rounded-full bg-accented group-hover:bg-primary group-focus-visible:bg-primary" />
        </div>
        <div id="banner-inspector-content" class="min-w-0 flex-1 overflow-y-auto">
          <BannerInspector />
        </div>
      </aside>
    </div>

    <!-- Timeline resize handle -->
    <div
      role="separator"
      tabindex="0"
      aria-label="Resize timeline"
      aria-orientation="horizontal"
      aria-controls="banner-animation-timeline"
      :aria-valuemin="0"
      :aria-valuemax="timelineDock.max"
      :aria-valuenow="tlCollapsed ? 0 : timelineDock.height"
      class="group relative h-2.5 shrink-0 cursor-row-resize touch-none border-t border-default bg-elevated transition-colors hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-primary"
      :class="tlResizing ? 'bg-primary/20' : ''"
      @pointerdown="onTlResizeStart"
      @keydown="onTimelineResizeKey"
      @dblclick="toggleTimeline"
    >
      <div
        class="absolute inset-x-0 top-1/2 mx-auto h-0.5 w-10 -translate-y-1/2 rounded-full transition-colors group-hover:bg-primary group-focus-visible:bg-primary"
        :class="tlCollapsed ? 'bg-primary' : 'bg-accented'"
      />
    </div>

    <!-- Timeline -->
    <div
      v-show="!tlCollapsed"
      id="banner-animation-timeline"
      class="min-w-0 shrink-0"
      :style="{ height: timelineDock.height + 'px' }"
    >
      <BannerTimeline />
    </div>

    <!-- Modals -->
    <BannerSizePicker v-if="showSizePicker" v-model:open="showSizePicker" />
    <BannerDesignAssistant
      v-model:open="showDesignAssistant"
      :project-id="projectId"
      :brand-kit="currentBrandKit"
      :initial-motorstack-offer="initialMotorstackOffer"
      @choose-brand="openBrandResource('logos')"
      @prepare-social="prepareAssistantSocial"
      @generate-image="openGenerateImage"
    />
    <BannerExportModal
      v-if="showExportModal"
      v-model:open="showExportModal"
      :initial-type="exportInitialType"
      :social-suggestion="socialSuggestion"
    />
    <BannerVideoExportStatus
      v-if="state.project?.id && !showExportModal"
      :project-id="state.project.id"
      @open="openVideoExports"
    />
    <BannerPlayAll v-if="showPlayAll" v-model:open="showPlayAll" />
    <BannerGenerateFromUrl v-if="showGenerateUrl" v-model:open="showGenerateUrl" />
    <BannerDissectorModal v-if="showDissector" v-model:open="showDissector" />
    <BannerPublishModal v-if="showPublishModal" v-model:open="showPublishModal" @open-dco="showDCOModal = true" />
    <BannerDCOGenerateModal v-if="showDCOModal" v-model:open="showDCOModal" />
    <BannerProofPosterModal v-if="showProofPoster" v-model:open="showProofPoster" />
    <BannerSaveAsTemplate v-if="showSaveTemplate" v-model:open="showSaveTemplate" />

    <!-- A/B Tests Modal -->
    <BannerABTestModal v-if="showABTests" v-model:open="showABTests" :project-id="projectId" />

    <!-- Ad Platform Publish Modal -->
    <BannerAdPublishModal v-if="showAdPublish" v-model:open="showAdPublish" :project-id="projectId" />

    <!-- Ad Preview Slideover -->
    <USlideover v-if="showPreview" v-model:open="showPreview" side="right" :ui="{ content: 'max-w-5xl' }">
      <template #content>
        <div class="p-5 h-full overflow-y-auto bg-default">
          <div class="flex items-center justify-between mb-5">
            <h2 class="text-lg font-bold">Ad Preview</h2>
            <div class="flex items-center gap-2">
              <NuxtLink to="/agency/ad-preview" target="_blank">
                <UButton label="Open Full Page" icon="i-lucide-external-link" variant="ghost" size="xs" />
              </NuxtLink>
              <UButton icon="i-lucide-x"
                       variant="ghost"
                       size="xs"
                       @click="() => { showPreview = false }" />
            </div>
          </div>
          <div class="flex flex-wrap gap-6 items-start justify-center">
            <div class="flex flex-col items-center">
              <div class="text-xs text-muted mb-2 font-medium">Meta Feed</div>
              <AdPreviewMetaFeedPreview
                :image="state.sets[state.activeKey]?.layers?.find(l => l.type === 'bg')?.src"
              :html="previewHtml" :html-width="previewFmt?.w" :html-height="previewFmt?.h"
                :page-name="state.project?.name"
              />
            </div>
            <AdPreviewMetaStoryPreview
              :image="state.sets[state.activeKey]?.layers?.find(l => l.type === 'bg')?.src"
              :html="previewHtml" :html-width="previewFmt?.w" :html-height="previewFmt?.h"
              :page-name="state.project?.name"
            />
            <AdPreviewTikTokPreview
              :image="state.sets[state.activeKey]?.layers?.find(l => l.type === 'bg')?.src"
              :html="previewHtml" :html-width="previewFmt?.w" :html-height="previewFmt?.h"
              :page-name="state.project?.name"
            />
            <AdPreviewYouTubePreview
              :image="state.sets[state.activeKey]?.layers?.find(l => l.type === 'bg')?.src"
              :html="previewHtml" :html-width="previewFmt?.w" :html-height="previewFmt?.h"
              :page-name="state.project?.name"
            />
            <div class="flex flex-col items-center">
              <div class="text-xs text-muted mb-2 font-medium">LinkedIn</div>
              <AdPreviewLinkedInPreview
                :image="state.sets[state.activeKey]?.layers?.find(l => l.type === 'bg')?.src"
              :html="previewHtml" :html-width="previewFmt?.w" :html-height="previewFmt?.h"
                :page-name="state.project?.name"
              />
            </div>
            <AdPreviewSnapchatPreview
              :image="state.sets[state.activeKey]?.layers?.find(l => l.type === 'bg')?.src"
              :html="previewHtml" :html-width="previewFmt?.w" :html-height="previewFmt?.h"
              :page-name="state.project?.name"
            />
            <div class="flex flex-col items-center">
              <div class="text-xs text-muted mb-2 font-medium">Pinterest</div>
              <AdPreviewPinterestPreview
                :image="state.sets[state.activeKey]?.layers?.find(l => l.type === 'bg')?.src"
              :html="previewHtml" :html-width="previewFmt?.w" :html-height="previewFmt?.h"
                :page-name="state.project?.name"
              />
            </div>
            <div class="flex flex-col items-center">
              <div class="text-xs text-muted mb-2 font-medium">X (Twitter)</div>
              <AdPreviewXPreview
                :image="state.sets[state.activeKey]?.layers?.find(l => l.type === 'bg')?.src"
              :html="previewHtml" :html-width="previewFmt?.w" :html-height="previewFmt?.h"
                :page-name="state.project?.name"
              />
            </div>
          </div>
        </div>
      </template>
    </USlideover>

    <!-- AI Edit Layer Slideover -->
    <BannerAiEditSlideover />

    <!-- AI Generate Image Slideover -->
    <BannerAiGenerateSlideover />

    <!-- Import image as layers -->
    <BannerLayerImportModal @open-brand="openLeftPanel('brand')" />

    <!-- Save Version Modal -->
    <UModal v-if="showSaveVersion" v-model:open="showSaveVersion">
      <template #content>
        <div class="p-5">
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-bold">Save Version</h2>
            <UButton icon="i-lucide-x"
                     variant="ghost"
                     size="xs"
                     @click="() => { showSaveVersion = false }" />
          </div>
          <p class="text-sm text-(--ui-text-muted) mb-4">
            Create a named snapshot of the current canvas state. You can restore it later from the History panel.
          </p>
          <UInput
            v-model="versionLabel"
            placeholder="Version label (optional)"
            class="mb-4"
            @keydown.enter="handleSaveVersion"
          />
          <div class="flex justify-end gap-2">
            <UButton label="Cancel"
                     variant="ghost"
                     size="sm"
                     @click="() => { showSaveVersion = false }" />
            <UButton
              label="Save Version"
              icon="i-lucide-bookmark-plus"
              size="sm"
              :loading="isSavingVersion"
              @click="handleSaveVersion"
            />
          </div>
        </div>
      </template>
    </UModal>

    <!-- Analytics Modal -->
    <UModal v-if="showAnalytics" v-model:open="showAnalytics" :ui="{ content: 'max-w-3xl' }">
      <template #content>
        <div class="p-5">
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-bold">Analytics</h2>
            <UButton icon="i-lucide-x"
                     variant="ghost"
                     size="xs"
                     @click="() => { showAnalytics = false }" />
          </div>
          <BannerAnalyticsDashboard :project-id="projectId" />
        </div>
      </template>
    </UModal>
  </div>
</template>

<style scoped>
/* Thin scrollbars matching Apple dark UI */
:deep(.overflow-y-auto),
:deep(.overflow-auto) {
  scrollbar-width: thin;
  scrollbar-color: #444 transparent;
}
:deep(::-webkit-scrollbar) { width: 5px; height: 5px; }
:deep(::-webkit-scrollbar-thumb) { background: #444; border-radius: 3px; }
:deep(::-webkit-scrollbar-track) { background: transparent; }

/* Range input styling */
:deep(input[type="range"]) { accent-color: #4a8fe8; }
</style>
