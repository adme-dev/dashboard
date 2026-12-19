<script setup lang="ts">
import { parseDate } from '@internationalized/date'
import type { DateValue } from '@internationalized/date'
import type { BannerProject, ArtboardState, BannerFolder } from '~/types/banner-studio'
import { bannerFolderPath } from '~/utils/banner-folders'
import { importTags, packageFile, sameImportedCanvas } from '~/utils/thebrief-import'
import { readImportBatch, type TheBriefImportRow, type TheBriefArchiveResult } from '~/utils/thebrief-import-batch'
import { findTheBriefDuplicate } from '~/utils/thebrief-import-duplicates'
import { uploadTheBriefAssets } from '~/utils/thebrief-asset-uploads'
import { beginImportAttempt, finishImportAttempt, importAttemptKey } from '~/utils/thebrief-import-attempt'
import { prepareBannerUploadRequest } from '~/utils/bannerUpload'
import { bindImportedFontFace, findImportedFontFace } from '~/utils/thebrief-font-bindings'
import { createReelmotionVideoDraft } from '~/utils/video/reelmotionImport'

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ imported: [] }>()
const { canWrite } = useAuth()
const api = $fetch as <T>(url: string, options?: Record<string, unknown>) => Promise<T>
const { uploadCustomFont, refreshCustomFonts } = useBannerFonts()
const clients = ref<Array<{ id: string, name: string }>>([])
const folders = ref<BannerFolder[]>([])
const files = ref<File[]>([])
const rows = ref<TheBriefImportRow[]>([])
const filesValid = ref(true)
const busy = ref(false)
const catalogReady = ref(false)
let catalogLoad: Promise<void> | null = null
let catalogGeneration = 0
const error = ref('')
const progress = ref('')
const archiveCache = new WeakMap<File, TheBriefArchiveResult>()
const archiveIssues = ref<TheBriefArchiveResult['issues']>([])
const groupClientId = ref('__unassigned__')
const groupFolderId = ref('__unfiled__')
const readyViewers = ref(new Set<string>())
const videoDrafts = ref<Record<string, string>>({})
// Explicit, per-batch operator choice: import undated drafts and mark them for a
// later Created-date backfill instead of holding them. Never substitutes a date.
const importUndated = ref(false)
const showDraftUpdate = ref(false)
const draftUpdate = shallowRef<{ row: TheBriefImportRow, project: BannerProject, canvasData?: Record<string, ArtboardState> } | null>(null)
const draftUpdateError = ref('')
const draftUpdateConflict = ref(false)
// Reuse acknowledged uploads within this modal; uncertain attempts are held separately.
const uploaded = new Map<string, string>()
const options = computed(() => [{ label: 'Choose client', value: '__unassigned__' }, ...clients.value.map(c => ({ label: c.name, value: c.id }))])
const folderOptions = computed(() => [{ label: 'Unfiled', value: '__unfiled__' }, ...folders.value.map(folder => ({ label: bannerFolderPath(folders.value, folder.id).map(part => part.name).join(' / '), value: folder.id }))])
const assignedRows = computed(() => rows.value.filter(row => !row.projectId && row.clientId !== '__unassigned__'))
const ready = computed(() => catalogReady.value && filesValid.value && assignedRows.value.length > 0)

function calendarDate(value: string): DateValue | null {
  if (!value) return null
  try {
    return parseDate(value)
  } catch {
    return null
  }
}

function displayDate(value: string): string {
  const date = calendarDate(value)
  return date ? new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(date.year, date.month - 1, date.day)) : ''
}

watch(open, (value) => {
  const generation = ++catalogGeneration
  catalogReady.value = false
  catalogLoad = null
  if (!value) return
  readyViewers.value.clear()
  error.value = ''
  clients.value = []
  folders.value = []
  catalogLoad = Promise.all([
    api<Array<{ id: string, name: string }>>('/api/agency/clients', { query: { view: 'import-picker' } }),
    api<BannerFolder[]>('/api/agency/banner-studio/folders')
  ]).then(([availableClients, availableFolders]) => {
    if (generation !== catalogGeneration) return
    clients.value = availableClients
    folders.value = availableFolders
    catalogReady.value = true
  }).catch(() => {
    if (generation === catalogGeneration) error.value = 'Could not load clients or folders. Close and reopen to retry.'
  })
}, { immediate: true })

