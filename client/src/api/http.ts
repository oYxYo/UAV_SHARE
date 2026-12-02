import { message } from 'antd'

const API_BASE_RAW = (import.meta as any).env?.VITE_API_BASE as string | undefined
const API_BASE_NORM = (API_BASE_RAW ? String(API_BASE_RAW) : '').replace(/\/$/, '')
const AUTH_TOKEN_RAW = (import.meta as any).env?.VITE_AUTH_TOKEN as string | undefined
const AUTH_TOKEN = AUTH_TOKEN_RAW ? String(AUTH_TOKEN_RAW).trim() : ''
const NOTIFY_COOLDOWN_MS = 3000
const lastNotifyAtByStatus = new Map<number | string, number>()

function shouldNotifyStatus(status: number) {
  return status === 401 || status === 403 || status === 409 || status === 503 || status >= 500
}

function notifyWithThrottle(key: number | string, text: string) {
  const now = Date.now()
  const last = lastNotifyAtByStatus.get(key) ?? 0
  if (now - last < NOTIFY_COOLDOWN_MS) return
  lastNotifyAtByStatus.set(key, now)
  message.error(text)
}

function notifyByStatus(status: number) {
  if (status === 401) {
    notifyWithThrottle(401, '鉴权失败（401），请检查登录状态或 AUTH_TOKEN。')
    return
  }
  if (status === 403) {
    notifyWithThrottle(403, 'UAV 未建立安全连接（403），请确认 mTLS / SN 校验通过。')
    return
  }
  if (status === 409) {
    notifyWithThrottle(409, '操作冲突（409），请刷新状态后重试。')
    return
  }
  if (status === 503) {
    notifyWithThrottle(503, 'UAV 离线（503），请检查连接状态。')
    return
  }
  if (status >= 500) {
    notifyWithThrottle(500, '服务异常（500+），请稍后重试或联系管理员。')
  }
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const maybeName = (error as { name?: unknown }).name
  return maybeName === 'AbortError'
}

/**
 * 与 pages 里 hardcode localhost:3001 保持兼容：
 * - 若未配置 VITE_API_BASE，则默认指向本地后端。
 */
export const getApiBase = () => (API_BASE_NORM ? API_BASE_NORM : '')

export const getAuthToken = () => AUTH_TOKEN

export const apiUrl = (path: string) => {
  const base = getApiBase()
  if (!path.startsWith('/')) path = `/${path}`
  return `${base}${path}`
}

function withAuthHeaders(init?: RequestInit): RequestInit | undefined {
  if (!AUTH_TOKEN) return init
  const headers = new Headers(init?.headers || {})
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${AUTH_TOKEN}`)
  }
  return { ...init, headers }
}

export async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    const resp = await fetch(input, withAuthHeaders(init))
    if (shouldNotifyStatus(resp.status)) {
      notifyByStatus(resp.status)
    }
    return resp
  } catch (e) {
    if (isAbortError(e)) {
      throw e
    }
    notifyWithThrottle('network', '网络异常，无法连接后端服务。')
    throw e
  }
}

export async function readJson<T>(resp: Response): Promise<T> {
  return (await resp.json().catch(() => ({}))) as T
}
