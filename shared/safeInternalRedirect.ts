/**
 * Only same-origin relative paths are allowed as a post-login return target.
 * Rejects protocol-relative (`//evil`), backslash tricks (`/\evil`), absolute URLs and
 * control characters, so a crafted `?redirect=` can never leave the app origin.
 */
export function safeInternalRedirect(value: unknown, fallback = '/agency'): string {
  const candidate = Array.isArray(value) ? value[0] : value
  if (typeof candidate !== 'string' || !candidate.startsWith('/')) return fallback
  if (candidate.startsWith('//') || candidate.startsWith('/\\')) return fallback
  for (let i = 0; i < candidate.length; i++) {
    if (candidate.charCodeAt(i) < 0x20) return fallback
  }
  return candidate
}
