import { apiFetch, readJson } from './http'

const API_BASE_RAW = (import.meta as any).env?.VITE_API_BASE as string | undefined
const API_BASE = (API_BASE_RAW ? String(API_BASE_RAW) : '').replace(/\/$/, '')

const apiUrl = (path: string) => {
  if (!path.startsWith('/')) path = `/${path}`
  return `${API_BASE}${path}`
}

export type SceneRole = 'mission' | 'preview' | 'route' | 'all'

export type SceneSummary = {
  sceneKey: string
  displayName: string
  mission: {
    available: boolean
    origin?: string | null
    syncedAt?: string | null
    uavKey?: string | null
    pcdSize?: number | null
  }
  preview: {
    available: boolean
    origin?: string | null
    mappingTaskId?: string | null
    updatedAt?: string | null
    pcdSize?: number | null
  }
  refined?: {
    available: boolean
    pcdSize?: number | null
  }
  metadatas?: {
    available: boolean
  }
  mappingVideo?: {
    available: boolean
    size?: number | null
    updatedAt?: string | null
  }
  mappingInfraredVideo?: {
    available: boolean
    size?: number | null
    updatedAt?: string | null
  }
}

export type SceneRouteEgress = {
  kind: 'ethernet' | 'wifi' | 'other' | 'none' | 'unknown' | 'unsupported'
  interfaceAlias: string | null
}

export type SceneSyncStatus = {
  reachable: boolean
  dataRoot: string | null
  sceneRoot: string | null
  error: string | null
  egress?: SceneRouteEgress | null
}

export type SceneSyncChangeItem = {
  id: string
  sceneKey: string
  kind: 'pcd' | 'route' | 'inspect' | 'mappingVideo' | 'metadatas'
  action: 'added' | 'updated'
  label: string
  relPath?: string
  size?: number
}

export type SceneSyncPreview = {
  mount?: SceneSyncStatus
  changes: SceneSyncChangeItem[]
  skipped: string[]
  errors: Array<{ sceneKey?: string; error: string }>
  cacheHit?: boolean
}

export type SceneSyncCacheWarm = {
  pull: 'fresh' | 'updated' | 'error' | 'skipped'
  push: 'fresh' | 'updated' | 'error' | 'skipped'
}

export type SceneSyncResult = {
  syncSessionId: string
  added: string[]
  updated: string[]
  skipped: string[]
  errors: Array<{ sceneKey?: string; error: string }>
  inspectResults?: {
    tasks: number
    copied: number
    skipped: number
    failed: number
  }
  mount?: SceneSyncStatus
}

export async function getSceneSyncStatus(ip: string): Promise<SceneSyncStatus> {
  const params = new URLSearchParams({ ip: ip.trim() })
  const resp = await apiFetch(`${apiUrl('/uav/scenes/sync-status')}?${params}`)
  const body = await readJson<{ ok?: boolean; data?: SceneSyncStatus; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'sync_status_failed')
  }
  return body.data
}

export async function warmSceneSyncCache(
  ip: string,
  options?: { signal?: AbortSignal },
): Promise<SceneSyncCacheWarm> {
  const resp = await apiFetch(apiUrl('/uav/scenes/sync-cache/warm'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip }),
    signal: options?.signal,
  })
  const body = await readJson<{ ok?: boolean; data?: SceneSyncCacheWarm; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'sync_cache_warm_failed')
  }
  return body.data
}

export async function previewUavScenes(payload: { ip: string }): Promise<SceneSyncPreview> {
  const resp = await apiFetch(apiUrl('/uav/scenes/sync-preview'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: payload.ip }),
  })
  const body = await readJson<{ ok?: boolean; data?: SceneSyncPreview; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'sync_preview_failed')
  }
  return body.data
}

