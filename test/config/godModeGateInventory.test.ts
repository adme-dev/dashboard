import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getGodModeRouteAuditState,
  isApplicationCapabilityEnabled,
  prepareRegisteredGodModeMutation,
  registerGodModeMutationFamily,
  seedGodModeRouteAuditState
} from '../../server/utils/godMode/featureGate'

const { mockAppendGodModeAuditEvent, mockResolveGodModeAuthority } = vi.hoisted(() => ({
  mockAppendGodModeAuditEvent: vi.fn(),
  mockResolveGodModeAuthority: vi.fn()
}))
vi.mock('../../server/utils/godMode/audit', () => ({
  appendGodModeAuditEvent: mockAppendGodModeAuditEvent
}))
vi.mock('../../server/utils/godMode/authority', () => ({
  resolveGodModeAuthority: (...args: unknown[]) => mockResolveGodModeAuthority(...args),
  isActiveGodModeAuthority: (authority: unknown, actorUserId: string) => {
    const candidate = authority as Record<string, unknown> | null
    return candidate?.active === true
      && candidate.actorUserId === actorUserId
      && candidate.reason === 'active_owner'
      && candidate.emergencyDisabled === false
  }
}))

const INVENTORY_ROOTS = ['server', 'app', 'shared'] as const
const TASK_3_OWNED_FILES = new Set([
  'server/utils/auth.ts',
  'server/utils/roleResolver.ts',
  'server/utils/godMode/featureGate.ts',
  'server/middleware/godMode.ts',
  'server/plugins/godModeAudit.ts',
  'server/api/crm/ai/status.get.ts'
])
// Fresh database grants are hard boundaries, never owner governance bypasses.
const FRESH_ROLE_GRANT_PATTERN = /assertFinancePermission\(|assertPermissionGrant\(|requireInvoiceAccess\(|hasExpenseFinancePermission\(|assertExpenseOwnWritePermission\(/
const GATE_PATTERN = /process\.env\.|useRuntimeConfig\(|runtimeConfig\.|feature.?flag|suite.?enabled|roleHasPermission\(|hasMcpPermission\(|mcpContextHasPermission\(|hasRole\(|user\.role|user_role|permissionGroups|requirePermission\(|requireRole\(|requireWriteAccess\(|requireFreshCrmSearchAdmin|isReadOnlyRole\(|GOD_MODE_DISABLED|AI_GATEWAY_URL/i

const CENTRAL_HELPER_BY_CLASS = {
  spend_authorization_hard_boundary: 'approved payer and budget policy; no God mode bypass',
  fresh_role_grant_hard_boundary: 'fresh active database role grant; no God mode bypass',
  identity_tenant_hard_boundary: 'unchanged independent scope helper',
  provider_infrastructure_availability: 'unchanged provider/configuration check',
  application_governance_bypass: 'canBypassApplicationControl / isApplicationCapabilityEnabled',
  ordinary_user_behavior: 'unchanged presentation/ordinary decision',
  unrelated_configuration: 'unchanged runtime configuration'
} as const

const TASK_3_GATE_ROUTING = [
  ['server/utils/auth.ts', 'FINANCE branches in requireRole / requirePermission', 'fresh_role_grant_hard_boundary', 'assertFinancePermission'],
  ['server/utils/auth.ts', 'non-accounting requireRole / requirePermission / requireWriteAccess', 'application_governance_bypass', 'canBypassApplicationControl'],
  ['server/utils/roleResolver.ts', 'permissionGroups', 'ordinary_user_behavior', 'configured role policy'],
  ['server/middleware/rbac.ts', 'isReadOnlyRole', 'application_governance_bypass', 'canBypassApplicationControl'],
  ['server/utils/godMode/featureGate.ts', 'feature flag adapter', 'application_governance_bypass', 'isApplicationCapabilityEnabled'],
  ['server/plugins/godModeAudit.ts', 'terminal persistence', 'ordinary_user_behavior', 'trusted request audit state']
] as const

type GateClass
  = | 'spend_authorization_hard_boundary'
    | 'fresh_role_grant_hard_boundary'
    | 'identity_tenant_hard_boundary'
    | 'provider_infrastructure_availability'
    | 'application_governance_bypass'
    | 'ordinary_user_behavior'
    | 'unrelated_configuration'

function listSourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name)
    if (entry.isDirectory()) return listSourceFiles(path)
    return /\.(ts|vue)$/.test(path) ? [path] : []
  })
}

// Generation availability is an operator switch on a paid provider. It also applies
// to owner MCP calls. Funding checks compare a current staff/project or retained
// payer identity; changing a payer requires a fresh proposal.
function videoBoundary(file: string, line: string): GateClass | undefined {
  const matches = (path: string, pattern: RegExp) => file === path && pattern.test(line)
  if (matches('server/utils/video-generation/feature.ts', /return env\.VIDEO_GENERATION_ENABLED/)
    || (!line.trimStart().startsWith('export function') && /(?:require|is)VideoGenerationEnabled\(/.test(line))) {
    return 'provider_infrastructure_availability'
  }
  if (matches('server/utils/video-generation/policy.ts', /tm\.user_role|cr\.is_read_only|if \(!staff\)/)
    || matches('server/utils/video-storyboard/productionPolicy.ts', /tm\.user_role AS role/)
    || matches('server/utils/video-generation/budget.ts', /WRITABLE_VIDEO_STAFF_SQL.*FOR SHARE|JOIN staff ON|if \(!authority\.rows/)) {
    return 'fresh_role_grant_hard_boundary'
  }
  if (matches('server/utils/video-generation/budget.ts', /const agencyFunded =|if \(!agencyFunded &&/)
    || matches('server/utils/video-generation/costs.ts', /if \(policy\.payer === 'agency'/)
    || matches('server/utils/ai/mcp/videoRunner.ts', /reason: 'payer_changed'/)) {
    return 'spend_authorization_hard_boundary'
  }
  if (matches('server/utils/video-generation/budget.ts', /COALESCE\(p\.client_id/)
    || matches('server/utils/ai/mcp/videoRunner.ts', /if \(ctx\.clientScope/)
    || matches('server/utils/ai/mcp/videoTools.ts', /actor\.clientScope !== project\.clientId/)) {
    return 'identity_tenant_hard_boundary'
  }
}

function classifyGate(file: string, line: string): GateClass {
  const video = videoBoundary(file, line)
  if (video) return video
  if (FRESH_ROLE_GRANT_PATTERN.test(line)) return 'fresh_role_grant_hard_boundary'
  if (/GOD_MODE_DISABLED|AI_GATEWAY_URL/i.test(line)
    || (file === 'server/utils/godMode/authority.ts' && /process\.env/.test(line))) {
    return 'provider_infrastructure_availability'
  }
  if (/requirePermission\(|requireRole\(|requireWriteAccess\(|requireFreshCrmSearchAdmin|roleHasPermission\(|hasMcpPermission\(|mcpContextHasPermission\(|hasRole\(|isReadOnlyRole\(|feature.?flag|suite.?enabled|(?:^|[_A-Z])ENABLED(?:\b|_)/i.test(line)) {
    return 'application_governance_bypass'
  }
  if (/secret|api.?key|token|binding|provider|credential|database_url|account_id|bucket|r2_|resend|groq|anthropic|xero|google.?maps/i.test(line)) {
    return 'provider_infrastructure_availability'
  }
  if (/user_role|tenant|client_id|implementation|ownership|assigned_consultant|project_manager_id/i.test(line)
    || /server\/(middleware\/auth|utils\/(?:auth|client|.*access))/.test(file)) {
    return 'identity_tenant_hard_boundary'
  }
  if (/app\/|\.role|permissionGroups/.test(line)) return 'ordinary_user_behavior'
  return 'unrelated_configuration'
}

function legacyInventory() {
  const rows = INVENTORY_ROOTS
    .flatMap(root => listSourceFiles(root))
    .filter(file => !TASK_3_OWNED_FILES.has(file))
    .sort()
    .flatMap(file => readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line) => {
      if (!GATE_PATTERN.test(line) && !FRESH_ROLE_GRANT_PATTERN.test(line) && !videoBoundary(file, line)) return []
      const normalized = line.trim().replace(/\s+/g, ' ')
      return [`${file}\t${normalized}\t${classifyGate(file, normalized)}`]
    }))
  const counts = rows.reduce<Record<GateClass, number>>((result, row) => {
    const gateClass = row.slice(row.lastIndexOf('\t') + 1) as GateClass
    result[gateClass]++
    return result
  }, {
    spend_authorization_hard_boundary: 0,
    fresh_role_grant_hard_boundary: 0,
    identity_tenant_hard_boundary: 0,
    provider_infrastructure_availability: 0,
    application_governance_bypass: 790,
    ordinary_user_behavior: 0,
    unrelated_configuration: 209
  })
  return {
    rows,
    counts,
    digest: createHash('sha256').update(rows.join('\n')).digest('hex')
  }
}

describe('God mode gate inventory', () => {
  const request = (path: string, method = 'GET', userId = '11111111-1111-4111-8111-111111111111') => ({
    method,
    path,
    context: { user: { id: userId } },
    node: {
      req: {
        originalUrl: path,
        headers: {
          host: 'app.xeroflow.test',
          authorization: 'Bearer owner-session-secret'
        },
        connection: {}
      },
      res: { statusCode: 200, statusMessage: 'OK' }
    }
  }) as unknown as H3Event

  beforeEach(() => {
    vi.clearAllMocks()
    mockAppendGodModeAuditEvent.mockResolvedValue(undefined)
    mockResolveGodModeAuthority.mockResolvedValue({
      active: false,
      actorUserId: '22222222-2222-4222-8222-222222222222',
      reason: 'not_owner',
      emergencyDisabled: false
    })
  })

  it('freezes every pre-existing direct gate with an explicit classification', () => {
    const inventory = legacyInventory()
    expect(inventory.rows).toContain(
      'server/utils/godMode/authority.ts\t&& Object.prototype.hasOwnProperty.call(cloudflareEnv, \'GOD_MODE_DISABLED\')\tprovider_infrastructure_availability'
    )
    expect(inventory.rows).toContain(
      'server/utils/godMode/authority.ts\t: runtimeEnv.GOD_MODE_DISABLED\tprovider_infrastructure_availability'
    )
    expect(inventory.rows).toContain(
      'server/api/admin/ai/governance/rollout.get.ts\t: typeof process === \'undefined\' ? undefined : process.env.GOD_MODE_DISABLED\tprovider_infrastructure_availability'
    )
    expect(inventory.rows).toContain(
      'server/api/admin/ai/governance/rollout.get.ts\t? requestEnv.GOD_MODE_DISABLED\tprovider_infrastructure_availability'
    )
    expect(inventory.rows).toContain(
      'server/utils/aiVoice.ts\tconst configured = (event.context as any)?.cloudflare?.env?.AI_GATEWAY_URL\tprovider_infrastructure_availability'
    )
    expect(inventory.rows).toContain(
      'server/utils/aiVoice.ts\t?? process.env.AI_GATEWAY_URL\tprovider_infrastructure_availability'
    )
    expect(inventory.rows).toContain(
      'server/api/agency/social/google/merchant-readiness.get.ts\tawait requirePermission(event, \'MEDIA_BUYING\')\tapplication_governance_bypass'
    )
    expect(inventory.rows).toContain(
      'server/api/agency/social/spend/map-account.post.ts\tawait requirePermission(event, \'MEDIA_BUYING\')\tapplication_governance_bypass'
    )
    expect(inventory.rows).toContain(
      'server/utils/leads/destinations/autogate.ts\treturn process.env.AUTOGATE_LEAD_API_VERSION?.toLowerCase() === \'v3\' ? \'v3\' : \'v2\'\tunrelated_configuration'
    )
    expect(inventory.rows).toContain(
      'server/utils/leads/destinations/autogate.ts\tconst username = process.env.AUTOGATE_LEAD_API_USERNAME?.trim()\tunrelated_configuration'
    )
    expect(inventory.rows).toContain(
      'server/utils/leads/destinations/autogate.ts\tconst password = process.env.AUTOGATE_LEAD_API_PASSWORD\tunrelated_configuration'
    )
    expect(inventory.rows).toContain(
      'server/utils/spendSyncJobs.ts\t`SELECT id FROM team_members WHERE is_active = TRUE AND user_role = \'owner\'`\tidentity_tenant_hard_boundary'
    )
    expect(inventory.rows).toContain(
      'server/utils/mondayConnection.ts\tconst serviceToken = process.env.MONDAY_API_TOKEN\tprovider_infrastructure_availability'
    )
    expect(inventory.rows).toContain(
      'server/utils/pageStudio/sessions.ts\tconst value = bound === undefined ? process.env.PAGE_STUDIO_SESSION_PUBLIC_KEY : bound\tunrelated_configuration'
    )
    expect(inventory.rows).toContain(
      'server/middleware/05-portal-security.ts\t? editorFormOrigin(useRuntimeConfig(event).public.pageStudioEditorUrl)\tunrelated_configuration'
    )
    // Domain/email authority moved to the private management Worker, outside this
    // Pages-only lexical inventory. Its fresh identity/role checks have separate RPC/PG tests.
    // CMS connection adds an explicit portal admin/manager role gate; no bypass.
    // CMS reads and writes now also check the current native staff role policy.
    // These two SQL predicates are identity boundaries, with no owner bypass.
    // Generated collections add three native-policy lexical rows; the shared
    // CMS/workflow setup core adds one portal role check. No bypass is registered.
    // CMS adoption locks and feature publishing add five native role identity
    // rows; none introduces an application-governance bypass.
    // Checkpoint dispatch adds one cron credential configuration row. It does
    // not add an owner bypass or change the retained job's authority checks.
    expect(inventory.rows).toContain(
      'server/api/cron/page-studio-checkpoint-staging.post.ts\tconst expected = Object.prototype.hasOwnProperty.call(env, \'CRON_SECRET\') ? env.CRON_SECRET : process.env.CRON_SECRET\tprovider_infrastructure_availability'
    )
    // QR access replaces four inline media-role rows with a scoped QR helper.
    // The protected-team manager adds one admin/owner row; nine shared QR and
    // auth-menu rows are classified lexically as ordinary user behavior.
    // Native fresh membership, read-only denial and client isolation remain
    // independently tested in test/qr; no God mode bypass is registered.
    expect(inventory.rows).toContain(
      'server/utils/qr/teamManagement.ts\tif (isQrAccessTeam(teamId)) await requireRole(event, [\'admin\', \'owner\'])\tapplication_governance_bypass'
    )
    // Image billing adds two native client-admin identity predicates. They
    // retain site/login/entitlement locks and do not register an owner bypass.
    expect(inventory.rows).toContain(
      'server/utils/pageStudio/imageGenerationAuthority.ts\tcanPurchase: request.actor.role === \'client\' && admitted.collectionPolicy.native_user_role === \'admin\'\tidentity_tenant_hard_boundary'
    )
    expect(inventory.rows).toContain(
      'server/utils/pageStudio/cmsCommitAuthority.ts\tif (input.mutation === \'image-billing\' && admitted.collectionPolicy.native_user_role !== \'admin\') throw denied()\tidentity_tenant_hard_boundary'
    )
    // QR inline creation mirrors the existing client-create role check in the
    // UI. The server mutation's audit, idempotency and role checks are retained.
    expect(inventory.rows).toContain(
      'app/components/qr/QrClientSelect.vue\tconst canCreateClient = computed(() => canWrite.value && hasRole([\'owner\', \'admin\', \'sales\']))\tapplication_governance_bypass'
    )
    // Main replaced the Meta webhook's runtime-config read with
    // resolveMetaOAuthRuntimeConfig. Native Forms adds one lexical flag while
    // retaining independent session/origin/scope checks.
    // This classification does not register an actual God mode bypass.
    expect(inventory.rows).toContain(
      'server/utils/pageStudio/customerFormsHttp.ts\treturn (env.PAGE_STUDIO_CUSTOMER_FORMS_ENABLED ?? process.env.PAGE_STUDIO_CUSTOMER_FORMS_ENABLED) === \'true\'\tapplication_governance_bypass'
    )
    // Invited CMS access adds a hard agency-admin identity boundary, two UI
    // role comparisons and an operator-configured sign-in origin. No bypass.
    expect(inventory.rows).toContain('server/utils/pageStudio/invitedAccess.ts\tWHERE id = $1 AND is_active = TRUE AND user_role IN (\'owner\', \'admin\') FOR SHARE`, [input.actorId])\tidentity_tenant_hard_boundary')
    expect(inventory.rows).toContain('server/utils/pageStudio/invitedOrigin.ts\t?? process.env.PAGE_STUDIO_INVITED_ORIGIN\tunrelated_configuration')
    // Auth diagnostics remove the obsolete Resend process-env row. Provider
    // key extraction removes two dot-access rows; the shared bracket-access
    // helper remains a provider boundary outside this lexical pattern. The
    // fail-closed Gateway resolver adds one runtime-configuration row. Neither
    // change adds an identity or application-governance bypass.
    const providerSource = readFileSync('server/utils/claudeClient.ts', 'utf8')
    const providerKeyLine = 'return runtimeConfigValue(cfg, `${provider}ApiKey`) || getCachedCfBinding(envKey) || process.env[envKey]'
    expect(providerSource).toContain('const envKey = provider === \'anthropic\' ? \'ANTHROPIC_API_KEY\' : \'GROQ_API_KEY\'')
    expect(providerSource).toContain(providerKeyLine)
    expect(classifyGate('server/utils/claudeClient.ts', providerKeyLine)).toBe('provider_infrastructure_availability')
    expect(readFileSync('server/utils/email.ts', 'utf8')).toContain('return isCloudflareEmailGatewayAvailable(event, \'AGENCY_AUTH_EMAIL\')')
    // News auto-posting adds two native role gates. Its routes retain independent
    // client scope and register no God mode mutation bypass. The shared fail-closed
    // cron helper replaces two per-route process-env credential checks with one.
    expect(inventory.rows).toContain('server/api/agency/social/publishing/news-autopost/check.post.ts\tawait requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass')
    expect(inventory.rows).toContain('server/api/agency/social/publishing/news-autopost/index.put.ts\tconst user = await requireRole(event, PERMISSIONS.MANAGEMENT)\tapplication_governance_bypass')
    expect(inventory.rows).toContain('server/utils/socialPublishing/cronAuth.ts\t: process.env.CRON_SECRET\tprovider_infrastructure_availability')
    // Native plan grants add one fresh staff identity boundary. No governance
    // bypass, customer route or workspace assistance authority is introduced.
    expect(inventory.rows).toContain('server/utils/pageStudio/customerPlanGrants.ts\tFROM team_members WHERE id=$1 AND is_active=TRUE AND user_role IN (\'owner\',\'admin\') FOR SHARE NOWAIT`, [actorId])\tidentity_tenant_hard_boundary')
    // Managed transfer separately requires the original platform operator and
    // native customer owner. This staff role check is an identity boundary,
    // never an application-governance bypass.
    expect(inventory.rows).toContain('server/utils/pageStudio/managedTransferAuthority.ts\tAND staff.is_active=TRUE AND staff.user_role IN (\'owner\',\'admin\')\tidentity_tenant_hard_boundary')
    // The production Forms switch adds a lexical feature-flag row. This does not
    // register a bypass; the handler still requires its flag and native scope.
    expect(inventory.rows).toContain('server/utils/pageStudio/customerFormsHttp.ts\t&& (env.PAGE_STUDIO_CUSTOMER_PRODUCTION_FORMS_ENABLED ?? process.env.PAGE_STUDIO_CUSTOMER_PRODUCTION_FORMS_ENABLED) === \'true\'))\tapplication_governance_bypass')
    // Built-in role bindings are admitted only when their slug matches the
    // actual staff role and the assigned role is a locked system role.
    expect(inventory.rows).toContain('server/utils/pageStudio/customerPlanGrants.ts\tAND is_system=TRUE FOR SHARE NOWAIT`, [owner.custom_role_id, owner.user_role])\tidentity_tenant_hard_boundary')
    const operatorSource = readFileSync('server/utils/pageStudio/customerPlanGrants.ts', 'utf8')
    expect(operatorSource).toContain('FROM custom_roles WHERE id=$1 AND slug=$2')
    expect(operatorSource).not.toContain('AND custom_role_id IS NULL FOR SHARE NOWAIT')
    expect(readFileSync('server/utils/pageStudio/managedTransferAuthority.ts', 'utf8'))
      .toContain('await requireCustomerPlanOperator(db, operator.actorId)')
    // Bootstrap adds two public configuration reads without changing any gate
    // classification or authorizing a God mode bypass.
    expect(inventory.rows).toContain('server/utils/pageStudio/sessionVerificationKeyHttp.ts\t: process.env.PAGE_STUDIO_SESSION_PUBLIC_KEY\tunrelated_configuration')
    expect(inventory.rows).toContain('server/utils/pageStudio/sessionVerificationKeyHttp.ts\t: process.env.PAGE_STUDIO_SESSION_ISSUER\tunrelated_configuration')
    // Existing-source adoption exposes only a validated configured customer origin.
    // This presentation URL read does not register an authority bypass.
    expect(inventory.rows).toContain('server/utils/pageStudio/transferControlsHttp.ts\tconst origin = CustomerAdoptionCustomerOriginSchema.safeParse(Object.hasOwn(env, \'PAGE_STUDIO_CUSTOMER_ORIGIN\') ? env.PAGE_STUDIO_CUSTOMER_ORIGIN : process.env.PAGE_STUDIO_CUSTOMER_ORIGIN)\tunrelated_configuration')
    // LinkedIn Ads OAuth credentials (connect, callback, insights refresh, spend
    // sync) now resolve through getLinkedInAdsOAuthConfig in socialOAuth/env.ts.
    // Four direct runtime-config reads collapse into its one; no gate or bypass.
    expect(inventory.rows.some(row => row.startsWith('server/api/agency/social/linkedin/') && row.includes('useRuntimeConfig('))).toBe(false)
    expect(inventory.rows.filter(row => row.startsWith('server/utils/socialOAuth/env.ts\tconst config = useRuntimeConfig()'))).toHaveLength(6)
    // Released Banner routes retain eight additional explicit write gates.
    // Combined with the recovery origin row above, this pins both inventories.
    // Marketing staff MCP: the tools/list, tools/call and my-tools routes no longer read suite flags,
    // the master switch or MCP_REQUIRE_WRITE_SCOPE inline from process.env; one binding-first resolver
    // (server/utils/ai/mcp/runtimeConfig.ts) supplies the identical gates. Ordinary staff identity and
    // role policy move to the fresh staffAuthority resolver, and MCP read execution honours freshly
    // resolved permission groups. No gate is removed and none registers a God mode bypass.
    // Task 1 corrections: MCP suite role checks now go through hasMcpPermission (projection) and
    // mcpContextHasPermission (execution), which the pattern above tracks as governance gates, so fresh
    // staff groups govern supplemental suites (+5 governance rows net, +25 permissionGroups wiring
    // rows). The internal-route MCP_INTERNAL_SECRET reads moved to the binding-first runtime reader
    // (-2 provider rows); the ingress check itself is unchanged and fails closed.
    // Task 1 review round 1: confirm_action checks each claimed row's own suite switch
    // (mcpPendingActionSuiteEnabled, +2) and the video dispatcher needs both video switches (+1);
    // fresh MCP staff carry their groups into the Google Ads policy — two risk-tier checks (+2) and one
    // fresh-or-role permission helper (+1) replace four inline legacy-role derivations (-4), plus four
    // permissionGroups wiring rows. No gate is removed or turned into a God mode bypass.
    // Scoped marketing reads add seven fresh permission-group wiring/check rows.
    // These are lexical ordinary-user rows; scope and role predicates remain
    // mandatory and no God-mode bypass is registered by the shared services.
    // Task 3 delegated social review adds four rows, none a bypass: the fresh ADMIN reviewer check
    // (reviewAuthority) and the approvals queue's advisory owner/admin hint (+3 ordinary rows; the
    // approve/reject/publish endpoints still re-resolve fresh authority), and the binding-first
    // RENDER_LINK_SECRET read for content-pinned media links (+1 provider row).
    // The reviewed workflow correction replaces four process-env rows with the
    // binding-first helper. Both enable checks, primary selection and callback
    // authentication remain mandatory; bracket-access fallback is outside this
    // lexical pattern and does not register a God mode bypass.
    const publishingCron = readFileSync('server/api/cron/publish-social-posts.post.ts', 'utf8')
    const publishingCallback = readFileSync('server/api/internal/workflows/social-publishing/publish.post.ts', 'utf8')
    expect(publishingCron).toContain('agencyWorkflowConfigText(event, \'AGENCY_WORKFLOWS_ENABLED\') === \'true\'')
    expect(publishingCron).toContain('agencyWorkflowConfigText(event, \'AGENCY_WORKFLOWS_SCHEDULED_PUBLISHING_PRIMARY\') === \'true\'')
    expect(publishingCallback).toContain('agencyWorkflowConfigText(event, \'AGENCY_WORKFLOWS_ENABLED\') !== \'true\'')
    expect(publishingCallback).toContain('agencyWorkflowConfigText(event, \'WORKFLOW_CALLBACK_SECRET\')')
    expect(publishingCallback).toContain('agencyWorkflowConfigText(event, \'WORKFLOW_SERVICE_SECRET\')')
    expect(publishingCallback).toContain('getHeader(event, \'x-workflow-secret\') !== expected')
    // Task4: seven explicit ordinary wiring/reviewer rows (four GTM review handlers,
    // two Ads review service rows and one GTM reviewer gate). Three existing MEDIA_BUYING
    // predicates are replaced by delegated-grant versus legacy branches, with unchanged
    // governance count. No owner bypass or provider/identity gate is removed. Exact diff:
    // .superpowers/sdd/2026-10-27-marketing-staff-mcp/task-4-gate-inventory-diff.json.
    // I2: fresh browser policy adds exactly one permission-group read; no bypass changes.
    expect(inventory.rows).toContain('server/utils/social/clientAccess.ts\tconst groups = context.permissionGroups ?? []\tordinary_user_behavior')
    // R3 adds the current CREATIVE operation check; reads retain their existing authority boundary.
    expect(inventory.rows).toContain('server/api/agency/social/publishing/accounts/index.get.ts\tconst canPublish = context.permissionGroups?.includes(\'CREATIVE\') === true\tordinary_user_behavior')
    // Department client and KPI boundaries add fresh role reads and retain native manager gates.
    // Exact reviewed diff: root-gate-inventory-release-diff.json; classifier and seed counts unchanged.
    // 2026-10-30 review against 938a774f5: five added rows, none removed. Import and
    // banner snapshot write gates stay mandatory application controls (+2). Creative
    // workspace CREATIVE/ADMIN checks and the MCP requiredPermission admission stay
    // ordinary permission wiring (+3). None is a reviewed God mode read, a Task 5
    // delegated target, or a registered mutation family, so canBypassApplicationControl
    // stays false. Classifier and seed counts are unchanged.
    const reviewedGateRows20261030 = [
      'server/api/email/templates/import.post.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/utils/ai/creativeWorkspace/search.ts\tif (!UUID.test(scope.actorUserId) || scope.actorUserId !== ctx.userId || (!scope.ownerVerified && !scope.permissionGroups.includes(\'CREATIVE\'))) {\tordinary_user_behavior',
      'server/utils/ai/creativeWorkspace/search.ts\tif (source === \'video_assets\' && !scope.ownerVerified && !scope.permissionGroups.includes(\'ADMIN\')) {\tordinary_user_behavior',
      'server/utils/ai/mcp/marketingPolicy.ts\tif (entry.requiredPermission && !ctx.permissionGroups?.includes(entry.requiredPermission)) {\tordinary_user_behavior',
      'server/utils/banner/viewerSnapshot.ts\tconst user = write ? await requireWriteAccess(event) : await requireAuth(event)\tapplication_governance_bypass'
    ] as const
    expect(reviewedGateRows20261030).toHaveLength(5)
    for (const row of reviewedGateRows20261030) expect(inventory.rows).toContain(row)
    // Banner Studio routes released since 42fd53872 retain native creative/write
    // and client/owner checks. Pin all 24 added lexical rows and both delegated
    // template checks, rather than relaxing the inventory. No bypass is added.
    // Exact source review: docs/runbooks/thebrief-ci-inventory-review-20261101.json.
    const releasedBannerGateRows20261101 = [
      'server/api/agency/banner-studio/brand-kits/motorstack.get.ts\tawait requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/brand-kits/motorstack.post.ts\tconst user = await requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/fonts/[id].delete.ts\tawait requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/fonts/index.get.ts\tif (user.permissionGroups?.includes(\'MARKETING_MANAGEMENT\')) {\tordinary_user_behavior',
      'server/api/agency/banner-studio/fonts/upload.post.ts\tconst user = await requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/links/[id].delete.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/links/index.post.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/motorstack/brands.get.ts\tawait requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/motorstack/creative-catalog.get.ts\tawait requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/motorstack/file.get.ts\tawait requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/motorstack/media.get.ts\tawait requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/motorstack/media.post.ts\tconst user = await requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/motorstack/media.post.ts\tawait requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/projects/[id]/folder.patch.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/projects/[id]/rename.patch.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/projects/[id]/thebrief-refresh.patch.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/banner-studio/templates/from-project.post.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/utils/banner/brandKitAccess.ts\tif (user.permissionGroups?.includes(\'MARKETING_MANAGEMENT\')) {\tordinary_user_behavior',
      'server/utils/banner/deleteTemplate.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/utils/banner/deleteTemplate.ts\tawait requireRole(event, PERMISSIONS.CREATIVE)\tapplication_governance_bypass',
      'shared/bannerTemplatePermissions.ts\tpermissionGroups?: readonly string[]\tordinary_user_behavior',
      'shared/bannerTemplatePermissions.ts\tif (!user || !template || user.isCustomReadOnly || [\'viewer\', \'guest\'].includes(user.role)) return false\tordinary_user_behavior',
      'shared/bannerTemplatePermissions.ts\tconst hasCreativeAccess = creativeRoles.includes(user.role) || user.permissionGroups?.includes(\'CREATIVE\') === true\tordinary_user_behavior',
      'shared/bannerTemplatePermissions.ts\tconst isAdmin = [\'owner\', \'admin\'].includes(user.role) || user.permissionGroups?.includes(\'ADMIN\') === true\tordinary_user_behavior'
    ] as const
    for (const row of releasedBannerGateRows20261101) expect(inventory.rows).toContain(row)
    // FigFlow adds three fresh session/role/scope rows. The two legacy write
    // gates move unchanged into canonical handlers; no bypass is registered.
    const reviewedFigFlowGateRows20261101 = {
      added: [
        'server/utils/email-marketing/designAccess.ts\tSELECT tm.user_role::text AS role, tm.custom_role_id,\tidentity_tenant_hard_boundary',
        'server/utils/email-marketing/designAccess.ts\tOR (tm.custom_role_id IS NULL AND cr.is_system=TRUE AND cr.slug=tm.user_role::text)\tidentity_tenant_hard_boundary',
        'server/utils/email-marketing/designAccess.ts\t|| (access === \'write\' && (isReadOnlyRole(row.role) || row.is_read_only))\tapplication_governance_bypass',
        'server/utils/email-marketing/templateDeleteHandler.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
        'server/utils/email-marketing/templateUpdateHandler.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass'
      ],
      removed: [
        'server/api/email/templates/[id].delete.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
        'server/api/email/templates/[id].patch.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass'
      ]
    } as const
    expect(reviewedFigFlowGateRows20261101.added).toHaveLength(5)
    expect(reviewedFigFlowGateRows20261101.removed).toHaveLength(2)
    for (const row of reviewedFigFlowGateRows20261101.added) expect(inventory.rows).toContain(row)
    for (const row of reviewedFigFlowGateRows20261101.removed) expect(inventory.rows).not.toContain(row)
    const designAccessSource = readFileSync('server/utils/email-marketing/designAccess.ts', 'utf8')
    expect(designAccessSource).toContain('const user = await validateSession(token)')
    expect(designAccessSource).toContain('if (!user || user.id !== actorId)')
    expect(designAccessSource).toContain('WHERE tm.id=$1 AND tm.is_active=TRUE')
    expect(designAccessSource).toContain('if (!agency && !(clientId !== null && row.assigned) && !marketingClient)')
    expect(designAccessSource).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    expect(inventory.rows).not.toContain('server/api/agency/banner-studio/custom-templates/[id].delete.ts\tif (existing.isSystem && ![\'admin\', \'owner\'].includes(user.role)) {\tordinary_user_behavior')
    expect(inventory.rows).not.toContain('server/api/agency/banner-studio/custom-templates/[id].delete.ts\tif (existing.createdBy !== user.id && ![\'admin\', \'owner\'].includes(user.role)) {\tordinary_user_behavior')
    // One new presentation flag; server authority and all existing gates are unchanged.
    expect(inventory.rows).toContain('app/components/email/builder/EdmFlyhubBuilder.client.vue\tconst figflowEnabled = useRuntimeConfig().public.figflowEdmEnabled === true\tapplication_governance_bypass')
    // The unchanged signing verifier moved from excluded auth.ts into its build-time port.
    expect(inventory.rows).toContain('server/utils/sessionToken.ts\tconst JWT_SECRET = process.env.JWT_SECRET || \'your-secret-key-change-in-production\'\tprovider_infrastructure_availability')
    // Reviewed against origin/main 7b8818c83: six added inline write gates;
    // no removed/reclassified rows. This lexical class does not register a bypass.
    const authoringWriteGates = [
      'server/api/agency/email/conditions/[id].delete.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/email/conditions/[id].patch.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/email/conditions/index.post.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/email/merge-tags/[id].delete.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/email/merge-tags/[id].patch.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/api/agency/email/merge-tags/index.post.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass'
    ]
    for (const row of authoringWriteGates) expect(inventory.rows).toContain(row)
    expect(authoringWriteGates).toHaveLength(6)
    // Exact source-row audit from 46e74e04c (1726 rows, digest 9f28f7a4):
    // M06 adds only these two lexical rows; none is removed or reclassified.
    // The first is a comment counted by the unchanged mechanical pattern.
    // The second is the existing binding/env flag owner, not a bypass grant.
    const m06GateRows = [
      'server/utils/email-marketing/review.ts\t* (including \'false\'); then the per-request cached binding; then process.env. */\tprovider_infrastructure_availability',
      'server/utils/email-marketing/review.ts\tconst value = fromRequest ?? getCachedBinding(\'FIGFLOW_EDM_WORKFLOW_ENABLED\') ?? process.env.FIGFLOW_EDM_WORKFLOW_ENABLED\tapplication_governance_bypass'
    ]
    expect(inventory.rows.filter(row => row.startsWith('server/utils/email-marketing/review.ts\t'))).toEqual(m06GateRows)
    // Campaign selection adds one exact existing-department agency-template read predicate; no bypass is registered.
    expect(inventory.rows).toContain('server/utils/ai/marketing/departmentEmailOperations.ts\tif (!fresh.permissionGroups?.some(group => [\'ADMIN\', \'MANAGEMENT\'].includes(group))) refuse(\'Agency template access required\', \'forbidden\')\tordinary_user_behavior')
    // Imported-email editable copy: one preview/save gate, the same reviewed
    // read-or-write shape as the banner viewer snapshot. Save is a write and stays
    // a mandatory application control; no bypass family is registered.
    // The fenced write re-checks the same write authority after rendering (+1).
    expect(inventory.rows).toContain('server/api/email/templates/[id]/editable-copy.post.ts\tconst user = input.save ? await requireWriteAccess(event) : await requireAuth(event)\tapplication_governance_bypass')
    expect(inventory.rows).toContain('server/api/email/templates/[id]/editable-copy.post.ts\tconst fresh = await requireWriteAccess(event)\tapplication_governance_bypass')
    // Since c39b8b7f4: 22 added / 3 replaced lexical rows. Storyboard adds
    // six route write gates, a callback secret, fresh role/identity checks,
    // binding-first enablement and render configuration. Page Studio template
    // actions/copies add four identity predicates and one portal-plan gate.
    // ProjectEditor owns the moved runtime-config read. Classifiers and seeded
    // counts stay unchanged; native authority remains independently enforced.
    // Gallery covers add one restrictive read-only-role rejection, with no
    // removed gates or classifier/seed changes. This lexical classification
    // does not register a bypass: the thumbnail route rechecks asset authority.
    expect(inventory.rows).toContain('server/utils/audio/projectCovers.ts\tif (isReadOnlyRole(actor.role) || actor.isCustomReadOnly) return covers\tapplication_governance_bypass')
    // Finance/ADMIN resolve fresh active grants, including under God mode.
    // Invoice/expense delegates retain independent client/row boundaries.
    // Preserve the complete strict count and digest freeze below.
    for (const [file, line] of [
      ['server/middleware/finance.ts', 'await assertFinancePermission(event, user.id, !reads.has(method) || path === \'/api/xero/login\')'],
      ['server/api/admin/roles/[id].put.ts', 'await assertPermissionGrant(event, currentUser.id, \'ADMIN\', true)'],
      ['server/api/auth/users/[id]/role.patch.ts', 'await assertPermissionGrant(event, currentUser.id, \'ADMIN\', true)'],
      ['server/utils/ai/godModeExecution.ts', 'if (tool.requiredPermission === \'FINANCE\') await assertFinancePermission(request.event, user.id, true)'],
      ['server/api/agency/invoices/index.post.ts', 'const { user, clientIds } = await requireInvoiceAccess(event, true)']
    ]) {
      expect(inventory.rows).toContain(`${file}\t${line}\tfresh_role_grant_hard_boundary`)
      expect(classifyGate(file!, line!)).toBe('fresh_role_grant_hard_boundary')
    }
    const freshGrantSource = readFileSync('server/utils/financeAccess.ts', 'utf8')
    expect(freshGrantSource).toContain('queryOneFresh')
    expect(freshGrantSource).toContain('tm.is_active=TRUE')
    expect(freshGrantSource).toContain('rpg.permission_group=$3')
    expect(freshGrantSource).not.toMatch(/canBypassApplicationControl|isApplicationCapabilityEnabled|import\.meta\.dev/)
    const authSource = readFileSync('server/utils/auth.ts', 'utf8')
    for (const helper of ['requireRole', 'requirePermission']) {
      const body = authSource.slice(authSource.indexOf(`export async function ${helper}(`))
      expect(body.indexOf('await assertFinancePermission(event, user.id)')).toBeLessThan(body.indexOf('if (import.meta.dev)'))
    }
    // Native chat/role skills since 2203d56f retain fresh role/client authority.
    // The reviewed row delta is recorded in the 2026-11-07 chat role-access report;
    // these lexical classifications do not authorize or register a bypass.
    // The admin MCP status diagnostic now reads the master switch, suite flags, write-scope
    // opt-in, Worker origin and secret presence through the shared binding-aware runtime
    // resolver used by tools/list, tools/call and my-tools. Its fourteen direct process.env
    // reads (eight governance flags, three secret presence checks, three configuration
    // values) leave this lexical inventory; its requireRole and role rows are unchanged and
    // no bypass is registered. See test/server/api/mcpAdminStatus.test.ts.
    // T09 retains three write gates and passes their authenticated actor into project access checks.
    // Audio import adds one requireWriteAccess gate (application_governance_bypass), the same
    // classification as upload-media; it joins the existing media-upload God mode family.
    // Liability reconciliation adds one active-owner authority check (team_members user_role
    // = 'owner') for the operator-only CLI path; no God mode bypass is registered.
    // Employee assistant switches (AI_TOOLS/OBSERVE/MEMORY_DISTILL/CONTROLLER_L2) now resolve through
    // one helper, server/utils/ai/assistantRuntime.ts (binding → compact AI_ASSISTANT_CONFIG → runtime
    // config → process env → reviewed default). chatRuntime and observe/runtimePolicy drop their direct
    // process.env / typed runtimeConfig reads (5 application_governance_bypass rows) for one generic
    // useRuntimeConfig read each plus the helper's own (3 unrelated_configuration rows). These are
    // feature switches, not authority checks; RBAC and God mode bypass registration are unchanged.
    // Governance phase 4 adds GET /api/agency/clients/[id]/change-history: one requirePermission
    // ('CLIENTS') read gate (application_governance_bypass, same as platform-readiness.get.ts),
    // followed by the fresh client-scoped reporting authority; no write, no bypass registered.
    // Marketing governance (integration of #937 + #940): +9 rows, all new checks, none removed —
    // phase 2: automation-rule manager check + tier reviewer projection (2, ordinary_user_behavior);
    // phase 3: active-owner reviewer lookups (3, identity_tenant_hard_boundary) and requester/reviewer
    // group checks (4, ordinary_user_behavior). Row diff verified against main on 2026-11-19.
    // Eight inline process.env checks moved to the shared provider switch. The
    // HTTP and MCP adapters, including owner confirmation, must retain that switch.
    // The role projection now carries client scope, and the storyboard role query
    // fails closed on a missing assigned role. The new Model Ops GET uses requireRole.
    // Funding checks cover the agency policy, the project cap on tenant-paid work,
    // a valid estimate and the payer originally approved by the MCP requester.
    const videoRows = inventory.rows.filter(row => row.endsWith('\tspend_authorization_hard_boundary'))
    expect(videoRows).toHaveLength(4)
    expect(videoRows.some(row => row.includes("reason: 'payer_changed'"))).toBe(true)
    expect(inventory.rows.filter(row => row.startsWith('server/api/agency/video/generation/')
      && row.endsWith('requireVideoGenerationEnabled(event)\tprovider_infrastructure_availability'))).toHaveLength(8)
    const bannerReview = JSON.parse(readFileSync('docs/runbooks/motorstack-ci-inventory-review-20261123.json', 'utf8')) as { additions: string[], removals: string[] }
    expect(bannerReview.additions).toHaveLength(7)
    expect(bannerReview.removals).toEqual([])
    for (const row of bannerReview.additions) expect(inventory.rows).toContain(row)
    const ownerFeedGate = "server/utils/ai/marketing/departmentFeedOperations.ts\tconst activeOwnerSql = 'SELECT email FROM team_members WHERE id=$1 AND is_active AND user_role=\\'owner\\''\tidentity_tenant_hard_boundary"
    expect(inventory.rows).toContain(ownerFeedGate)
    const ownerDealerFeedAdminGate = 'server/utils/ai/marketing/ownerDealerFeedAdmin.ts\tconst ACTIVE_OWNER_SQL = \'SELECT email FROM team_members WHERE id = $1 AND is_active = TRUE AND user_role = \\\'owner\\\'\'\tidentity_tenant_hard_boundary'
    expect(inventory.rows).toContain(ownerDealerFeedAdminGate)
    const importWriteGate = 'server/api/agency/banner-studio/import/prepare.post.ts\tawait requireWriteAccess(event)\tapplication_governance_bypass'
    expect(inventory.rows).toContain(importWriteGate)
    // Import image as layers replaces the retired Qwen decompose route. Its two routes each add one
    // requireWriteAccess gate (application_governance_bypass, the same as import/prepare above); the
    // retired route's single useRuntimeConfig read (unrelated_configuration) leaves the inventory.
    // Restoring that row in place reproduces the previous frozen digest 13de1cd0…, so nothing else
    // moved. No God mode bypass is registered. Spend stays behind the AI Gateway policy switch.
    const layerImportGates = [
      'server/api/agency/banner-studio/layer-imports/[jobId].get.ts	const user = await requireWriteAccess(event)	application_governance_bypass',
      'server/api/agency/banner-studio/layer-imports/index.post.ts	const user = await requireWriteAccess(event)	application_governance_bypass'
    ]
    for (const row of layerImportGates) expect(inventory.rows).toContain(row)
    expect(inventory.rows.some(row => row.startsWith('server/api/agency/banner-studio/ai/decompose.post.ts	'))).toBe(false)
    // Prepare saves a preview frame for a video that has none: one requireWriteAccess gate
    // (application_governance_bypass, the same classification as masks.post.ts beside it),
    // followed by the project write-access check. It registers the video-asset-thumbnail
    // God mode family; no authority bypass.
    const previewFrameGate = 'server/api/agency/video/assets/[id]/thumbnail.post.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass'
    expect(inventory.rows).toContain(previewFrameGate)
    const folderAndBinGates = [
      'server/api/agency/banner-studio/folders/index.get.ts\tif (!allClients || isReadOnlyRole(user.role) || user.isCustomReadOnly) return []\tapplication_governance_bypass',
      'server/api/agency/banner-studio/folders/index.get.ts\tcanManage: allClients && !isReadOnlyRole(user.role) && !user.isCustomReadOnly\tapplication_governance_bypass',
      'server/utils/banner/designBin.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass',
      'server/utils/banner/folderManagement.ts\tawait requireWriteAccess(event)\tapplication_governance_bypass'
    ]
    for (const row of folderAndBinGates) expect(inventory.rows).toContain(row)
    // Both Banner audio routes share this write gate and independently enforce the current project/client scope.
    const bannerAudioGate = 'server/utils/banner/audioStudioLibrary.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass'
    expect(inventory.rows).toContain(bannerAudioGate)
    const bannerAssetEditGate = 'server/api/agency/banner-studio/assets/[id].patch.ts\tconst user = await requireWriteAccess(event)\tapplication_governance_bypass'
    expect(inventory.rows).toContain(bannerAssetEditGate)
    // Pages reads the provider key from its binding with the same local environment fallback.
    // Assert the new line and its classification, then compare the rest against the historical hashes.
    const keyGate = "server/utils/tokenCrypto.ts\tconst keyB64 = getCachedCfBinding('REPO_TOKEN_ENCRYPTION_KEY') || process.env.REPO_TOKEN_ENCRYPTION_KEY\tprovider_infrastructure_availability"
    const priorKeyGate = 'server/utils/tokenCrypto.ts\tconst keyB64 = process.env.REPO_TOKEN_ENCRYPTION_KEY\tprovider_infrastructure_availability'
    expect(inventory.rows.filter(row => row.startsWith('server/utils/tokenCrypto.ts\t'))).toEqual([keyGate])
    // Scheduled delivery rejects an absent cron header even when the binding is missing.
    const cronGate = 'server/api/cron/scheduled-reports.post.ts\tif (!import.meta.dev && (!cronSecret || cronSecret !== process.env.CRON_SECRET)) {\tprovider_infrastructure_availability'
    const priorCronGate = 'server/api/cron/scheduled-reports.post.ts\tif (!import.meta.dev && cronSecret !== process.env.CRON_SECRET) {\tprovider_infrastructure_availability'
    expect(inventory.rows.filter(row => row.startsWith('server/api/cron/scheduled-reports.post.ts\t'))).toEqual([cronGate])
    const historicalGates = new Map([[keyGate, priorKeyGate], [cronGate, priorCronGate]])
    // Portal reads use a separate client-bound scope with zero staff permission groups.
    const portalReadScopeRow = 'server/utils/ai/marketing/readScope.ts\tpermissionGroups: [],\tordinary_user_behavior'
    expect(inventory.rows).toContain(portalReadScopeRow)
    // Vehicle search adds seven runtime-configuration reads. Reader grants, client scope,
    // signatures and consent remain independent; none registers a God mode bypass.
    const vehicleSearchGates = [
      'server/api/internal/reports/openai-ads-export.post.ts\trequireVehicleSearchGrant(process.env.VEHICLE_SEARCH_QA_READER_IDS, actor.actorUserId)\tunrelated_configuration',
      'server/api/internal/reports/vehicle-search-events.post.ts\tconst secret = process.env.VEHICLE_SEARCH_HMAC_SECRET\tprovider_infrastructure_availability',
      'server/utils/db.ts\tconst raw = process.env.VEHICLE_SEARCH_QA_DATABASE_URL\tprovider_infrastructure_availability',
      'server/utils/reporting/vehicleSearch/runtime.ts\tif (event.context.cloudflare || process.env.NODE_ENV !== \'development\'\tunrelated_configuration',
      'server/utils/reporting/vehicleSearch/runtime.ts\t|| process.env.VEHICLE_SEARCH_QA !== \'1\') {\tunrelated_configuration',
      'server/utils/reporting/vehicleSearch/runtime.ts\treturn readBinding(process.env.VEHICLE_SEARCH_QA_BINDING)\tprovider_infrastructure_availability',
      'server/utils/reporting/vehicleSearch/runtime.ts\treaders: process.env.VEHICLE_SEARCH_QA_READER_IDS,\tunrelated_configuration'
    ]
    for (const row of vehicleSearchGates) expect(inventory.rows).toContain(row)
    const historicalRows = inventory.rows.filter(row => row !== portalReadScopeRow).map(row => historicalGates.get(row) ?? row)
    const previousRows = historicalRows.filter(row => !folderAndBinGates.includes(row) && row !== importWriteGate && row !== ownerFeedGate && row !== ownerDealerFeedAdminGate && row !== previewFrameGate && !bannerReview.additions.includes(row) && !layerImportGates.includes(row) && row !== bannerAudioGate && row !== bannerAssetEditGate && !vehicleSearchGates.includes(row))
    expect(previousRows).toHaveLength(1870)
    expect(inventory.rows).toHaveLength(1897)
    expect(inventory.counts).toEqual({
      spend_authorization_hard_boundary: 4,
      fresh_role_grant_hard_boundary: 99,
      identity_tenant_hard_boundary: 155,
      provider_infrastructure_availability: 238,
      application_governance_bypass: 1634,
      ordinary_user_behavior: 330,
      unrelated_configuration: 436
    })
    // Removing the session KV shortcut removes four auth middleware rows:
    // cached identity read, cached role branch, cached auth assignment and cache
    // write role branch. Every staff identity now passes live validation; the
    // application-governance gates and their bypass classification are unchanged.
    // Website email adds fresh role-policy checks, with no bypass registration.
    // History, editor-session and provisioning now share these two SQL role
    // predicates. Six lexical rows become two; all three callers retain their
    // independent authority checks and none becomes a governance bypass.
    expect(inventory.rows).toContain('server/utils/pageStudio/authoritySql.ts\tAND owner.user_role NOT IN (\'viewer\', \'guest\')\tidentity_tenant_hard_boundary')
    expect(inventory.rows).toContain('server/utils/pageStudio/authoritySql.ts\tOR (owner.custom_role_id IS NULL AND staff_role.slug = owner.user_role::text AND staff_role.is_system = TRUE))\tidentity_tenant_hard_boundary')
    // Publication casts the PostgreSQL user_role enum to text before comparing
    // the role slug. The predicate, scope and classification remain unchanged.
    expect(inventory.rows).toContain('server/utils/pageStudio/releaseFeatureAuthority.ts\tOR (owner.custom_role_id IS NULL AND role.slug=owner.user_role::text AND role.is_system=TRUE))\tidentity_tenant_hard_boundary')
    expect(inventory.rows).toContain('server/utils/ai/marketing/reviewAuthority.ts\tif (!(ctx.permissionGroups ?? []).includes(\'ADMIN\') && !isMarketingManagementContext(ctx)) {\tordinary_user_behavior')
    expect(inventory.rows.filter(row => row.startsWith('server/utils/socialPublishing/mediaAssets.ts\t'))).toEqual([
      'server/utils/socialPublishing/mediaAssets.ts\tconst secret = typeof bound === \'string\' ? bound : (env && \'RENDER_LINK_SECRET\' in env ? null : process.env.RENDER_LINK_SECRET)\tprovider_infrastructure_availability'
    ])
    // Marketing management adds fresh role/client checks and delegates browser gates
    // to shared services. Email dispatch now reads request-bound provider config.
    // The classifier and owner bypass registrations remain unchanged; the reviewed
    // row diff is recorded in the marketing-management verification ledger.
    // Governance phase 4 read gate (reviewed; see the row-count note above). Excluded from the frozen
    // pre-existing digests below so those continue to prove nothing else moved.
    const changeHistoryGate = 'server/api/agency/clients/[id]/change-history.get.ts\tawait requirePermission(event, \'CLIENTS\')\tapplication_governance_bypass'
    expect(inventory.rows).toContain(changeHistoryGate)
    const canonicalMcpGate = 'server/utils/ai/marketing/departmentEmailOperations.ts\tif (!enabled(\'FIGFLOW_EDM_DRAFT_SAVES_ENABLED\', process.env.FIGFLOW_EDM_DRAFT_SAVES_ENABLED) || (selection && !enabled(\'FIGFLOW_EDM_LIBRARY_ENABLED\', process.env.FIGFLOW_EDM_LIBRARY_ENABLED))) refuse(\'Canonical email drafts are unavailable for this environment\', \'not_found\')\tapplication_governance_bypass'
    expect(inventory.rows).toContain(canonicalMcpGate)
    const editableCopyGates = new Set(['server/api/email/templates/[id]/editable-copy.post.ts\tconst user = input.save ? await requireWriteAccess(event) : await requireAuth(event)\tapplication_governance_bypass', 'server/api/email/templates/[id]/editable-copy.post.ts\tconst fresh = await requireWriteAccess(event)\tapplication_governance_bypass'])
    expect(createHash('sha256').update(previousRows.filter(row => row !== canonicalMcpGate && row !== changeHistoryGate && !editableCopyGates.has(row)).join('\n')).digest('hex')).toBe('5135af13b5cb00a074aa7abe7e6b82aff446820b9ad96684fd86621e985f3898')
    const campaignReadGate = 'server/utils/ai/marketing/departmentEmailOperations.ts\tif (!fresh.permissionGroups?.some(group => [\'ADMIN\', \'MANAGEMENT\'].includes(group))) refuse(\'Agency template access required\', \'forbidden\')\tordinary_user_behavior'
    expect(createHash('sha256').update(previousRows.filter(row => row !== campaignReadGate && row !== canonicalMcpGate && row !== changeHistoryGate && !editableCopyGates.has(row)).join('\n')).digest('hex')).toBe('6823174c9c4c345945510df91cb41f4d8dd7cf37656471221c2926ad9da6a939')
    // Pins the complete reviewed inventory, including the video funding boundaries.
    expect(createHash('sha256').update(previousRows.join('\n')).digest('hex')).toBe('57024038c87fcbe6d775987181303b04f5070f8477774e097e10f0def3c2bab2')
    expect(createHash('sha256').update(historicalRows.filter(row => !folderAndBinGates.includes(row) && row !== ownerDealerFeedAdminGate && row !== bannerAudioGate && row !== bannerAssetEditGate && !vehicleSearchGates.includes(row)).join('\n')).digest('hex')).toBe('981704e6bfc86e8b868de1159c2ddf091cbd0fc375b92d742b4d62b58dd7f522')
    expect(inventory.rows).toContain(
      'app/composables/usePageStudioLauncher.ts\tconst config = useRuntimeConfig()\tunrelated_configuration'
    )
    expect(CENTRAL_HELPER_BY_CLASS).toEqual({
      spend_authorization_hard_boundary: 'approved payer and budget policy; no God mode bypass',
      fresh_role_grant_hard_boundary: 'fresh active database role grant; no God mode bypass',
      identity_tenant_hard_boundary: 'unchanged independent scope helper',
      provider_infrastructure_availability: 'unchanged provider/configuration check',
      application_governance_bypass: 'canBypassApplicationControl / isApplicationCapabilityEnabled',
      ordinary_user_behavior: 'unchanged presentation/ordinary decision',
      unrelated_configuration: 'unchanged runtime configuration'
    })
    expect(TASK_3_GATE_ROUTING).toHaveLength(6)
  })

  it('preserves the normal application gate for non-owners', async () => {
    const event = { method: 'GET', context: { user: { id: '22222222-2222-4222-8222-222222222222' } } } as unknown as H3Event
    await expect(isApplicationCapabilityEnabled(event, false)).resolves.toBe(false)
  })

  it('evaluates asynchronous normal gates before applying active-owner authority', async () => {
    const normalGate = vi.fn().mockResolvedValue(true)
    const event = { method: 'GET', context: { user: { id: '22222222-2222-4222-8222-222222222222' } } } as unknown as H3Event
    await expect(isApplicationCapabilityEnabled(event, normalGate)).resolves.toBe(true)
    expect(normalGate).toHaveBeenCalledTimes(1)
  })

  it('enables a denied application gate for a freshly verified active owner read', async () => {
    const ownerId = '11111111-1111-4111-8111-111111111111'
    mockResolveGodModeAuthority.mockResolvedValue({
      active: true,
      actorUserId: ownerId,
      reason: 'active_owner',
      emergencyDisabled: false
    })
    const event = request('/api/crm/ai/status', 'GET', ownerId)
    seedGodModeRouteAuditState(event, {
      actorUserId: ownerId,
      correlationId: '33333333-3333-4333-8333-333333333333',
      sessionDigest: 'a'.repeat(64),
      routeOrTool: 'GET /api/crm/ai/status',
      emergencyDisabled: false
    })
    await expect(isApplicationCapabilityEnabled(event, false)).resolves.toBe(true)
  })

  it('keeps an unreviewed active-owner read feature gate unavailable', async () => {
    const ownerId = '11111111-1111-4111-8111-111111111111'
    mockResolveGodModeAuthority.mockResolvedValue({
      active: true,
      actorUserId: ownerId,
      reason: 'active_owner',
      emergencyDisabled: false
    })
    const event = request('/api/unreviewed/feature', 'GET', ownerId)
    seedGodModeRouteAuditState(event, {
      actorUserId: ownerId,
      correlationId: '44444444-4444-4444-8444-444444444444',
      sessionDigest: 'b'.repeat(64),
      routeOrTool: 'GET /api/unreviewed/feature',
      emergencyDisabled: false
    })

    await expect(isApplicationCapabilityEnabled(event, false)).resolves.toBe(false)
  })

  it('fails closed when code requests an uncoordinated mutation bypass', async () => {
    const ownerId = '11111111-1111-4111-8111-111111111111'
    mockResolveGodModeAuthority.mockResolvedValue({
      active: true,
      actorUserId: ownerId,
      reason: 'active_owner',
      emergencyDisabled: false
    })
    const event = request('/api/agency/clients', 'POST', ownerId)
    await expect(isApplicationCapabilityEnabled(event, false)).rejects.toMatchObject({
      statusCode: 503,
      statusMessage: 'God mode mutation coordination required'
    })
  })

  it('admits only an exact-route mutation with a prepared durable coordinator', async () => {
    const ownerId = '11111111-1111-4111-8111-111111111111'
    mockResolveGodModeAuthority.mockResolvedValue({
      active: true,
      actorUserId: ownerId,
      reason: 'active_owner',
      emergencyDisabled: false
    })
    const event = request('/api/agency/briefs/templates/template-1/mapping?retry=1', 'PUT', ownerId)
    seedGodModeRouteAuditState(event, {
      actorUserId: ownerId,
      correlationId: '33333333-3333-4333-8333-333333333333',
      sessionDigest: 'a'.repeat(64),
      routeOrTool: 'PUT /api/agency/briefs/templates/template-1/mapping',
      emergencyDisabled: false
    })
    const persistTerminal = vi.fn()
    const unregister = registerGodModeMutationFamily({
      family: 'brief-template-mapping',
      method: 'PUT',
      matchesPath: path => path === '/api/agency/briefs/templates/template-1/mapping',
      prepare: vi.fn().mockResolvedValue({
        strategy: 'task5-execution-ledger',
        prepared: true,
        persistTerminal
      })
    })

    await prepareRegisteredGodModeMutation(event)

    expect(getGodModeRouteAuditState(event)?.mutationCoordination?.strategy).toBe('task5-execution-ledger')
    await expect(isApplicationCapabilityEnabled(event, false)).resolves.toBe(true)
    unregister()
  })

  it('rejects a prepared mutation coordinator when mandatory attempt state is absent', async () => {
    const ownerId = '11111111-1111-4111-8111-111111111111'
    mockResolveGodModeAuthority.mockResolvedValue({
      active: true,
      actorUserId: ownerId,
      reason: 'active_owner',
      emergencyDisabled: false
    })
    const event = request('/api/agency/briefs/templates/template-2/mapping', 'PUT', ownerId)
    const unregister = registerGodModeMutationFamily({
      family: 'missing-attempt-state',
      method: 'PUT',
      matchesPath: path => path.endsWith('/template-2/mapping'),
      prepare: vi.fn().mockResolvedValue({
        strategy: 'task5-execution-ledger',
        prepared: true,
        persistTerminal: vi.fn()
      })
    })
    await expect(prepareRegisteredGodModeMutation(event))
      .rejects.toThrow('God mode route attempt required')

    await expect(isApplicationCapabilityEnabled(event, false)).resolves.toBe(true)
    unregister()
  })
})
