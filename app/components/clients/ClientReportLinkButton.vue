<script setup lang="ts">
/**
 * "Copy report link" — builds the per-client staff deep link
 * (/agency/clients/<id>/report?startDate=…&endDate=…) for a chosen month.
 * Defaults to last month. Staff-only: the link requires an agency login.
 */
import {
  clientReportLinkUrl,
  lastMonthKey,
  monthRange,
  recentReportMonthOptions,
  type ClientReportRange
} from '~/utils/clientReportLinks'

const props = withDefaults(defineProps<{
  clientId: string
  /** When set (e.g. the range on screen), offered as an extra option above the months. */
  currentRange?: ClientReportRange | null
  size?: 'xs' | 'sm' | 'md'
}>(), {
  currentRange: null,
  size: 'sm'
})

const CURRENT_VIEW = '__current__'
const toast = useToast()
const requestUrl = useRequestURL()

const open = ref(false)
const selected = ref(lastMonthKey())

const options = computed(() => {
  const months = recentReportMonthOptions()
  if (!props.currentRange) return months
  return [
    { label: `Current view (${props.currentRange.startDate} – ${props.currentRange.endDate})`, value: CURRENT_VIEW },
    ...months
  ]
})

const range = computed<ClientReportRange | null>(() =>
  selected.value === CURRENT_VIEW ? props.currentRange : monthRange(selected.value)
)

const link = computed(() => range.value ? clientReportLinkUrl(requestUrl.origin, props.clientId, range.value) : '')

async function copy() {
  if (!link.value) return
  try {
    await navigator.clipboard.writeText(link.value)
    toast.add({ title: 'Report link copied', description: 'Opens this client\'s report for the selected period. Staff login required.', color: 'success' })
    open.value = false
  } catch {
    toast.add({ title: 'Couldn\'t copy the link', description: 'Select the link text and copy it manually.', color: 'error' })
  }
}
</script>

<template>
  <UPopover v-model:open="open">
    <UButton
      label="Copy report link"
      icon="i-lucide-link"
      variant="outline"
      color="neutral"
      :size="size"
    />
    <template #content>
      <div class="w-80 p-4 space-y-4">
        <UFormField label="Report period" help="Defaults to last month.">
          <USelect v-model="selected" :items="options" class="w-full" />
        </UFormField>
        <UFormField label="Link">
          <UInput
            :model-value="link"
            readonly
            class="w-full"
            @focus="($event.target as HTMLInputElement).select()"
          />
        </UFormField>
        <div class="flex items-center justify-between gap-2">
          <UButton
            label="Open"
            icon="i-lucide-external-link"
            variant="ghost"
            color="neutral"
            size="sm"
            :to="link"
            target="_blank"
            external
            :disabled="!link"
          />
          <UButton
            label="Copy link"
            icon="i-lucide-copy"
            size="sm"
            :disabled="!link"
            @click="copy"
          />
        </div>
      </div>
    </template>
  </UPopover>
</template>
