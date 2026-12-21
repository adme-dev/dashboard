// workers/audio-jobs/src/bannerRenderContainer.ts — Worker side of the Container
// /render-banner contract: send banner HTML + render params to the container,
// receive MP4 bytes, upload to R2.
import { getContainer } from '@cloudflare/containers'
import { Buffer } from 'node:buffer'
import { readBounded } from '../../../shared/video-storyboard/mediaProbe'

/** Service-binding only. The JPEG service already authorized and bounded the artwork request. */
export async function renderBannerJpeg(request: Request, env: { RENDER: Parameters<typeof getContainer>[0] }): Promise<Response> {
  try {
    const input = JSON.parse(new TextDecoder().decode(await readBounded(request.body, 3 * 1024 * 1024)))
    if (typeof input?.html !== 'string' || input.html.length > 2 * 1024 * 1024) return new Response(null, { status: 400 })
    const html = prepareBannerCaptureHtml(await inlineManagedBannerImages(input.html))
    const instance = getContainer(env.RENDER, 'banner-slide-jpeg')
    const response = await instance.fetch('http://render.local/render-banner-jpeg', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, html }),
      signal: AbortSignal.timeout(25000)
    })
    if (response.ok && response.headers.get('content-type') === 'image/jpeg') return response
    await response.body?.cancel()
  } catch {
    // The parent service retries a failed or cancelled capture without storing it.
  }
  return new Response(null, { status: 503 })
}

export async function renderBanner(
  env: { RENDER: unknown; AUDIO_BUCKET: R2Bucket },
  args: { jobId: string; html: string; width: number; height: number; fps: number; crf: number; quality: number },
): Promise<Uint8Array> {
  const instance = getContainer(env.RENDER, `ban:${args.jobId}`)
  ;(instance as any).renewActivityTimeout?.()
  // The saved HTML normally plays immediately. Its GSAP video tween then seeks
  // on every tick while Chromium is still buffering the first decodable frame.
  // Pause the capture copy before DOMContentLoaded, including on retries of
  // older saved jobs. The container advances the timeline for each output frame.
  const html = prepareBannerCaptureHtml(await inlineManagedBannerImages(args.html))
  const res = await instance.fetch('http://render.local/render-banner', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...args, html }),
    signal: AbortSignal.timeout(600_000),
  })
  if (!res.ok) throw new Error(`banner container ${res.status}: ${await res.text().catch(() => '')}`)
  return new Uint8Array(await res.arrayBuffer())
}

// Register before the container starts waiting. Media errors can otherwise end
// the wait immediately, while a stalled request can occupy the entire budget.
const managedAssetBase = 'https://app.xeroflow.io/api/public/banner-assets/'
const managedImageSource = /(<img\b[^<>]*?\s+src\s*=\s*["'])(https:\/\/app\.xeroflow\.io\/api\/public\/banner-assets\/v1\.[a-z0-9._-]+)(?=["'])/gi
const rasterTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])
const maxImageBytes = 4 * 1024 * 1024
const maxInlineImageBytes = 10 * 1024 * 1024

/** Keep managed stills off Chromium's competing media connections during capture. */
export async function inlineManagedBannerImages(html: string, request: typeof fetch = fetch): Promise<string> {
  if (!/<video\b/i.test(html)) return html
  const sources = [...new Set([...html.matchAll(managedImageSource)].map(match => match[2]!))]
  if (!sources.length) return html

  const images = new Map<string, string>()
  const deadline = AbortSignal.timeout(8000)
  let inlineBytes = 0
  for (let start = 0; start < sources.length && !deadline.aborted && inlineBytes < maxInlineImageBytes; start += 3) {
    await Promise.all(sources.slice(start, start + 3).map(async (url) => {
      let size = 0
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      try {
        const response = await request(url, { redirect: 'manual', signal: deadline })
        const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
        const length = Number(response.headers.get('content-length'))
        if (!response.ok || !mime || !rasterTypes.has(mime) || !response.body ||
          length > maxImageBytes || length > maxInlineImageBytes - inlineBytes) {
          await response.body?.cancel()
          return
        }
        const chunks: Uint8Array[] = []
        reader = response.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (size + value.byteLength > maxImageBytes || inlineBytes + value.byteLength > maxInlineImageBytes) {
            throw new Error('Banner still exceeds the inline byte limit')
          }
          inlineBytes += value.byteLength
          size += value.byteLength
          chunks.push(value)
        }
        if (size) images.set(url, `data:${mime};base64,${Buffer.concat(chunks, size).toString('base64')}`)
      } catch {
        inlineBytes -= size
        await reader?.cancel().catch(() => {})
        // Preserve the normal asset URL if the bounded read cannot finish.
      } finally {
        reader?.releaseLock()
      }
    }))
  }
  return html.replace(managedImageSource, (_match, prefix: string, url: string) => prefix + (images.get(url) ?? url))
}

const videoPolicy = `media-src data: ${managedAssetBase};`

