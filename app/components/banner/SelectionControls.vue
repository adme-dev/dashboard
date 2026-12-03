<script setup lang="ts">
import type { Layer } from '~/types/banner-studio'
import { ANIM_IN, ANIM_OUT } from '~/utils/banner-constants'

const props = defineProps<{ layers: Layer[] }>()
const { canEditGroup, resizeSelection, animateSelection, moveSelectionTiming } = useBannerTimelineGroups()
const visual = computed(() => props.layers.filter(layer => layer.type !== 'audio'))
const disabled = computed(() => !visual.value.length || !canEditGroup(props.layers))
const shiftSeconds = ref(0)
const scale = ref(100)
watch(() => props.layers.map(layer => layer.id).join(','), () => { scale.value = 100; shiftSeconds.value = 0 })
function resize() {
  if (!disabled.value && resizeSelection(visual.value, Number(scale.value) / 100)) scale.value = 100
}
</script>

<template>
  <section class="space-y-3 border-b border-default p-3" aria-label="Selection controls">
    <form class="flex items-end gap-2" @submit.prevent="resize">
      <UFormField label="Scale selection (%)" class="flex-1">
        <UInput v-model="scale" type="number" required min="1" max="1000" size="xs" class="w-full" :disabled="disabled" />
      </UFormField>
      <UButton label="Resize" type="submit" size="xs" :disabled="disabled || Number(scale) === 100" />
    </form>
    <form class="flex items-end gap-2" @submit.prevent="moveSelectionTiming(props.layers, Number(shiftSeconds)) && (shiftSeconds = 0)">
      <UFormField label="Shift timing (seconds)" class="flex-1">
        <UInput v-model="shiftSeconds" type="number" step="0.01" required size="xs" class="w-full" :disabled="!canEditGroup(props.layers)" />
      </UFormField>
      <UButton label="Shift" type="submit" size="xs" :disabled="!Number(shiftSeconds) || !canEditGroup(props.layers)" />
    </form>
    <UFormField label="Animation for selected layers">
      <div class="flex flex-wrap gap-2">
        <UDropdownMenu v-for="direction in (['in', 'out'] as const)" :key="direction"
          :items="(direction === 'in' ? ANIM_IN.filter(item => !item.special) : ANIM_OUT).filter(item => item.id !== 'none').map(item => ({
            label: item.label, onSelect: () => !disabled && animateSelection(visual, direction, item.id)
          }))">
          <UButton :label="direction === 'in' ? 'Entrance' : 'Exit'" trailing-icon="i-lucide-chevron-down" color="neutral" variant="outline" size="xs" :disabled="disabled" />
        </UDropdownMenu>
      </div>
    </UFormField>
  </section>
</template>
