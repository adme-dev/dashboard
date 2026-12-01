<script setup lang="ts">
import { createExportJobPoller, exportFormatLabel, exportJobTiming, summarizeExportJobs, type ExportJob } from '~/utils/bannerExportPoll'
import { apiErrorDescription } from '~/utils/apiError'
import { FORMATS } from '~/utils/banner-constants'
import { downloadBlob } from '~/utils/banner-download'
import { createBannerSocialDraftSession } from '~/utils/bannerSocialDraftSession'
import { bannerRenderSuggestions } from '~/utils/bannerRenderSuggestions'

const props = defineProps<{ projectId: string, projectName?: string, clientId?: string | null, completed: ExportJob[], open: boolean, downloadOnly?: boolean, socialSuggestion?: { caption?: string, suggestedSchedule?: string } }>()
const emit = defineEmits<{ 'blocked': [value: boolean], 'pending-formats': [value: string[]] }>()
const toast = useToast()
const history = ref<ExportJob[]>([])
const loading = ref(false)
const loadError = ref(false)
const creating = ref<string | null>(null)
const retrying = ref<string | null>(null)
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | undefined
let mounted = true
const drafts = reactive<Record<string, string>>({})
const sessions = new Map<string, ReturnType<typeof createBannerSocialDraftSession>>()
const checked = ref(false)
const jobs = computed(() => {
  const byId = new Map(props.completed.map(job => [job.jobId, job]))
  for (const job of history.value) byId.set(job.jobId, job)
  return [...byId.values()]
})
const summary = computed(() => summarizeExportJobs(jobs.value))
const videos = computed(() => jobs.value.filter(job => job.status === 'done' && job.url).slice(0, 20))
const selectedVideoIds = reactive(new Set<string>())
const selectedVideos = computed(() => videos.value.filter(job => selectedVideoIds.has(job.jobId)))
const downloading = ref(false)
const pendingJobs = computed(() => jobs.value.filter(job => job.status !== 'done'))
const poller = createExportJobPoller({
  fetchJobs: async () => {
    const response = await $fetch<{ jobs: ExportJob[] }>('/api/agency/banner-studio/export-video/jobs', { query: { projectId: props.projectId }, timeout: 15000 })
    return response.jobs
  },
  onJobs: (rows) => {
    history.value = rows
    checked.value = true
    loadError.value = false
  },
  onError: () => { loadError.value = true },
  onLoading: (value) => { loading.value = value }
})
function loadHistory() {
  void poller.refresh()
}
watch([() => props.open, () => props.projectId], ([open], previous) => {
  poller.stop()
  if (!previous || previous[1] !== props.projectId) {
    history.value = []
    checked.value = false
    selectedVideoIds.clear()
  }
  if (open) {
    checked.value = false
    void poller.start()
  }
}, { immediate: true })
watch(() => props.completed, () => {
  if (props.open) void poller.refresh()
})
watch(() => !checked.value || loadError.value || !!retrying.value, value => emit('blocked', value), { immediate: true })
watch(() => [...new Set(jobs.value.filter(job => !['done', 'failed'].includes(job.status)).map(job => job.formatKey))], value => emit('pending-formats', value), { immediate: true })
onBeforeUnmount(() => {
  mounted = false
  poller.stop()
  clearInterval(clock)
})
onMounted(() => {
  clock = setInterval(() => {
    now.value = Date.now()
  }, 1000)
})

function videoFilename(job: ExportJob) {
  return `${job.formatKey}-${job.jobId}.mp4`
}

function selectVideo(jobId: string, checked: boolean | 'indeterminate') {
  if (checked === true) selectedVideoIds.add(jobId)
  else selectedVideoIds.delete(jobId)
}

function selectReadyVideos(checked: boolean | 'indeterminate') {
  selectedVideoIds.clear()
  if (checked === true) for (const job of videos.value) selectedVideoIds.add(job.jobId)
}

