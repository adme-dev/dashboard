/* eslint-disable @typescript-eslint/no-explicit-any */
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, onMounted, ref, Suspense, watch } from 'vue'
import { hasExplicitInvoicePermission } from '~~/shared/finance/permissions'

const apiFetch = vi.fn()
const toastAdd = vi.fn()
const routerReplace = vi.fn()
const routeQuery = ref<Record<string, string>>({})
const currentUser = ref<{ id: string, role: string, permissionGroups: string[] } | null>(null)
const canAccessInvoices = computed(() => hasExplicitInvoicePermission(currentUser.value))
const mountedApps: ReturnType<typeof createApp>[] = []

vi.mock('~/composables/useAuthenticatedFetch', () => ({
  useAuthenticatedFetch: () => ({ fetch: apiFetch })
}))

const { default: ClientPortalPage } = await import('~~/app/pages/agency/client-portal.vue')

const Box = defineComponent({
  props: ['title'],
  setup(props, { slots }) {
    return () => h('section', [
      props.title,
      slots.header?.(),
      slots.left?.(),
      slots.right?.(),
      slots.default?.(),
      slots.body?.(),
      slots.footer?.(),
      slots.content?.()
    ])
  }
})

const Button = defineComponent({
  props: ['label', 'disabled', 'type'],
  emits: ['click'],
  setup(props, { slots, emit }) {
    return () => h('button', {
      disabled: !!props.disabled,
      type: props.type || 'button',
      onClick: () => emit('click')
    }, props.label || slots.default?.())
  }
})

const Tabs = defineComponent({
  props: ['items', 'modelValue'],
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () => h('nav', (props.items as Array<{ label: string, value: string }> || []).map(item =>
      h('button', {
        'type': 'button',
        'data-tab': item.value,
        'onClick': () => emit('update:modelValue', item.value)
      }, item.label)))
  }
})

const SelectMenu = defineComponent({
  props: ['items', 'modelValue', 'placeholder'],
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () => h('select', {
      'data-placeholder': props.placeholder,
      'value': props.modelValue ?? '',
      'onChange': (event: Event) => emit('update:modelValue', (event.target as HTMLSelectElement).value)
    }, (props.items as Array<{ label: string, value: string }> || []).map(item =>
      h('option', { value: item.value }, item.label)))
  }
})

const Badge = defineComponent({
  setup(_, { slots }) {
    return () => h('span', { class: 'badge' }, slots.default?.())
  }
})

const Table = defineComponent({
  props: ['columns', 'data'],
  setup(props, { slots }) {
    return () => h('article', (props.data as any[] || []).map(row =>
      h('div', (props.columns as any[] || []).map(column =>
        slots[`${column.accessorKey}-cell`]?.({ row: { original: row } }) || String(row[column.accessorKey] ?? '')))))
  }
})

const Modal = defineComponent({
  props: ['open'],
  setup(props, { slots }) {
    return () => props.open ? h('aside', [slots.header?.(), slots.body?.(), slots.footer?.(), slots.content?.()]) : null
  }
})

const CLIENTS = [
  { id: 'client-knox', name: 'Knox GWM Haval' },
  { id: 'client-unassigned', name: 'Kevin Dennis Volkswagen' }
]

const PORTAL_CLIENTS = CLIENTS.map(client => ({
  id: client.id,
  name: client.name,
  portalStatus: 'active',
  portalUsers: 1,
  activeUsers: 1,
  pendingUsers: 0,
  agencyAccessUsers: 1,
  moduleAccess: { projects: 1, invoices: 1, approvals: 1, analytics: 1, requests: 1 },
  pendingApprovals: 0,
  portalLeads30d: 0,
  newLeads30d: 0,
  contactedLeads30d: 0,
  uncontactedLeads30d: 0,
  wonLeads30d: 0,
  activeProjects: 1,
  upcomingJobs: 0,
  historyJobs: 0,
  totalInvoices: 0,
  outstandingInvoices: 0,
  overdueInvoices: 0,
  outstandingAmount: 0,
  overdueAmount: 0,
  paidInvoices: 0,
  openRequests: 0,
  urgentRequests: 0,
  unassignedRequests: 0,
  jobRequests: 0,
  supportRequests: 0,
  briefsTotal: 0,
  briefsOpen: 0,
  briefsNeedsInfo: 0,
  briefsUrgent: 0,
  briefsOverdue: 0,
  briefsSubmitted30d: 0,
  deliverablesVisible: 0,
  deliverablesApproved: 0,
  deliverablesFinal: 0,
  deliverablesRecent30d: 0,
  campaignCount: 1,
  campaignPlatforms: 1,
  campaignSpend90d: 3331.15,
  visibleMeetings: 0,
  upcomingMeetings: 0,
  meetingRecordings: 0,
  readinessScore: 75,
  setupGaps: []
}))

