import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { queryOneFresh, transactionWithoutRetry } from '~~/server/utils/db'
import { getDealerLink, linkToContext } from '~~/server/utils/feeds/dealerLinks'
import {
  getSocialDashboardClient,
  isDealerFeedsEnabled
} from '~~/server/utils/feeds/config'
import { getFeedProvider } from '~~/server/utils/feeds/registry'
import { buildInventoryPreviewFilters } from '~~/server/utils/feeds/providers/socialDashboard'
import { normalizeDealerFeedFilters } from '~~/server/utils/feeds/filterInput'
import { summarizeFeedReadiness } from '~~/server/utils/feeds/readiness'
import type {
  DealerLink,
  FeedDetail,
  FeedPreviewResult,
  FeedRef,
  FeedPlatform
} from '~~/server/utils/feeds/types'
import { resolveMcpRuntimeConfig } from '../mcp/runtimeConfig'
import { requireMarketingDepartment } from './departmentAuthority'
import { isScopedDepartmentFeed } from './departmentFeedOwnership'
import { departmentFeedOperationSchemas } from './departmentFeedSchemas'
import { mergeFeedMappings, mergeFeedPlatformSettings, type MappingUpdate, type PlatformSettingsPatch } from './departmentFeedMapping'
import { fail, ok, type ToolContext, type ToolResult } from '../toolContext'

import type { TrustedSupplementalExecutionServices } from '../godModeExecution'
import { getMcpRequestGodModeAuthority } from '../mcp/requestClaim'
import { isActiveGodModeAuthority } from '~~/server/utils/godMode/authority'

