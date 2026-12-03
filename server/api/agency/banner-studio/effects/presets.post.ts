import { createError, defineEventHandler, readBody } from 'h3'
import { z } from 'zod'
import { shapePresetSchema } from '~~/shared/bannerShapePreset'
import { bannerEffectRecipeSchema } from '~~/shared/bannerEffects'
import { requireWriteAccess } from '~~/server/utils/auth'
import { queryOne } from '~~/server/utils/db'
import { requireBannerClientScope } from '~~/server/utils/banner/clientAccess'
import { requireBannerEffectProject } from '~~/server/utils/banner/effectScope'
import { resolveDesignReferences } from '~~/server/utils/banner/designReferences'

const schema = z.object({ projectId: z.string().uuid(), name: z.string().trim().min(1).max(100), scope: z.enum(['client', 'agency']), recipe: bannerEffectRecipeSchema }).strict()
const shape = z.object({ kind: z.literal('shape'), projectId: z.string().uuid(), id: z.string().uuid(), name: z.string().trim().min(1).max(100), style: shapePresetSchema.strict() }).strict()
export default defineEventHandler(async (event) => {
  const user = await requireWriteAccess(event)
  const body = await readBody(event)
  if (body?.kind === 'shape') {
    const parsed = shape.safeParse(body)
    if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid shape preset' })
    const { projectId, id, name, style } = parsed.data
    const project = await requireBannerEffectProject(event, projectId)
    const result = await queryOne(`INSERT INTO banner_effect_presets(id,client_id,name,recipe,created_by) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(id) DO UPDATE SET name = banner_effect_presets.name
      WHERE banner_effect_presets.created_by=EXCLUDED.created_by AND banner_effect_presets.client_id IS NOT DISTINCT FROM EXCLUDED.client_id
      AND banner_effect_presets.name=EXCLUDED.name AND banner_effect_presets.archived_at IS NULL AND banner_effect_presets.recipe=EXCLUDED.recipe
      RETURNING id, name, recipe->'style' AS style`, [id, project.client_id, name, JSON.stringify({ kind: 'shape', style }), user.id])
    if (!result) throw createError({ statusCode: 409, statusMessage: 'Please start a new shape preset.' })
    return { preset: result }
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid effect preset' })
  const { projectId, scope, name, recipe } = parsed.data
  const project = await requireBannerEffectProject(event, projectId)
  const clientId = scope === 'client' ? project.client_id : null
  if (scope === 'client' && !clientId) throw createError({ statusCode: 400, statusMessage: 'Assign this project to a client first' })
  if (scope === 'agency') await requireBannerClientScope(event, undefined)
  if (recipe.referenceIds.length) {
    const refProject = await requireBannerEffectProject(event, recipe.referenceProjectId)
    if (refProject.client_id !== clientId) throw createError({ statusCode: 403, statusMessage: 'References must belong to the preset client or agency scope' })
    await resolveDesignReferences(event, refProject.id, clientId, recipe.referenceIds)
  }
  const preset = await queryOne(`INSERT INTO banner_effect_presets(name,client_id,recipe,created_by) VALUES($1,$2,$3,$4) RETURNING id,name,client_id AS "clientId",recipe`, [name, clientId, JSON.stringify(recipe), user.id])
  return { preset }
})
