import { apiFetch, apiUrl, readJson } from './http'
import type { UavKey } from './uav'
import { parseTaskResultProcess, parseTaskStatus, type TaskResultProcess, type TaskStatus } from '../types/taskStatus'

export type InspectTaskRow = {
  inspectTaskId: string
  status?: TaskStatus
  resultProcess?: TaskResultProcess
  scene_name?: string
  route_name?: string
  exec_time?: string
  createdAt?: string
  timestamp?: string
  resultTimestamp?: string
}

export async function listInspectTasks(
  uav: UavKey,
  args?: { limit?: number; signal?: AbortSignal },
): Promise<InspectTaskRow[]> {
  const params = new URLSearchParams({
    ip: uav.ip,
    port: String(uav.port),
    limit: String(args?.limit ?? 200),
  })
  const resp = await apiFetch(`${apiUrl('/uav/inspect-tasks')}?${params.toString()}`, { signal: args?.signal })
  if (!resp.ok) throw new Error('load_failed')
  const body = await readJson<{ ok?: boolean; data?: { tasks?: unknown[] } }>(resp)
  const rows = body?.ok && Array.isArray(body?.data?.tasks) ? (body.data!.tasks as any[]) : []
  return rows
    .map((r) => ({
      inspectTaskId: String(r.inspectTaskId || ''),
      status: parseTaskStatus(r.status) ?? undefined,
      resultProcess: parseTaskResultProcess(r.resultProcess) ?? undefined,
      scene_name: typeof r.scene_name === 'string' ? r.scene_name : undefined,
      route_name: typeof r.route_name === 'string' ? r.route_name : undefined,
      exec_time: typeof r.exec_time === 'string' ? r.exec_time : undefined,
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : undefined,
      timestamp: typeof r.timestamp === 'string' ? r.timestamp : undefined,
      resultTimestamp: typeof r.resultTimestamp === 'string' ? r.resultTimestamp : undefined,
    }))
    .filter((r) => r.inspectTaskId)
}

export function getInspectTaskVideoUrl(
  inspectTaskId: string,
  args?: { scene_name?: string; camera?: 'visible' | 'infrared' },
): string {
  const params = new URLSearchParams()
  if (args?.scene_name?.trim()) params.set('scene_name', args.scene_name.trim())
  if (args?.camera === 'infrared') params.set('camera', 'infrared')
  const qs = params.toString()
  return `${apiUrl(`/uav/inspect/${encodeURIComponent(inspectTaskId)}/video`)}${qs ? `?${qs}` : ''}`
}

export type InspectAlbumPhoto = {
  name: string
  size?: number
  mtime?: string | null
}

export async function listInspectTaskAlbum(
  inspectTaskId: string,
  args?: { scene_name?: string; signal?: AbortSignal },
): Promise<InspectAlbumPhoto[]> {
  const params = new URLSearchParams()
  if (args?.scene_name?.trim()) params.set('scene_name', args.scene_name.trim())
  const qs = params.toString()
  const resp = await apiFetch(
    `${apiUrl(`/uav/inspect/${encodeURIComponent(inspectTaskId)}/album`)}${qs ? `?${qs}` : ''}`,
    { signal: args?.signal },
  )
  if (!resp.ok) throw new Error(resp.status === 404 ? 'task_not_found' : 'load_failed')
  const body = await readJson<{
    ok?: boolean
    data?: { photos?: unknown[] }
  }>(resp)
  const rows = body?.ok && Array.isArray(body?.data?.photos) ? body.data!.photos : []
  return rows
    .map((item) => {
      const row = item as { name?: unknown; size?: unknown; mtime?: unknown }
      return {
        name: String(row.name || ''),
        size: typeof row.size === 'number' ? row.size : undefined,
        mtime: typeof row.mtime === 'string' ? row.mtime : null,
      }
    })
    .filter((item) => item.name && /\.png$/i.test(item.name))
}

export function getInspectTaskPhotoUrl(
  inspectTaskId: string,
  fileName: string,
  args?: { scene_name?: string },
): string {
  const params = new URLSearchParams()
  if (args?.scene_name?.trim()) params.set('scene_name', args.scene_name.trim())
  const qs = params.toString()
  return `${apiUrl(
    `/uav/inspect/${encodeURIComponent(inspectTaskId)}/album/${encodeURIComponent(fileName)}`,
  )}${qs ? `?${qs}` : ''}`
}

export async function getInspectTaskPcdArrayBuffer(
  inspectTaskId: string,
  args?: { scene_name?: string; signal?: AbortSignal },
): Promise<ArrayBuffer> {
  const params = new URLSearchParams()
  if (args?.scene_name?.trim()) params.set('scene_name', args.scene_name.trim())
  const qs = params.toString()
  const resp = await apiFetch(
    `${apiUrl(`/uav/inspect/${encodeURIComponent(inspectTaskId)}/pcd`)}${qs ? `?${qs}` : ''}`,
    { signal: args?.signal },
  )
  if (!resp.ok) throw new Error(resp.status === 404 ? 'pcd_not_found' : 'load_failed')
  return await resp.arrayBuffer()
}

export async function createInspectTask(payload: {
  ip: string
  port: string
  scene_name: string
  route_name: string
  exec_time: string
}): Promise<{ taskId: string }> {
  const resp = await apiFetch(apiUrl('/uav/inspect'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const body = await readJson<{ ok?: boolean; error?: string; data?: { taskId?: string } }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'inspect_failed')
  const taskId = body?.data?.taskId
  if (typeof taskId !== 'string' || !taskId.startsWith('TASK_INSPECT_')) {
    throw new Error('invalid_taskId')
  }
  return { taskId }
}

/** 向 UAV 下发 GPS 航线（gps_route_file），返回 TASK_GPSROUTE_* 供匹配 command_ack */
export async function pushGpsRouteFile(payload: {
  ip: string
  port: string
  route_name: string
  scene_name?: string
}): Promise<{ taskId: string }> {
  const resp = await apiFetch(apiUrl('/uav/gps-route-file'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const body = await readJson<{
    ok?: boolean
    error?: string
    data?: { taskId?: string }
  }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'route_push_failed')
  const taskId = body?.data?.taskId
  if (typeof taskId !== 'string' || !taskId.startsWith('TASK_GPSROUTE_')) {
    throw new Error('invalid_route_taskId')
  }
  return { taskId }
}

/** 向 UAV 补发航线（route_file），返回 TASK_ROUTE_* 供匹配 command_ack */
export async function pushRouteFile(payload: {
  ip: string
  port: string
  route_name: string
  scene_name?: string
}): Promise<{ taskId: string }> {
  const resp = await apiFetch(apiUrl('/uav/route-file'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const body = await readJson<{
    ok?: boolean
    error?: string
    data?: { taskId?: string }
  }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'route_push_failed')
  const taskId = body?.data?.taskId
  if (typeof taskId !== 'string' || !taskId.startsWith('TASK_ROUTE_')) {
    throw new Error('invalid_route_taskId')
  }
  return { taskId }
}

