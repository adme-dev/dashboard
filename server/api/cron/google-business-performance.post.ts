import { getHeader } from 'h3'
import {
  isGoogleBusinessPerformanceEnabled,
  syncGoogleBusinessPerformance
} from '~~/server/utils/social-providers/google-business-performance'

export default defineEventHandler(async (event) => {
  const suppliedSecret = getHeader(event, 'x-cron-secret')
  const expectedSecret = process.env.CRON_SECRET
  if (!import.meta.dev && (!expectedSecret || suppliedSecret !== expectedSecret)) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  const enabled = isGoogleBusinessPerformanceEnabled(event)
  if (!enabled) return { ok: true, enabled: false, queued: false }

  const result = await syncGoogleBusinessPerformance({ event })
  return { ok: true, enabled: true, ...result }
})
