import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  listRegisteredGodModeMutationFamilies,
  listReviewedGodModeReadRoutes
} from '../../server/utils/godMode/featureGate'

const API_INVENTORY = {
  // Task5 adds client-scoped creator-info GET and machine-secret reconciliation POST.
  // Both retain downstream fresh authority; neither registers a God mode bypass.
  // Task4 adds eight authenticated Ads/GTM review routes, six mutations. Only the
  // three GTM mutation adapters contain the lexical user.role token; all eight
  // delegate to fresh scope/reviewer services. Direct transaction count stays 52;
  // service-owned claims do not create route-level God mode bypasses.
  // Task5 R2 adds one transaction to generic social PATCH for atomic edit/consent binding.
  // Page Studio publication now delegates its selected-tenant permission check
  // to requireAgencyPageStudioAccess; this lexical inventory counts inline gates.
  // Delegated permission gates do not register a God mode mutation bypass.
  // Draft history adds agency/portal GET and POST through scoped permission and
  // membership checks; no God mode bypass or mutation-family registration.
  // CMS connection adds four delegated scoped routes (two POSTs), without a bypass.
  // Version comparison GET adds a scoped PAGE_STUDIO_APPROVE read; no bypass.
  // Generated collection CRUD and explicit setup add 20 scoped routes (8 mutations).
  // Native helpers enforce scope and roles; none registers a God mode bypass.
  // CMS adoption, isolated CMS setup, and website staging add twelve routes
  // (six mutations), through native scoped helpers without a God mode bypass.
  // Agency and portal initial-staging ensure POSTs add two scoped mutations.
  // Both delegate current actor/site checks to handlePageStudioStaging;
  // neither registers a God mode bypass.
  // Checkpoint staging cron uses a machine secret and retained job authority;
  // it adds one POST without any God mode bypass or user-role gate.
  // Astro candidate POST delegates native publish permission, scoped site and
  // fresh login authority; it adds one mutation without a God mode bypass.
  // Native launch-status GET derives account/workspace scope and rechecks the original login; no bypass.
  // QR client picker adds one GET. Logo upload delegates to requireQrAccess,
  // which is outside this lexical inline-role pattern, so the inline count
  // falls by one. It retains authentication and the QR mutation audit wrapper.
  // Image generation and credits add 18 routes (six POSTs). Native helpers
  // enforce current scoped actor/billing authority; the payment webhook uses
  // verified Stripe signatures. None registers a God mode bypass.
  // Customer signup adds eight routes (five mutations), guarded by its own
  // feature flag, exact origin, verified customer session and workspace authority.
  // None accepts agency God mode or registers a mutation bypass.
  // Customer dashboard adds a native-session GET and origin-guarded preview POST.
  // Neither accepts God mode or customer-selected scope.
  // Customer recovery adds one native-cookie, exact-origin POST without a bypass.
  // Customer editor adds one native-cookie, origin-guarded handoff POST; no bypass.
  // Native/portal workspaces, media, forms and template history add 33 routes
  // (10 mutations). Separate audience adapters and fresh scope checks remain;
  // no new route registers a God mode bypass.
  // Invited CMS membership adds GET and PUT. Both require selected-tenant
  // PAGE_STUDIO_EDIT plus a fresh active agency-admin check; no God mode bypass.
  // Email templates add four portal AI routes (two POSTs), two portal field
  // GETs and two native-customer field GETs. Delegated current login, site,
  // role and model/allowance checks remain independent of God mode. Native
  // field reads retain the customer Forms feature flag and session adapter;
  // this inventory does not authorize or activate that runtime.
  // Restricted native CMS setup adds GET/POST through genuine native cookies,
  // immutable setup purpose, staging approval and exact-origin mutation gates.
  // Neither registers a God mode bypass or accepts caller scope.
  // News auto-posting adds three client-scoped agency routes (POST/GET/PUT)
  // and one machine-secret POST. POST/PUT use native role gates; PUT retains
  // account/client validation and a transaction. No mutation bypass is registered.
  // Newsroom handoff adds one fixed-target machine-secret POST, without a God mode bypass.
  // Invited portal publishing adds two production-only POSTs with original-login,
  // exact-site membership, domain and approval checks; no God mode bypass.
  // Customer launch status adds one read-only GET with current client/site membership.
  // It exposes no God mode bypass and performs no publication or domain mutation.
  // Invited customer candidate POST uses original-login publishing authority,
  // scoped approval and configured compiler bindings; no God mode bypass.
  // Native customer publication adds two POSTs using the native host-only cookie,
  // current owner/manager entitlement and verified-domain checks; no God mode bypass.
  // Native candidate POST retains its original native login and approved production
  // build, with an exact-release review grant. No God mode bypass.
  // Native plan GET/POST authenticate staff and recheck built-in platform authority
  // in the transaction. No customer self-grant or God mode bypass is registered.
  // Native transfer recovery adds one origin/session-guarded POST. Current owner,
  // exact site and retained transfer authority remain required; no God mode bypass.
  // Seven transfer routes add three mutations. Public verification bootstrap
  // adds one read; all retain genuine login and native authority with no bypass.
  // Native CMS runtime recovery adds one genuine operator-cookie POST; no God mode bypass.
  // Recovery adds GET status and two explicit operator POSTs (review and inspection).
  // Each delegates genuine cookie/role/origin checks; no God mode bypass.
  // Existing-source adoption adds four native-authenticated routes, two mutations; no bypass.
  // Immutable recovery review adds two explicit role/session-guarded POSTs; no bypass.
  // Recovery admission adds one explicit operator-cookie POST; no bypass.
  // Banner recovery adds six routes (five mutations) and eight explicit write
  // gates. Preset creation, design/reference generation, export retry and social
  // handoff retain client/project authority; none registers a mutation bypass.
  // Marketing staff MCP: internal/mcp tools.post and call.post no longer contain a
  // lexical role read; both now resolve fresh staff authority through
  // server/utils/ai/mcp/staffAuthority.ts after the service secret and signed
  // request claim. Their guard is stronger, not removed; no bypass is registered.
  // Task 3 delegated social review adds one public GET (content-pinned reviewed media; HMAC token,
  // owner, expiry and stored-ETag checks, no session or bypass). Request-approval, approve and reject
  // now commit their revision decision in one transaction for delegated/news posts (+3 transactional
  // guarded mutations); their role gates are unchanged and none registers a God mode bypass.
  // Marketing feed/social/lead routes delegate fresh authority to scoped services.
  // Their transaction services retain atomic writes; bulk budgets add a route transaction.
  // No route or God mode mutation bypass is added.
  // Banner viewer snapshots add one GET and one POST. Both call authorizedBannerSnapshot.
  // GET authenticates; POST requires write access in viewerSnapshot.ts, so the route
  // file itself is not an inline guarded mutation and calls no transaction().
  // Client projects recheck requireBannerClientAccess. Projects without a client
  // require the creator or fresh all-client Banner access. Stored project bytes are the
  // only snapshot body. Neither path is a reviewed read, a Task 5 target, or a
  // registered God mode mutation, so the write gate stays fail-closed.
  // Email template clients GET authenticates, then resolveEmailClientScope filters
  // the name query to assigned clients unless the caller already has agency scope.
  // Import POST is the one new inline guarded mutation: requireWriteAccess, then
  // resolveEmailWriteClientId. It has no transaction() call and registers no bypass.
  // Reviewed Banner additions: 12 routes, five mutations; strengthened existing
  // mutations bring nine inline guards and four transaction calls. Native access
  // remains mandatory; see the 2026-11-01 inventory evidence.
  // FigFlow adds five routes and three mutations with delegated fresh authority.
  // Legacy PATCH/DELETE retain requireWriteAccess in canonical handlers, moving
  // two inline guards out of route files. No transaction call or bypass is added.
  // The released FigFlow roundtrip POST adds one route/mutation after the five
  // draft endpoints. It retains session/origin and delegated fresh scope checks,
  // adding no inline guard/transaction count or God mode bypass.
  // 2026-11-02 authoring review adds 20 routes: 14 mutations, six inline
  // write gates. Delegated session/origin/publisher gates remain independent;
  // no mutation-family registration or inline transaction() is added.
  // M06 (7bcc64db3 + 6c55231e6) adds three review API routes, one POST.
  // All delegate genuine session and fresh scope/reviewer authority. The POST
  // also checks origin; no inline role/transaction count or bypass is added.
  // 2026-11-03 imported-email editable copy adds one POST (preview/save). Save
  // uses requireWriteAccess plus the source template's own client scope and the
  // existing receipt-bound import owner; no transaction() or bypass is added.
  // Page Studio catalogue adds three read-only audience adapters (agency,
  // portal and native customer). Fresh scoped authority remains delegated to
  // templateCatalogueHandler; no mutation route or God mode bypass is added.
  // Template registration, preview publication and three audience preview/use pairs
  // add eight delegated mutations with fresh scoped authority and no God mode bypass.
  // Since 0f91a358e: seven delegated Page Studio routes (three mutations),
  // ten storyboard routes (six write-guarded mutations), one secret-authenticated
  // render callback POST and one read-only Banner share image GET. Storyboard
  // references/revisions/apply/review use transaction coordination; planning
  // uses its external ledger. Resolve stays native. No inline transaction added.
  // Main 160f978fd adds six public Banner delivery routes: three HEAD aliases,
  // two GETs and one saved-artwork preparation POST. Capability-token checks
  // remain in loadPublicBannerShare; no inline role gate, transaction or bypass.
  // Fresh Finance/ADMIN and scoped invoice/expense delegates remain mandatory.
  // Explicitly count their helper calls; none registers a God mode bypass.
  // Native role skills and official documentation add six authenticated routes
  // (three mutations). ADMIN writes delegate fresh grants; documentation is a
  // bounded public-source read. No inline gate, transaction or bypass is added.
  // T10 adds two scoped reads and four guarded production writes; no authority bypass.
  // Audio import adds one write-access, project-scoped multipart write in the existing
  // media-upload God mode family; no authority bypass.
  // Ads governance adds one read-only GET (/api/agency/marketing/automation/governance).
  // Marketing alerts adds one cron POST (/api/cron/marketing-alerts) authenticated by the
  // machine cron secret, not a staff session; it is notify-only and registers no bypass.
  // Model Ops adds one admin/owner aggregate GET; it cannot dispatch a job or change its payer.
  // Eight released Banner preview/recovery routes plus MotorStack preparation.
  // Delegated scope and the fresh CREATIVE grant remain mandatory; no bypass.
  // TheBrief ZIP preparation adds one authenticated, write-guarded POST.
  // Prepare adds one write-access, project-scoped POST that saves a missing preview frame
  // (video/assets/[id]/thumbnail.post.ts) in its own God mode family; no authority bypass.
  // Banner folders have three scoped mutations for shared edits and personal pins.
  // Restoring a binned design adds one client-scoped mutation guarded by setDesignBinned.
  // Slide JPEG export adds one team-scoped Banner Studio GET.
  // Banner audio adds a project-scoped catalogue GET and an idempotent managed-asset POST.
  // Both use the shared write and project scope helper; the transaction lives in that service.
  // The thirteen dealer reporting GETs require portal analytics access. Mutation registrations are unchanged.
  // Website shoppers & attribution adds one dealer-scoped portal GET (analytics/first-party-activity.get.ts).
  // Signed DriveAgent receiver adds one machine-authenticated POST.
  // Dealer report phone calls add one dealer-scoped portal GET (analytics/google-call-metrics.get.ts).
  // Visual monthly report adds one dealer-scoped portal GET (analytics/client-report-audience.get.ts).
  // Campaign evidence adds a portal GET scoped by current analytics access and dealer ownership.
  // Catalog sync adds one POST authenticated by the cron secret. Catalog writes
  // run in the source service, with no inline user-role gate or God mode bypass.
  // Vehicle search adds one scoped GET and three private POST routes. Signed intake,
  // local operator grants and fresh scoped reads remain mandatory; no inline role
  // gate, route transaction or God mode bypass is added.
  totalRouteFiles: 2440,
  mutationRouteFiles: 1325,
  // Banner asset metadata now also checks write access and the asset’s client or owner.
  explicitlyGuardedMutationFiles: 441,
  guardedMutationFilesWithTransactionCall: 59
} as const