async function readPackages() {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await catalogLoad
    if (!catalogReady.value) throw new Error('Wait for clients and folders to finish loading, then choose your packages again.')
    // Commit the new selection only after every added package is validated.
    const issues: TheBriefArchiveResult['issues'] = []
    rows.value = await readImportBatch(files.value, rows.value, clients.value, folders.value, {
      cache: archiveCache,
      prepareZip: async (file) => {
        progress.value = `Preparing ${file.name}… Designs and sizes will appear together when ready.`
        try {
          return await api<TheBriefArchiveResult>('/api/agency/banner-studio/import/prepare', {
            method: 'POST', body: file, timeout: 250000, retry: 0,
            headers: { 'content-type': 'application/zip', 'x-thebrief-filename': encodeURIComponent(file.name) }
          })
        } catch (cause) {
          const failure = cause as { data?: { message?: string, statusMessage?: string } }
          throw new Error(failure?.data?.statusMessage || failure?.data?.message || 'The ZIP could not be prepared. Your source file is unchanged; try again.', { cause })
        }
      },
      onArchive: (_file, result) => issues.push(...result.issues)
    })
    archiveIssues.value = issues
    filesValid.value = true
  } catch (cause) {
    filesValid.value = false
    error.value = cause instanceof Error ? cause.message : 'Could not read import package'
  } finally {
    busy.value = false
    progress.value = ''
  }
}

function applyGroupAssignment() {
  for (const row of rows.value.filter(row => !row.projectId)) {
    if (groupClientId.value !== '__unassigned__') row.clientId = groupClientId.value
    row.folderId = groupFolderId.value
  }
}

function startNextBatch() {
  if (busy.value) return
  files.value = []
  rows.value = []
  archiveIssues.value = []
  groupClientId.value = '__unassigned__'
  groupFolderId.value = '__unfiled__'
  readyViewers.value.clear()
  filesValid.value = true
  error.value = ''
}

async function prepareCanvas(row: TheBriefImportRow) {
  const fonts = await refreshCustomFonts(row.clientId)
  const canvasData = structuredClone(toRaw(row.pkg.canvasData)) as Record<string, ArtboardState>
  for (const font of row.pkg.fonts) {
    let stored = findImportedFontFace(fonts, font, row.clientId)
    if (!stored) {
      stored = await uploadCustomFont(await packageFile(font), font.family, font.weight, row.clientId) || undefined
      if (stored) fonts.push(stored)
    }
    if (!stored) throw new Error('Could not store the prepared font')
    bindImportedFontFace(canvasData, font, stored, row.clientId)
  }
  const assetUrls = await uploadTheBriefAssets(row.pkg.assets, row.clientId, uploaded, async (asset, identity) => {
    const request = await prepareBannerUploadRequest(await packageFile(asset), `thebrief-asset:${identity}`, row.clientId)
    return await api<{ url: string, clientId: string }>('/api/agency/banner-studio/assets/upload', { method: 'POST', ...request })
  })
  for (const board of Object.values(canvasData)) {
    for (const layer of board.layers) {
      if (layer.src && assetUrls.has(layer.src)) layer.src = assetUrls.get(layer.src)!
    }
  }

  return canvasData
}

async function openDraftUpdate(row: TheBriefImportRow) {
  if (busy.value || !row.projectId || !filesValid.value) return
  busy.value = true
  error.value = ''
  try {
    const project = await api<BannerProject>(`/api/agency/banner-studio/projects/${row.projectId}`)
    if (project.clientId !== row.clientId || project.status !== 'draft' || !project.tags.includes('import:needs-review')
      || !project.tags.includes(`source-sha256:${row.pkg.source.sha256}`) || !project.tags.includes(`source-design:${row.pkg.source.designHash}`)) {
      throw new Error('Only an unreviewed draft from this exact source and client can be updated')
    }
    draftUpdate.value = { row, project }
    draftUpdateError.value = ''
    draftUpdateConflict.value = false
    showDraftUpdate.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not load the imported draft'
  } finally {
    busy.value = false
  }
}