function enterpriseFixture(dueNext7Amount: number, paidLast90: number) {
  return {
    enterprise: {
      requests: { open: 1, urgent: 0, unassigned: 0, overdue: 0, openRequestedBudget: 0 },
      leads: { leadsLast30: 5, uncontactedLast30: 1, wonLast30: 1, avgResponseMinutesLast30: 15 },
      access: { totalUsers: 2, activeUsers: 2, pendingUsers: 0, agencyAccessUsers: 1, lastLoginAt: '2026-11-28T00:00:00Z' },
      billing: { overdueInvoices: 1, dueNext7Count: 1, dueNext7Amount, paidLast90, averageDaysToPay: 14 },
      content: { briefsTotal: 2, briefsOpen: 1, briefsNeedsInfo: 0, briefsUrgent: 0, briefsOverdue: 0, briefsSubmitted30d: 1, deliverablesVisible: 3, deliverablesApproved: 2, deliverablesFinal: 1, deliverablesRecent30d: 1, lastPublishedAt: '2026-11-28T00:00:00Z' }
    }
  }
}

async function flush() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountPage() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ render: () => h(Suspense, null, { default: () => h(ClientPortalPage) }) })
  for (const name of ['UCard', 'UDashboardPanel', 'UDashboardNavbar', 'UDashboardToolbar', 'UDropdownMenu', 'UPopover', 'UForm', 'USlideover', 'NuxtLink']) {
    app.component(name, Box)
  }
  for (const name of ['UIcon', 'UProgress', 'UInput', 'UTextarea', 'UCheckbox', 'UAvatar', 'XfLoader', 'USkeleton', 'UAlert']) {
    app.component(name, defineComponent({
      setup() {
        return () => h('i')
      }
    }))
  }
  app.component('UButton', Button)
  app.component('UTabs', Tabs)
  app.component('USelectMenu', SelectMenu)
  app.component('UBadge', Badge)
  app.component('UTable', Table)
  app.component('UModal', Modal)
  app.config.warnHandler = () => {}
  app.mount(host)
  mountedApps.push(app)
  await flush()
  return host
}

function defaultApiHandler(dashboardHandler?: (clientId: string) => Promise<unknown>) {
  return async (url: string, options?: { query?: Record<string, unknown> }) => {
    if (url === '/api/agency/client-portal/dashboard') {
      if (dashboardHandler) return await dashboardHandler(String(options?.query?.clientId || ''))
      return enterpriseFixture(4250, 12800)
    }
    if (url === '/api/agency/client-portal/clients') return { clients: PORTAL_CLIENTS }
    if (url === '/api/agency/clients') return { clients: CLIENTS }
    if (url === '/api/agency/client-portal/users') return { users: [] }
    if (url === '/api/agency/client-portal/approvals') return { approvals: [] }
    if (url === '/api/agency/client-portal/activity') return { activities: [] }
    if (url === '/api/agency/client-portal/requests') return { requests: [] }
    if (url === '/api/agency/team-members') return { members: [] }
    return {}
  }
}

function dashboardCalls() {
  return apiFetch.mock.calls.filter(([url]) => url === '/api/agency/client-portal/dashboard')
}

beforeEach(() => {
  vi.clearAllMocks()
  routeQuery.value = {}
  currentUser.value = {
    id: 'garrix-id',
    role: 'media_buyer',
    permissionGroups: ['CLIENTS', 'CREATIVE', 'MARKETING_MANAGEMENT', 'MEDIA_BUYING', 'QR_CODES']
  }
  apiFetch.mockImplementation(defaultApiHandler())

  for (const [name, value] of Object.entries({
    computed,
    ref,
    watch,
    onMounted,
    definePageMeta: () => {},
    useRoute: () => ({ query: routeQuery.value }),
    useRouter: () => ({ replace: routerReplace }),
    useToast: () => ({ add: toastAdd }),
    useAuth: () => ({
      user: currentUser,
      canAccessInvoices
    })
  })) {
    vi.stubGlobal(name, value)
  }
})