const EMAIL_TEMPLATE_ROUTE_ADDITIONS = {
  'server/api/portal/page-studio/customer/sites/[siteId]/email-templates/[audience]/fields.get.ts': 'customerFormsHandler(event, \'template-fields\', \'GET\')',
  'server/api/portal/page-studio/customer/sites/[siteId]/forms/[definitionId]/email-templates/[audience]/fields.get.ts': 'customerFormsHandler(event, \'template-fields\', \'GET\')',
  'server/api/portal/page-studio/sites/[siteId]/email-templates/[audience]/ai.get.ts': 'defineEventHandler(handleEmailTemplateAi)',
  'server/api/portal/page-studio/sites/[siteId]/email-templates/[audience]/ai.post.ts': 'defineEventHandler(handleEmailTemplateAi)',
  'server/api/portal/page-studio/sites/[siteId]/email-templates/[audience]/fields.get.ts': 'handleEmailTemplate(event, \'FIELDS\')',
  'server/api/portal/page-studio/sites/[siteId]/forms/[definitionId]/email-templates/[audience]/ai.get.ts': 'defineEventHandler(handleEmailTemplateAi)',
  'server/api/portal/page-studio/sites/[siteId]/forms/[definitionId]/email-templates/[audience]/ai.post.ts': 'defineEventHandler(handleEmailTemplateAi)',
  'server/api/portal/page-studio/sites/[siteId]/forms/[definitionId]/email-templates/[audience]/fields.get.ts': 'handleEmailTemplate(event, \'FIELDS\')'
} as const

