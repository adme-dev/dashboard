<script setup lang="ts">
import type { NavigationMenuItem } from '@nuxt/ui'
import { portalSocialNavItems } from '~/utils/portalSocialNavigation'
import { applyActiveSidebarNav } from '~/utils/sidebarActiveNav'
import {
  canonicalPortalAnalyticsPath,
  portalAnalyticsDates,
  withPortalAnalyticsDates
} from '~/utils/portalAnalyticsNav'

const { user, stats, logout } = usePortalAuth()
const route = useRoute()
const config = useRuntimeConfig()
const open = ref(false)
// Not awaited: an awaited fetch here suspends the layout, so every portal page
// waited on this round trip before it could start loading its own data.
const { data: searchAuthorityAvailability } = useFetch<{
  available: boolean
}>('/api/portal/search-authority/availability', {
  lazy: true,
  default: () => ({ available: false })
})
const { data: pageStudioNavigation } = useFetch<{
  total: number
}>('/api/portal/page-studio/sites', {
  query: { page: 1, pageSize: 1 },
  default: () => ({ total: 0 })
})

const close = () => {
  open.value = false
}

const navBadge = (value?: number) => value && value > 0 ? value.toString() : undefined
const analyticsMenuOpen = computed(() =>
  route.path === '/portal/analytics' || route.path.startsWith('/portal/analytics/')
)
// Analytics links keep the selected report window when moving between analytics pages.
const analyticsDates = computed(() => analyticsMenuOpen.value
  ? portalAnalyticsDates(route.query as Record<string, unknown>)
  : null)
const analyticsLink = (to: string) => withPortalAnalyticsDates(to, analyticsDates.value)
const leadCaptureMode = computed(() => user.value?.leadCaptureMode || 'capture_only')
const canViewCrm = computed(() =>
  Boolean(user.value?.isPrimaryContact || user.value?.permissions?.canViewCrm)
)

