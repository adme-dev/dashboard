<script setup lang="ts">
import { DEFAULT_IMAGE_DROP_SHADOW, type BannerImageDropShadow } from '~~/shared/bannerEffects'

const props = defineProps<{ modelValue?: BannerImageDropShadow | null, disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: BannerImageDropShadow | null] }>()

const shadowFields = [
  { key: 'x', label: 'Horizontal offset (px)', min: -256, max: 256 },
  { key: 'y', label: 'Vertical offset (px)', min: -256, max: 256 },
  { key: 'blur', label: 'Blur (px)', min: 0, max: 128 },
  { key: 'opacity', label: 'Opacity (%)', min: 0, max: 100 }
] as const

function toggleShadow(enabled: boolean) {
  if (props.disabled) return
  emit('update:modelValue', enabled ? { ...DEFAULT_IMAGE_DROP_SHADOW } : null)
}

function editShadow(change: Partial<BannerImageDropShadow>) {
  if (props.disabled || !props.modelValue) return
  emit('update:modelValue', { ...props.modelValue, ...change })
}

function editShadowNumber(key: (typeof shadowFields)[number]['key'], event: Event) {
  const input = event.target as HTMLInputElement
  if (input.validity.valid && Number.isInteger(input.valueAsNumber)) editShadow({ [key]: input.valueAsNumber })
}
</script>

<template>
  <div class="space-y-2">
    <USwitch
      label="Drop shadow"
      size="sm"
      :model-value="!!modelValue"
      :disabled="disabled"
      @update:model-value="toggleShadow"
    />
    <div v-if="modelValue" class="space-y-2">
      <UFormField label="Shadow colour">
        <UPopover>
          <UButton aria-label="Choose shadow colour" variant="outline" color="neutral" size="xs" :disabled="disabled">
            <span class="size-4 rounded-sm ring ring-inset ring-default" :style="{ backgroundColor: modelValue.color }" />
            {{ modelValue.color }}
          </UButton>
          <template #content>
            <UColorPicker :model-value="modelValue.color" class="p-3" @update:model-value="color => editShadow({ color })" />
          </template>
        </UPopover>
      </UFormField>
      <div class="grid grid-cols-2 gap-2">
        <UFormField v-for="field in shadowFields" :key="field.key" :label="field.label">
          <UInput
            type="number"
            size="xs"
            class="w-full"
            :min="field.min"
            :max="field.max"
            :model-value="modelValue[field.key]"
            :disabled="disabled"
            @change="editShadowNumber(field.key, $event)"
          />
        </UFormField>
      </div>
    </div>
  </div>
</template>
