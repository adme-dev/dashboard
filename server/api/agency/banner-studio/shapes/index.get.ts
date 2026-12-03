import { queryRowsFresh } from '~~/server/utils/db'
import { requireBannerEffectProject } from '~~/server/utils/banner/effectScope'

export default defineEventHandler(async (event) => {
  const project = await requireBannerEffectProject(event, getQuery(event).projectId)
  setHeader(event, 'Cache-Control', 'private, no-store')
  return queryRowsFresh('SELECT id, name, style FROM banner_shape_presets WHERE client_id IS NULL OR client_id=$1 ORDER BY name, created_at DESC', [project.client_id])
})
