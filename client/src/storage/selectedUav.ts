import type { UavInfo } from '../pages/UavPage'
import { normalizeSerialNumber } from '../uav/serialNumber'

/** 当前页选中的无人机（同 tab 刷新后可恢复；关闭标签页后清除） */
const STORAGE_KEY = 'uav_selected_v2'

function isUavInfo(value: unknown): value is UavInfo {
  if (!value || typeof value !== 'object') return false
  const o = value as Record<string, unknown>
  const sn = normalizeSerialNumber(o.serialNumber)
  return (
    Boolean(sn) &&
    typeof o.id === 'string' &&
    o.id.length > 0 &&
    typeof o.ip === 'string' &&
    o.ip.length > 0 &&
    (typeof o.port === 'string' || typeof o.port === 'number') &&
    String(o.port).length > 0
  )
}

export function loadSelectedUav(): UavInfo | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!isUavInfo(parsed)) return null
    const serialNumber = normalizeSerialNumber(parsed.serialNumber)!
    return {
      serialNumber,
      id: parsed.id,
      ip: parsed.ip,
      port: String(parsed.port),
      ...(typeof parsed.status === 'string' ? { status: parsed.status } : {}),
    }
  } catch {
    return null
  }
}

export function saveSelectedUav(uav: UavInfo): void {
  try {
    const serialNumber = normalizeSerialNumber(uav.serialNumber)
    if (!serialNumber) return
    const payload: UavInfo = {
      serialNumber,
      id: uav.id,
      ip: uav.ip,
      port: String(uav.port),
      ...(typeof uav.status === 'string' ? { status: uav.status } : {}),
    }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // ignore quota / private mode
  }
}

export function clearSelectedUav(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignore
  }
}

/** 生成查询串（不含 `?`）：优先 sn，并附带当前 ip/port 便于直连 API */
export function buildUavSearch(uav: Pick<UavInfo, 'serialNumber' | 'ip' | 'port'>): string {
  const sn = normalizeSerialNumber(uav.serialNumber)
  const params = new URLSearchParams({
    ip: String(uav.ip),
    port: String(uav.port),
  })
  if (sn) params.set('sn', sn)
  return params.toString()
}

/** 带无人机身份的页面路径，例如 `/uav?sn=...&ip=...&port=...` */
export function uavHref(path: string, uav: Pick<UavInfo, 'serialNumber' | 'ip' | 'port'>): string {
  const base = path.startsWith('/') ? path : `/${path}`
  return `${base}?${buildUavSearch(uav)}`
}
