type AmapWindow = Window & {
  _AMapSecurityConfig?: { securityJsCode: string }
  AMap?: unknown
}

let loading: Promise<unknown> | null = null

export function amapKey() {
  return String((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_AMAP_KEY || '').trim()
}

export function loadAmapApi(): Promise<any> {
  const key = amapKey()
  const security = String(
    (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_AMAP_SECURITY_JS_CODE || '',
  ).trim()
  if (!key) return Promise.reject(new Error('missing_amap_key'))
  const host = window as AmapWindow
  if (security) host._AMapSecurityConfig = { securityJsCode: security }
  if (host.AMap) return Promise.resolve(host.AMap)
  if (loading) return loading
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(key)}&plugin=AMap.Scale,AMap.ToolBar,AMap.PlaceSearch,AMap.AutoComplete`
    script.async = true
    script.onload = () => {
      if (host.AMap) resolve(host.AMap)
      else reject(new Error('amap_load_failed'))
    }
    script.onerror = () => {
      loading = null
      reject(new Error('amap_load_failed'))
    }
    document.head.appendChild(script)
  })
  return loading
}
