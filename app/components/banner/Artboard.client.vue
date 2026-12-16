<script setup lang="ts">
import { useKeyModifier } from '@vueuse/core'
import { useBannerCanvasGroup } from '~/composables/useBannerCanvasGroup'
import SlideGroup from './SlideGroup.client.vue'
import { bannerSlideGroups } from '~~/shared/bannerSlideFade'
import { createBannerVideoTransport } from '~/utils/bannerVideoPlayback'
import { layerTransformOrigin, layerContentTransform } from '~/utils/banner-transform'
import type { Layer } from '~/types/banner-studio'
import { FORMATS } from '~/utils/banner-constants'
import { computeClipPath } from '~/utils/banner-mask'
import { catmullRomToSvgPath, motionPathToAbsolute, motionPathPositionAt, motionPathSliceSvg, tweenIndexForWaypoint } from '~/utils/banner-motion-path'
import { SAFE_ZONE_MAP, FORMAT_SAFE_ZONE_MAP } from '~/utils/banner-safe-zones'
import { useBannerTimeline } from '~/composables/useBannerTimeline'
import { updateTimelineMasks } from '~/utils/bannerTimelineMasks'

const props = withDefaults(defineProps<{
  formatKey: string
  isActive: boolean
  followPlayhead?: boolean
}>(), { followPlayhead: true })

const { state, selectLayer, selectGroup, selectedGroup, updatePathPoint, addPathPoint, getMotionPathTweens } = useBannerStudio()
const { openEffects } = useBannerInspector()
const effectMenu = ref<{ id: number, x: number, y: number } | null>(null)
const effectMenuItems = computed(() => [[{ label: 'Effects and AI artwork', icon: 'i-lucide-sparkles', onSelect: () => {
  if (effectMenu.value) openEffects(effectMenu.value.id)
  effectMenu.value = null
} }]])
function onLayerContextMenu(event: MouseEvent, layer: Layer) {
  if (!props.isActive || layer.locked || !['text', 'image'].includes(layer.type)) return
  event.preventDefault()
  event.stopPropagation()
  effectMenu.value = { id: layer.id, x: event.clientX, y: event.clientY }
}
const { remoteLocks } = useBannerRealtime()
const shiftHeld = useKeyModifier('Shift')
const artboardEl = ref<HTMLElement | null>(null)
const { bounds: groupBounds, preview: groupPreview, start: startGroupDrag } = useBannerCanvasGroup(artboardEl, () => props.isActive)
const { dragState, guides, onLayerMouseDown, onResizeHandleMouseDown } = useBannerDrag(artboardEl)
const { onRotatePointerDown, onRotateKeyDown } = useBannerRotation()

const format = computed(() => FORMATS[props.formatKey])

const layers = computed(() => {
  const artboard = state.sets[props.formatKey]
  if (!artboard) return []
  return [...artboard.layers].sort((a, b) => Number(!!a.slideTransitionFor) - Number(!!b.slideTransitionFor) || a.zIndex - b.zIndex)
})

const transitionZIndex = computed(() => Math.max(0, ...layers.value.filter(layer => !layer.slideTransitionFor).map(layer => layer.zIndex)) + 1)

// Inactive layouts share the playhead, but never own the audio transport. Using
// the same timeline renderer preserves imported opacity, scale and presence.
const { buildTimelineForKey } = useBannerTimeline()
const overviewVideo = createBannerVideoTransport()
let overviewTimeline: ReturnType<typeof buildTimelineForKey> | undefined
function clearOverviewTimeline() {
  overviewVideo.dispose()
  overviewTimeline?.kill()
  overviewTimeline = undefined
}
function seekOverview(time: number) {
  if (!overviewTimeline) return
  // Suppress completion callbacks: a silent preview must not start its own loop.
  overviewTimeline.seek(time, true)
  updateTimelineMasks(overviewTimeline)
  // Overview layouts follow the shared clock silently; footage decodes natively.
  for (const layer of layers.value) {
    if (layer.type !== 'video' && !(layer.type === 'bg' && layer.srcType === 'video')) continue
    const video = artboardEl.value?.querySelector<HTMLVideoElement>(`#lyr-${layer.id} video`)
    if (!video) continue
    overviewVideo.sync(video, time, state.isPlaying, layer)
  }
}
watch([artboardEl, () => props.isActive, () => props.followPlayhead, layers, () => state.sets[props.formatKey]?.playback], () => {
  clearOverviewTimeline()
  if (props.isActive || props.followPlayhead === false || !artboardEl.value) return
  overviewTimeline = buildTimelineForKey(artboardEl.value, layers.value, state.sets[props.formatKey]?.playback, false, false)
  seekOverview(state.currentTime)
}, { deep: true, flush: 'post' })
watch(() => [state.currentTime, state.isPlaying], () => seekOverview(state.currentTime), { flush: 'post' })
onBeforeUnmount(clearOverviewTimeline)

