import { rewriteVideoStreamUrl } from '../video/videoStreamUrl'
import { apiFetch, apiUrl, readJson } from './http'

export type UavKey = { ip: string; port: string }

export type UavStatus = 'connecting' | 'success' | 'failed'

export async function getUavDetail(
  uav: UavKey,
  options?: { signal?: AbortSignal },
): Promise<{ id?: string; status?: UavStatus }> {
  const params = new URLSearchParams({ ip: uav.ip, port: String(uav.port) })
  const resp = await apiFetch(`${apiUrl('/uav/detail')}?${params.toString()}`, { signal: options?.signal })
  const body = await readJson<{ ok?: boolean; data?: any }>(resp)
  const st = body?.data?.status
  const id = body?.data?.id
  return {
    id: typeof id === 'string' ? id : undefined,
    status: st === 'connecting' || st === 'success' || st === 'failed' ? st : undefined,
  }
}

export async function renameUav(uav: UavKey, nextId: string): Promise<void> {
  const resp = await apiFetch(apiUrl('/uav/rename'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: uav.ip, port: uav.port, id: nextId }),
  })
  const body = await readJson<{ ok?: boolean; error?: string }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'rename_failed')
}

export async function setLowBatteryMode(uav: UavKey, mode: 'return' | 'land'): Promise<void> {
  const resp = await apiFetch(apiUrl('/uav/low-battery-mode'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: uav.ip, port: uav.port, mode }),
  })
  const body = await readJson<{ ok?: boolean; error?: string }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'set_low_battery_failed')
}

export type RtkConfigPayload = {
  host: string
  servicePort: number
  mountpoint: string
  username: string
  password: string
  tls: boolean
}

export async function setRtkConfig(uav: UavKey, config: RtkConfigPayload): Promise<{ taskId: string }> {
  const resp = await apiFetch(apiUrl('/uav/rtk-config'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ip: uav.ip,
      port: uav.port,
      host: config.host,
      servicePort: config.servicePort,
      mountpoint: config.mountpoint,
      username: config.username,
      password: config.password,
      tls: config.tls,
    }),
  })
  const body = await readJson<{ ok?: boolean; error?: string; data?: { taskId?: string } }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'set_rtk_config_failed')
  const taskId = body?.data?.taskId
  if (typeof taskId !== 'string' || !taskId.startsWith('TASK_RTK_CONFIG_') || taskId === 'TASK_RTK_CONFIG_') {
    throw new Error('invalid_taskId')
  }
  return { taskId }
}

export async function setLightIntensity(uav: UavKey, intensity: number): Promise<void> {
  const resp = await apiFetch(apiUrl('/uav/light-intensity'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: uav.ip, port: uav.port, level: intensity }),
  })
  const body = await readJson<{ ok?: boolean; error?: string }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'set_light_failed')
}

export async function commandReturn(uav: UavKey): Promise<{ taskId: string }> {
  const resp = await apiFetch(apiUrl('/uav/return'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: uav.ip, port: uav.port }),
  })
  const body = await readJson<{ ok?: boolean; error?: string; data?: { taskId?: string } }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'return_failed')
  const taskId = body?.data?.taskId
  if (typeof taskId !== 'string' || !taskId) throw new Error('invalid_return_taskId')
  return { taskId }
}

export async function commandLand(uav: UavKey): Promise<{ taskId: string }> {
  const resp = await apiFetch(apiUrl('/uav/land'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: uav.ip, port: uav.port }),
  })
  const body = await readJson<{ ok?: boolean; error?: string; data?: { taskId?: string } }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'land_failed')
  const taskId = body?.data?.taskId
  if (typeof taskId !== 'string' || !taskId) throw new Error('invalid_land_taskId')
  return { taskId }
}

export type LatestVideoStreams = {
  visible: string | null
  infrared: string | null
}

export async function getLatestVideoStreams(
  uav: UavKey,
  options?: { signal?: AbortSignal },
): Promise<LatestVideoStreams | null> {
  const params = new URLSearchParams({ ip: uav.ip, port: String(uav.port) })
  const resp = await apiFetch(`${apiUrl('/uav/video-stream/latest')}?${params.toString()}`, { signal: options?.signal })
  if (!resp.ok) return null
  const body = await readJson<{
    ok?: boolean
    data?: {
      URL?: unknown
      cameras?: { visible?: { URL?: unknown }; infrared?: { URL?: unknown } }
    } | null
  }>(resp)
  if (!body?.data) return null
  const visibleRaw = body.data.cameras?.visible?.URL ?? body.data.URL
  const infraredRaw = body.data.cameras?.infrared?.URL
  return {
    visible: typeof visibleRaw === 'string' ? rewriteVideoStreamUrl(visibleRaw) : null,
    infrared: typeof infraredRaw === 'string' ? rewriteVideoStreamUrl(infraredRaw) : null,
  }
}

export async function getLatestVideoStreamUrl(
  uav: UavKey,
  options?: { signal?: AbortSignal },
): Promise<string | null> {
  const streams = await getLatestVideoStreams(uav, options)
  return streams?.visible ?? null
}

export async function getTaskVideoStreamUrl(
  uav: UavKey,
  taskId: string,
  options?: { signal?: AbortSignal },
): Promise<string | null> {
  const params = new URLSearchParams({ ip: uav.ip, port: String(uav.port), taskId: String(taskId) })
  const resp = await apiFetch(`${apiUrl('/uav/task-video')}?${params.toString()}`, { signal: options?.signal })
  if (!resp.ok) return null
  const body = await readJson<{ ok?: boolean; data?: { URL?: unknown } | null }>(resp)
  const url = body?.data?.URL
  return typeof url === 'string' ? rewriteVideoStreamUrl(url) : null
}