export async function syncUavScenes(payload: {
  ip: string
  port: string | number
  uavId?: string | null
  selectedItems?: Array<Pick<SceneSyncChangeItem, 'sceneKey' | 'kind' | 'relPath'>>
}): Promise<SceneSyncResult> {
  const resp = await apiFetch(apiUrl('/uav/scenes/sync'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ip: payload.ip,
      port: String(payload.port),
      uavId: payload.uavId ?? undefined,
      selectedItems: payload.selectedItems,
    }),
  })
  const body = await readJson<{ ok?: boolean; data?: SceneSyncResult; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'sync_failed')
  }
  return body.data
}

export async function previewPushUavScenes(payload: { ip: string }): Promise<SceneSyncPreview> {
  const resp = await apiFetch(apiUrl('/uav/scenes/push-preview'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: payload.ip }),
  })
  const body = await readJson<{ ok?: boolean; data?: SceneSyncPreview; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'push_preview_failed')
  }
  return body.data
}

export async function pushUavScenes(payload: {
  ip: string
  sceneKeys: string[]
}): Promise<SceneSyncResult> {
  const resp = await apiFetch(apiUrl('/uav/scenes/push'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ip: payload.ip,
      sceneKeys: payload.sceneKeys,
    }),
  })
  const body = await readJson<{ ok?: boolean; data?: SceneSyncResult; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'push_failed')
  }
  return body.data
}

export async function listScenes(role: SceneRole = 'all'): Promise<SceneSummary[]> {
  const params = new URLSearchParams({ role })
  const resp = await apiFetch(`${apiUrl('/uav/scenes')}?${params}`)
  const body = await readJson<{ ok?: boolean; data?: SceneSummary[] }>(resp)
  if (!resp.ok || !body.ok || !Array.isArray(body.data)) {
    throw new Error('list_scenes_failed')
  }
  return body.data
}

export async function uploadPreviewScenePcd(sceneKey: string, file: File): Promise<void> {
  const key = sceneKey.trim()
  if (!key) throw new Error('invalid_scene_key')
  const fd = new FormData()
  fd.append('file', file)
  const resp = await apiFetch(apiUrl(`/uav/scenes/${encodeURIComponent(key)}/pcd`), {
    method: 'POST',
    body: fd,
  })
  const body = await readJson<{ ok?: boolean; error?: string }>(resp)
  if (!resp.ok || !body.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : 'upload_scene_pcd_failed')
  }
}

export type SceneDeleteMode = 'all' | 'preview' | 'mission' | 'refined' | 'metadatas' | 'inspect'

export type SceneDeleteResult = {
  sceneKey: string
  mode: SceneDeleteMode
  removedAssets?: number
  removedInspectTasks?: number
  removedTaskIds?: string[]
  summary?: SceneSummary
}

export async function deleteScene(
  sceneKey: string,
  mode: SceneDeleteMode,
): Promise<SceneDeleteResult> {
  const key = sceneKey.trim()
  if (!key) throw new Error('invalid_scene_key')
  const params = new URLSearchParams({ mode })
  const resp = await apiFetch(
    `${apiUrl(`/uav/scenes/${encodeURIComponent(key)}`)}?${params}`,
    { method: 'DELETE' },
  )
  const body = await readJson<{ ok?: boolean; data?: SceneDeleteResult; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'delete_scene_failed')
  }
  return body.data
}

export type InspectArchiveRow = {
  sceneKey: string
  displayName: string
  inspectTaskId: string
  scene_name?: string | null
  route_name?: string | null
  status?: string | null
  createdAt?: string | null
  hasPcd?: boolean
  hasVideo?: boolean
  hasInfraredVideo?: boolean
}

export async function listInspectArchives(args?: {
  sceneKey?: string
  signal?: AbortSignal
}): Promise<InspectArchiveRow[]> {
  const params = new URLSearchParams()
  if (args?.sceneKey?.trim()) params.set('sceneKey', args.sceneKey.trim())
  const qs = params.toString()
  const resp = await apiFetch(`${apiUrl('/uav/inspect-archives')}${qs ? `?${qs}` : ''}`, {
    signal: args?.signal,
  })
  const body = await readJson<{ ok?: boolean; data?: InspectArchiveRow[]; error?: string }>(resp)
  if (!resp.ok || !body.ok || !Array.isArray(body.data)) {
    throw new Error(typeof body.error === 'string' ? body.error : 'list_inspect_archives_failed')
  }
  return body.data
}

