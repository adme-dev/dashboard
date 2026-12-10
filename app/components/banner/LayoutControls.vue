<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { layoutName } from '~/utils/banner-workspace'
const { state, activeFormat, allFormats, setLayoutView, copyLayoutAnimations } = useBannerStudio()
const showSizePicker = inject<Ref<boolean>>('showSizePicker', ref(false))
const layoutMenuItems = computed(() => [[
  { label: 'All layouts', icon: 'i-lucide-panels-top-left', onSelect: () => setLayoutView('all') },
  ...allFormats.value.map(format => ({
    label: `${layoutName(format)} · ${format.w} × ${format.h}`,
    icon: state.activeKey === format.key ? 'i-lucide-check' : 'i-lucide-square',
    onSelect: () => setLayoutView('single', format.key),
  })),
], [{ label: 'Add size…', icon: 'i-lucide-plus', onSelect: () => { showSizePicker.value = true } }]])

const toast = useToast()
const { pauseTimeline } = useBannerTimeline()
const animationTargets = computed(() => allFormats.value.filter(format => format.key !== state.activeKey).map(format => ({
  label: `${layoutName(format)} · ${format.w} × ${format.h}`,
  onSelect: () => copyAnimations(format.key),
})))

function copyAnimations(key: string) {
  pauseTimeline()
  try {
    const { copied, skipped } = copyLayoutAnimations(key)
    toast.add({
      title: copied ? `Copied animations to ${copied} ${copied === 1 ? 'layer' : 'layers'}` : 'No animations copied',
      description: skipped ? `${skipped} animated ${skipped === 1 ? 'layer had' : 'layers had'} no unique, unlocked match.`
        : copied ? undefined : 'The current size has no animated layers.',
      color: copied ? 'success' : 'neutral',
    })
  } catch (error) {
    toast.add({ title: 'Could not copy animations', description: error instanceof Error ? error.message : undefined, color: 'error' })
  }
}

</script>

<template>
  <div class="flex flex-wrap items-center gap-2" aria-label="Layout editing mode">
    <span class="text-xs text-muted">Working with</span>
    <div class="flex rounded-lg bg-elevated p-0.5" role="group" aria-label="Editing scope">
      <UTooltip text="All layouts — edit linked content across sizes">
        <UButton icon="i-lucide-panels-top-left" label="All layouts" size="xs" color="neutral"
          :variant="state.layoutView === 'all' ? 'soft' : 'ghost'" :aria-pressed="state.layoutView === 'all'"
          @click="setLayoutView('all')" />
      </UTooltip>
      <UTooltip text="Single edit — changes apply only to this size">
        <UButton icon="i-lucide-focus" label="Single edit" size="xs" color="neutral"
          :variant="state.layoutView === 'single' ? 'soft' : 'ghost'" :aria-pressed="state.layoutView === 'single'"
          @click="setLayoutView('single')" />
      </UTooltip>
    </div>
    <UDropdownMenu :items="layoutMenuItems">
      <UButton :label="state.layoutView === 'all' ? `All layouts (${state.setKeys.length})` : `${layoutName(activeFormat || undefined)} · ${activeFormat?.w} × ${activeFormat?.h}`"
        aria-label="Choose layout" trailing-icon="i-lucide-chevron-down" color="neutral" variant="outline" size="xs" />
    </UDropdownMenu>
    <UDropdownMenu v-if="animationTargets.length" :items="animationTargets">
      <UButton label="Copy animations to size" :title="`Copy animations from ${layoutName(activeFormat || undefined)}`" icon="i-lucide-copy" trailing-icon="i-lucide-chevron-down"
        color="neutral" variant="outline" size="xs" />
    </UDropdownMenu>
    <span class="text-xs text-muted hidden @5xl:inline">{{ state.layoutView === 'all' ? 'Linked content edits across sizes' : 'Editing this size only · Esc to exit' }}</span>
  </div>

</template>