const prepareVideoFrames = `<script>
window.__engagrFrame?.seek(0);
(() => {
const managedAssetBase = ${JSON.stringify(managedAssetBase)};
const maxClipBytes = 64 * 1024 * 1024;
const maxBufferedBytes = 128 * 1024 * 1024;
const buffered = new Map();
let bufferedBytes = 0;

async function bufferVideo(url) {
  const controller = new AbortController();
  const expiry = setTimeout(() => controller.abort(), 12000);
  let size = 0;
  try {
    // A complete response avoids another series of Chromium media range requests.
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: controller.signal });
    const mime = response.headers.get('content-type')?.split(';')[0] || '';
    const length = Number(response.headers.get('content-length'));
    if (!response.ok || !mime.startsWith('video/') || !response.body ||
        length > maxClipBytes || length > maxBufferedBytes - bufferedBytes) {
      throw new Error('Could not buffer banner video');
    }
    const reader = response.body.getReader();
    const chunks = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > maxClipBytes || bufferedBytes + value.byteLength > maxBufferedBytes) {
        throw new Error('Banner video exceeds the buffering limit');
      }
      bufferedBytes += value.byteLength;
      size += value.byteLength;
      chunks.push(value);
    }
    if (!size) throw new Error('Banner video response is empty');
    return URL.createObjectURL(new Blob(chunks, { type: mime }));
  } catch (error) {
    bufferedBytes -= size;
    throw error;
  } finally {
    clearTimeout(expiry);
    controller.abort();
  }
}

document.querySelectorAll('video').forEach((video, index) => {
  if (!/^https?:/i.test(video.currentSrc || video.src) || video.readyState >= video.HAVE_CURRENT_DATA) return;
  let timer;
  function stop() {
    clearTimeout(timer);
    video.removeEventListener('progress', arm);
    video.removeEventListener('loadeddata', stop);
    video.removeEventListener('error', retry);
  }
  function retry() {
    stop();
    if (video.readyState >= video.HAVE_CURRENT_DATA) return;
    const url = video.currentSrc || video.src;
    if (!url.startsWith(managedAssetBase) || !/^[a-z0-9_.-]+$/i.test(url.slice(managedAssetBase.length))) {
      video.load();
      return;
    }
    const original = video.getAttribute('src');
    if (!original) {
      video.load();
      return;
    }
    // Reset the failing media request while the replacement buffers so the
    // renderer keeps waiting for a decodable frame.
    video.removeAttribute('src');
    video.load();
    if (!buffered.has(url)) buffered.set(url, bufferVideo(url));
    buffered.get(url).then(prepared => {
      video.src = prepared;
    }, () => {
      video.src = original;
    });
  }
  function arm() {
    clearTimeout(timer);
    // Stagger stalled streams to avoid reopening the entire artboard at once.
    timer = setTimeout(retry, 8000 + (index % 8) * 400);
  }
  if (video.error) {
    retry();
    return;
  }
  video.addEventListener('error', retry);
  video.addEventListener('loadeddata', stop);
  video.addEventListener('progress', arm);
  arm();
});
})();
</script>`

export function prepareBannerCaptureHtml(html: string): string {
  if (!/<video\b/i.test(html)) return html
  // Extend only the generated preview policy. Both paths use the same managed
  // asset URL, and blob media is local to the isolated render document.
  const captureHtml = html.replace(/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/i,
    (tag, start: string, policy: string, end: string) => {
      if (!policy.includes(videoPolicy) || /(?:^|;)\s*connect-src\s/i.test(policy)) return tag
      const scoped = policy.replace(videoPolicy, `media-src data: blob: ${managedAssetBase}; connect-src ${managedAssetBase};`)
      return start + scoped + end
    })
  const end = captureHtml.toLowerCase().lastIndexOf('</body>')
  return end < 0 ? captureHtml + prepareVideoFrames : captureHtml.slice(0, end) + prepareVideoFrames + captureHtml.slice(end)
}

export async function getSourceHtml(env: { AUDIO_BUCKET: R2Bucket }, key: string): Promise<string> {
  const obj = await env.AUDIO_BUCKET.get(key)
  if (!obj) throw new Error(`source html not found: ${key}`)
  return await obj.text()
}

export async function uploadBannerMp4(
  env: { AUDIO_BUCKET: R2Bucket },
  projectId: string,
  _formatKey: string,
  bytes: Uint8Array,
  jobId: string,
  attemptId?: string,
): Promise<{ r2Key: string; url: string; size: number }> {
  const r2Key = attemptId
    ? `banner-videos/${projectId}/${jobId}-${attemptId}.mp4`
    : `banner-videos/${projectId}/${jobId}.mp4`
  await env.AUDIO_BUCKET.put(r2Key, bytes, { httpMetadata: { contentType: 'video/mp4' } })
  return {
    r2Key,
    url: `/api/agency/banner-studio/export-video/jobs/${encodeURIComponent(jobId)}/download`,
    size: bytes.byteLength,
  }
}