afterEach(() => {
  mountedApps.splice(0).forEach(app => app.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('agency client portal invoice-scoped dashboard access', () => {
  it('never calls /api/agency/client-portal/dashboard for reporting-only staff on default or enterprise tabs', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const host = await mountPage()
      expect(dashboardCalls()).toHaveLength(0)

      const enterpriseTab = host.querySelector('button[data-tab="enterprise"]') as HTMLButtonElement
      enterpriseTab.click()
      await flush()

      expect(dashboardCalls()).toHaveLength(0)
      expect(host.textContent).toContain('Operating health includes client invoice totals and requires invoice access.')
      expect(host.textContent).not.toContain('Live portal data')
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('defers the dashboard request until the enterprise tab is active for invoice-authorized staff', async () => {
    currentUser.value = {
      id: 'clara-id',
      role: 'owner',
      permissionGroups: ['ADMIN', 'CLIENTS', 'FINANCE', 'MEDIA_BUYING']
    }
    const host = await mountPage()
    expect(dashboardCalls()).toHaveLength(0)

    const enterpriseTab = host.querySelector('button[data-tab="enterprise"]') as HTMLButtonElement
    enterpriseTab.click()
    await flush()

    expect(dashboardCalls()).toHaveLength(1)
    expect(dashboardCalls()[0]?.[1]).toEqual({ query: { clientId: 'client-knox' } })
    expect(host.textContent).toContain('Live portal data')
    expect(host.textContent).toContain('$4,250')
  })

  it('clears prior client billing data and handles server 403 cleanly when scoped invoice staff switch to an unassigned client', async () => {
    currentUser.value = {
      id: 'am-id',
      role: 'account_manager',
      permissionGroups: ['CLIENTS', 'INVOICE_OWN_CLIENTS', 'MEDIA_BUYING']
    }
    routeQuery.value = { tab: 'enterprise', portalClientId: 'client-knox' }
    apiFetch.mockImplementation(defaultApiHandler(async (clientId) => {
      if (clientId === 'client-knox') return enterpriseFixture(4250, 12800)
      throw { statusCode: 403, data: { statusMessage: 'Client invoice access required' } }
    }))

    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const host = await mountPage()
      expect(dashboardCalls()).toHaveLength(1)
      expect(host.textContent).toContain('$4,250')
      expect(host.textContent).toContain('Live portal data')

      const clientSelect = host.querySelector('select[data-placeholder="Select client"]') as HTMLSelectElement
      clientSelect.value = 'client-unassigned'
      clientSelect.dispatchEvent(new Event('change'))
      await flush()

      expect(dashboardCalls()).toHaveLength(2)
      expect(host.textContent).not.toContain('$4,250')
      expect(host.textContent).not.toContain('$12,800')
      expect(host.textContent).not.toContain('Live portal data')
      expect(host.textContent).toContain('Invoice-scoped operating health is only available for clients assigned to your invoice access.')
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('ignores stale out-of-order financial responses after switching to a restricted client', async () => {
    currentUser.value = {
      id: 'am-id',
      role: 'account_manager',
      permissionGroups: ['CLIENTS', 'INVOICE_OWN_CLIENTS', 'MEDIA_BUYING']
    }
    routeQuery.value = { tab: 'enterprise', portalClientId: 'client-knox' }

    let resolveFirst!: (value: unknown) => void
    apiFetch.mockImplementation(defaultApiHandler((clientId) => {
      if (clientId === 'client-knox') {
        return new Promise((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.reject({ statusCode: 403, data: { statusMessage: 'Client invoice access required' } })
    }))

    const host = await mountPage()
    const clientSelect = host.querySelector('select[data-placeholder="Select client"]') as HTMLSelectElement
    clientSelect.value = 'client-unassigned'
    clientSelect.dispatchEvent(new Event('change'))
    await flush()

    resolveFirst(enterpriseFixture(9999, 55555))
    await flush()

    expect(host.textContent).not.toContain('$9,999')
    expect(host.textContent).not.toContain('$55,555')
    expect(host.textContent).not.toContain('Live portal data')
    expect(host.textContent).toContain('Invoice-scoped operating health is only available for clients assigned to your invoice access.')
  })
})
