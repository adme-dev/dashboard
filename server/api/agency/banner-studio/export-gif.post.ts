import { randomUUID } from 'node:crypto'
import { requireAuth } from '~~/server/utils/auth'
import { queryOne } from '~~/server/utils/db'
import { uploadFile } from '~~/server/utils/storage'
import { enforceRateLimit } from '~~/server/utils/rateLimit'
import { teamBannerPreviewAccess } from '~~/server/utils/banner/teamPreview'
import { buildBannerHTML } from '~~/server/utils/banner/htmlBuilder'
import { resolveBannerFormat } from '~~/app/utils/banner-constants'
import type { ArtboardState } from '~~/app/types/banner-studio'

export default defineEventHandler(async event => {
  const user = await requireAuth(event)
  const { projectId, formats, fps = 10 } = await readBody(event) || {}
  const download = getQuery(event).download === '1'
  if (typeof projectId !== 'string' || !Array.isArray(formats) || !formats.length || formats.length > 25
    || (download && formats.length !== 1) || !Number.isInteger(fps) || fps < 5 || fps > 15) {
    throw createError({ statusCode: 400, statusMessage: 'Choose a saved project, banner size and frame rate between 5 and 15.' })
  }
  const { project, fonts } = await teamBannerPreviewAccess(event, projectId).load()
  const canvas: Record<string, ArtboardState> = typeof project.canvasData === 'string' ? JSON.parse(project.canvasData) : project.canvasData
  const layouts = formats.map((entry: { key?: string } | null) => {
    const key = entry?.key
    if (typeof key !== 'string') throw createError({ statusCode: 400, statusMessage: 'Choose a saved banner size.' })
    const size = resolveBannerFormat(key)
    if (!size || !Object.hasOwn(canvas, key) || size.w > 2000 || size.h > 2000) {
      throw createError({ statusCode: 400, statusMessage: 'Select a saved layout up to 2000 pixels on each side.' })
    }
    return { key, size, board: canvas[key]! }
  })
  const env = event.context.cloudflare?.env
  const renderer = env?.BANNER_SHARE_IMAGES as unknown as { fetch(request: Request): Promise<Response> } | undefined
  if (!renderer?.fetch) throw createError({ statusCode: 503, statusMessage: 'GIF rendering is unavailable.' })
  const customFonts = fonts.map(font => ({
    id: font.id, family: font.name, url: font.url,
    weight: Number(font.tags.find(tag => tag.startsWith('weight:'))?.slice(7) || 400),
    format: font.tags.find(tag => tag.startsWith('format:'))?.slice(7) || 'woff2'
  }))
  const results = []
  for (const { key, size, board } of layouts) {
    await enforceRateLimit(event, { key: 'banner-gif:' + user.id, limit: 30, windowSeconds: 60, failureMode: 'closed' })
    const html = buildBannerHTML(key, board.layers.filter(layer => layer.type !== 'audio'), {
      pausedAt: 0, playback: board.playback, bgColor: board.bgColor, customFonts, baseUrl: 'https://app.xeroflow.io'
    })
    const response = await renderer.fetch(new Request('https://banner-share-images/export-gif', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ html, width: size.w, height: size.h, fps })
    }))
    if (!response.ok || response.headers.get('Content-Type') !== 'image/gif') {
      throw createError({ statusCode: 502, statusMessage: 'Could not render the GIF. Check the artwork assets and try again.' })
    }
    if (download) return new Response(response.body, { headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'private, no-store' } })
    // Existing API callers request stored export records. The editor downloads bytes directly.
    const r2Key = `banner-gifs/${projectId}/${key}_${randomUUID()}.gif`
    const file = await uploadFile(Buffer.from(await response.arrayBuffer()), r2Key, 'image/gif', undefined, env?.MEDIA_BUCKET)
    await queryOne(`INSERT INTO banner_exports (project_id, format_key, r2_key, url, file_size, export_type, quality, exported_by)
      VALUES ($1, $2, $3, $4, $5, 'gif', 1, $6) RETURNING id`, [projectId, key, r2Key, file.url, file.size, user.id])
    results.push({ formatKey: key, url: file.url, fileSize: file.size })
  }
  return results
})
