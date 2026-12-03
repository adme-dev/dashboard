<script setup lang="ts">
import type { Layer } from '~/types/banner-studio'
import { shapeStyle } from '~~/shared/bannerShapePreset'

const props = defineProps<{ layer: Layer, projectId: string }>()
const open = ref(false)
const name = ref('')
const busy = ref(false)
const error = ref('')
const toast = useToast()
let requestId = ''
watch(open, (value) => {
  if (value) {
    name.value = props.layer.name
    requestId = crypto.randomUUID()
    error.value = ''
  }
})
watch(name, () => { requestId = crypto.randomUUID() })

async function save() {
  if (busy.value || !name.value.trim()) return
  busy.value = true
  error.value = ''
  try {
    const style = shapeStyle(props.layer)
    await $fetch('/api/agency/banner-studio/effects/presets', {
      method: 'POST', body: { kind: 'shape', id: requestId, projectId: props.projectId, name: name.value.trim(), style }
    })
    open.value = false
    toast.add({ title: 'Shape saved', description: 'Find it in Insert → Shapes & elements → Saved shapes.', color: 'success' })
    await refreshNuxtData('banner-shapes-' + props.projectId)
  } catch (cause) {
    error.value = apiErrorDescription(cause, 'Could not save this shape. Please try again.')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UButton label="Save shape to library" icon="i-lucide-library" size="xs" variant="outline" color="neutral" @click="() => { open = true }" />
  <UModal v-model:open="open" title="Save shape to library" :dismissible="!busy">
    <template #body>
      <form class="space-y-4" @submit.prevent="save">
        <UFormField label="Shape name"><UInput v-model="name" autofocus maxlength="100" required class="w-full" :disabled="busy" /></UFormField>
        <UAlert v-if="error" :title="error" color="error" />
        <UButton label="Save shape" type="submit" :loading="busy" :disabled="!name.trim()" />
      </form>
    </template>
  </UModal>
</template>