const ACTION = 'department_inventory_feed_change'
const MUTATIONS = new Set([
  'marketing_propose_inventory_feed_setup',
  'marketing_propose_inventory_feed_change',
  'marketing_propose_inventory_feed_regeneration',
  'marketing_review_inventory_feed_change',
  'marketing_execute_inventory_feed_change'
])
const localFeedError = Symbol('localFeedError')
function stop(message: string, code = 'forbidden'): never {
  throw Object.assign(
    createError({ statusCode: 403, statusMessage: message }),
    { feedCode: code, [localFeedError]: true }
  )
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}
function hash(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex')
}
function safeText(value: unknown): string | null {
  return typeof value === 'string'
    && !/https?:\/\/|token[=:]|secret[=:]|bearer\s/i.test(value)
    ? value.slice(0, 160)
    : null
}
/** Fresh active-client check applies before any link, provider, or proposal read. */
export async function requireClient(ctx: ToolContext, clientId: string) {
  if (ctx.clientScope && ctx.clientScope !== clientId)
    stop('Client not available.', 'not_found')
  if (
    !ctx.assistantScope
    || (ctx.assistantScope.clientAccessMode !== 'all_active'
      && !ctx.assistantScope.assignedClientIds.includes(clientId))
  )
    stop('Client not available.', 'not_found')
  if (
    !(await queryOneFresh(
      'SELECT id FROM agency_clients WHERE id = $1 AND is_active = TRUE',
      [clientId]
    ))
  )
    stop('Client not available.', 'not_found')
}
async function environment(ctx: ToolContext) {
  // Deployed bindings are authoritative, including an empty binding object.
  const binding = ctx.event.context.cloudflare?.env as
    Record<string, string | undefined> | undefined
  const env = binding === undefined ? process.env : binding
  if (!isDealerFeedsEnabled(env)) stop('Dealer feeds are disabled.', 'disabled')
  const client = await getSocialDashboardClient({
    env,
    runtimeEnv: env,
    queryOne: queryOneFresh
  })
  if (!client) stop('Ask the agency feed administrator to configure the Social Dashboard connection.', 'not_ready')
  return client
}
async function load(ctx: ToolContext, clientId: string) {
  const link = await getDealerLink(clientId, undefined, {
    queryOne: queryOneFresh
  })
  if (!link || !link.sellerRefs.length || !link.externalOrgId)
    stop('Ask the agency feed administrator to link this active client to its approved Social Dashboard source and seller scope. For a shared group source, specify the exact rooftop.', 'not_ready')
  const provider = getFeedProvider(link.providerId, {
    socialDashboardClient: await environment(ctx)
  })
  return {
    link,
    provider,
    providerContext: linkToContext(link, ctx.userEmail ?? '')
  }
}
type Loaded = Awaited<ReturnType<typeof load>>
/** Org membership alone is insufficient when several clients share a provider organization. */
function sellerScoped(detail: FeedDetail, link: DealerLink): boolean {
  return isScopedDepartmentFeed(detail, link)
}
async function scopedFeed(loaded: Loaded, feedId: string): Promise<FeedDetail> {
  const list = await loaded.provider.listFeeds(
    loaded.providerContext,
    loaded.link
  )
  const item = list.find(f => f.id === feedId)
  if (!item) stop('Feed not available for this client.', 'not_found')
  const detail = await loaded.provider.getFeed(loaded.providerContext, {
    providerId: loaded.link.providerId,
    feedId,
    platform: item.platform
  })
  if (detail.id !== feedId || !sellerScoped(detail, loaded.link))
    stop('Feed seller scope does not match this client.', 'not_found')
  return detail
}
function ref(link: DealerLink, detail: FeedDetail): FeedRef {
  return {
    providerId: link.providerId,
    feedId: detail.id,
    platform: detail.platform
  }
}
function feedView(
  detail: Pick<FeedDetail, 'id' | 'name' | 'platform' | 'isActive'>
) {
  return {
    feedId: detail.id,
    name: safeText(detail.name),
    platform: detail.platform,
    isActive: detail.isActive
  }
}
function previewView(preview: FeedPreviewResult) {
  const readiness = summarizeFeedReadiness(preview.validation)
  return {
    matchedItemCount: preview.validation?.matchedTotal ?? null,
    eligibleItemCount: preview.validation?.validatedTotal ?? null,
    readiness: {
      status: readiness.status,
      invalidTotal: preview.validation?.invalidTotal ?? null,
      issues: readiness.issueGroups.map(g => ({
        field: g.field,
        count: g.count,
        fixMode: g.fixMode
      }))
    },
    previewLimit: 100,
    previewTruncated: preview.total > preview.items.length,
    showingFallbackCandidates: preview.validation?.showingFallbackCandidates === true,
    items: preview.items.map(i => ({
      id: safeText(i.id),
      make: safeText(i.make),
      model: safeText(i.model),
      year: i.year ?? null,
      price: i.price ?? null,
      condition: safeText(i.condition)
    }))
  }
}
// Inputs are revalidated at this service boundary, including direct callers.
interface FeedOperationInput {
  clientId: string
  proposalId?: string
  feedId?: string
  sourceFeedId?: string
  name?: string
  platform?: FeedPlatform
  filters?: Record<string, unknown>
  patch?: {
    name?: string
    filters?: Record<string, unknown>
    isActive?: boolean
    mappingUpdates?: MappingUpdate[]
    platformSettings?: PlatformSettingsPatch
  }
  ack?: boolean
  expectedRevision?: string
  decision?: 'approved' | 'rejected'
  reason?: string
  format?: 'xml' | 'csv'
  limit?: number
}
interface Payload {
  version: 1
  ownerPrepared?: true
  clientId: string
  requestKey: string
  requestDigest: string
  intentHash: string
  operation: 'setup' | 'change' | 'regenerate'
  input: FeedOperationInput
  before: Pick<FeedDetail, 'id' | 'name' | 'platform' | 'isActive'> | null
  mapping: DealerLink
  revision: string
  preview: ReturnType<typeof previewView>
  review?: {
    decision: 'approved' | 'rejected'
    reviewerId: string
    reviewedAt: string
    reason?: string
  }
}
interface Row {
  id: string
  user_id: string
  tool_name: string
  status: string
  expires_at: string
  confirmed_by: string | null
  resolved_payload: Payload
  result_payload: unknown
  result_ref: string | null
}
// Only existing-feed operations qualify. Destination changes and setup retain peer review.
function allowsFeedLeadExecution(p: Payload) {
  if (p.operation === 'regenerate') return true
  if (p.operation !== 'change' || !p.input.patch) return false
  return supportedExistingFeedSettings(p.input)
}

function supportedExistingFeedSettings(input: FeedOperationInput) {
  return Object.keys(input.patch?.platformSettings ?? {}).every(key => ['store_code', 'store_address'].includes(key))
}
const feedLeadGrant = `SELECT id FROM client_team_assignments
  WHERE team_member_id=$1 AND client_id=$2 AND can_manage_inventory_feed_directly`

