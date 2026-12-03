import { z } from 'zod'
import { requireWriteAccess } from '~~/server/utils/auth'
import { queryOne } from '~~/server/utils/db'
import { requireBannerEffectProject } from '~~/server/utils/banner/effectScope'
import { shapePresetSchema } from '~~/shared/bannerShapePreset'

const schema = z.object({ projectId: z.string().uuid(), id: z.string().uuid(), name: z.string().trim().min(1).max(100), style: shapePresetSchema.strict() })
export default defineEventHandler(async (event) => {
  const user = await requireWriteAccess(event)
  const { projectId, id, name, style } = await readValidatedBody(event, schema.parse)
  const project = await requireBannerEffectProject(event, projectId)
  const result = await queryOne(`INSERT INTO banner_effect_presets(id,client_id,name,recipe,created_by) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(id) DO UPDATE SET name = banner_effect_presets.name
    WHERE banner_effect_presets.created_by=EXCLUDED.created_by AND banner_effect_presets.client_id IS NOT DISTINCT FROM EXCLUDED.client_id
    AND banner_effect_presets.name=EXCLUDED.name AND banner_effect_presets.archived_at IS NULL AND banner_effect_presets.recipe=EXCLUDED.recipe
    RETURNING id, name, recipe->'style' AS style`, [id, project.client_id, name, JSON.stringify({ kind: 'shape', style }), user.id])
  if (!result) throw createError({ statusCode: 409, statusMessage: 'Please start a new shape preset.' })
  return result
})