const mainNav = computed<NavigationMenuItem[]>(() => {
  const items = [
    { label: 'Dashboard', icon: 'i-lucide-layout-dashboard', to: '/portal', exact: true, onSelect: close },
    { label: 'Recent Activity', icon: 'i-lucide-history', to: '/portal/activity', onSelect: close },
    ...(user.value?.permissions?.canViewProjects
      ? ([{
          label: 'Jobs',
          icon: 'i-lucide-folder-kanban',
          to: stats.value?.activeProjects ? '/portal/projects?status=active' : '/portal/projects?view=upcoming',
          badge: navBadge(stats.value?.activeProjects),
          onSelect: close
        }] as NavigationMenuItem[])
      : []),
    ...(user.value?.permissions?.canViewProjects
      ? ([{
          label: 'Board',
          icon: 'i-lucide-panels-top-left',
          to: '/portal/board',
          onSelect: close
        }] as NavigationMenuItem[])
      : []),
    ...(user.value?.permissions?.canApproveWork
      ? ([{
          label: 'Approvals',
          icon: 'i-lucide-check-circle',
          to: stats.value?.pendingApprovals ? '/portal/approvals?status=pending' : '/portal/approvals',
          badge: navBadge(stats.value?.pendingApprovals),
          onSelect: close
        }] as NavigationMenuItem[])
      : []),
    { label: 'Video reviews', icon: 'i-lucide-clapperboard', to: '/portal/video-reviews', onSelect: close },
    { label: 'Requests', icon: 'i-lucide-message-square-plus', to: stats.value?.openRequests ? '/portal/requests?view=open' : '/portal/requests?view=resolved', badge: navBadge(stats.value?.openRequests), onSelect: close },
    ...(leadCaptureMode.value !== 'analytics_only'
      ? [{ label: 'Leads', icon: 'i-lucide-inbox', to: '/portal/leads', onSelect: close }]
      : []),
    ...(['lightweight_crm', 'full_crm'].includes(leadCaptureMode.value) && canViewCrm.value
      ? [{ label: 'CRM', icon: 'i-lucide-contact', to: '/portal/crm', onSelect: close }]
      : []),
    { label: 'Measurement', icon: 'i-lucide-activity', to: '/portal/measurement', onSelect: close },
    ...portalSocialNavItems(close),
    { label: 'Meetings', icon: 'i-lucide-video', to: '/portal/meetings?view=upcoming', onSelect: close },
    ...(user.value?.permissions?.canSubmitRequests
      ? [
          { label: 'Briefs', icon: 'i-lucide-file-text', to: '/portal/briefs?status=submitted', onSelect: close }
        ]
      : []),
    { label: 'Gallery', icon: 'i-lucide-image', to: '/portal/gallery', onSelect: close },
    { label: 'Features', icon: 'i-lucide-sparkles', to: '/portal/features', onSelect: close },
    ...(user.value?.permissions?.canViewAnalytics
      ? [
          {
            label: 'Analytics',
            icon: 'i-lucide-bar-chart-4',
            to: '/portal/analytics?metric=leads',
            type: 'trigger',
            defaultOpen: analyticsMenuOpen.value,
            children: [
              {
                label: 'Client report',
                to: analyticsLink('/portal/analytics/report'),
                onSelect: close
              },
              {
                label: 'Overview',
                to: analyticsLink('/portal/analytics?metric=leads'),
                // Only the overview itself; unlisted analytics pages must not light it up.
                exact: true,
                onSelect: close
              },
              {
                label: 'Google',
                to: analyticsLink('/portal/analytics/google'),
                onSelect: close
              },
              {
                label: 'Meta',
                to: analyticsLink('/portal/analytics/meta'),
                onSelect: close
              },
              {
                label: 'LinkedIn',
                to: analyticsLink('/portal/analytics/linkedin'),
                onSelect: close
              },
              {
                label: 'TikTok',
                to: analyticsLink('/portal/analytics/tiktok'),
                onSelect: close
              },
              {
                label: 'Website + Funnel',
                to: analyticsLink('/portal/analytics/website'),
                onSelect: close
              },
              {
                label: 'Personas & Audiences',
                to: analyticsLink('/portal/analytics/audiences'),
                onSelect: close
              },
              ...(config.public.nearbyMarketDiscoveryEnabled === true
                ? [{
                    label: 'Nearby market',
                    to: analyticsLink('/portal/analytics/market'),
                    onSelect: close
                  }]
                : []),
              {
                label: 'Identity Reconciliation',
                to: analyticsLink('/portal/analytics/identity'),
                onSelect: close
              },
              ...(config.public.searchAuthorityEnabled === true
                && searchAuthorityAvailability.value.available
                ? [{
                    label: 'Search Authority',
                    to: '/portal/search-authority',
                    onSelect: close
                  }]
                : [])
            ]
          }
        ]
      : []),
    ...(user.value?.permissions?.canViewInvoices
      ? [
          { label: 'Invoices', icon: 'i-lucide-receipt', to: '/portal/invoices?view=current', onSelect: close }
        ]
      : []),
    {
      label: 'Notifications',
      icon: 'i-lucide-bell',
      to: stats.value?.unreadNotifications ? '/portal/notifications?view=unread' : '/portal/notifications',
      badge: navBadge(stats.value?.unreadNotifications),
      onSelect: close
    }
  ] as NavigationMenuItem[]

  if (pageStudioNavigation.value.total > 0) {
    items.splice(2, 0,
      {
        label: 'Websites',
        icon: 'i-lucide-panels-top-left',
        to: '/portal/page-studio',
        onSelect: close
      },
      {
        label: 'Domains & DNS',
        icon: 'i-lucide-globe-2',
        to: '/portal/page-studio/domains',
        onSelect: close
      },
      {
        label: 'Release history',
        icon: 'i-lucide-history',
        to: '/portal/page-studio/releases',
        onSelect: close
      }
    )
  }

  return items
})

const footerItems: NavigationMenuItem[] = [
  { label: 'Settings', icon: 'i-lucide-settings', to: '/portal/settings', onSelect: close }
]
const portalLocation = computed(() => ({
  // Alias slugs (e.g. /portal/analytics/google_ads) highlight their canonical item.
  path: canonicalPortalAnalyticsPath(route.path),
  query: route.query,
  matched: route.matched
}))
const resolvedPortalNav = computed(() => applyActiveSidebarNav(
  [mainNav.value, footerItems],
  portalLocation.value
))
const resolvedCollapsedPortalNav = computed(() => applyActiveSidebarNav(
  [mainNav.value, footerItems],
  portalLocation.value,
  { collapsed: true }
))
const identityItems = computed(() => [[{
  label: user.value?.name || 'User',
  type: 'label' as const
}], [{
  label: 'Settings',
  icon: 'i-lucide-settings',
  to: '/portal/settings'
}, {
  label: 'Sign out',
  icon: 'i-lucide-log-out',
  onSelect: handleLogout
}]])

