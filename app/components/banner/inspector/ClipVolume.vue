<script setup lang="ts">
defineProps<{ modelValue?: number, disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

function changeVolume(event: Event) {
  const percent = (event.target as HTMLInputElement).valueAsNumber
  if (Number.isFinite(percent)) emit('update:modelValue', Math.min(100, Math.max(0, percent)) / 100)
}
</script>

<template>
  <UFormField label="Clip volume (%)" help="0% is muted. Adjusts the sound recorded in this video." size="xs">
    <UInput
      class="w-full"
      type="number"
      min="0"
      max="100"
      size="xs"
      :disabled="disabled"
      :model-value="Math.round((modelValue ?? 0) * 100)"
      @change="changeVolume"
    />
  </UFormField>
</template>
