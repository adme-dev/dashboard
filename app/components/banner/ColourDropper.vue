<script setup lang="ts">
const emit = defineEmits<{ pick: [color: string] }>()
type ScreenPicker = new () => { open(): Promise<{ sRGBHex: string }> }
const picker = typeof window === 'undefined' ? undefined : (window as Window & { EyeDropper?: ScreenPicker }).EyeDropper
const toast = useToast()
async function sample() {
  if (!picker) return
  try { emit('pick', (await new picker().open()).sRGBHex) }
  catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError'))
      toast.add({ title: 'Could not sample that colour. Try again.', color: 'warning' })
  }
}
</script>

<template>
  <UButton v-if="picker" label="Pick screen colour" icon="i-lucide-pipette" size="xs" color="neutral" variant="ghost" @click="sample" />
  <label v-else class="flex items-center gap-2 text-xs text-muted">
    System colour picker
    <input type="color" aria-label="System colour picker" @change="emit('pick', ($event.target as HTMLInputElement).value)">
  </label>
</template>