async function hasFeedLeadGrant(row: Row) {
  return allowsFeedLeadExecution(row.resolved_payload)
    && !!await queryOneFresh(feedLeadGrant, [row.user_id, row.resolved_payload.clientId])
}

async function proposalView(row: Row) {
  const p = row.resolved_payload
  return {
    proposalId: row.id,
    clientId: p.clientId,
    operation: p.operation,
    revision: p.revision,
    status: row.status,
    expiresAt: row.expires_at,
    requiresAck: true,
    requiresIndependentReview: row.status === 'proposed' && new Date(row.expires_at).getTime() > Date.now() && !p.ownerPrepared && !await hasFeedLeadGrant(row),
    review: p.review
      ? {
          decision: p.review.decision,
          reviewerId: p.review.reviewerId,
          reviewedAt: p.review.reviewedAt,
          reason: safeText(p.review.reason)
        }
      : null,
    before: p.before ? feedView(p.before) : null,
    proposed: {
      name: safeText(p.input.name ?? p.input.patch?.name ?? p.before?.name),
      platform: p.input.platform ?? p.before?.platform,
      isActive: p.input.patch?.isActive ?? p.before?.isActive ?? true,
      filters: p.input.filters ?? p.input.patch?.filters ?? null,
      mappingUpdates: p.input.patch?.mappingUpdates ?? null,
      platformSettings: p.input.patch?.platformSettings ?? null,
      sourceFeedId: p.input.sourceFeedId ?? null,
      format: p.input.format ?? null
    },
    preview: p.preview,
    outcome:
      row.result_payload
      ?? (row.status === 'executed' ? { reconciliationRequired: true, ...(typeof row.result_ref === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(row.result_ref) ? { feedId: row.result_ref } : {}) } : null)
  }
}
async function requireProposalReviewer(ctx: ToolContext, row: Row, reviewerId = ctx.userId) {
  const { requireIndependentMarketingReviewer } = await import('./reviewAuthority')
  await requireIndependentMarketingReviewer(ctx.event, {
    requesterId: row.user_id,
    clientId: row.resolved_payload.clientId,
    reviewerId
  })
}
async function requireCurrentProposer(ctx: ToolContext, row: Row) {
  const { resolveMcpStaffContext } = await import('../mcp/staffAuthority')
  const proposer = await resolveMcpStaffContext(ctx.event, row.user_id, [])
  if (
    proposer.mcpStaffAuthority !== 'fresh'
    || !proposer.permissionGroups?.includes('MARKETING_MANAGEMENT')
    || !proposer.marketingCapabilities?.includes('department_management')
    || proposer.assistantReadOnly
  ) stop('Feed proposer authority is no longer available.', 'approval_required')
  await requireClient(proposer, row.resolved_payload.clientId)
}
async function readProposal(
  ctx: ToolContext,
  id: string,
  clientId: string,
  access: 'owner' | 'reviewer' | 'either' = 'owner',
  ownerPrepared = false
): Promise<Row> {
  const row = await queryOneFresh<Row>(
    `SELECT id, user_id, tool_name, status, expires_at, confirmed_by, resolved_payload, result_payload, result_ref FROM ai_pending_actions
    WHERE id = $1 AND source = 'mcp' AND tool_name = $2`,
    [id, ACTION]
  )
  if (
    !row
    || row.tool_name !== ACTION
    || row.resolved_payload?.version !== 1
    || (row.resolved_payload.ownerPrepared === true) !== ownerPrepared
    || row.resolved_payload.clientId !== clientId
    || (access === 'owner' && row.user_id !== ctx.userId)
    || (access === 'reviewer' && row.user_id === ctx.userId)
  ) stop('Department feed proposal not found.', 'not_found')
  if (access === 'reviewer' || (access === 'either' && row.user_id !== ctx.userId)) {
    await requireProposalReviewer(ctx, row)
  }
  return row
}
async function baseline(loaded: Loaded, input: FeedOperationInput, setup: boolean) {
  if (!setup) return scopedFeed(loaded, input.feedId!)
  if (!input.sourceFeedId) return null
  if (!loaded.link.defaultFeedIds.includes(input.sourceFeedId)) stop('Source template is not explicitly client-bound.', 'not_found')
  return scopedFeed(loaded, input.sourceFeedId)
}
function candidate(loaded: Loaded, input: FeedOperationInput, before: FeedDetail | null, setup: boolean) {
  return {
    name: input.name ?? input.patch?.name ?? before?.name,
    platform: input.platform ?? before!.platform,
    filters: input.filters || input.patch?.filters || setup
      ? buildInventoryPreviewFilters(normalizeDealerFeedFilters(input.filters ?? input.patch?.filters ?? {}), loaded.link.sellerRefs)
      : before!.filters,
    mappings: mergeFeedMappings(before?.mappings ?? {}, input.patch?.mappingUpdates),
    platformSettings: mergeFeedPlatformSettings(before?.platformSettings ?? {}, input.patch?.platformSettings),
    source: before?.source ?? undefined
  }
}
async function propose(
  name: string,
  input: FeedOperationInput,
  ctx: ToolContext,
  key: string,
  digest: string,
  owner?: TrustedSupplementalExecutionServices
) {
  const intentHash = hash({ name, input })
  // Transaction-scoped advisory lock serializes concurrent retries using the existing durable table.
  return transactionWithoutRetry(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${ctx.userId}:${key}`
    ])
    const prior = (
      await db.query(
        `SELECT id, user_id, tool_name, status, expires_at, confirmed_by, resolved_payload, result_payload, result_ref FROM ai_pending_actions
      WHERE resolved_payload->>'requestKey' = $1 AND user_id = $2 AND source = 'mcp' AND tool_name = $3`,
        [key, ctx.userId, ACTION]
      )
    ).rows[0] as Row | undefined
    if (prior) {
      if (
        (prior.resolved_payload.ownerPrepared === true) !== !!owner
        || prior.resolved_payload.intentHash !== intentHash
        || prior.resolved_payload.requestDigest !== digest
      )
        stop(
          'Idempotency key belongs to a different request.',
          'idempotency_conflict'
        )
      if (owner) return fail('Proposal already exists. Read its saved status.', 'already_prepared', { proposalId: prior.id })
      return ok(await proposalView(prior))
    }
    const loaded = await load(ctx, input.clientId)
    const setup = name === 'marketing_propose_inventory_feed_setup'
    const before = await baseline(loaded, input, setup)
    const next = candidate(loaded, input, before, setup)
    const preview = await loaded.provider.previewInventory(loaded.providerContext, loaded.link, next, { limit: 100, offset: 0 })
    const revision = hash({ input, before, mapping: loaded.link })
    const payload: Payload = {
      version: 1,
      ...(owner ? { ownerPrepared: true as const } : {}),
      clientId: input.clientId,
      requestKey: key,
      requestDigest: digest,
      intentHash,
      operation: name === 'marketing_propose_inventory_feed_setup'
        ? 'setup'
        : name === 'marketing_propose_inventory_feed_regeneration' ? 'regenerate' : 'change',
      input,
      // The revision binds the full private source/mappings; never copy them into a proposal row.
      before: before && !setup ? { id: before.id, name: safeText(before.name) ?? '', platform: before.platform, isActive: before.isActive } : null,
      mapping: loaded.link,
      revision,
      preview: previewView(preview)
    }
    if (owner) await lockActiveOwner(db, ctx.userId)
    const row = (
      await db.query(
        `INSERT INTO ai_pending_actions (user_id, tool_name, resolved_payload, status, source, conversation_id)
      VALUES ($1, $2, $3::jsonb, 'proposed', 'mcp', NULL) RETURNING id, user_id, tool_name, status, expires_at, confirmed_by, resolved_payload, result_payload`,
        [ctx.userId, ACTION, JSON.stringify(payload)]
      )
    ).rows[0] as Row
    await owner?.markDispatched()
    return ok(await proposalView(row))
  })
}
async function review(
  input: FeedOperationInput,
  ctx: ToolContext
): Promise<ToolResult> {
  const row = await readProposal(ctx, input.proposalId!, input.clientId, 'reviewer')
  const payload = row.resolved_payload
  if (input.expectedRevision !== payload.revision || input.decision == null)
    stop('Exact feed review revision and decision required.', 'revision_conflict')
  await requireCurrentProposer(ctx, row)
  const reviewedPayload: Payload = {
    ...payload,
    review: {
      decision: input.decision,
      reviewerId: ctx.userId,
      reviewedAt: new Date().toISOString(),
      ...(input.reason ? { reason: input.reason } : {})
    }
  }
  const status = input.decision === 'approved' ? 'approved' : 'cancelled'
  const reviewed = await transactionWithoutRetry(async db => (await db.query(
    `UPDATE ai_pending_actions SET status=$3, confirmed_by=$4, resolved_payload=$5::jsonb
      WHERE id=$1 AND user_id=$2 AND source='mcp' AND tool_name=$6 AND status='proposed'
        AND expires_at>NOW() AND resolved_payload=$7::jsonb RETURNING id`,
    [row.id, row.user_id, status, ctx.userId, JSON.stringify(reviewedPayload), ACTION, JSON.stringify(payload)]
  )).rows[0])
  if (!reviewed) stop('Feed proposal expired or was already reviewed.', 'revision_conflict')
  return ok(await proposalView({ ...row, status, confirmed_by: ctx.userId, resolved_payload: reviewedPayload }))
}
async function execute(
  input: FeedOperationInput,
  initial: ToolContext,
  owner?: TrustedSupplementalExecutionServices
): Promise<ToolResult> {
  let ctx = initial
  const row = await readProposal(ctx, input.proposalId!, input.clientId, 'owner', !!owner)
  const payload = row.resolved_payload
  if (input.ack !== true || input.expectedRevision !== payload.revision)
    stop('Exact feed revision acknowledgement required.', 'revision_conflict')
  if (owner && row.status === 'executed') return fail('Already claimed. Read the saved proposal outcome.', 'already_claimed', { proposalId: row.id })
  if (row.status === 'executed')
    return row.result_payload
      ? ok(row.result_payload)
      : fail(
          'Feed outcome requires reconciliation; do not retry the provider write.',
          'reconciliation_required'
        )
  const reviewerId = payload.review?.reviewerId
  const direct = row.status === 'proposed' && !payload.review && row.confirmed_by == null && (owner ? allowsFeedLeadExecution(payload) : await hasFeedLeadGrant(row))
  const peerApproved = !owner && row.status === 'approved' && payload.review?.decision === 'approved'
    && !!reviewerId && reviewerId !== row.user_id && row.confirmed_by === reviewerId
  if ((!direct && !peerApproved) || new Date(row.expires_at).getTime() <= Date.now())
    stop('An unexpired approval or an assigned feed lead grant is required.', 'approval_required')
  if (!owner) await requireCurrentProposer(ctx, row)
  if (!direct) await requireProposalReviewer(ctx, row, reviewerId)
  const loaded = await load(ctx, input.clientId)
  const before = await baseline(loaded, payload.input, payload.operation === 'setup')
  const next = candidate(loaded, payload.input, before, payload.operation === 'setup')
  if (
    hash({ input: payload.input, before, mapping: loaded.link })
    !== payload.revision
  )
    stop(
      'Feed configuration or dealer mapping changed. Prepare a new proposal.',
      'revision_conflict'
    )
  // Refresh permission/grant/client immediately before durable claim and provider dispatch.
  ctx = owner ? await requireOwnerFeedContext(ctx) : await requireMarketingDepartment(ctx, true)
  await requireClient(ctx, input.clientId)
  const claimed = await transactionWithoutRetry(async (db) => {
    // Serialize the grant check with assignment revocation and the one-shot claim.
    if (owner) await lockActiveOwner(db, ctx.userId)
    if (!owner && direct && !(await db.query(feedLeadGrant + ' FOR SHARE', [ctx.userId, input.clientId])).rows.length)
      stop('Feed lead grant is no longer active.', 'approval_required')
    const claim = (await db.query(
      `UPDATE ai_pending_actions SET status = 'executed', executed_at = NOW(), confirmed_by = COALESCE(confirmed_by, $2),
         resolved_payload = resolved_payload || $7::jsonb
       WHERE id = $1 AND user_id = $2 AND source = 'mcp' AND tool_name = $3 AND status = $6
         AND expires_at > NOW() AND resolved_payload = $4::jsonb
         AND confirmed_by IS NOT DISTINCT FROM $5::uuid RETURNING id`,
      [row.id, ctx.userId, ACTION, JSON.stringify(payload), row.confirmed_by, row.status,
        JSON.stringify(owner ? { ownerExecutionKey: ctx.godModeExecutionKey } : {})]
    )).rows[0]
    if (claim) await owner?.markDispatched()
    return claim
  })
  if (!claimed)
    return fail(
      'Feed proposal was claimed or changed; read its status.',
      'reconciliation_required'
    )
  // A committed claim survives timeout, readback failure and lost acknowledgements. Never revert it.
  try {
    let target: FeedRef
    let generation: { format: 'xml' | 'csv', itemCount: number } | null = null
    if (payload.operation === 'setup') {
      target = await loaded.provider.createFeed(
        loaded.providerContext,
        loaded.link,
        {
          ...next,
          name: payload.input.name!,
          externalKey: `department-feed:${row.id}`
        }
      )
    } else {
      target = ref(loaded.link, before!)
      if (payload.operation === 'regenerate') {
        const generated = await loaded.provider.generateFeed(
          loaded.providerContext,
          target,
          payload.input.format!
        )
        generation = { format: payload.input.format!, itemCount: generated.itemCount }
      } else {
        const patch: Record<string, unknown> = {}
        if (payload.input.patch?.name !== undefined) patch.name = next.name
        if (payload.input.patch?.filters !== undefined) patch.filters = next.filters
        if (payload.input.patch?.mappingUpdates !== undefined) patch.mappings = next.mappings
        if (payload.input.patch?.platformSettings !== undefined) patch.platform_settings = next.platformSettings
        if (payload.input.patch?.isActive !== undefined) patch.isActive = payload.input.patch.isActive
        if ('isActive' in patch) {
          patch.is_active = patch.isActive
          delete patch.isActive
        }
        await loaded.provider.updateFeed(loaded.providerContext, target, patch)
      }
    }
    if (payload.operation === 'setup') {
      if (typeof target.feedId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(target.feedId) || target.providerId !== loaded.link.providerId || target.platform !== next.platform) throw new Error('Invalid provider feed identity')
      // Save the returned identity before later readback can fail; never repeat creation.
      await transactionWithoutRetry(async (db) => {
        await db.query(
          `UPDATE ai_pending_actions SET result_ref=$3 WHERE id=$1 AND user_id=$2 AND source='mcp' AND tool_name=$4 AND status='executed'`,
          [row.id, ctx.userId, target.feedId, ACTION]
        )
      })
    }
    const readback = await scopedFeed(payload.operation === 'setup' ? { ...loaded, link: { ...loaded.link, defaultFeedIds: [...loaded.link.defaultFeedIds, target.feedId] } } : loaded, target.feedId)
    if (
      payload.operation === 'regenerate'
      && hash({ input: payload.input, before: readback, mapping: loaded.link }) !== payload.revision
    ) throw new Error('Feed changed during regeneration')
    const expected: Record<string, unknown> = payload.operation === 'setup'
      ? { name: next.name, platform: next.platform, filters: next.filters, mappings: next.mappings, platformSettings: next.platformSettings, source: next.source ?? null }
      : payload.operation === 'change'
        ? { name: next.name, filters: next.filters, mappings: next.mappings, platformSettings: next.platformSettings, source: next.source ?? null, isActive: payload.input.patch?.isActive ?? before!.isActive }
        : {}
    if (
      Object.entries(expected).some(
        ([k, v]) => canonical(readback[k as keyof FeedDetail]) !== canonical(v)
      )
    )
      throw new Error('Readback mismatch')
    const result = {
      proposalId: row.id,
      revision: payload.revision,
      feed: feedView(readback),
      ...(generation ? { generation } : {}),
      authorization: owner ? 'active_owner' : direct ? 'assigned_feed_lead' : 'independent_review',
      readbackVerified: true,
      providerDeliveryVerified: false
    }
    await transactionWithoutRetry(async (db) => {
      if (payload.operation === 'setup' && payload.input.sourceFeedId) {
        const bound = await db.query(
          `UPDATE client_feed_links SET default_feed_ids=$6::jsonb, updated_at=NOW()
           WHERE client_id=$1 AND provider_id=$2 AND status='active' AND external_org_id=$3
             AND seller_refs=$4::jsonb AND default_feed_ids=$5::jsonb RETURNING client_id`,
          [loaded.link.clientId, loaded.link.providerId, loaded.link.externalOrgId,
            JSON.stringify(loaded.link.sellerRefs), JSON.stringify(loaded.link.defaultFeedIds),
            JSON.stringify([...new Set([...loaded.link.defaultFeedIds, target.feedId])])]
        )
        if (!bound.rows.length) throw new Error('Dealer mapping changed during setup')
      }
      await db.query(
        `UPDATE ai_pending_actions SET result_payload = $3::jsonb, result_ref = $4
      WHERE id = $1 AND user_id = $2 AND source = 'mcp' AND tool_name = $5`,
        [row.id, ctx.userId, JSON.stringify(result), target.feedId, ACTION]
      )
    })
    return ok(result)
  } catch {
    return fail(
      'Feed outcome requires reconciliation; do not retry the provider write.',
      'reconciliation_required'
    )
  }
}
const activeOwnerSql = 'SELECT email FROM team_members WHERE id=$1 AND is_active AND user_role=\'owner\''

export async function lockActiveOwner(db: { query: (sql: string, args: string[]) => Promise<{ rows?: unknown[] }> }, userId: string) {
  if (!(await db.query(activeOwnerSql + ' FOR SHARE', [userId])).rows?.length) stop('Active owner required.', 'forbidden')
}

export async function requireOwnerFeedContext(ctx: ToolContext): Promise<ToolContext> {
  if (!isActiveGodModeAuthority(getMcpRequestGodModeAuthority(ctx.event, ctx.userId), ctx.userId))
    stop('Verified owner MCP request required.', 'forbidden')
  const actor = await queryOneFresh<{ email: string }>(activeOwnerSql, [ctx.userId])
  if (!actor?.email) stop('Active owner identity required.', 'forbidden')
  return { ...ctx, userEmail: actor.email, assistantScope: ctx.assistantScope ?? { departmentIds: [], catalogReleaseIds: [], assignedClientIds: [], clientAccessMode: 'all_active' } }
}

export async function runOwnerFeedOperation(name: string, raw: unknown, initial: ToolContext, owner?: TrustedSupplementalExecutionServices): Promise<ToolResult> {
  try {
    const ctx = await requireOwnerFeedContext(initial)
    const schema = departmentFeedOperationSchemas[name as keyof typeof departmentFeedOperationSchemas]
    const parsed = schema?.safeParse(raw)
    if (!parsed?.success) return fail('Invalid owner feed operation.', 'bad_args')
    const input = parsed.data as FeedOperationInput
    await requireClient(ctx, input.clientId)
    if (name === 'marketing_preview_rooftop_inventory') {
      const { readRooftopPreview } = await import('./rooftopPreview')
      return await readRooftopPreview(ctx, input.clientId)
    }
    if (name === 'marketing_get_inventory_feed_change')
      return ok(await proposalView(await readProposal(ctx, input.proposalId!, input.clientId, 'owner', true)))
    if (name === 'marketing_get_inventory_feed_health' || name === 'marketing_preview_inventory_feed')
      return await readFeed(name, input, ctx, 'owner')
    if (!owner || !/^mcp:[0-9a-f]{64}$/.test(ctx.godModeExecutionKey ?? ''))
      return fail('Owner execution coordinator required.', 'coordinator_required')
    if (name === 'marketing_execute_inventory_feed_change') return await execute(input, ctx, owner)
    if (name !== 'marketing_propose_inventory_feed_change' && name !== 'marketing_propose_inventory_feed_regeneration')
      return fail('Unsupported owner operation.', 'bad_args')
    if (!supportedExistingFeedSettings(input)) return fail('Destination changes require a separate workflow.', 'bad_args')
    return await propose(name, input, ctx, ctx.godModeExecutionKey!, hash({ name, input }), owner)
  } catch (error) {
    const safe = error as { feedCode?: string, statusMessage?: string, [localFeedError]?: boolean }
    return fail(
      safe[localFeedError] && safe.feedCode === 'not_ready' && safe.statusMessage
        ? safe.statusMessage
        : 'Owner feed operation unavailable. Check the client, proposal and provider.',
      safe.feedCode ?? 'unavailable'
    )
  }
}

export async function runDepartmentFeedOperation(
  name: string,
  raw: unknown,
  original: ToolContext,
  key?: string,
  digest?: string
): Promise<ToolResult> {
  try {
    const schema = departmentFeedOperationSchemas[name as keyof typeof departmentFeedOperationSchemas]
    if (!schema) return fail('Unknown department feed operation.', 'not_found')
    const parsed = schema.safeParse(raw)
    if (!parsed.success) return fail('Invalid department feed arguments.', 'bad_args')
    const write = MUTATIONS.has(name)
    if (write && (!/^(mcp|chat):[0-9a-f]{64}$/.test(key ?? '') || !/^[0-9a-f]{64}$/.test(digest ?? ''))) return fail('Verified logical request identity required.', 'coordinator_required')
    const ctx = await requireMarketingDepartment(original, write)
    const config = resolveMcpRuntimeConfig(ctx.event)
    if (
      !config.serverEnabled
      || !config.suiteFlags.feeds
      || (write && !config.suiteFlags.writes)
    )
      stop('Department feed capability is disabled.', 'disabled')
    const input = parsed.data as FeedOperationInput
    await requireClient(ctx, input.clientId)
    if (name === 'marketing_preview_rooftop_inventory') {
      const { readRooftopPreview } = await import('./rooftopPreview')
      return await readRooftopPreview(ctx, input.clientId)
    }
    if (name === 'marketing_get_inventory_feed_change')
      return ok(
        await proposalView(await readProposal(ctx, input.proposalId!, input.clientId, 'either'))
      )
    if (name === 'marketing_review_inventory_feed_change')
      return await review(input, ctx)
    if (name === 'marketing_execute_inventory_feed_change')
      return await execute(input, ctx)
    if (write) return await propose(name, input, ctx, key!, digest!)
    return await readFeed(name, input, ctx)
  } catch (error) {
    const safe = error as { feedCode?: string, statusMessage?: string }
    return fail(
      safe.feedCode
        ? safe.statusMessage!
        : 'Department feed operation unavailable or not permitted.',
      safe.feedCode ?? 'unavailable'
    )
  }
}

async function readFeed(name: string, input: FeedOperationInput, ctx: ToolContext, audience: 'marketing' | 'owner' = 'marketing') {
  const loaded = await load(ctx, input.clientId)
  if (name === 'marketing_preview_inventory_feed') {
    const detail = await scopedFeed(loaded, input.feedId!)
    const preview = await loaded.provider.previewFeed(
      loaded.providerContext,
      loaded.link,
      ref(loaded.link, detail),
      { limit: input.limit, offset: 0 }
    )
    return ok({
      clientId: input.clientId,
      feed: feedView(detail),
      ...previewView(preview),
      previewLimit: input.limit
    })
  }
  const list = await loaded.provider.listFeeds(
    loaded.providerContext,
    loaded.link
  )
  const feeds = []
  for (const summary of list.slice(0, 50)) {
    const detail = await loaded.provider.getFeed(loaded.providerContext, {
      providerId: loaded.link.providerId,
      feedId: summary.id,
      platform: summary.platform
    })
    if (!sellerScoped(detail, loaded.link)) continue
    const preview = await loaded.provider.previewFeed(
      loaded.providerContext,
      loaded.link,
      ref(loaded.link, detail),
      { limit: 100, offset: 0 }
    )
    const { items: _items, ...health } = previewView(preview)
    feeds.push({ ...feedView(detail), canUseAsSetupSource: loaded.link.defaultFeedIds.includes(detail.id), ...health })
  }
  return ok({
    clientId: input.clientId,
    feeds,
    providerReadAt: new Date().toISOString(),
    complete: list.length <= 50,
    dataStatus: feeds.length ? 'available' : 'no_scoped_feeds',
    ...(feeds.length ? {} : {
      nextStep: audience === 'owner'
        ? 'Use owner_inspect_org_feeds to check the existing source and exact rooftop before setup. Once the source is approved and bound, use owner_create_inventory_feed with dryRun:true.'
        : list.length > 50
        ? 'Ask the agency feed administrator to inspect the full organisation for an existing client-bound feed before proposing setup.'
        : 'Ask the agency feed administrator to check the approved source, rooftop scope and default feed binding. If native seller inventory is confirmed and no feed exists, use marketing_propose_inventory_feed_setup for a reviewed preview.'
    }),
    providerDeliveryVerified: false,
    unavailableOperations: [
      'supplier connection/credential changes require verified seller/org ownership',
      'Meta catalogue/product-set changes require client/catalogue/set binding validation',
      'raw inventory edits and Google Merchant Center ingestion/approval have no department executor'
    ]
  })
}
