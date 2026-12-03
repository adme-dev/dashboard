import { useBannerTimelineGroups } from './useBannerTimelineGroups'
import { clipboardImage, preparePastedImage } from '~/utils/banner-clipboard-image'
import { prepareBannerUploadRequest, nextBannerUploadKey } from '~/utils/bannerUpload'
import { apiErrorDescription } from '~/utils/apiError'
import type { BannerAsset } from '~/types/banner-studio'
import { onKeyDown, useEventListener } from '@vueuse/core'

export function useBannerKeyboard(opts: {
  showExportModal: Ref<boolean>
  clipboardOwner?: () => string | null
}) {
  const {
    state,
    setLayoutView,
    activeLayers,
    currentSlide,
    addMediaToLayouts,
    selectedLayer,
    removeLayer,
    duplicateLayer,
    copyLayer,
    cutLayer,
    pasteLayer,
    copyAnimation,
    pasteAnimation,
    undo,
    redo,
    saveProject,
    bringToFront,
    sendToBack,
    updateLayer,
  } = useBannerStudio()
  const { seekTo, togglePlay } = useBannerTimeline()

  const toast = useToast()

  function editingText(target: EventTarget | null) {
    return target instanceof HTMLElement && (target.isContentEditable ||
      !!target.closest('input, textarea, [role="dialog"], [role="textbox"]'))
  }

  // Use native clipboard events so normal text editing and browser menu Paste work.
  // Only a lookup token goes on the system clipboard. Artwork stays on this origin.
  function copySelection(event: ClipboardEvent) {
    if (!event.clipboardData || editingText(event.target)) return
    const owner = opts.clipboardOwner?.() ?? null
    const token = event.type === 'cut' ? cutLayer(owner) : copyLayer(owner)
    if (!token) return
    event.clipboardData.setData('text/plain', token)
    event.preventDefault()
  }
  useEventListener('copy', copySelection)
  useEventListener('cut', copySelection)
  useEventListener('paste', async (event: ClipboardEvent) => {
    if (editingText(event.target)) return
    const token = event.clipboardData?.getData('text/plain')
    if (!token?.startsWith('xeroflow:banner-layers:')) {
      const file = event.clipboardData && clipboardImage(event.clipboardData)
      const project = state.project
      if (!file || !project) return
      event.preventDefault()
      const key = state.activeKey
      const all = state.layoutView === 'all'
      const slide = currentSlide.value?.id
      try {
        const image = await preparePastedImage(file)
        const request = await prepareBannerUploadRequest(image, nextBannerUploadKey(), project.clientId)
        const asset = await $fetch<BannerAsset>('/api/agency/banner-studio/assets/upload', { method: 'POST', ...request })
        if (state.project?.id !== project.id || state.activeKey !== key || currentSlide.value?.id !== slide) {
          toast.add({ title: 'Image saved to the media library', description: 'The active layout changed during upload.', color: 'info' })
          return
        }
        addMediaToLayouts(asset, key, undefined, all)
        toast.add({ title: 'Image pasted', color: 'success' })
      } catch (error) {
        toast.add({ title: 'Could not paste the image', description: apiErrorDescription(error, 'Try copying the image again.'), color: 'error' })
      }
      return
    }
    event.preventDefault()
    if (!pasteLayer(opts.clipboardOwner?.() ?? null, token)) {
      toast.add({ title: 'Copy the layers again from the source design', color: 'warning' })
    }
  })

  function jumpToKeyframe(direction: 'next' | 'prev') {
    const times = new Set<number>()
    for (const layer of activeLayers.value) {
      times.add(layer.startTime || 0)
      times.add(layer.endTime || 3)
      if (layer.keyframes) {
        for (const kfs of Object.values(layer.keyframes)) {
          if (!kfs) continue
          for (const kf of kfs) times.add(kf.time)
        }
      }
    }
    const sorted = [...times].sort((a, b) => a - b)
    const cur = state.currentTime
    if (direction === 'next') {
      const next = sorted.find(t => t > cur + 0.001)
      if (next !== undefined) seekTo(next)
    } else {
      const prev = [...sorted].reverse().find(t => t < cur - 0.001)
      if (prev !== undefined) seekTo(prev)
    }
  }

  onKeyDown(true, (e: KeyboardEvent) => {
    const target = e.target as HTMLElement
    // Ignore when typing in input fields
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return

    if (e.key === 'Escape' && state.layoutView === 'single' && !target.closest('[role=dialog], [role=menu], [role=listbox]')) {
      e.preventDefault()
      setLayoutView('all')
      return
    }

    const mod = e.metaKey || e.ctrlKey

    // Tool switching (single-key, no modifiers)
    if (!mod && !e.shiftKey && !e.altKey) {
      switch (e.key.toLowerCase()) {
        case 'v':
          e.preventDefault()
          state.activeTool = 'select'
          return
        case 'h':
          e.preventDefault()
          state.activeTool = 'hand'
          return
        case 'm':
          e.preventDefault()
          state.activeTool = state.activeTool === 'comment' ? 'select' : 'comment'
          return
      }
    }

    // Alt+. → Jump to next keyframe
    if (e.altKey && e.key === '.') {
      e.preventDefault()
      jumpToKeyframe('next')
      return
    }
    // Alt+, → Jump to previous keyframe
    if (e.altKey && e.key === ',') {
      e.preventDefault()
      jumpToKeyframe('prev')
      return
    }

    // Delete/Backspace — delete selected layer
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedLayerId) {
      // The timeline owns deletion while a keyframe is selected.
      if (state.selectedKeyframe?.layerId === state.selectedLayerId) return
      e.preventDefault()
      removeLayer(state.selectedLayerId)
      return
    }

    // Ctrl/Cmd+Shift+C — copy animation
    if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      copyAnimation()
      return
    }

    // Ctrl/Cmd+Shift+V — paste animation
    if (mod && e.shiftKey && e.key.toLowerCase() === 'v') {
      e.preventDefault()
      pasteAnimation()
      return
    }

    // Ctrl/Cmd+D — duplicate
    if (mod && e.key === 'd') {
      e.preventDefault()
      if (state.selectedLayerId) duplicateLayer(state.selectedLayerId)
      return
    }

    // Ctrl/Cmd+Z — undo
    if (mod && !e.shiftKey && e.key === 'z') {
      e.preventDefault()
      undo()
      return
    }

    // Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y — redo
    if ((mod && e.shiftKey && e.key.toLowerCase() === 'z') || (mod && e.key === 'y')) {
      e.preventDefault()
      redo()
      return
    }

    // Ctrl/Cmd+S — save
    if (mod && e.key === 's') {
      e.preventDefault()
      saveProject().then(() => {
        toast.add({ title: 'Saved', color: 'success' })
      }).catch(() => {
        toast.add({ title: 'Save failed', color: 'error' })
      })
      return
    }

    // Ctrl/Cmd+E — export
    if (mod && e.key === 'e') {
      e.preventDefault()
      opts.showExportModal.value = true
      return
    }

    // Space — play/pause
    if (e.key === ' ') {
      if (target.closest('button, [role=button], [role=dialog]')) return
      e.preventDefault()
      if (!e.repeat) togglePlay()
      return
    }

    if (state.selectedGroupId && state.selectedLayerId == null && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault()
      const step = e.shiftKey ? 10 : 1
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
      useBannerTimelineGroups().translateGroup(state.selectedGroupId, dx, dy)
      return
    }

    // Arrow keys — nudge selected layer
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) && state.selectedLayerId && selectedLayer.value) {
      e.preventDefault()
      const step = e.shiftKey ? 10 : 1
      const props: Partial<{ x: number; y: number }> = {}
      if (e.key === 'ArrowUp') props.y = selectedLayer.value.y - step
      if (e.key === 'ArrowDown') props.y = selectedLayer.value.y + step
      if (e.key === 'ArrowLeft') props.x = selectedLayer.value.x - step
      if (e.key === 'ArrowRight') props.x = selectedLayer.value.x + step
      updateLayer(state.selectedLayerId, props)
      return
    }

    // [ — send to back
    if (e.key === '[' && state.selectedLayerId) {
      e.preventDefault()
      sendToBack(state.selectedLayerId)
      return
    }

    // ] — bring to front
    if (e.key === ']' && state.selectedLayerId) {
      e.preventDefault()
      bringToFront(state.selectedLayerId)
      return
    }
  })
}
