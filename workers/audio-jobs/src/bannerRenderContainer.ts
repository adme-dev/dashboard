// workers/audio-jobs/src/bannerRenderContainer.ts — Worker side of the Container
// /render-banner contract: send banner HTML + render params to the container,
// receive MP4 bytes, upload to R2.
import { getContainer } from '@cloudflare/containers'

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
  const html = prepareBannerCaptureHtml(args.html)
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
const prepareVideoFrames = `<script>
window.__engagrFrame?.seek(0);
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
    if (video.readyState < video.HAVE_CURRENT_DATA) video.load();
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
</script>`

export function prepareBannerCaptureHtml(html: string): string {
  if (!/<video\b/i.test(html)) return html
  const end = html.toLowerCase().lastIndexOf('</body>')
  return end < 0 ? html + prepareVideoFrames : html.slice(0, end) + prepareVideoFrames + html.slice(end)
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