async function handleLogout() {
  close()
  await logout()
}
</script>

<template>
  <UDashboardGroup unit="rem" class="portal-print-shell">
    <UDashboardSidebar
      id="portal"
      v-model:open="open"
      collapsible
      resizable
      class="bg-elevated/25 print:hidden"
      :ui="{ footer: 'lg:border-t lg:border-default' }"
    >
      <template #header="{ collapsed }">
        <div class="flex min-w-0 w-full items-center gap-3 px-3 py-2">
          <UAvatar
            v-if="user?.clientLogo"
            class="shrink-0"
            :src="user.clientLogo"
            :alt="user?.clientName"
            size="sm"
          />
          <div v-else class="w-8 h-8 shrink-0 rounded-full bg-primary/10 flex items-center justify-center">
            <UIcon name="i-lucide-building-2" class="text-primary" />
          </div>
          <div v-if="!collapsed" class="min-w-0 flex-1">
            <p class="font-semibold text-sm truncate">
              {{ user?.clientName }}
            </p>
            <p class="text-xs text-muted truncate">
              Client Portal
            </p>
          </div>
        </div>
      </template>

      <template #default="{ collapsed }">
        <UNavigationMenu
          :collapsed="collapsed"
          :items="collapsed ? (resolvedCollapsedPortalNav[0] ?? []) : (resolvedPortalNav[0] ?? [])"
          orientation="vertical"
          tooltip
        />

        <UNavigationMenu
          :collapsed="collapsed"
          :items="collapsed ? (resolvedCollapsedPortalNav[1] ?? []) : (resolvedPortalNav[1] ?? [])"
          orientation="vertical"
          tooltip
          class="mt-auto"
        />
      </template>

      <template #footer="{ collapsed }">
        <UDropdownMenu :items="identityItems" :ui="{ content: 'w-full' }" class="w-full">
          <div class="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-elevated rounded-md w-full">
            <UAvatar
              :src="user?.avatarUrl || undefined"
              :alt="user?.name"
              size="sm"
            />
            <div v-if="!collapsed" class="min-w-0 flex-1">
              <p class="text-sm font-medium truncate">
                {{ user?.name }}
              </p>
            </div>
            <UIcon v-if="!collapsed" name="i-lucide-chevrons-up-down" class="text-muted w-4 h-4 shrink-0" />
          </div>
        </UDropdownMenu>
      </template>
    </UDashboardSidebar>

    <div class="flex-1 w-full min-w-0 min-h-0 flex flex-col overflow-x-hidden overflow-y-auto print:overflow-visible portal-print-content">
      <!-- Below lg the sidebar becomes a drawer; this bar is the only way to open it. -->
      <div v-if="!route.meta.portalOwnNavbar" class="portal-mobile-bar sticky top-0 z-30 flex items-center gap-2 border-b border-default bg-default/95 px-4 py-2 backdrop-blur lg:hidden print:hidden">
        <UButton
          icon="i-lucide-menu"
          color="neutral"
          variant="ghost"
          size="md"
          aria-label="Open navigation menu"
          :aria-expanded="open"
          aria-controls="portal"
          @click="open = true"
        />
        <p class="min-w-0 flex-1 truncate text-sm font-semibold">
          {{ user?.clientName }}
        </p>
      </div>
      <slot />
    </div>
    <!-- Docked customer co-pilot (flag-gated launcher; server endpoints are the real boundary). -->
    <PortalCopilot class="print:hidden" />
  </UDashboardGroup>
</template>

<style>
@media print {
  html,
  body,
  #__nuxt {
    height: auto !important;
    overflow: visible !important;
  }

  .portal-print-shell {
    position: static !important;
    inset: auto !important;
    display: block !important;
    overflow: visible !important;
  }

  .portal-print-content {
    display: block !important;
    width: 100% !important;
    overflow: visible !important;
  }
}
</style>