async function downloadSelectedVideos() {
  const selection = selectedVideos.value
  if (!selection.length || downloading.value) return
  const filename = `${props.projectName || 'banner'}-mp4.zip`
  downloading.value = true
  try {
    const { default: JSZip } = await import('jszip')
    const zip = new JSZip()
    for (const job of selection) {
      const response = await fetch(job.url!)
      if (!response.ok || !response.headers.get('content-type')?.startsWith('video/mp4')) {
        throw new Error(`Could not download ${exportFormatLabel(job.formatKey, FORMATS[job.formatKey]?.name)}.`)
      }
      zip.file(videoFilename(job), await response.arrayBuffer())
    }
    downloadBlob(await zip.generateAsync({ type: 'blob', compression: 'STORE' }), filename)
  } catch (error: unknown) {
    toast.add({ title: 'Could not download selected MP4s', description: apiErrorDescription(error, 'Try downloading the selected videos again.'), color: 'error' })
  } finally {
    downloading.value = false
  }
}

function canRetry(job: ExportJob) {
  return job.canRetry === true && job.status !== 'done'
}
async function retryJob(job: ExportJob) {
  if (retrying.value || !canRetry(job)) return
  const projectId = props.projectId
  retrying.value = job.jobId
  try {
    await $fetch(`/api/agency/banner-studio/export-video/jobs/${encodeURIComponent(job.jobId)}/retry`, { method: 'POST' })
    if (mounted && props.projectId === projectId) {
      toast.add({ title: 'Render retry requested', description: 'The existing render job will be refreshed below.', color: 'success' })
    }
  } catch (error: unknown) {
    if (mounted && props.projectId === projectId) {
      toast.add({ title: 'Could not confirm render retry', description: apiErrorDescription(error, 'Refresh this job before trying again.'), color: 'error' })
    }
  } finally {
    // A failed response can still mean the queue accepted the same job.
    // Keep its existing status until the authoritative history read returns.
    if (mounted && props.projectId === projectId) await poller.refresh()
    retrying.value = null
  }
}

async function createDraft(job: ExportJob) {
  if (creating.value || !props.clientId) return
  if (drafts[job.jobId]) {
    await navigateTo({ path: '/agency/social/publishing/compose', query: { edit: drafts[job.jobId] } })
    return
  }
  const socialSuggestion = bannerRenderSuggestions.get(props.projectId, props.clientId, job.jobId)
  creating.value = job.jobId
  const session = sessions.get(job.jobId) || createBannerSocialDraftSession()
  sessions.set(job.jobId, session)
  try {
    const draft = await session.attempt(headers => $fetch<{ postId: string, clientId: string }>('/api/agency/banner-studio/social-draft', {
      method: 'POST', headers, body: { renderJobId: job.jobId, socialSuggestion }
    }))
    drafts[job.jobId] = draft.postId
    toast.add({ title: 'Social draft ready', description: 'Review the caption and choose an account before requesting approval.', color: 'success' })
    await navigateTo({ path: '/agency/social/publishing/compose', query: { edit: draft.postId } })
  } catch (error: unknown) {
    toast.add({ title: 'Could not open social draft', description: apiErrorDescription(error, 'Try again. An existing draft will be reused.'), color: 'error' })
  } finally {
    creating.value = null
  }
}
</script>

