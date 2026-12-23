import { createError, defineEventHandler, getHeader, setResponseHeader } from 'h3'
import { withVehicleSearchHostedDatabase } from '~~/server/utils/db'
import { readBoundedInternalBytes } from '~~/server/utils/leads/emailInternalBody'
import { authenticateSearchEvent, hostedSearchEventSchema, signHostedSearchReceipt, validSearchEventTime } from '~~/server/utils/reporting/vehicleSearch/contract'
import { collectHostedSearchEvent } from '~~/server/utils/reporting/vehicleSearch/hosted'
import { requireHostedVehicleSearchIntake } from '~~/server/utils/reporting/vehicleSearch/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const scope = requireHostedVehicleSearchIntake(event)
  const bytes = await readBoundedInternalBytes(event, 2_048, 'Invalid event body')
  const now = Date.now()
  if (!authenticateSearchEvent(scope.secret, getHeader(event, 'x-driveagent-timestamp') ?? '',
    getHeader(event, 'x-driveagent-signature') ?? '', bytes, now, 'internal')) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication failed' })
  }
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw createError({ statusCode: 422, statusMessage: 'Invalid analytics event' })
  }
  const parsed = hostedSearchEventSchema.safeParse(body)
  if (!parsed.success || !validSearchEventTime(parsed.data, now)) {
    throw createError({ statusCode: 422, statusMessage: 'Invalid analytics event' })
  }
  const message = parsed.data
  const status = await withVehicleSearchHostedDatabase(scope.connectionString,
    db => collectHostedSearchEvent(db, scope, scope.mode, message, bytes)).catch(() => {
    throw createError({ statusCode: 503, statusMessage: 'Intake unavailable' })
  })
  if (status === 'unavailable') throw createError({ statusCode: 404, statusMessage: 'Intake unavailable' })
  if (status === 'paused') throw createError({ statusCode: 503, statusMessage: 'Intake paused' })
  if (status === 'identity_conflict') throw createError({ statusCode: 409, statusMessage: 'Event identity conflict' })
  const { receipt, signature } = signHostedSearchReceipt(scope.secret, message, bytes, status)
  setResponseHeader(event, 'X-XeroFlow-Receipt-Signature', signature)
  return receipt
})