// Compute clip-path for masked layers based on mask positions
const maskClipPaths = computed(() => {
  const map = new Map<number, string>()
  for (const mask of layers.value) {
    if (!mask.isMask || !mask.maskTargetIds?.length) continue
    for (const targetId of mask.maskTargetIds) {
      const target = layers.value.find(l => l.id === targetId)
      if (!target) continue
      map.set(targetId, computeClipPath(mask, target, mask.maskShape || 'rect', mask.maskInvert || false))
    }
  }
  return map
})

function onLayerClick(e: MouseEvent, layer: Layer) {
  if (!props.isActive) return
  if (layer.locked || layer.type === 'bg') return
  e.stopPropagation()
  if (e.shiftKey) selectLayer(layer.id, true)
  else if (layer.timelineGroup) selectGroup(layer.timelineGroup.id)
  else selectLayer(layer.id)
}

function onBackgroundClick(e: MouseEvent) {
  if (!props.isActive) return
  // Double-click to add waypoint when motion path is active
  if (e.detail === 2 && selectedLayerObj.value?.motionPath?.length) {
    const rect = artboardEl.value?.getBoundingClientRect()
    if (!rect) return
    const scale = state.wsScale
    const artboardX = (e.clientX - rect.left) / scale
    const artboardY = (e.clientY - rect.top) / scale
    const layer = selectedLayerObj.value
    const offsetX = Math.round(artboardX - layer.x)
    const offsetY = Math.round(artboardY - layer.y)
    addPathPoint(layer.id, offsetX, offsetY)
    return
  }
  selectLayer(null)
}

const selectedLayerObj = computed(() => {
  if (!state.selectedLayerId) return null
  return layers.value.find(l => l.id === state.selectedLayerId) || null
})

// GSAP writes preview transforms directly to the layer element. Follow those
// styles so the top-level handles remain attached after timeline pause/scrub.
const selectionGeometry = ref<Record<string, string>>({})
let selectionObserver: MutationObserver | undefined
watch([artboardEl, selectedLayerObj], () => {
  selectionObserver?.disconnect()
  selectionGeometry.value = {}
  const element = artboardEl.value?.querySelector<HTMLElement>(`#lyr-${selectedLayerObj.value?.id}`)
  if (!element) return
  const sync = () => {
    const { left, top, width, height, transform, transformOrigin, visibility } = element.style
    const next = { left, top, width, height, transform, transformOrigin, visibility }
    if (Object.entries(next).some(([key, value]) => selectionGeometry.value[key] !== value))
      selectionGeometry.value = next
  }
  sync()
  selectionObserver = new MutationObserver(sync)
  selectionObserver.observe(element, { attributes: true, attributeFilter: ['style'] })
}, { flush: 'post' })
onBeforeUnmount(() => selectionObserver?.disconnect())

// Motion path SVG overlay
const motionPathSvg = computed(() => {
  if (!selectedLayerObj.value?.motionPath?.length) return null
  const layer = selectedLayerObj.value
  const absPoints = motionPathToAbsolute(layer.motionPath!, layer.x, layer.y)
  const d = catmullRomToSvgPath(absPoints, layer.motionPathCurviness ?? 1)
  return { d, points: absPoints }
})