<template>
  <section class="mb-4 space-y-3 border-t border-default pt-4" aria-label="Video exports">
    <div class="flex items-center justify-between gap-3">
      <h4 class="text-sm font-semibold">
        Video exports
      </h4>
      <UButton
        label="Refresh"
        icon="i-lucide-refresh-cw"
        variant="ghost"
        size="xs"
        :loading="loading"
        @click="loadHistory"
      />
    </div>
    <UAlert
      v-if="loadError"
      color="warning"
      variant="subtle"
      title="Render status temporarily unavailable"
      description="Your jobs are saved. We will keep checking; you can also refresh or reopen this dialog. No replacement jobs have been queued."
    />
    <p
      v-if="jobs.length"
      role="status"
      aria-live="polite"
      class="text-xs text-muted"
    >
      {{ summary.done }} ready · {{ summary.queued }} queued · {{ summary.rendering }} rendering · {{ summary.failed }} failed
      <span v-if="summary.pending > summary.queued + summary.rendering"> · {{ summary.pending - summary.queued - summary.rendering }} processing</span>
    </p>
    <p v-if="summary.pending" class="text-xs text-muted">
      Rendering continues if you close this dialog. Reopen it to recover the latest status.
    </p>
    <UProgress v-if="summary.pending" size="xs" aria-label="MP4 exports in progress" />
    <article v-for="job in pendingJobs" :key="job.jobId" class="rounded-lg border border-default p-3 space-y-1">
      <div class="flex justify-between gap-3 text-xs">
        <span>{{ exportFormatLabel(job.formatKey, FORMATS[job.formatKey]?.name) }} <span v-if="job.width && job.height" class="text-muted">{{ job.width }} × {{ job.height }}</span></span>
        <UBadge :color="job.status === 'failed' ? 'error' : 'neutral'" variant="subtle">
          {{ job.status }}
        </UBadge>
      </div>
      <p v-if="job.status !== 'failed'" class="text-xs text-muted">
        {{ exportJobTiming(job, now) }}
      </p>
      <UButton
        v-if="canRetry(job)"
        :label="job.status === 'rendering' ? 'Recover render' : 'Retry render'"
        icon="i-lucide-rotate-cw"
        variant="outline"
        size="sm"
        :disabled="!!retrying"
        :loading="retrying === job.jobId"
        @click="retryJob(job)"
      />
      <p v-if="job.error" class="text-xs text-muted">
        {{ job.error }}
      </p>
    </article>
    <p v-if="!downloadOnly && !clientId" class="text-xs text-muted">
      Assign a client in project settings to create a social draft.
    </p>
    <p v-if="!jobs.length && !loading && !loadError" class="text-xs text-muted">
      {{ downloadOnly ? 'No MP4 exports yet. Open the editor to create one.' : 'Completed MP4s will appear here for preview, download and social publishing.' }}
    </p>
    <div v-if="videos.length > 1" class="flex flex-wrap items-center justify-between gap-2">
      <UCheckbox
        label="Select all ready MP4s"
        :model-value="selectedVideos.length === videos.length ? true : selectedVideos.length ? 'indeterminate' : false"
        :disabled="downloading"
        @update:model-value="selectReadyVideos"
      />
      <UButton
        :label="selectedVideos.length ? `Download ${selectedVideos.length} as ZIP` : 'Download ZIP'"
        icon="i-lucide-download"
        size="sm"
        :disabled="!selectedVideos.length"
        :loading="downloading"
        @click="downloadSelectedVideos"
      />
    </div>
    <article v-for="job in videos" :key="job.jobId" class="rounded-lg border border-default overflow-hidden">
      <video
        :src="job.url!"
        controls
        playsinline
        preload="none"
        class="w-full max-h-64 object-contain bg-black"
        :aria-label="`${exportFormatLabel(job.formatKey, FORMATS[job.formatKey]?.name)} export preview`"
      />
      <div class="p-3 space-y-3">
        <div class="flex items-center gap-2 text-xs font-medium">
          <UCheckbox
            v-if="videos.length > 1"
            :aria-label="`Select ${exportFormatLabel(job.formatKey, FORMATS[job.formatKey]?.name)} MP4${job.updatedAt ? ` completed ${new Date(job.updatedAt).toLocaleString()}` : ''}`"
            :model-value="selectedVideoIds.has(job.jobId)"
            :disabled="downloading"
            @update:model-value="selectVideo(job.jobId, $event)"
          />
          {{ exportFormatLabel(job.formatKey, FORMATS[job.formatKey]?.name) }} <span class="text-muted">{{ job.width ?? FORMATS[job.formatKey]?.w }} × {{ job.height ?? FORMATS[job.formatKey]?.h }}</span>
        </div>
        <p v-if="job.updatedAt" class="text-xs text-muted">
          Completed {{ new Date(job.updatedAt).toLocaleString() }}
        </p>
        <div class="flex flex-wrap gap-2">
          <UButton
            label="Download MP4"
            icon="i-lucide-download"
            :href="job.url!"
            external
            :download="videoFilename(job)"
            variant="outline"
            size="sm"
          />
          <UButton
            v-if="!downloadOnly"
            :label="drafts[job.jobId] ? 'Open social draft' : 'Create social draft'"
            icon="i-lucide-send"
            size="sm"
            :disabled="!clientId || !!creating"
            :loading="creating === job.jobId"
            @click="createDraft(job)"
          />
        </div>
        <p v-if="!downloadOnly" class="text-xs text-muted">
          Creates a draft for review. Nothing is posted automatically.
        </p>
      </div>
    </article>
  </section>
</template>
