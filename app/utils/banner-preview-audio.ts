export interface BannerPreviewSoundtrack {
  sync(time: number, playing: boolean, options?: { gesture?: boolean, seek?: boolean, muted?: boolean }): Promise<unknown> | undefined
}

// Start picture and sound together on a cold load. Slow or broken audio must
// still leave the visual preview playable.
export function afterBannerSoundtrackStarts(startup: Promise<unknown> | undefined, play: () => void) {
  if (!startup) {
    play()
    return
  }
  let timeout: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => {
    timeout = setTimeout(resolve, 1500)
  })
  void Promise.race([startup, deadline]).then(() => {
    clearTimeout(timeout)
    play()
  })
}

/** Audio controls for sandboxed saved previews. Exported artwork is unchanged. */
export function withBannerPreviewAudio(html: string): string {
  return html.replace('</body>', `<script>
(function() {
  var tracks = Array.from(document.querySelectorAll('audio')).filter(function(audio) { return audio.volume > 0 || audio.dataset.bannerAudible === 'true'; });
  if (!tracks.length) return;
  var failed = new WeakSet();
  function report(status) {
    window.parent.postMessage({ type: 'banner-preview-audio', status: status }, '*');
  }
  tracks.forEach(function(audio) {
    // The host sends the current sound choice as soon as this frame is ready.
    audio.muted = true;
    var play = audio.play.bind(audio);
    audio.play = function() {
      if (failed.has(audio)) return Promise.resolve();
      return play().catch(function(error) {
        if (error && error.name === 'AbortError') return;
        failed.add(audio);
        report(error && error.name === 'NotAllowedError' ? 'blocked' : 'error');
      });
    };
    audio.addEventListener('error', function() { failed.add(audio); report('error'); });
  });
  window.addEventListener('message', function(event) {
    if (event.source !== window.parent || !event.data || event.data.type !== 'banner-preview-sound' || typeof event.data.muted !== 'boolean') return;
    tracks.forEach(function(audio) { failed.delete(audio); audio.muted = event.data.muted; });
  });
  report('ready');
})();
</script>
</body>`)
}

// Shared HTML is emitted by the banner compiler. Its timeline keeps the full cycle
// duration even when the parent page owns its audio elements.
export function withoutFrameSoundtrack(html: string): string {
  return html.replace(/<audio\b[^>]*><\/audio>/gi, '')
}
