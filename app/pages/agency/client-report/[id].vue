<script setup lang="ts">
/**
 * Per-client report deep link: /agency/clients/<clientId>/report?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 *
 * Starts the agency client-portal viewer session for this client through the existing audited
 * POST /api/agency/client-portal/access (same RBAC, team-assignment check and access log as the
 * Client Portal page), then lands on the print report for the requested range. Signed-out users
 * are sent to login by the route middleware and returned here afterwards.
 */
import { apiErrorDescription, apiErrorStatus } from '~/utils/apiError'
import { createClientPortalAccessRequestSession } from '~/utils/clientPortalAccessRequest'
import { navigateToPortalDocument } from '~/utils/portalAgencyAccessNavigation'
import { openClientReportDeepLink, type ClientReportDeepLinkResult } from '~/utils/clientReportLinks'
import { useAuthenticatedFetch } from '~/composables/useAuthenticatedFetch'

definePageMeta({
  path: '/agency/clients/:id/report',
  layout: false,
  middleware: ['role-client-portal-access']
})

useHead({ title: 'Opening client report', meta: [{ name: 'robots', content: 'noindex, nofollow' }] })

const route = useRoute()
const { fetch: apiFetch } = useAuthenticatedFetch()
const accessRequests = createClientPortalAccessRequestSession(apiFetch)

const clientId = computed(() => String(route.params.id || ''))
const result = ref<ClientReportDeepLinkResult | null>(null)
const opening = ref(false)

const failure = computed(() => {
  const current = result.value
  if (!current || current.ok) return null
  if (current.reason === 'invalid_client') {
    return { title: 'This report link is not valid', description: 'The client id in the link is malformed.' }
  }
  if (current.reason === 'invalid_range') {
    return { title: 'This report link has no valid date range', description: 'Use startDate and endDate as YYYY-MM-DD, with the start on or before the end.' }
  }
  const status = apiErrorStatus(current.error)
  if (status === 403 || status === 404) {
    return { title: 'You don\'t have access to this client', description: 'Ask an admin to assign you to the client, then open the link again.' }
  }
  return { title: 'Couldn\'t open the client report', description: apiErrorDescription(current.error, 'Portal access failed.') }
})

async function open() {
  opening.value = true
  result.value = null
  try {
    result.value = await openClientReportDeepLink(
      clientId.value,
      route.query as Record<string, string | string[] | null | undefined>,
      {
        requestAccess: id => accessRequests.request(id),
        navigate: path => navigateToPortalDocument(path)
      }
    )
  } finally {
    opening.value = false
  }
}

onMounted(open)
</script>

<template>
  <div class="min-h-screen bg-default flex items-center justify-center px-4">
    <div class="w-full max-w-md text-center space-y-4">
      <template v-if="failure">
        <UIcon name="i-lucide-link-2-off" class="size-8 text-muted mx-auto" />
        <h1 class="text-lg font-semibold text-highlighted">
          {{ failure.title }}
        </h1>
        <p class="text-sm text-muted">
          {{ failure.description }}
        </p>
        <div class="flex justify-center gap-2">
          <UButton
            v-if="result && !result.ok && result.reason === 'access_failed'"
            label="Try again"
            icon="i-lucide-rotate-cw"
            :loading="opening"
            @click="open"
          />
          <UButton
            label="Back to clients"
            variant="outline"
            color="neutral"
            to="/agency/clients"
          />
        </div>
      </template>
      <template v-else>
        <XfLoader />
        <p class="text-sm text-muted">
          Opening the client report…
        </p>
      </template>
    </div>
  </div>
</template>