export async function deleteInspectArchive(
  sceneKey: string,
  inspectTaskId: string,
): Promise<void> {
  const key = sceneKey.trim()
  const tid = inspectTaskId.trim()
  if (!key || !tid) throw new Error('invalid_args')
  const resp = await apiFetch(
    apiUrl(`/uav/scenes/${encodeURIComponent(key)}/inspect-result/${encodeURIComponent(tid)}`),
    { method: 'DELETE' },
  )
  const body = await readJson<{ ok?: boolean; error?: string }>(resp)
  if (!resp.ok || !body.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : 'delete_inspect_archive_failed')
  }
}

export type SceneRefineBackup = {
  reachable: boolean
  action?: 'added' | 'updated' | 'skipped' | null
  error?: string | null
}

export type SceneRefineJob = {
  jobId: string
  sceneKey: string
  status: 'running' | 'succeeded' | 'failed'
  error?: string | null
  message?: string | null
  phase?: 'backup' | null
  backup?: SceneRefineBackup | null
}

export async function startSceneRefine(sceneKey: string, ip?: string | null): Promise<SceneRefineJob> {
  const resp = await apiFetch(apiUrl(`/uav/scenes/${encodeURIComponent(sceneKey)}/refine`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: ip || undefined }),
  })
  const body = await readJson<{ ok?: boolean; data?: SceneRefineJob; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'refine_failed')
  }
  return body.data
}

export async function getSceneRefine(sceneKey: string): Promise<SceneRefineJob> {
  const resp = await apiFetch(apiUrl(`/uav/scenes/${encodeURIComponent(sceneKey)}/refine`))
  const body = await readJson<{ ok?: boolean; data?: SceneRefineJob; error?: string }>(resp)
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'refine_job_not_found')
  }
  return body.data
}

export async function getCurrentSceneRefine(): Promise<SceneRefineJob | null> {
  const resp = await apiFetch(apiUrl('/uav/scenes/refine-status'))
  const body = await readJson<{ ok?: boolean; data?: SceneRefineJob | null; error?: string }>(resp)
  if (!resp.ok || !body.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : 'refine_status_failed')
  }
  return body.data ?? null
}

export async function fetchScenePcdBlob(sceneKey: string, role: 'mission' | 'preview' = 'mission'): Promise<Blob> {
  const params = new URLSearchParams({ role })
  const resp = await apiFetch(
    `${apiUrl(`/uav/scenes/${encodeURIComponent(sceneKey)}/pcd`)}?${params}`,
  )
  if (!resp.ok) {
    const body = (await resp.json().catch(() => ({}))) as { error?: string }
    throw new Error(typeof body.error === 'string' ? body.error : 'fetch_scene_pcd_failed')
  }
  return resp.blob()
}

export async function fetchScenePcdFile(
  scene: SceneSummary,
  role: 'mission' | 'preview' = 'mission',
): Promise<File> {
  const blob = await fetchScenePcdBlob(scene.sceneKey, role)
  const name = scene.displayName || `${scene.sceneKey}.pcd`
  return new File([blob], name, { type: 'application/octet-stream' })
}

/** 建图录制视频 URL（scene/<sceneKey>/visible.mp4 或 infrared.mp4） */
export function getSceneMappingVideoUrl(sceneKey: string, camera: 'visible' | 'infrared' = 'visible'): string {
  const params = camera === 'infrared' ? '?camera=infrared' : ''
  return apiUrl(`/uav/scenes/${encodeURIComponent(sceneKey)}/video${params}`)
}
