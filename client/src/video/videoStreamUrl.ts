/** Rewrite localhost play URLs so LAN clients connect to the control-host MediaMTX. */
export function rewriteVideoStreamUrl(url: string): string {
  if (!url) return url
  if (typeof window === 'undefined' || !window.location?.hostname) return url

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return url
  }

  const localHosts = new Set(['localhost', '127.0.0.1'])
  if (!['ws:', 'wss:', 'http:', 'https:'].includes(parsed.protocol)) return url
  if (!localHosts.has(parsed.hostname)) return url

  parsed.hostname = window.location.hostname
  return parsed.toString()
}