// Tween boundaries → ghost previews (onion skin) + highlighted segment for the selected tween
const motionPathTweenOverlay = computed(() => {
  const layer = selectedLayerObj.value
  if (!layer || !motionPathSvg.value || motionPathSvg.value.points.length < 2) return null
  const pts = motionPathSvg.value.points
  const curv = layer.motionPathCurviness ?? 1
  const tweens = getMotionPathTweens(layer)
  const selIdx = state.selectedTween?.layerId === layer.id ? state.selectedTween.tweenIndex : -1
  const sel = tweens[selIdx]
  const fractions = [...new Set(tweens.flatMap(t => [t.pathStart, t.pathEnd]))]
  const ghosts = fractions
    .map(f => ({ f, pos: motionPathPositionAt(pts, curv, f) }))
    .filter(g => g.pos)
    .map(g => ({
      f: g.f,
      x: g.pos!.x,
      y: g.pos!.y,
      w: layer.w,
      h: layer.h,
      angle: layer.motionPathAutoRotate ? g.pos!.angle : 0,
      active: !!sel && (Math.abs(g.f - sel.pathStart) < 1e-6 || Math.abs(g.f - sel.pathEnd) < 1e-6)
    }))
  const selectedD = sel ? motionPathSliceSvg(pts, curv, sel.pathStart, sel.pathEnd) : ''
  return { ghosts, selectedD }
})

function onWaypointClick(pointIndex: number) {
  const layer = selectedLayerObj.value
  if (!layer?.motionPath) return
  const tweens = getMotionPathTweens(layer)
  const idx = tweenIndexForWaypoint(pointIndex, layer.motionPath.length, tweens)
  state.selectedTween = { layerId: layer.id, tweenIndex: idx }
}

// Path point drag state
const pathPointDrag = ref<{
  pointIndex: number
  startX: number
  startY: number
  origX: number
  origY: number
} | null>(null)

function onPathPointDragStart(e: MouseEvent, pointIndex: number) {
  e.stopPropagation()
  e.preventDefault()
  const layer = selectedLayerObj.value
  if (!layer?.motionPath?.[pointIndex]) return
  const pt = layer.motionPath[pointIndex]
  pathPointDrag.value = {
    pointIndex,
    startX: e.clientX,
    startY: e.clientY,
    origX: pt.x,
    origY: pt.y
  }
  window.addEventListener('mousemove', onPathPointDragMove)
  window.addEventListener('mouseup', onPathPointDragEnd)
}

function onPathPointDragMove(e: MouseEvent) {
  const d = pathPointDrag.value
  if (!d || !selectedLayerObj.value) return
  const scale = state.wsScale
  const dx = (e.clientX - d.startX) / scale
  const dy = (e.clientY - d.startY) / scale
  updatePathPoint(selectedLayerObj.value.id, d.pointIndex, Math.round(d.origX + dx), Math.round(d.origY + dy))
}

function onPathPointDragEnd(e?: MouseEvent) {
  const d = pathPointDrag.value
  if (d && e && Math.abs(e.clientX - d.startX) < 3 && Math.abs(e.clientY - d.startY) < 3) {
    onWaypointClick(d.pointIndex)
  }
  pathPointDrag.value = null
  window.removeEventListener('mousemove', onPathPointDragMove)
  window.removeEventListener('mouseup', onPathPointDragEnd)
}

function isSelected(layer: Layer): boolean {
  return props.isActive && state.selectedLayerId === layer.id
}

function getRemoteLock(layerId: number) {
  return remoteLocks.value.get(layerId) || null
}

const RESIZE_HANDLES = ['tl', 'tc', 'tr', 'ml', 'mr', 'bl', 'bc', 'br'] as const

function handleStyle(handle: string) {
  const base: Record<string, string> = {
    position: 'absolute',
    // Keep a usable screen-space target even when a large artboard is zoomed out.
    width: `${12 / state.wsScale}px`,
    height: `${12 / state.wsScale}px`,
    pointerEvents: 'auto',
    touchAction: 'none',
    backgroundColor: '#fff',
    border: '1px solid #4a8fe8',
    borderRadius: '50%',
    boxShadow: '0 1px 3px rgba(0,0,0,0.4)',
    zIndex: '9999'
  }
  const offset = `${-6 / state.wsScale}px`
  // Position
  if (handle.includes('t')) base.top = offset
  if (handle.includes('b')) base.bottom = offset
  if (handle.includes('l')) base.left = offset
  if (handle.includes('r')) base.right = offset
  if (handle === 'tc' || handle === 'bc') {
    base.left = '50%'
    base.marginLeft = offset
  }
  if (handle === 'ml' || handle === 'mr') {
    base.top = '50%'
    base.marginTop = offset
  }
  // Cursor
  const cursorMap: Record<string, string> = {
    tl: 'nw-resize', tr: 'ne-resize', bl: 'sw-resize', br: 'se-resize',
    tc: 'n-resize', bc: 's-resize', ml: 'w-resize', mr: 'e-resize'
  }
  base.cursor = cursorMap[handle] || 'pointer'
  return base
}