const DEFERRED_MUTATION_FAMILIES = [{
  route: '/api/agency/briefs/templates/:id/mapping',
  file: 'server/api/agency/briefs/templates/[id]/mapping.put.ts',
  normalGate: 'requireRole(event, [\'admin\', \'project_manager\'])',
  independentScope: 'template lookup by route id; no tenant-bound predicate',
  auditStrategy: 'uncoordinated: no transaction-bound audit dependency or Task 5 ledger/outbox',
  decision: 'deny God-mode-only mutation bypass'
}] as const

function listApiFiles(root = 'server/api'): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name)
    if (entry.isDirectory()) return listApiFiles(path)
    return path.endsWith('.ts') ? [path] : []
  })
}

function mechanicalInventory() {
  const files = listApiFiles()
  const mutations = files.filter(file => /\.(post|put|patch|delete)\.ts$/.test(file))
  const guarded = mutations.filter(file => /(requireRole|requirePermission|requireWriteAccess|requireFreshCrmSearchAdmin|isReadOnlyRole|user\.role|roleHasPermission|assertFinancePermission|assertPermissionGrant|requireInvoiceAccess|hasExpenseFinancePermission|assertExpenseOwnWritePermission)/.test(readFileSync(file, 'utf8')))
  const transactional = guarded.filter(file => /\btransaction\s*\(/.test(readFileSync(file, 'utf8')))
  return {
    totalRouteFiles: files.length,
    mutationRouteFiles: mutations.length,
    explicitlyGuardedMutationFiles: guarded.length,
    guardedMutationFilesWithTransactionCall: transactional.length
  }
}

describe('God mode route isolation inventory', () => {
  it('records the full mechanical API and mutation inventory reviewed before implementation', () => {
    expect(mechanicalInventory()).toEqual(API_INVENTORY)
    expect(API_INVENTORY).toEqual({
      // T10 adds two scoped reads and four guarded production writes; no authority bypass.
  // Governance phase 4 adds one client-scoped read (clients/[id]/change-history.get.ts).
      // Marketing alerts adds one cron-secret POST; no authority bypass.
      // Import image as layers adds a guarded POST and a GET and retires the unguarded decompose POST.
      // Website shoppers & attribution adds one dealer-scoped portal GET; no mutation.
      // Dealer report phone calls add one dealer-scoped portal GET; no mutation.
      // Visual monthly report adds one dealer-scoped portal GET; no mutation.
      // Catalog sync adds one cron-secret POST with service-owned writes.
      // Vehicle search adds four routes, three mutations, with no inline guard or transaction.
      totalRouteFiles: 2440,
      mutationRouteFiles: 1325,
      explicitlyGuardedMutationFiles: 441,
      guardedMutationFilesWithTransactionCall: 59
    })
  })

  it('retains fresh Finance and ADMIN grants outside God mode governance bypasses', () => {
    const finance = readFileSync('server/middleware/finance.ts', 'utf8')
    expect(finance).toContain('await assertFinancePermission(event, user.id,')
    expect(finance).toContain('isFinanceReadMachineRequest(event)')
    expect(finance).not.toMatch(/canBypassApplicationControl|registerGodModeMutationFamily/)
    for (const file of ['server/api/admin/roles/[id].put.ts', 'server/api/auth/users/[id]/role.patch.ts']) {
      const source = readFileSync(file, 'utf8')
      expect(source).toContain('await assertPermissionGrant(event, currentUser.id, \'ADMIN\', true)')
      expect(source).not.toMatch(/canBypassApplicationControl|registerGodModeMutationFamily/)
    }
    for (const file of ['server/api/agency/invoices/index.post.ts', 'server/api/agency/invoices/[id].put.ts']) {
      expect(readFileSync(file, 'utf8')).toContain('await requireInvoiceAccess(event, true)')
    }
  })

  it('pins the three M06 review routes to independent session, scope and mutation gates', () => {
    const routes = [
      'server/api/email/review/[kind]/[id].get.ts',
      'server/api/email/review/[kind]/[id]/commands.post.ts',
      'server/api/email/review/operations/[operationId].get.ts'
    ]
    expect(routes.filter(file => /\.post\.ts$/.test(file))).toHaveLength(1)
    for (const file of routes) {
      const source = readFileSync(file, 'utf8')
      expect(source).toContain('const session = await requireReviewSession(event)')
      expect(source).toContain('reviewWorkflowEnabled(event)')
      expect(source).toContain('reviewAuthorizer(session)')
      expect(source).not.toMatch(/registerGodModeMutationFamily|canBypassApplicationControl/)
    }
    const command = readFileSync(routes[1]!, 'utf8')
    expect(command).toContain('assertDesignMutationRequest(event, reviewEnv(event).FIGFLOW_EDM_APP_ORIGIN)')
    expect(command).toContain('runReviewCommand(')
    const boundary = readFileSync('server/utils/email-marketing/reviewHttp.ts', 'utf8')
    expect(boundary).toContain('await validateSession(token)')
    expect(boundary).toContain('if (authority === \'review\') return assertFreshDesignPublisher(session.token, session.userId, clientId)')
    expect(boundary).toContain('assertFreshDesignAccess(')
    // The signed public view is a server/routes endpoint, outside API counts.
    const publicView = readFileSync('server/routes/email/view.get.ts', 'utf8')
    expect(publicView).toContain('verifyWebVersionRequest(')
    expect(publicView).toContain('webVersionAvailable(')
  })

  it('pins all twenty-one authoring additions to scoped authentication without a God mode bypass', () => {
    const additions: Record<string, string[]> = {
      'server/api/agency/email/conditions/[id].delete.ts': ['await requireWriteAccess(event)', 'await assertEmailClientAccess(event, user,'],
      'server/api/agency/email/conditions/[id].patch.ts': ['await requireWriteAccess(event)', 'await assertEmailClientAccess(event, user,'],
      'server/api/agency/email/conditions/index.get.ts': ['await requireAuth(event)', 'await assertEmailClientAccess(event, user,'],
      'server/api/agency/email/conditions/index.post.ts': ['await requireWriteAccess(event)', 'await assertEmailClientAccess(event, user,'],
      'server/api/agency/email/merge-tags/[id].delete.ts': ['await requireWriteAccess(event)', 'await assertEmailClientAccess(event, user,'],
      'server/api/agency/email/merge-tags/[id].patch.ts': ['await requireWriteAccess(event)', 'await assertEmailClientAccess(event, user,'],
      'server/api/agency/email/merge-tags/index.get.ts': ['await requireAuth(event)', 'await assertEmailClientAccess(event, user,'],
      'server/api/agency/email/merge-tags/index.post.ts': ['await requireWriteAccess(event)', 'await assertEmailClientAccess(event, user,'],
      'server/api/email/design/campaigns.post.ts': ['await designCampaignSession(event, true)'],
      'server/api/email/design/assets/publish.post.ts': ['await designLibrarySession(event, true)'],
      'server/api/email/design/conditions.get.ts': ['await validateSession(token)', 'assertFreshDesignAccess(', 'env.FIGFLOW_EDM_DRAFT_SAVES_ENABLED !== \'true\'', 'env.FIGFLOW_EDM_DESIGNER_ENABLED !== \'true\''],
      'server/api/email/design/conditions.post.ts': ['await validateSession(token)', 'assertFreshDesignAccess(', 'env.FIGFLOW_EDM_DRAFT_SAVES_ENABLED !== \'true\'', 'env.FIGFLOW_EDM_DESIGNER_ENABLED !== \'true\'', 'assertDesignMutationRequest(event, env.FIGFLOW_EDM_APP_ORIGIN)'],
      'server/api/email/design/designer.post.ts': ['await validateSession(token)', 'assertFreshDesignAccess(', 'env.FIGFLOW_EDM_DRAFT_SAVES_ENABLED !== \'true\'', 'const gate = designerGate(env)', '!gate.template', 'assertDesignMutationRequest(event, env.FIGFLOW_EDM_APP_ORIGIN)'],
      'server/api/email/design/drafts/[id]/brand.get.ts': ['await designBrandSession(event, false)'],
      'server/api/email/design/drafts/[id]/brand.post.ts': ['await designBrandSession(event, true)'],
      'server/api/email/design/drafts/[id]/locks.post.ts': ['await designBrandSession(event, true)'],
      'server/api/email/design/history.post.ts': ['await designLibrarySession(event, true)'],
      'server/api/email/design/modules.post.ts': ['await designLibrarySession(event, true)'],
      'server/api/email/design/modules/[moduleId]/[revisionId].get.ts': ['await designLibrarySession(event, false)'],
      'server/api/email/design/templates.post.ts': ['await designLibrarySession(event, true, \'publish-template\')'],
      'server/api/email/design/templates/[templateId]/[revisionId].get.ts': ['await designLibrarySession(event, false)']
    }
    expect(Object.keys(additions)).toHaveLength(21)
    expect(Object.keys(additions).filter(file => /\.(post|put|patch|delete)\.ts$/.test(file))).toHaveLength(15)
    for (const [file, gates] of Object.entries(additions)) {
      const source = readFileSync(file, 'utf8')
      for (const gate of gates) expect(source, file).toContain(gate)
      expect(source, file).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    }
    // Both delegated session owners derive genuine tokens and fresh authority;
    // publication requires agency ADMIN/MANAGEMENT together with CREATIVE.
    for (const owner of ['designLibraryHttp', 'designBrandHttp']) {
      const source = readFileSync(`server/utils/email-marketing/${owner}.ts`, 'utf8')
      for (const gate of ['await validateSession(token)', 'assertDesignMutationRequest(event, env.FIGFLOW_EDM_APP_ORIGIN)', 'assertFreshDesignAccess(token, user.id, scope,', 'assertFreshDesignPublisher(token, user.id, scope)']) expect(source).toContain(gate)
      expect(source).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    }
    const access = readFileSync('server/utils/email-marketing/designAccess.ts', 'utf8')
    expect(access).toContain('if (publisher && (!agency || !groups.includes(\'CREATIVE\'))) return deny()')
    expect(access).toContain('if (!user || user.id !== actorId)')
    // Existing legacy module mutations gained fresh publisher checks without
    // moving or removing their existing inline write and client-scope gates.
    for (const route of ['index.post.ts', '[id].patch.ts', '[id].delete.ts']) {
      const source = readFileSync(`server/api/agency/email/modules/${route}`, 'utf8')
      expect(source).toContain('await requireWriteAccess(event)')
      expect(source).toContain('await assertFreshLegacyModulePublisher(event, user.id,')
    }
    const publisher = readFileSync('server/utils/email-marketing/designModulePublisher.ts', 'utf8')
    expect(publisher).toContain('await assertFreshDesignPublisher(token, actorId, storedScope)')
    expect(publisher).toContain('if (!token) throw createError({ statusCode: 401, statusMessage: \'design_session_invalid\' })')
  })

  it('pins template-only admission separately from campaign and global authoring authority', () => {
    // This lexical inventory complements the real route/executor refusal tests
    // in designTemplateGate; template admission must not become a global bypass.
    const helper = readFileSync('server/utils/email-marketing/designerGate.ts', 'utf8')
    expect(helper).toContain('const campaign = env.FIGFLOW_EDM_DESIGNER_ENABLED === \'true\'')
    expect(helper).toContain('template: campaign || env.FIGFLOW_EDM_TEMPLATE_DESIGNER_ENABLED === \'true\'')
    expect(helper).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily|canBypassApplicationControl/)
    for (const route of ['designer', 'roundtrip']) {
      const source = readFileSync(`server/api/email/design/${route}.post.ts`, 'utf8')
      expect(source).toContain('import { designerGate } from \'~~/server/utils/email-marketing/designerGate\'')
      expect(source).toContain('const gate = designerGate(env)')
      expect(source).toContain('assertCampaignNativeEnabled: () => {')
      expect(source).toContain('if (!gate.campaign) throw createError({ statusCode: 404, statusMessage: \'not_found\' })')
      expect(source).toContain('await validateSession(token)')
      expect(source).toContain('assertFreshDesignAccess(token, user.id,')
      expect(source).toContain('assertDesignMutationRequest(event, env.FIGFLOW_EDM_APP_ORIGIN)')
      expect(source).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily|canBypassApplicationControl/)
    }
    const lookup = readFileSync('server/api/email/design/roundtrip.post.ts', 'utf8')
    expect(lookup).toContain('result.owner?.kind === \'campaign\' ? gate.campaign : gate.template')
    expect(lookup).toContain('result.owner?.kind === \'campaign\' && result.mutable && gate.campaign')
    expect(lookup).toContain('const libraryAvailable = gate.campaign && available && result.draft?.state === \'structured\'')
    const handoffs = readFileSync('server/utils/email-marketing/designHandoffs.ts', 'utf8')
    expect(handoffs).toContain('assertCampaignNativeEnabled(): void')
    expect(handoffs).not.toMatch(/assertCampaignNativeEnabled\?\(|assertCampaignNativeEnabled\?\.\(/)
    expect(handoffs).toContain('getHandoffDraft(db, row.document_id, authorizeWrite, authority.assertCampaignNativeEnabled)')
  })

  it('keeps agency-wide video cost reporting behind its existing admin role and outside bypass routes', () => {
    const file = 'server/api/admin/ai/model-ops/video-costs.get.ts'
    const source = readFileSync(file, 'utf8')
    const gate = source.indexOf("await requireRole(event, ['admin', 'owner'])")
    expect(gate).toBeGreaterThan(-1)
    expect(source.indexOf('return queryRows', gate)).toBeGreaterThan(gate)
    expect(source).toContain('GROUP BY j.payer, j.tenant_id, c.name')
    expect(source).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    expect(listReviewedGodModeReadRoutes().some(route => route.file === file)).toBe(false)
  })

  it('pins FigFlow route additions and relocated legacy guards to canonical authority', () => {
    const additions = [
      'server/api/email/design/[...path].ts',
      'server/api/email/design/drafts/[id].get.ts',
      'server/api/email/design/drafts/[id].patch.ts',
      'server/api/email/design/drafts/[id]/metadata.patch.ts',
      'server/api/email/design/drafts/initialize.post.ts'
    ] as const
    const files = listApiFiles()
    expect(additions).toHaveLength(5)
    for (const file of additions) {
      expect(files).toContain(file)
      expect(readFileSync(file, 'utf8')).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    }
    const mutations = additions.filter(file => /\.(post|patch)\.ts$/.test(file))
    expect(mutations).toEqual([
      'server/api/email/design/drafts/[id].patch.ts',
      'server/api/email/design/drafts/[id]/metadata.patch.ts',
      'server/api/email/design/drafts/initialize.post.ts'
    ])
    for (const file of mutations) {
      const source = readFileSync(file, 'utf8')
      expect(source).toContain('assertDesignMutationRequest(')
      expect(source).toContain('assertFreshDesignAccess(')
      expect(source).toContain('await validateSession(token)')
      expect(source).not.toMatch(/\btransaction\s*\(/)
    }
    const read = readFileSync('server/api/email/design/drafts/[id].get.ts', 'utf8')
    expect(read).toContain('await validateSession(token)')
    expect(read).toContain('assertFreshDesignAccess(token, user.id, clientId, \'read\')')

    const legacy = {
      'server/api/email/templates/[id].patch.ts': {
        handler: 'server/utils/email-marketing/templateUpdateHandler.ts',
        scope: ['resolveEmailClientScope(event, user)', 'assertEmailClientIdInScope(scope, existing.client_id)']
      },
      'server/api/email/templates/[id].delete.ts': {
        handler: 'server/utils/email-marketing/templateDeleteHandler.ts',
        scope: ['assertEmailClientAccess(event, user, existing.client_id)']
      }
    } as const
    for (const [route, { handler, scope }] of Object.entries(legacy)) {
      expect(readFileSync(route, 'utf8').trim()).toBe(`export { default } from '~~/${handler.slice(0, -3)}'`)
      const source = readFileSync(handler, 'utf8')
      expect(source).toContain('const user = await requireWriteAccess(event)')
      for (const check of scope) expect(source).toContain(check)
      expect(source).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    }
  })

  it('pins released Banner route inventory to native scope and read-only share boundaries', () => {
    const review = JSON.parse(readFileSync('docs/runbooks/thebrief-ci-inventory-review-20261101.json', 'utf8')) as { newRoutes: Record<string, string[]> }
    expect(Object.keys(review.newRoutes)).toHaveLength(12)
    for (const [file, gates] of Object.entries(review.newRoutes)) {
      const source = readFileSync(file, 'utf8')
      // The public adapter now delegates the same token, expiry and lookup gates.
      let gateSource = source
      if (file === 'server/api/public/banner-share/[token].get.ts') {
        expect(source).toContain('import { loadPublicBannerShare } from \'~~/server/utils/banner/publicShare\'')
        expect(source).toContain('const share = await loadPublicBannerShare(event)')
        expect(source).toContain('await publicBannerShareVideos(share, getRouterParam(event, \'token\')!)')
        expect(source.indexOf('await loadPublicBannerShare(event)')).toBeLessThan(source.indexOf('await publicBannerShareVideos('))
        gateSource = readFileSync('server/utils/banner/publicShare.ts', 'utf8')
      }
      const currentGates: Record<string, string[]> = {
        'server/api/agency/banner-studio/folders/index.get.ts': ['await requireAuth(event)', 'const allClients = await hasAllBannerClientAccess(user)', '!allClients && !hasBannerClientPermission(user)'],
        'server/api/agency/banner-studio/projects/[id]/folder.patch.ts': ['await requireWriteAccess(event)', 'await requireBannerClientAccess(event, project.client_id)', 'AND ${ACTIVE_PROJECT_CLIENT_SQL}'],
        'server/api/agency/banner-studio/projects/[id]/thebrief-refresh.patch.ts': ['await requireWriteAccess(event)', 'await requireBannerClientAccess(event, input.clientId)', 'transaction(db => refreshTheBriefDraft']
      }
      if (file === 'server/api/agency/banner-studio/motorstack/creative-catalog.get.ts') {
        expect(source).toContain('await getMotorstackCreativeCatalog(event, input.data)')
        gateSource += readFileSync('server/utils/banner/motorstackCreativeCatalog.ts', 'utf8')
      }
      for (const gate of currentGates[file] || gates) expect(gateSource).toContain(gate)
      expect(source).not.toContain('registerGodModeMutationFamily')
      expect(gateSource).not.toContain('registerGodModeMutationFamily')
    }
  })

  it('pins public Banner video routes to saved-artwork capability checks', () => {
    const aliases = {
      'server/api/public/banner-assets/[token].head.ts': './[token].get',
      'server/api/public/banner-share/[token]/video.head.ts': './video.get',
      'server/api/public/banner-share/[token]/videos.head.ts': './videos.get'
    }
    for (const [file, target] of Object.entries(aliases)) {
      expect(readFileSync(file, 'utf8')).toContain(`export { default } from '${target}'`)
    }
    for (const [file, handler] of [['video.get.ts', 'bannerShareVideo'], ['videos.get.ts', 'bannerShareVideos']]) {
      const source = readFileSync(`server/api/public/banner-share/[token]/${file}`, 'utf8')
      expect(source).toContain(`import { ${handler} } from '~~/server/utils/banner/shareVideo'`)
      expect(source).toContain(`defineEventHandler(${handler})`)
    }
    const mutation = readFileSync('server/api/public/banner-share/[token]/videos.post.ts', 'utf8')
    expect(mutation).toContain('return prepareBannerShareVideo(event, body.formatKey, body.retry === true)')
    const service = readFileSync('server/utils/banner/shareVideo.ts', 'utf8')
    expect(service).toContain('const share = await loadPublicBannerShare(event, token)')
    expect(service).toContain('const share = await (access ? access.load() : loadPublicBannerShare(event))')
    expect(service).toContain('const load = access?.load || (() => loadPublicBannerShare(event, token))')
    expect(service).toContain('const share = await load()')
    expect(service).toContain('plan.key === formatKey && plan.revision === revision')
    expect(service).toContain('await enforceRateLimit(event, { key: `banner-share-video:${share.project.id}`, limit: 10, windowSeconds: 600, failureMode: \'closed\' })')
    expect(service).toContain('markDispatched: async () => {\n    await load()')
    for (const source of [mutation, service]) expect(source).not.toContain('registerGodModeMutationFamily')
  })

  it('pins Task5 creator reads and reconciliation to existing authority boundaries', () => {
    const creator = readFileSync('server/api/agency/social/publishing/accounts/[id]/creator-info.get.ts', 'utf8')
    expect(creator).toContain('await requireFreshSocialClientAccess(event, clientId)')
    expect(creator).toContain('WHERE id=$1 AND client_id=$2')
    expect(creator.indexOf('await requireFreshSocialClientAccess')).toBeLessThan(creator.indexOf('await queryOneFresh'))
    const cron = readFileSync('server/api/cron/reconcile-social-posts.post.ts', 'utf8')
    expect(cron).toContain('requireSocialCronAuth(event)')
    const service = readFileSync('server/utils/socialPublishing/reconciliation.ts', 'utf8')
    expect(service).toContain('await assertMarketingCapabilityAtBoundary(')
    expect(service).toContain('await requireIndependentMarketingReviewer(')
    expect(creator + cron).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
  })

  it('pins all eight marketing review adapters to authentication and their fresh authority services', () => {
    const expected = {
      'google-ads/index.get.ts': 'listGoogleAdsReviewPlans(event, user.id)',
      'google-ads/[id]/approve.post.ts': 'reviewGoogleAdsPlan(event, user.id,',
      'google-ads/[id]/reject.post.ts': 'reviewGoogleAdsPlan(event, user.id,',
      'google-ads/[id]/execute.post.ts': 'executeReviewedGoogleAdsPlan(event, user.id,',
      'gtm/index.get.ts': 'listGtmReviewProposals(',
      'gtm/[id]/approve.post.ts': 'reviewGtmChangeProposal(',
      'gtm/[id]/reject.post.ts': 'reviewGtmChangeProposal(',
      'gtm/[id]/execute.post.ts': 'executeApprovedGtmProposal('
    }
    const base = 'server/api/agency/marketing/reviews/'
    expect(listApiFiles().filter(file => file.startsWith(base)).sort()).toEqual(Object.keys(expected).map(file => base + file).sort())
    for (const [file, service] of Object.entries(expected)) {
      const source = readFileSync(base + file, 'utf8')
      expect(source).toContain('await requireAuth(event)')
      expect(source).toContain(service)
      expect(source).not.toContain('registerGodModeMutationFamily')
    }
    for (const service of ['server/utils/googleAds/staffReview.ts', 'server/utils/tracking/gtmProposals.ts']) {
      const source = readFileSync(service, 'utf8')
      expect(source).toContain('requireIndependentMarketingReviewer(')
      expect(source).toContain('assertMarketingCapabilityAtBoundary(')
    }
  })

  it('pins transfer and verification bootstrap routes to native authority without a bypass', () => {
    const routes = {
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId]/recovery/admission.post.ts': 'handleTransferOperatorHttp(event, \'POST\', \'recovery-admission\')',
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId]/recovery/review.post.ts': 'handleTransferOperatorHttp(event, \'POST\', \'recovery-review\')',
      'server/api/portal/page-studio/customer/sites/[siteId]/transfer-requests/[requestId]/recovery/review.post.ts': 'handleTransferReviewOwnerHttp(event)',
      'server/api/agency/page-studio/sites/[siteId]/adoption-grant.get.ts': 'handleTransferOperatorHttp(event, \'GET\', \'adoption-grant\')',
      'server/api/agency/page-studio/sites/[siteId]/adoption-grant.post.ts': 'handleTransferOperatorHttp(event, \'POST\', \'adoption-grant\')',
      'server/api/portal/page-studio/customer/cms-adoption/[grantId].get.ts': 'handleCustomerAdoptionHttp(event, \'GET\')',
      'server/api/portal/page-studio/customer/cms-adoption/[grantId].post.ts': 'handleCustomerAdoptionHttp(event, \'POST\')',
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId]/recovery.get.ts': 'handleTransferOperatorHttp(event, \'GET\', \'recovery\')',
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId]/recovery.post.ts': 'handleTransferOperatorHttp(event, \'POST\', \'recovery\')',
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId]/recovery/inspect.post.ts': 'handleTransferOperatorHttp(event, \'POST\', \'recovery-inspect\')',
      'server/api/agency/page-studio/sites/[siteId]/cms-runtime-recovery/[requestId].post.ts': 'handleTransferOperatorHttp(event, \'POST\', \'runtime-recovery\')',
      'server/api/agency/page-studio/transfer-requests.get.ts': 'handleTransferOperatorHttp(event, \'GET\', \'list\')',
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId].get.ts': 'handleTransferOperatorHttp(event, \'GET\', \'request\')',
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId].post.ts': 'handleTransferOperatorHttp(event, \'POST\', \'request\')',
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId]/workflow.get.ts': 'handleTransferOperatorHttp(event, \'GET\', \'workflow\')',
      'server/api/agency/page-studio/sites/[siteId]/transfer-requests/[requestId]/workflow.post.ts': 'handleTransferOperatorHttp(event, \'POST\', \'workflow\')',
      'server/api/portal/page-studio/customer/sites/[siteId]/transfer-request.get.ts': 'handleTransferOwnerHttp(event, \'GET\')',
      'server/api/portal/page-studio/customer/sites/[siteId]/transfer-request.post.ts': 'handleTransferOwnerHttp(event, \'POST\')',
      'server/api/agency/page-studio/session-verification-key.get.ts': 'eventHandler(handleSessionVerificationKey)'
    }
    for (const [file, handler] of Object.entries(routes)) {
      const source = readFileSync(file, 'utf8')
      expect(source).toContain(handler)
      expect(source).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    }
    const transfer = readFileSync('server/utils/pageStudio/transferControlsHttp.ts', 'utf8')
    expect(transfer).toContain('await requireCustomerPlanOperator(db, user.id)')
    expect(transfer).toContain('resolvePageStudioLoginSession(db, event, \'agency\', user.id)')
    expect(transfer).toContain('await readCustomerSession(token, transactionWithoutRetry)')
    const bootstrap = readFileSync('server/utils/pageStudio/sessionVerificationKeyHttp.ts', 'utf8')
    expect(bootstrap).toContain('await requireCustomerPlanOperator(db, user.id)')
    expect(bootstrap).toContain('resolvePageStudioLoginSession(db, event, \'agency\', user.id)')
    expect(bootstrap).toContain('return await transactionWithoutRetry(async (db) =>')
    expect(bootstrap).not.toMatch(/resolvePageStudioSessionEnvironment|PAGE_STUDIO_SESSION_PRIVATE_KEY|bindPageStudioLoginSession|isApplicationCapabilityEnabled/)
    expect(listReviewedGodModeReadRoutes().some(route => route.path === '/api/agency/page-studio/session-verification-key')).toBe(false)
  })

  it('pins news auto-posting to independent client scope and machine-secret authority', () => {
    const directory = 'server/api/agency/social/publishing/news-autopost/'
    const sources = ['index.get.ts', 'index.put.ts', 'check.post.ts']
      .map(file => readFileSync(directory + file, 'utf8'))
    for (const source of sources) expect(source).toContain('await requireSocialClientAccess(event,')
    expect(sources[1]).toContain('await requireRole(event, PERMISSIONS.MANAGEMENT)')
    expect(sources[1]).toContain('return transaction(async (db) =>')
    expect(sources[1]).toContain('WHERE id=$1 AND client_id=$2')
    expect(sources[2]).toContain('await requireRole(event, PERMISSIONS.CREATIVE)')
    expect(readFileSync('server/api/cron/replenish-social-news.post.ts', 'utf8'))
      .toContain('requireSocialCronAuth(event)')
  })

  it('pins the added email-template routes to their separate native authority adapters', () => {
    const routes = listApiFiles().filter(file => /\/email-templates\/\[audience\]\/(?:ai|fields)\.(?:get|post)\.ts$/.test(file)).sort()
    expect(routes).toEqual(Object.keys(EMAIL_TEMPLATE_ROUTE_ADDITIONS).sort())
    for (const [file, handler] of Object.entries(EMAIL_TEMPLATE_ROUTE_ADDITIONS)) {
      expect(readFileSync(file, 'utf8')).toContain(handler)
    }
  })

  it('classifies each reviewed read route by exact method, gate, scope, and terminal strategy', () => {
    expect(listReviewedGodModeReadRoutes()).toEqual([
      {
        method: 'GET',
        path: '/api/agency/operations/queue-health',
        file: 'server/api/agency/operations/queue-health.get.ts',
        bypassedGate: 'permission',
        independentScope: 'agency-global authenticated staff operations telemetry',
        mutationClass: 'read-only',
        terminalStrategy: 'route attempt plus DB terminal with strict queue fallback'
      },
      {
        method: 'GET',
        path: '/api/crm/ai/status',
        file: 'server/api/crm/ai/status.get.ts',
        bypassedGate: 'feature_flag',
        independentScope: 'agency-global authenticated staff status',
        mutationClass: 'read-only',
        terminalStrategy: 'route attempt plus DB terminal with strict queue fallback'
      }
    ])

    const [permissionRoute, featureRoute] = listReviewedGodModeReadRoutes()
    expect(readFileSync(permissionRoute!.file, 'utf8')).toContain('requirePermission(event, \'ADMIN\')')
    expect(readFileSync(featureRoute!.file, 'utf8')).toContain('isApplicationCapabilityEnabled(event, isCrmAiEnabled)')
  })

  it('keeps every mutation lacking independent scope and durable terminal coordination unreachable', () => {
    expect(listRegisteredGodModeMutationFamilies()).toEqual([])
    expect(DEFERRED_MUTATION_FAMILIES).toEqual([
      expect.objectContaining({
        file: 'server/api/agency/briefs/templates/[id]/mapping.put.ts',
        decision: 'deny God-mode-only mutation bypass'
      })
    ])
  })

  it('has no production mutation registration and exactly one reviewed feature-gate consumer', () => {
    const files = listApiFiles()
    const mutationRegistrations = files.filter(file => readFileSync(file, 'utf8').includes('registerGodModeMutationFamily('))
    const featureConsumers = files.filter(file => readFileSync(file, 'utf8').includes('isApplicationCapabilityEnabled('))

    expect(mutationRegistrations).toEqual([])
    expect(featureConsumers).toEqual(['server/api/crm/ai/status.get.ts'])
  })

  it('pins banner snapshots and email template import to independent scope without a God mode bypass', () => {
    const routes = {
      'server/api/agency/banner-studio/projects/[id]/snapshot.get.ts': 'await authorizedBannerSnapshot(event)',
      'server/api/agency/banner-studio/projects/[id]/snapshot.post.ts': 'await authorizedBannerSnapshot(event, true)',
      'server/api/email/template-clients.get.ts': 'await resolveEmailClientScope(event, user)',
      'server/api/email/templates/import.post.ts': 'await resolveEmailWriteClientId(event, user, input.client_id ?? null)',
      'server/api/email/templates/[id]/editable-copy.post.ts': 'await assertEmailClientAccess(event, user, source.client_id)'
    }
    for (const [file, authority] of Object.entries(routes)) {
      const source = readFileSync(file, 'utf8')
      expect(source).toContain(authority)
      expect(source).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    }
    expect(readFileSync('server/api/email/template-clients.get.ts', 'utf8')).toContain('await requireAuth(event)')
    expect(readFileSync('server/api/email/templates/import.post.ts', 'utf8')).toContain('await requireWriteAccess(event)')
    const editableCopy = readFileSync('server/api/email/templates/[id]/editable-copy.post.ts', 'utf8')
    expect(editableCopy).toContain('const user = input.save ? await requireWriteAccess(event) : await requireAuth(event)')
    expect(editableCopy).toContain('const clientId = await resolveEmailWriteClientId(event, user, source.client_id)')
    expect(editableCopy).toContain('await saveImportedTemplate(')
    const snapshot = readFileSync('server/utils/banner/viewerSnapshot.ts', 'utf8')
    expect(snapshot).toContain('const user = write ? await requireWriteAccess(event) : await requireAuth(event)')
    expect(snapshot).toContain('if (project.clientId) await requireBannerClientAccess(event, project.clientId)')
    expect(snapshot).toContain('project.createdBy !== user.id && !await hasAllBannerClientAccess(user)')
    expect(snapshot).not.toMatch(/isApplicationCapabilityEnabled|registerGodModeMutationFamily/)
    const reviewed = listReviewedGodModeReadRoutes().map(route => route.file)
    for (const file of Object.keys(routes)) expect(reviewed).not.toContain(file)
  })

  it('pins the current Banner preview and MotorStack preparation routes to native authority', () => {
    const review = JSON.parse(readFileSync('docs/runbooks/motorstack-ci-inventory-review-20261123.json', 'utf8')) as { newRoutes: Record<string, string[]> }
    expect(Object.keys(review.newRoutes)).toHaveLength(9)
    for (const [file, gates] of Object.entries(review.newRoutes)) {
      const source = readFileSync(file, 'utf8')
      for (const gate of gates) expect(source).toContain(gate)
      expect(source).not.toContain('registerGodModeMutationFamily')
    }
    expect(readFileSync('server/utils/banner/teamPreview.ts', 'utf8')).toContain('await authorizedBannerSnapshot(event, false, projectId)')
    expect(readFileSync('server/api/agency/banner-studio/export-gif.post.ts', 'utf8')).toContain('await teamBannerPreviewAccess(event, projectId).load()')
    expect(readFileSync('server/utils/banner/proofVideo.ts', 'utf8')).toContain('const actor = await requireWriteAccess(event)')
    const access = readFileSync('server/utils/banner/clientAccess.ts', 'utf8')
    expect(access).toContain("rpg.permission_group = 'CREATIVE'")
    expect(access).toContain('tm.is_active = TRUE')
    expect(access).not.toContain('registerGodModeMutationFamily')
  })

  it('pins the concrete uncoordinated mutation evidence', () => {
    const source = readFileSync(DEFERRED_MUTATION_FAMILIES[0].file, 'utf8')
    expect(source).toContain('requireRole(event, [\'admin\', \'project_manager\'])')
    expect(source).not.toMatch(/\btransaction\s*\(/)
    expect(source).not.toMatch(/godModeMutation|executionLedger|outbox/i)
  })
})
