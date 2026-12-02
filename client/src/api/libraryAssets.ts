import { apiFetch } from './http'
import type { TrajectoryCoefficientsPreview } from './trajectory'

const API_BASE_RAW = (import.meta as any).env?.VITE_API_BASE as string | undefined
const API_BASE = (API_BASE_RAW ? String(API_BASE_RAW) : '').replace(/\/$/, '')

const apiUrl = (path: string) => {
  if (!path.startsWith('/')) path = `/${path}`
  return `${API_BASE}${path}`
}

export type LibraryAsset = {
  id: string
  kind: 'route'
  name: string
  size: number
  createdAt: number
  sceneKey?: string | null
  sceneName?: string | null
  routeType?: 'gps' | 'local' | null
  /** Seconds; first `totalDuration` in the companion trajectory JSON. */
  totalDuration?: number | null
}

export async function uploadGpsRouteFile(file: File): Promise<{ id: string; name: string }> {
  const body = new FormData()
  body.set('kind', 'route')
  body.set('file', file)
  const resp = await apiFetch(apiUrl('/library/upload'), { method: 'POST', body })
  const json = (await resp.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    data?: { id?: string; name?: string }
  }
  if (!resp.ok || !json.ok || !json.data?.id) throw new Error(json.error || 'upload_failed')
  return { id: json.data.id, name: json.data.name || file.name }
}

export async function listLibraryAssets(
  options?: { sceneKey?: string },
): Promise<LibraryAsset[]> {
  const params = new URLSearchParams({ kind: 'route' })
  if (options?.sceneKey?.trim()) params.set('sceneKey', options.sceneKey.trim())
  const resp = await apiFetch(`${apiUrl('/library/assets')}?${params}`)
  const body = (await resp.json()) as { ok?: boolean; data?: LibraryAsset[] }
  if (!resp.ok || !body.ok || !Array.isArray(body.data)) {
    throw new Error('加载资源库列表失败')
  }
  return body.data
}

export async function fetchLibraryAssetBlob(id: string): Promise<Blob> {
  const resp = await apiFetch(apiUrl(`/library/assets/${encodeURIComponent(id)}/file`))
  if (!resp.ok) {
    throw new Error('从资源库读取文件失败')
  }
  return resp.blob()
}

export async function fetchLibraryAssetTrajectory(
  id: string,
): Promise<TrajectoryCoefficientsPreview | null> {
  const resp = await apiFetch(apiUrl(`/library/assets/${encodeURIComponent(id)}/trajectory`))
  if (resp.status === 404) return null
  const body = (await resp.json().catch(() => ({}))) as {
    ok?: boolean
    data?: { trajectory?: TrajectoryCoefficientsPreview }
    error?: string
  }
  if (!resp.ok || !body.ok || !body.data?.trajectory) {
    if (body.error === 'trajectory_not_found') return null
    throw new Error(typeof body.error === 'string' ? body.error : '加载轨迹失败')
  }
  return body.data.trajectory
}

export async function fetchLibraryTrajectoryByRouteName(args: {
  routeName: string
  sceneKey?: string | null
}): Promise<TrajectoryCoefficientsPreview | null> {
  const params = new URLSearchParams({ routeName: args.routeName })
  if (args.sceneKey?.trim()) params.set('sceneKey', args.sceneKey.trim())
  const resp = await apiFetch(`${apiUrl('/library/trajectory')}?${params}`)
  if (resp.status === 404) return null
  const body = (await resp.json().catch(() => ({}))) as {
    ok?: boolean
    data?: { trajectory?: TrajectoryCoefficientsPreview }
    error?: string
  }
  if (!resp.ok || !body.ok || !body.data?.trajectory) {
    if (body.error === 'trajectory_not_found' || body.error === 'not_found') return null
    throw new Error(typeof body.error === 'string' ? body.error : '加载轨迹失败')
  }
  return body.data.trajectory
}

export async function deleteLibraryAsset(id: string): Promise<void> {
  const resp = await apiFetch(apiUrl(`/library/assets/${encodeURIComponent(id)}`), { method: 'DELETE' })
  const body = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string }
  if (!resp.ok || !body.ok) {
    const err = typeof body.error === 'string' ? body.error : 'delete_failed'
    throw new Error(err)
  }
}

export const getApiBase = () => API_BASE