async function updateImportedDraft() {
  const selection = draftUpdate.value
  if (busy.value || !selection || draftUpdateConflict.value) return
  busy.value = true
  draftUpdateError.value = ''
  progress.value = `Updating ${selection.project.name}`
  try {
    // Keep the same canvas and expected revision on a retry after an uncertain response.
    selection.canvasData ??= await prepareCanvas(selection.row)
    const updated = await api<BannerProject & { refreshed: boolean }>(`/api/agency/banner-studio/projects/${selection.project.id}/thebrief-refresh`, {
      method: 'PATCH', body: {
        clientId: selection.row.clientId, expectedUpdatedAt: selection.project.updatedAt,
        source: selection.row.pkg.source, canvasData: selection.canvasData
      }
    })
    const saved = await api<BannerProject>(`/api/agency/banner-studio/projects/${updated.id}`)
    if (saved.clientId !== selection.row.clientId || saved.updatedAt !== updated.updatedAt || !sameImportedCanvas(saved.canvasData, selection.canvasData)) {
      throw new Error('The saved draft needs a persistence check. Retry this update to check the same revision safely.')
    }
    selection.row.status = updated.refreshed ? 'Draft updated · previous canvas saved in version history · needs visual review' : 'Draft matches this package · needs visual review'
    readyViewers.value.delete(saved.id)
    try {
      await storeViewer(saved.id)
      selection.row.status += ' · saved viewer ready'
    } catch {
      selection.row.status += ' · viewer pending; prepare its saved viewer to retry'
    }
    finishImportAttempt(localStorage, importAttemptKey(selection.row.clientId, selection.row.pkg.source.sha256))
    showDraftUpdate.value = false
    draftUpdate.value = null
    emit('imported')
  } catch (cause) {
    const failure = cause as { statusCode?: number, status?: number, data?: { statusMessage?: string }, statusMessage?: string }
    draftUpdateConflict.value = failure?.statusCode === 409 || failure?.status === 409
    draftUpdateError.value = failure?.data?.statusMessage || failure?.statusMessage || (cause instanceof Error ? cause.message : 'Draft update failed')
  } finally {
    busy.value = false
    progress.value = ''
  }
}

async function storeViewer(projectId: string) {
  const url = `/api/agency/banner-studio/projects/${projectId}/snapshot`
  const stored = await api<{ revision: string }>(url, { method: 'POST' })
  const current = await api<{ projectId: string, revision: string }>(url)
  if (current.projectId !== projectId || !stored.revision || current.revision !== stored.revision) throw new Error('Saved viewer revision needs a retry')
  readyViewers.value.add(projectId)
}

async function prepareSavedViewer(row: TheBriefImportRow) {
  if (busy.value || !row.projectId) return
  busy.value = true
  try {
    const saved = await api<BannerProject>(`/api/agency/banner-studio/projects/${row.projectId}`)
    if (saved.status !== 'draft' || saved.clientId !== row.clientId) throw new Error('Only an accessible draft can be prepared here')
    await storeViewer(saved.id)
    row.status = 'Draft and saved viewer ready · needs visual review'
  } catch {
    row.status = 'Project retained · saved viewer is not ready. Open the draft or retry preparing its viewer.'
  } finally { busy.value = false }
}

async function openVideoDraft(row: TheBriefImportRow) {
  if (busy.value || !row.projectId) return
  busy.value = true
  error.value = ''
  try {
    const id = videoDrafts.value[row.projectId] || await createReelmotionVideoDraft(row.projectId, row.clientId, api)
    videoDrafts.value[row.projectId] = id
    await navigateTo(`/agency/audio/projects/${id}?mediaType=av`)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not prepare the Video Studio draft. Your banner draft is retained.'
  } finally { busy.value = false }
}

async function reconcileInterruptedImport(row: TheBriefImportRow) {
  if (busy.value || row.projectId || row.clientId === '__unassigned__') return
  busy.value = true
  error.value = ''
  try {
    const marker = JSON.parse(localStorage.getItem(importAttemptKey(row.clientId, row.pkg.source.sha256)) || '{}')
    const result = await api<{ canResume: boolean, completed: number, total: number, receipts?: Array<{ sha256: string, url: string }> }>('/api/agency/banner-studio/assets/import-recovery', { query: { startedAt: marker.startedAt, clientId: row.clientId, hashes: [...new Set(row.pkg.assets.map(asset => asset.sha256))].join(',') } })
    if (!result.canResume) throw new Error('Upload receipts are not ready for safe recovery. Wait at least 15 minutes after an interrupted staff upload, then check again. Unverified files stay held.')
    for (const receipt of result.receipts || []) uploaded.set(`${row.clientId}:${receipt.sha256}`, receipt.url)
    finishImportAttempt(localStorage, importAttemptKey(row.clientId, row.pkg.source.sha256))
    row.status = `Upload receipts checked · ${result.completed} of ${result.total} stored · ready to resume`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not reconcile the interrupted import'
  } finally { busy.value = false }
}