// Safe zone overlay
const safeZoneInsets = computed(() => {
  if (!state.showSafeZones || !state.activeSafeZone || !format.value) return null
  const zone = SAFE_ZONE_MAP[state.activeSafeZone]
  if (!zone) return null
  // Check this format has the selected safe zone in its mapping
  const applicable = FORMAT_SAFE_ZONE_MAP[props.formatKey]
  if (!applicable?.includes(state.activeSafeZone)) return null
  // Scale insets proportionally from native zone dimensions to this format's dimensions
  const sx = format.value.w / zone.nativeWidth
  const sy = format.value.h / zone.nativeHeight
  return {
    top: Math.round(zone.insets.top * sy),
    bottom: Math.round(zone.insets.bottom * sy),
    left: Math.round(zone.insets.left * sx),
    right: Math.round(zone.insets.right * sx)
  }
})

// Expose artboard element for GSAP
defineExpose({ artboardEl })
</script>

<template>
  <div
    ref="artboardEl"
    class="relative"
    :style="{
      width: `${format?.w || 300}px`,
      height: `${format?.h || 250}px`,
      background: state.sets[formatKey]?.bgColor || state.bgColor || '#0a0a10'
    }"
    @click="onBackgroundClick"
  >
    <div class="absolute inset-0 overflow-hidden" data-artboard-content>
      <!-- Grid overlay -->
      <svg
        v-if="state.showGrid"
        class="absolute inset-0 pointer-events-none"
        :width="format?.w || 300"
        :height="format?.h || 250"
        style="z-index: 9990; opacity: 0.15;"
      >
        <defs>
          <pattern
            :id="`grid-${formatKey}`"
            :width="state.gridSize"
            :height="state.gridSize"
            patternUnits="userSpaceOnUse"
          >
            <path
              :d="`M ${state.gridSize} 0 L 0 0 0 ${state.gridSize}`"
              fill="none"
              stroke="currentColor"
              stroke-width="0.5"
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" :fill="`url(#grid-${formatKey})`" />
      </svg>

      <!-- Motion path overlay -->
      <svg
        v-if="motionPathSvg && !state.isPlaying"
        class="absolute inset-0 pointer-events-none"
        :width="format?.w || 300"
        :height="format?.h || 250"
        style="z-index: 9991;"
      >
        <path
          :d="motionPathSvg.d"
          fill="none"
          stroke="#4af0a2"
          stroke-width="2"
          stroke-dasharray="6 3"
          opacity="0.8"
        />
        <!-- Selected tween's segment -->
        <path
          v-if="motionPathTweenOverlay?.selectedD"
          :d="motionPathTweenOverlay.selectedD"
          fill="none"
          stroke="#4af0a2"
          stroke-width="3.5"
          stroke-linecap="round"
          opacity="0.95"
        />
        <!-- Onion-skin ghosts at tween boundaries -->
        <g
          v-for="(g, gi) in motionPathTweenOverlay?.ghosts || []"
          :key="`ghost-${gi}`"
          :transform="`translate(${g.x} ${g.y}) rotate(${g.angle})`"
        >
          <rect
            :width="g.w"
            :height="g.h"
            fill="#4af0a2"
            :fill-opacity="g.active ? 0.12 : 0.05"
            stroke="#4af0a2"
            :stroke-opacity="g.active ? 0.9 : 0.35"
            stroke-width="1"
            stroke-dasharray="3 2"
            rx="2"
          />
          <text
            :x="g.w / 2"
            :y="-3"
            text-anchor="middle"
            fill="#4af0a2"
            :fill-opacity="g.active ? 1 : 0.5"
            font-size="8"
            font-family="monospace"
          >{{ Math.round(g.f * 100) }}%</text>
        </g>
        <circle
          v-for="(pt, i) in motionPathSvg.points"
          :key="i"
          :cx="pt.x"
          :cy="pt.y"
          r="5"
          :fill="i === 0 ? '#4af0a2' : (i === motionPathSvg.points.length - 1 ? '#f04a4a' : '#fff')"
          stroke="#4af0a2"
          stroke-width="1.5"
          class="cursor-move pointer-events-auto"
          @mousedown.stop="onPathPointDragStart($event, i)"
        />
        <!-- Start label -->
        <text
          v-if="motionPathSvg.points.length >= 2"
          :x="motionPathSvg.points[0].x"
          :y="motionPathSvg.points[0].y - 9"
          text-anchor="middle"
          fill="#4af0a2"
          font-size="9"
          font-weight="bold"
        >S</text>
        <!-- End label -->
        <text
          v-if="motionPathSvg.points.length >= 2"
          :x="motionPathSvg.points[motionPathSvg.points.length - 1].x"
          :y="motionPathSvg.points[motionPathSvg.points.length - 1].y - 9"
          text-anchor="middle"
          fill="#f04a4a"
          font-size="9"
          font-weight="bold"
        >E</text>
      </svg>

      <!-- Safe zone overlay -->
      <svg
        v-if="safeZoneInsets"
        class="absolute inset-0 pointer-events-none"
        :width="format?.w || 300"
        :height="format?.h || 250"
        style="z-index: 9992;"
      >
        <!-- Top danger zone -->
        <rect
          x="0"
          y="0"
          :width="format.w"
          :height="safeZoneInsets.top"
          fill="rgba(255,0,0,0.15)"
        />
        <!-- Bottom danger zone -->
        <rect
          x="0"
          :y="format.h - safeZoneInsets.bottom"
          :width="format.w"
          :height="safeZoneInsets.bottom"
          fill="rgba(255,0,0,0.15)"
        />
        <!-- Left danger zone -->
        <rect
          x="0"
          :y="safeZoneInsets.top"
          :width="safeZoneInsets.left"
          :height="format.h - safeZoneInsets.top - safeZoneInsets.bottom"
          fill="rgba(255,0,0,0.15)"
        />
        <!-- Right danger zone -->
        <rect
          :x="format.w - safeZoneInsets.right"
          :y="safeZoneInsets.top"
          :width="safeZoneInsets.right"
          :height="format.h - safeZoneInsets.top - safeZoneInsets.bottom"
          fill="rgba(255,0,0,0.15)"
        />
        <!-- Safe area border -->
        <rect
          :x="safeZoneInsets.left"
          :y="safeZoneInsets.top"
          :width="format.w - safeZoneInsets.left - safeZoneInsets.right"
          :height="format.h - safeZoneInsets.top - safeZoneInsets.bottom"
          fill="none"
          stroke="rgba(0,255,0,0.5)"
          stroke-width="1"
          stroke-dasharray="4 2"
        />
      </svg>

      <!-- A source slide fades as one composited scene, retaining independent layer editing. -->
      <SlideGroup
        v-for="group in bannerSlideGroups(layers)"
        :key="group.key"
        :group="group"
      >
        <div
          v-for="layer in group.layers"
          :id="`lyr-${layer.id}`"
          :key="layer.id"
          :data-slide-transition="layer.slideTransitionFor || undefined"
          class="banner-layer absolute"
          :style="{
            touchAction: layer.timelineGroup ? 'none' : undefined,
            translate: groupPreview?.ids.includes(layer.id) ? `${groupPreview.dx}px ${groupPreview.dy}px` : undefined,
            left: `${layer.x}px`,
            top: `${layer.y}px`,
            width: layer.type === 'audio' ? '0px' : (layer.type === 'bg' ? '100%' : `${layer.w}px`),
            height: layer.type === 'audio' ? '0px' : (layer.type === 'bg' ? '100%' : `${layer.h}px`),
            zIndex: layer.slideTransitionFor ? transitionZIndex : layer.zIndex,
            '--banner-layer-opacity': layer.opacity,
            mixBlendMode: layer.mixBlendMode || 'normal',
            pointerEvents: isActive && !layer.locked && layer.type !== 'bg' && layer.type !== 'audio' ? 'auto' : 'none',
            display: layer.hidden && layer.type !== 'audio' ? 'none' : undefined,
            transformOrigin: layerTransformOrigin(layer.transformOrigin),
            perspective: layer.textTilt ? `${layer.textTilt.perspective}px` : undefined,
            perspectiveOrigin: layer.textTilt ? `${layer.textTilt.width / 2}px ${layer.textTilt.height / 2}px` : undefined,
            backfaceVisibility: layer.imageFlipPerspective ? 'hidden' : undefined,
            cursor: isActive && !layer.locked && layer.type !== 'bg' && layer.type !== 'audio' ? 'move' : 'default',
            clipPath: maskClipPaths.get(layer.id) || undefined,
            outline: isActive && state.multiSelectedLayerIds?.includes(layer.id) ? '2px solid #4a8fe8' : layer.isMask ? '2px dashed #e84aff' : undefined,
            outlineOffset: layer.isMask ? '-1px' : undefined
          }"
          @click="onLayerClick($event, layer)"
          @contextmenu="onLayerContextMenu($event, layer)"
          @pointerdown="!$event.shiftKey && layer.timelineGroup && startGroupDrag($event, layer.timelineGroup.id)"
          @mousedown="!$event.shiftKey && !layer.timelineGroup && $event.button === 0 && isActive && !layer.locked && layer.type !== 'bg' ? onLayerMouseDown($event, layer.id) : undefined"
        >
          <!-- Content flips independently of animated position/rotation/scale. -->
          <div v-if="layer.textTilt" data-banner-tilt :style="{ width: `${layer.textTilt.width}px`, height: `${layer.textTilt.height}px`, transformOrigin: `${layer.textTilt.width / 2}px calc(var(--xf-origin-y, ${layer.textTilt.height}) * 1px)` }">
            <div data-layer-content class="h-full w-full" :style="{ transform: layerContentTransform(layer) }">
              <BannerLayersVideo v-if="layer.type === 'video'" :layer="layer" :is-active="isActive" />
              <BannerLayersImage v-else-if="layer.type === 'image'" :layer="layer" :is-active="isActive" />
              <BannerLayersRect v-else-if="layer.type === 'rect'" :layer="layer" :is-active="isActive" />
              <BannerLayersButton v-else-if="layer.type === 'button'" :client-id="state.project?.clientId" :layer="layer" :is-active="isActive" />
              <BannerLayersText
                v-else
                :client-id="state.project?.clientId"
                :layer="layer"
                :is-active="isActive"
              />
            </div>
          </div>
          <div v-else data-layer-content class="h-full w-full" :style="{ transform: layerContentTransform(layer) }">
            <BannerMotionReveal :layer="layer">
              <!-- Layer type renderers -->
              <BannerLayersBg v-if="layer.type === 'bg'" :layer="layer" :is-active="isActive" />
              <BannerLayersText
                v-else-if="layer.type === 'text'"
                :client-id="state.project?.clientId"
                :layer="layer"
                :is-active="isActive"
              />
              <BannerLayersImage v-else-if="layer.type === 'image'" :layer="layer" :is-active="isActive" />
              <BannerLayersVideo v-else-if="layer.type === 'video'" :layer="layer" :is-active="isActive" />
              <BannerLayersButton
                v-else-if="layer.type === 'button'"
                :client-id="state.project?.clientId"
                :layer="layer"
                :is-active="isActive"
              />
              <BannerLayersRect v-else-if="layer.type === 'rect'" :layer="layer" :is-active="isActive" />
              <BannerLayersAudio v-else-if="layer.type === 'audio'" :layer="layer" :is-active="isActive" />
            </BannerMotionReveal>
          </div>

          <!-- Remote lock indicator -->
          <template v-if="getRemoteLock(layer.id) && !isSelected(layer)">
            <div
              class="absolute inset-0 pointer-events-none"
              :style="{
                border: `2px dashed ${getRemoteLock(layer.id)!.color}`,
                zIndex: 9997
              }"
            />
            <!-- Name badge -->
            <div
              class="absolute -top-5 left-0 px-1.5 py-0.5 rounded text-[8px] font-medium text-white pointer-events-none whitespace-nowrap"
              :style="{ backgroundColor: getRemoteLock(layer.id)!.color, zIndex: 9998 }"
            >
              {{ getRemoteLock(layer.id)!.userName }}
            </div>
          </template>
        </div>
      </SlideGroup>

      <Teleport to="body">
        <UDropdownMenu :items="effectMenuItems" :open="!!effectMenu" @update:open="value => { if (!value) effectMenu = null }">
          <span v-if="effectMenu" class="fixed w-px h-px pointer-events-none" :style="{ left: `${effectMenu.x}px`, top: `${effectMenu.y}px` }" />
        </UDropdownMenu>
      </Teleport>
    </div>
    <div
      v-if="isActive && groupBounds && !state.isPlaying"
      data-testid="banner-group-selection"
      class="absolute z-[99999] cursor-move touch-none border border-[#4a8fe8]"
      :aria-label="selectedGroup ? `Move ${selectedGroup.name}` : 'Move selected layers'"
      :style="{ pointerEvents: shiftHeld ? 'none' : undefined, left: groupBounds.left + 'px', top: groupBounds.top + 'px', width: groupBounds.width + 'px', height: groupBounds.height + 'px' }"
      @click.stop
      @mousedown.stop
      @pointerdown="startGroupDrag($event, selectedGroup?.id)"
    />
    <!-- Selection belongs to the editor, outside layer stacking and clip paths. -->
    <div
      v-if="isActive && !state.multiSelectedLayerIds?.length && !state.isPlaying && selectedLayerObj && !selectedLayerObj.hidden && !selectedLayerObj.locked && !['bg', 'audio'].includes(selectedLayerObj.type)"
      data-testid="banner-selection"
      class="absolute pointer-events-none border border-[#4a8fe8]"
      :style="{
        left: `${selectedLayerObj.x}px`,
        top: `${selectedLayerObj.y}px`,
        width: `${selectedLayerObj.w}px`,
        height: `${selectedLayerObj.h}px`,
        transformOrigin: layerTransformOrigin(selectedLayerObj.transformOrigin),
        transform: selectedLayerObj.rotation ? `rotate(${selectedLayerObj.rotation}deg)` : undefined,
        ...selectionGeometry,
        zIndex: Math.max(10000, ...layers.map(layer => layer.zIndex + 1))
      }"
      @click.stop
    >
      <span
        data-rotation-pivot
        class="absolute size-0"
        :style="{
          left: selectedLayerObj.transformOrigin ? `${selectedLayerObj.transformOrigin.x}px` : '50%',
          top: selectedLayerObj.transformOrigin ? `${selectedLayerObj.transformOrigin.y}px` : '50%'
        }"
      />
      <span class="absolute left-1/2 border-l border-primary" :style="{ top: `${-28 / state.wsScale}px`, height: `${28 / state.wsScale}px` }" />
      <UButton
        aria-label="Rotate selected layer"
        title="Drag to rotate. Hold Shift for 15° steps. Arrow keys rotate by 1°."
        icon="i-lucide-rotate-cw"
        color="neutral"
        variant="outline"
        class="absolute pointer-events-auto rounded-full p-0 justify-center bg-default cursor-grab touch-none"
        :style="{ left: '50%', top: `${-40 / state.wsScale}px`, width: `${24 / state.wsScale}px`, height: `${24 / state.wsScale}px`, transform: 'translateX(-50%)', fontSize: `${14 / state.wsScale}px` }"
        @pointerdown="onRotatePointerDown($event, selectedLayerObj.id)"
        @mousedown.stop
        @keydown="onRotateKeyDown($event, selectedLayerObj.id)"
      />
      <div
        v-for="handle in RESIZE_HANDLES"
        :key="handle"
        :data-resize-handle="handle"
        title="Drag to resize. Hold Shift to keep proportions."
        :style="handleStyle(handle)"
        @mousedown="onResizeHandleMouseDown($event, selectedLayerObj.id, handle)"
      />
    </div>

    <!-- Smart guide lines -->
    <template v-if="dragState">
      <div
        v-for="(gx, i) in guides.x"
        :key="'gx-' + i"
        class="absolute top-0 pointer-events-none"
        :style="{
          left: `${gx}px`,
          width: '1px',
          height: '100%',
          background: '#e84aff',
          zIndex: 9997,
          opacity: 0.7
        }"
      />
      <div
        v-for="(gy, i) in guides.y"
        :key="'gy-' + i"
        class="absolute left-0 pointer-events-none"
        :style="{
          top: `${gy}px`,
          height: '1px',
          width: '100%',
          background: '#e84aff',
          zIndex: 9997,
          opacity: 0.7
        }"
      />
    </template>
  </div>
</template>

<style scoped>
.banner-layer {
  opacity: var(--banner-layer-opacity, 1);
}
</style>
