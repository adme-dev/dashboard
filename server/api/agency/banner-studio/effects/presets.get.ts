import { defineEventHandler, getQuery, setHeader } from 'h3'
import { queryRowsFresh } from '~~/server/utils/db'
import { requireBannerEffectProject } from '~~/server/utils/banner/effectScope'

export default defineEventHandler(async (event) => {
  const project = await requireBannerEffectProject(event, getQuery(event).projectId)
  setHeader(event, 'Cache-Control', 'private, no-store')
  if (getQuery(event).kind === 'shape') {
    const presets = await queryRowsFresh(`SELECT id, name, recipe->'style' AS style
      FROM banner_effect_presets
      WHERE archived_at IS NULL AND recipe->>'kind' = 'shape' AND (client_id IS NULL OR client_id = $1)
      ORDER BY name, created_at DESC`, [project.client_id])
    return { presets }
  }
  const presets = await queryRowsFresh(`SELECT id,name,client_id AS "clientId",recipe,created_at AS "createdAt" FROM banner_effect_presets WHERE archived_at IS NULL AND recipe->>'kind' IS NULL AND (client_id IS NULL OR client_id=$1) ORDER BY created_at DESC LIMIT 100`, [project.client_id])
  return { presets }
})
