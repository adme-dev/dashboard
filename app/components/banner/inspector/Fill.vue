<script setup lang="ts">
import { stopOpacity, withStopOpacity } from '~/utils/banner-stop-color'
import { bannerGradientCss, readBannerGradient, type BannerGradient } from '~/utils/banner-fill'
import { isBannerInlineTextColor } from '~~/shared/bannerTextColor.mjs'

const props = defineProps<{ label: string, modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const modes = [
  { label: 'Solid', value: 'solid' },
  { label: 'Linear gradient', value: 'linear' },
  { label: 'Radial gradient', value: 'radial' }
] as const
const gradient = computed(() => readBannerGradient(props.modelValue))
const mode = computed(() => gradient.value?.type || (/^radial-gradient\(/i.test(props.modelValue) ? 'radial' : /^linear-gradient\(/i.test(props.modelValue) ? 'linear' : 'solid'))

function setMode(value: typeof modes[number]['value']) {
  if (value === 'solid') {
    emit('update:modelValue', gradient.value?.stops[0]?.color || '#000000')
    return
  }
  const currentColor = isBannerInlineTextColor(props.modelValue) ? props.modelValue : '#000000'
  setGradient({ angle: 90, stops: [{ color: currentColor, position: 0 }, { color: '#ffffff', position: 100 }], ...gradient.value, type: value })
}

function setGradient(value: BannerGradient) {
  emit('update:modelValue', bannerGradientCss(value))
}

function setSolid(color?: string) {
  if (isBannerInlineTextColor(color) && color) emit('update:modelValue', color)
}

function updateStop(index: number, change: Partial<BannerGradient['stops'][number]>) {
  if (!gradient.value) return
  setGradient({ ...gradient.value, stops: gradient.value.stops.map((stop, i) => i === index ? { ...stop, ...change } : stop) })
}

function changeStopColor(index: number, color?: string) {
  const stop = gradient.value?.stops[index]
  if (stop && color) updateStop(index, { color: withStopOpacity(color, stopOpacity(stop.color)) })
}

function updateAngle(value: string | number) {
  if (gradient.value && value !== '' && Number.isFinite(Number(value))) {
    setGradient({ ...gradient.value, angle: Math.max(-360, Math.min(360, Number(value))) })
  }
}

function addStop() {
  if (!gradient.value || gradient.value.stops.length >= 6) return
  const stops = gradient.value.stops
  const insertAt = stops.slice(1).reduce((best, stop, index) =>
    stop.position - stops[index]!.position > stops[best + 1]!.position - stops[best]!.position ? index : best, 0)
  const first = stops[insertAt]!
  const second = stops[insertAt + 1]!
  setGradient({ ...gradient.value, stops: [...stops, { color: first.color, position: Math.round((first.position + second.position) / 2) }] })
}
</script>

<template>
  <UFormField :label="label" size="xs">
    <UPopover>
      <UButton :aria-label="'Choose ' + label.toLowerCase()" color="neutral" variant="outline" size="xs" class="w-full justify-start">
        <span class="size-4 shrink-0 rounded-sm ring ring-inset ring-default" :style="{ background: modelValue }" />
        {{ modes.find(item => item.value === mode)?.label }}
        <UIcon name="i-lucide-chevron-down" class="ml-auto size-3.5" />
      </UButton>
      <template #content>
        <div class="w-64 space-y-3 p-3">
          <USelect aria-label="Fill type" class="w-full" size="xs" :items="[...modes]" :model-value="mode" @update:model-value="setMode" />
          <template v-if="mode === 'solid'">
            <UColorPicker :model-value="modelValue" @update:model-value="setSolid" />
            <BannerColourDropper @pick="setSolid" />
            <UInput aria-label="Solid colour value" class="w-full" size="xs" :model-value="modelValue" @change="event => setSolid((event.target as HTMLInputElement).value.trim())" />
          </template>
          <template v-else-if="gradient">
            <span class="block h-6 rounded ring ring-inset ring-default" :style="{ background: modelValue }" />
            <UFormField v-if="gradient.type === 'linear'" label="Angle (°)" size="xs">
              <UInput class="w-full" type="number" size="xs" min="-360" max="360" :model-value="gradient.angle" @change="event => updateAngle((event.target as HTMLInputElement).value)" />
            </UFormField>
            <UFormField v-for="(stop, index) in gradient.stops" :key="index" :label="`Stop ${index + 1}`" size="xs">
              <div class="flex items-center gap-1.5">
                <UPopover>
                  <UButton :aria-label="`Stop ${index + 1} colour`" color="neutral" variant="outline" size="xs">
                    <span class="size-4 rounded-sm ring ring-inset ring-default" :style="{ background: stop.color }" />
                  </UButton>
                  <template #content>
                    <UColorPicker class="p-3" :model-value="stop.color" @update:model-value="color => changeStopColor(index, color)" />
                    <BannerColourDropper @pick="color => changeStopColor(index, color)" />
                  </template>
                </UPopover>
                <UInput :aria-label="`Stop ${index + 1} position (%)`" class="min-w-0 flex-1" type="number" size="xs" min="0" max="100" :model-value="stop.position" @change="event => updateStop(index, { position: Math.max(0, Math.min(100, Number((event.target as HTMLInputElement).value))) })" />
                <span class="text-xs text-muted">%</span>
                <UButton v-if="gradient.stops.length > 2" :aria-label="`Remove stop ${index + 1}`" icon="i-lucide-x" color="neutral" variant="ghost" size="xs" @click="setGradient({ ...gradient, stops: gradient.stops.filter((_, i) => i !== index) })" />
              </div>
              <label class="mt-1 flex items-center gap-2 text-xs text-muted">
                Opacity
                <UInput :aria-label="`Stop ${index + 1} opacity (%)`" class="w-20" type="number" min="0" max="100" size="xs"
                  :model-value="stopOpacity(stop.color)" @change="event => { const input = event.target as HTMLInputElement; if (input.value) updateStop(index, { color: withStopOpacity(stop.color, input.valueAsNumber) }) }" /> %
              </label>
            </UFormField>
            <UButton v-if="gradient.stops.length < 6" label="Add stop" icon="i-lucide-plus" color="neutral" variant="ghost" size="xs" @click="addStop" />
          </template>
          <UButton v-else label="Replace with an editable gradient" color="neutral" variant="outline" size="xs" @click="setMode(mode)" />
        </div>
      </template>
    </UPopover>
  </UFormField>
</template>
