import { createError, defineEventHandler, getHeader, setResponseHeader } from 'h3'
import { withVehicleSearchQaDatabase } from '~~/server/utils/db'
import { readBoundedInternalBytes } from '~~/server/utils/leads/emailInternalBody'
import { authenticateSearchEvent, searchEventSchema, validSearchEventTime } from '~~/server/utils/reporting/vehicleSearch/contract'
import { requireLocalVehicleSearchQa } from '~~/server/utils/reporting/vehicleSearch/runtime'
import { recordSearchEvent } from '~~/server/utils/reporting/vehicleSearch/store'

export default defineEventHandler(async (event) => {
  const site = requireLocalVehicleSearchQa(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const secret = process.env.VEHICLE_SEARCH_HMAC_SECRET
  if (!secret || Buffer.byteLength(secret) < 32) throw createError({ statusCode: 503, statusMessage: 'Intake unavailable' })
  const bytes = await readBoundedInternalBytes(event, 2_048, 'Invalid event body')
  if (!authenticateSearchEvent(secret, getHeader(event, 'x-driveagent-timestamp') ?? '',
    getHeader(event, 'x-driveagent-signature') ?? '', bytes)) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication failed' })
  }
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw createError({ statusCode: 422, statusMessage: 'Invalid analytics event' })
  }
  const message = searchEventSchema.safeParse(body)
  if (!message.success || !validSearchEventTime(message.data)) {
    throw createError({ statusCode: 422, statusMessage: 'Invalid analytics event' })
  }
  const status = await withVehicleSearchQaDatabase(db => recordSearchEvent(db, site, message.data), true).catch(() => {
    throw createError({ statusCode: 503, statusMessage: 'Intake unavailable' })
  })
  if (status === 'unavailable') throw createError({ statusCode: 404, statusMessage: 'Intake unavailable' })
  if (status === 'identity_conflict') throw createError({ statusCode: 409, statusMessage: 'Event identity conflict' })
  return { status }
})
