import { createError, defineEventHandler, getHeader, setResponseHeader } from 'h3'
import { authenticateBridge, messageSchema } from '~~/server/utils/driveagent/contract'
import { BridgeIdentityConflict, ingestBridge } from '~~/server/utils/driveagent/ingest'
import { readBoundedInternalBytes } from '~~/server/utils/leads/emailInternalBody'
import { transactionWithoutRetry } from '~~/server/utils/db'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const env = event.context.cloudflare?.env ?? process.env
  const secret = env.DRIVEAGENT_BRIDGE_HMAC_SECRET
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32)
    throw createError({ statusCode: 503, statusMessage: 'Bridge unavailable' })
  const raw = await readBoundedInternalBytes(event, 16384, 'Invalid bridge body')
  if (!authenticateBridge(secret, getHeader(event, 'x-driveagent-timestamp') ?? '',
    getHeader(event, 'x-driveagent-signature') ?? '', Buffer.from(raw))) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication failed' })
  }
  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw))
  } catch {
    throw createError({ statusCode: 422, statusMessage: 'Invalid bridge message' })
  }
  const message = messageSchema.safeParse(payload)
  if (!message.success) throw createError({ statusCode: 422, statusMessage: 'Invalid bridge message' })
  let status
  try {
    status = await transactionWithoutRetry(db => ingestBridge(db, message.data))
  } catch (error) {
    if (error instanceof BridgeIdentityConflict) throw createError({ statusCode: 409, statusMessage: 'Identity conflict' })
    throw createError({ statusCode: 503, statusMessage: 'Bridge temporarily unavailable' })
  }
  if (status === 'link_unavailable') throw createError({ statusCode: 403, statusMessage: 'Link unavailable' })
  if (status === 'identity_conflict') throw createError({ statusCode: 409, statusMessage: 'Identity conflict' })
  return { status }
})