async function importDrafts() {
  if (busy.value || !ready.value) return
  busy.value = true
  error.value = ''
  let changed = false
  try {
    const existing = await api<Pick<BannerProject, 'id' | 'clientId' | 'tags'>[]>('/api/agency/banner-studio/projects', {
      query: { view: 'gallery' }
    })
    const assigned = assignedRows.value
    for (const [index, row] of assigned.entries()) {
      if (!clients.value.some(c => c.id === row.clientId)) throw new Error('Select an existing client')
      if (row.folderId !== '__unfiled__' && !folders.value.some(folder => folder.id === row.folderId)) throw new Error('Select an existing folder')
      const pkg = row.pkg
      const duplicate = await findTheBriefDuplicate(existing, row.clientId, pkg)
      if (duplicate) {
        row.projectId = duplicate.id
        row.status = pkg.kind === 'xeroflow-thebrief-import' ? 'Already imported from this TheBrief design · open for review or explicitly update this draft' : 'Already imported from this ReelMotion edit · open the draft for review'
        continue
      }
      const datePending = !calendarDate(row.sourceCreatedDate)
      if (datePending && !importUndated.value) {
        row.status = 'Held · verify the original creation date in TheBrief before importing'
        continue
      }
      progress.value = `Preparing ${index + 1} of ${assigned.length}: ${pkg.name}`
      row.status = 'Uploading assets and fonts…'
      const attemptKey = importAttemptKey(row.clientId, pkg.source.sha256)
      try {
        beginImportAttempt(localStorage, attemptKey)
        const canvasData = await prepareCanvas(row)
        const project = await api<BannerProject>('/api/agency/banner-studio/projects', {
          method: 'POST', headers: { 'Idempotency-Key': `thebrief-project:${row.clientId}:${pkg.source.sha256}` },
          body: { name: pkg.name, clientId: row.clientId, folderId: row.folderId === '__unfiled__' ? null : row.folderId, canvasData, tags: importTags(pkg, row.sourceCreatedDate, { datePending }) }
        })
        // A write response alone is insufficient: verify persisted owner and layer data.
        const saved = await api<BannerProject>(`/api/agency/banner-studio/projects/${project.id}`)
        if (saved.clientId !== row.clientId || saved.folderId !== (row.folderId === '__unfiled__' ? null : row.folderId) || !sameImportedCanvas(saved.canvasData, canvasData)) throw new Error('Saved project needs a persistence check before retrying')
        finishImportAttempt(localStorage, attemptKey)
        row.projectId = saved.id
        row.status = datePending ? 'Saved as draft · creation date pending backfill · needs visual review' : 'Saved as draft · needs visual review'
        existing.push(saved)
        changed = true
        try {
          await storeViewer(saved.id)
          row.status += ' · saved viewer ready'
        } catch {
          // The project is already verified and committed. A failed R2 snapshot
          // must never turn a retry into another project or repeat asset uploads.
          row.status += ' · viewer pending; prepare its saved viewer to retry'
        }
      } catch (cause) {
        const failure = cause as { data?: { statusMessage?: unknown }, statusMessage?: unknown }
        const detail = failure?.data?.statusMessage || failure?.statusMessage
        row.status = typeof detail === 'string' && detail.length <= 300 ? detail : cause instanceof Error ? cause.message : 'Import failed'
        // Retain the durable attempt marker on failure: a lost response may have committed.
        throw new Error(`${pkg.name}: ${row.status}`, { cause })
      }
    }
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Import failed' } finally {
    busy.value = false
    progress.value = ''
    if (changed) emit('imported')
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Import creative packages"
    description="Upload a TheBrief group ZIP or prepared packages and save editable drafts for review."
    :dismissible="!busy"
    :ui="{ content: 'sm:max-w-3xl' }"
  >
    <template #body>
      <div class="space-y-5">
        <UCollapsible class="rounded-lg border border-default bg-elevated/30">
          <template #default="{ open: guideOpen }">
            <UButton
              type="button"
              label="Import work instruction"
              color="neutral"
              variant="ghost"
              icon="i-lucide-book-open"
              :trailing-icon="guideOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
              :ui="{ trailingIcon: 'ms-auto' }"
              class="w-full px-3 py-2.5"
            />
          </template>
          <template #content>
            <div class="space-y-3 border-t border-default p-3 text-sm leading-relaxed text-muted">
              <ol class="list-decimal space-y-2 ps-5 marker:font-medium">
                <li>
                  <strong class="font-medium text-highlighted">Export the group.</strong>
                  Check the library for existing drafts. In TheBrief, select the designs, download <strong>HTML5</strong> for <strong>General usage</strong>, include all sizes, and leave <strong>Convert custom fonts to SVG</strong> off.
                </li>
                <li>
                  <strong class="font-medium text-highlighted">Upload the original ZIP.</strong>
                  Select it below without unzipping it or using a converter. One ZIP can contain several designs. Each design keeps its sizes together. Prepared TheBrief and ReelMotion <code>.xeroflow.json</code> files also work.
                </li>
                <li>
                  <strong class="font-medium text-highlighted">Assign and check the designs.</strong>
                  Apply the client and folder to the group, then check each row’s owner and sizes. Use the <strong>Created</strong> date from TheBrief’s Info panel, or use the undated draft option and backfill it later.
                </li>
                <li>
                  <strong class="font-medium text-highlighted">Save the batch.</strong>
                  Click <strong>Import assigned drafts</strong>. Open existing drafts when the importer finds a match. Keep the ZIP and record the issue for any held design.
                </li>
                <li>
                  <strong class="font-medium text-highlighted">Review every size.</strong>
                  Open the saved draft and viewer. Compare artwork, fonts, copy, motion and sound against TheBrief. Scrub through entrances, scene changes and the loop restart. Check the order and timing of related layers. Layers marked as a group in the export appear together in the timeline. Drag a member to check the group and double-click its name to rename it. Record the draft links and results in the tracker, and leave the drafts for producer review.
                </li>
              </ol>
              <p>
                <strong class="font-medium text-highlighted">If preparation fails</strong>, try <strong>Start next batch</strong> and select the ZIP again. For a large export, try a smaller group. If a draft is already saved, use <strong>Prepare saved viewer</strong> to retry its preview.
              </p>
              <p>
                If an asset upload was interrupted, use <strong>Check interrupted upload receipts</strong> when offered before resuming.
              </p>
            </div>
          </template>
        </UCollapsible>
        <UFormField label="Banners to import" help="Choose a TheBrief HTML5 ZIP up to 64 MB, or prepared .xeroflow.json files. Import up to 50 designs together.">
          <UFileUpload
            v-model="files"
            multiple
            :preview="false"
            accept=".zip,.json"
            :label="catalogReady ? 'Choose TheBrief ZIP or prepared packages' : 'Loading clients and folders…'"
            class="w-full"
            :disabled="busy || !catalogReady"
            @update:model-value="readPackages"
          />
        </UFormField>
        <div v-if="rows.length > 1" class="@container space-y-3 rounded-lg border border-default p-4">
          <p class="font-medium">
            Assign the group
          </p>
          <div class="grid grid-cols-1 gap-4 @lg:grid-cols-2">
            <UFormField label="Client for this group">
              <USelectMenu
                v-model="groupClientId"
                :items="options"
                value-key="value"
                label-key="label"
                class="w-full"
                :disabled="busy"
              />
            </UFormField>
            <UFormField label="Folder for this group">
              <USelectMenu
                v-model="groupFolderId"
                :items="folderOptions"
                value-key="value"
                label-key="label"
                class="w-full"
                :disabled="busy"
              />
            </UFormField>
          </div>
          <UButton
            variant="soft"
            color="neutral"
            :disabled="busy"
            @click="applyGroupAssignment"
          >
            Apply to unimported designs
          </UButton>
        </div>
        <UAlert
          v-for="(issue, index) in archiveIssues"
          :key="index"
          color="warning"
          variant="subtle"
          :title="`${issue.name} · held for review`"
          :description="`${issue.message} All ${issue.sizes} sizes of this design are held together.`"
        />
        <UButton
          v-if="files.length"
          variant="ghost"
          color="neutral"
          icon="i-lucide-list-restart"
          :disabled="busy"
          @click="startNextBatch"
        >
          Start next batch
        </UButton>
        <UAlert
          v-if="error"
          color="error"
          variant="subtle"
          title="Import needs attention"
          :description="error"
        />
        <UAlert
          v-if="assignedRows.some(row => !row.sourceCreatedDate)"
          color="warning"
          variant="subtle"
          title="Original dates needed"
          :description="importUndated ? 'Drafts without a verified TheBrief creation date will be saved and marked for a later date backfill. No date is assigned.' : 'Existing projects can be reconciled now. New drafts without a verified TheBrief creation date will be held.'"
        >
          <template #actions>
            <UCheckbox
              v-model="importUndated"
              label="Import undated drafts and backfill the date later"
              :disabled="busy"
            />
          </template>
        </UAlert>
        <div class="max-h-[45vh] space-y-3 overflow-y-auto">
          <section v-for="(row, index) in rows" :key="`${row.pkg.source.sha256}:${index}`" class="space-y-3 rounded-lg border border-default p-4">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <h3 class="break-words font-medium">
                  {{ row.pkg.name }}
                </h3>
                <p class="text-xs text-muted">
                  <template v-if="row.pkg.source.layoutPlayback">Source playback varies by layout</template>
                  <template v-else>
                    {{ row.pkg.source.folder }} · {{ row.pkg.source.duration }} seconds · {{ row.pkg.source.loopCount === 0 ? 'Source loops continuously' : `Source plays ${row.pkg.source.loopCount} time(s)` }}
                  </template>
                </p>
              </div>
              <UBadge color="neutral" variant="subtle">
                {{ Object.keys(row.pkg.canvasData).map(key => key.replace('custom_', '').replace(/__v(\d+)$/, ' (variant $1)')).join(' · ') }}
              </UBadge>
            </div>
            <UFormField label="Client" help="Confirm ownership before importing. Unassigned designs are skipped.">
              <USelectMenu
                v-model="row.clientId"
                :items="options"
                value-key="value"
                class="w-full"
                :disabled="busy || !!row.projectId"
              />
            </UFormField>
            <UFormField label="Folder" help="Choose where this design appears in the banner library. You can move it later.">
              <USelectMenu
                v-model="row.folderId"
                :items="folderOptions"
                value-key="value"
                class="w-full"
                :disabled="busy || !!row.projectId"
              />
            </UFormField>
            <UFormField label="Source creation date" :help="row.pkg.kind === 'xeroflow-reelmotion-import' ? 'The date this prepared edit was created; the historical client delivery stays separate.' : 'Use the Created date in TheBrief’s Info panel. The export or last-updated date is different.'">
              <UPopover>
                <UButton
                  color="neutral"
                  variant="outline"
                  icon="i-lucide-calendar"
                  class="w-full justify-start font-normal"
                  :class="!row.sourceCreatedDate && 'text-muted'"
                  :disabled="busy || !!row.projectId"
                >
                  {{ displayDate(row.sourceCreatedDate) || 'Choose source creation date' }}
                </UButton>
                <template #content>
                  <UCalendar
                    :model-value="calendarDate(row.sourceCreatedDate)"
                    class="p-2"
                    @update:model-value="value => { row.sourceCreatedDate = value?.toString() || '' }"
                  />
                  <div v-if="row.sourceCreatedDate" class="flex justify-end border-t border-default p-2">
                    <UButton
                      size="xs"
                      variant="ghost"
                      color="neutral"
                      @click="() => { row.sourceCreatedDate = '' }"
                    >
                      Clear
                    </UButton>
                  </div>
                </template>
              </UPopover>
            </UFormField>
            <details v-if="row.pkg.warnings.length" class="text-sm text-muted">
              <summary class="cursor-pointer">
                {{ row.pkg.warnings.length }} conversion notes
              </summary>
              <ul class="mt-2 list-disc space-y-1 pl-5">
                <li v-for="note in row.pkg.warnings" :key="note">
                  {{ note }}
                </li>
              </ul>
            </details>
            <p class="text-sm" role="status">
              {{ row.status }}
            </p>
            <UButton
              v-if="canWrite && !row.projectId && row.clientId !== '__unassigned__' && row.status !== 'Ready for draft import'"
              label="Check interrupted upload receipts"
              color="neutral"
              variant="outline"
              :disabled="busy"
              @click="reconcileInterruptedImport(row)"
            />
            <div v-if="row.projectId" class="flex flex-wrap gap-2">
              <UButton
                v-if="row.pkg.kind === 'xeroflow-reelmotion-import'"
                icon="i-lucide-clapperboard"
                :disabled="busy"
                @click="openVideoDraft(row)"
              >
                Open in Video Studio
              </UButton>
              <UButton
                v-if="readyViewers.has(row.projectId)"
                :to="`/creative/banner-studio/view/${row.projectId}`"
                variant="outline"
                color="neutral"
                icon="i-lucide-play"
              >
                Open saved viewer
              </UButton>
              <UButton
                v-else
                variant="outline"
                color="neutral"
                icon="i-lucide-refresh-cw"
                :disabled="busy"
                @click="prepareSavedViewer(row)"
              >
                Prepare saved viewer
              </UButton>
              <UButton
                :to="`/agency/banner-studio/${row.projectId}`"
                variant="outline"
                color="neutral"
                icon="i-lucide-arrow-up-right"
              >
                Open in Banner Studio
              </UButton>
              <UButton
                v-if="row.pkg.kind === 'xeroflow-thebrief-import'"
                variant="outline"
                color="neutral"
                icon="i-lucide-history"
                :disabled="busy || !filesValid"
                @click="openDraftUpdate(row)"
              >
                Update imported draft
              </UButton>
            </div>
          </section>
        </div>
        <p
          v-if="progress"
          role="status"
          aria-live="polite"
          class="text-sm text-muted"
        >
          {{ progress }}
        </p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap items-center justify-between gap-3">
        <p class="text-xs text-muted">
          All imports stay as drafts. Verify each original creation date before importing.
        </p>
        <UButton
          :loading="busy"
          :disabled="!ready || busy"
          icon="i-lucide-download"
          @click="importDrafts"
        >
          Import assigned drafts
        </UButton>
      </div>
    </template>
  </UModal>
  <UModal
    v-model:open="showDraftUpdate"
    title="Update imported draft"
    description="Replace the imported canvas with this prepared package and retain a version backup."
    :dismissible="!busy"
    :ui="{ content: 'sm:max-w-xl' }"
  >
    <template #body>
      <div v-if="draftUpdate" class="space-y-4">
        <div class="space-y-1">
          <p class="font-medium">
            {{ draftUpdate.project.name }}
          </p>
          <p class="text-sm text-muted">
            {{ clients.find(client => client.id === draftUpdate?.row.clientId)?.name }} ·
            {{ Object.keys(draftUpdate.row.pkg.canvasData).length }} prepared size(s)
          </p>
        </div>
        <UAlert
          color="warning"
          variant="subtle"
          icon="i-lucide-history"
          title="The current canvas will be replaced"
          description="This includes any edits in the draft. The current canvas is saved in version history before replacement. The project name, client and folder stay the same. If the draft changes while this update is prepared, the update stops."
        />
        <p class="text-sm text-muted">
          Replacing sizes: {{ Object.keys(draftUpdate.project.canvasData).map(key => key.replace('custom_', '').replace(/__v(\d+)$/, ' (variant $1)')).join(' · ') }}.
          Prepared sizes: {{ Object.keys(draftUpdate.row.pkg.canvasData).map(key => key.replace('custom_', '').replace(/__v(\d+)$/, ' (variant $1)')).join(' · ') }}.
        </p>
        <UAlert
          v-if="draftUpdateError"
          color="error"
          variant="subtle"
          title="Draft update needs attention"
          :description="draftUpdateError"
        />
        <p v-if="draftUpdateConflict" class="text-sm text-muted">
          Close this confirmation and reopen the draft update to review its latest revision.
        </p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          :disabled="busy"
          @click="() => { showDraftUpdate = false }"
        >
          Cancel
        </UButton>
        <UButton
          icon="i-lucide-history"
          :loading="busy"
          :disabled="busy || draftUpdateConflict"
          @click="updateImportedDraft"
        >
          {{ draftUpdateError && !draftUpdateConflict ? 'Retry same update' : 'Back up and update draft' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
