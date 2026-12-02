import { apiFetch, apiUrl, readJson } from './http'
import type { UavKey } from './uav'
import { parseTaskStatus, type TaskStatus } from '../types/taskStatus'

export type MappingIndexChunk = { chunkIndex: number; fileName: string; timestamp?: string }

export async function checkMappingMapName(
  mapName: string,
  options?: { signal?: AbortSignal },
): Promise<{ sceneKey: string; exists: boolean }> {
  const trimmed = mapName.trim()
  if (!trimmed) throw new Error('invalid_request')
  const params = new URLSearchParams({ mapName: trimmed })
  const resp = await apiFetch(`${apiUrl('/uav/mapping/check-name')}?${params.toString()}`, {
    signal: options?.signal,
  })
  if (!resp.ok) throw new Error('check_failed')
  const body = await readJson<{ ok?: boolean; data?: { sceneKey?: string; exists?: boolean } }>(resp)
  const sceneKey = typeof body?.data?.sceneKey === 'string' ? body.data.sceneKey : ''
  const exists = body?.data?.exists === true
  return { sceneKey, exists }
}

export async function getMappingHistory(
  uav: UavKey,
  options?: { signal?: AbortSignal },
): Promise<{ mappingTaskId: string | null; status?: TaskStatus }> {
  const params = new URLSearchParams({ ip: uav.ip, port: String(uav.port) })
  const resp = await apiFetch(`${apiUrl('/uav/mapping/history')}?${params.toString()}`, { signal: options?.signal })
  if (!resp.ok) throw new Error('load_failed')
  const body = await readJson<{ ok?: boolean; data?: any }>(resp)
  const tid = body?.data?.mappingTaskId
  const status = parseTaskStatus(body?.data?.status) ?? undefined
  return { mappingTaskId: typeof tid === 'string' ? tid : null, status }
}

export async function getMappingIndex(
  mappingTaskId: string,
  options?: { signal?: AbortSignal },
): Promise<{ chunks: MappingIndexChunk[] }> {
  const resp = await apiFetch(apiUrl(`/uav/mapping/${encodeURIComponent(mappingTaskId)}/index`), { signal: options?.signal })
  if (!resp.ok) throw new Error('load_failed')
  const body = await readJson<{ ok?: boolean; data?: any }>(resp)
  const chunks = (body && body.data && Array.isArray(body.data.chunks) ? body.data.chunks : []) as any[]
  return {
    chunks: chunks
      .map((c) => ({
        chunkIndex: Number(c.chunkIndex),
        fileName: String(c.fileName || ''),
        timestamp: typeof c.timestamp === 'string' ? c.timestamp : undefined,
      }))
      .filter((c) => Number.isFinite(c.chunkIndex)),
  }
}

export async function getMappingSnapshot(
  mappingTaskId: string,
  options?: { signal?: AbortSignal },
): Promise<{ arrayBuffer: ArrayBuffer; chunkCount: number }> {
  const resp = await apiFetch(apiUrl(`/uav/mapping/${encodeURIComponent(mappingTaskId)}/snapshot`), {
    signal: options?.signal,
  })
  const headerCount = Number(resp.headers.get('x-mapping-chunk-count'))
  const parsedCount = Number.isFinite(headerCount) && headerCount > 0 ? Math.floor(headerCount) : 0
  if (resp.status === 204 || resp.status === 404) {
    return { arrayBuffer: new ArrayBuffer(0), chunkCount: parsedCount }
  }
  if (!resp.ok) throw new Error('snapshot_failed')
  const arrayBuffer = await resp.arrayBuffer()
  return {
    arrayBuffer,
    chunkCount: parsedCount > 0 ? parsedCount : arrayBuffer.byteLength > 0 ? 1 : 0,
  }
}

export async function getMappingChunkArrayBuffer(
  mappingTaskId: string,
  chunkIndex: number,
  options?: { signal?: AbortSignal },
): Promise<ArrayBuffer> {
  const url = apiUrl(
    `/uav/mapping/${encodeURIComponent(mappingTaskId)}/chunk?chunkIndex=${encodeURIComponent(String(chunkIndex))}`,
  )
  const resp = await apiFetch(url, { signal: options?.signal })
  if (!resp.ok) throw new Error('chunk_failed')
  return await resp.arrayBuffer()
}

export async function startMapping(
  uav: UavKey,
  mapName: string,
  record = false,
): Promise<{ mappingTaskId?: string; status?: TaskStatus }> {
  const resp = await apiFetch(apiUrl('/uav/start-mapping'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: uav.ip, port: uav.port, mapName, record: !!record }),
  })
  const body = await readJson<{ ok?: boolean; data?: any; error?: string }>(resp)
  if (!resp.ok || body?.ok === false) {
    const err = body?.error || 'start_mapping_failed'
    throw new Error(typeof err === 'string' ? err : 'start_mapping_failed')
  }
  const tid = body?.data?.mappingTaskId
  const status = parseTaskStatus(body?.data?.status) ?? undefined
  return { mappingTaskId: typeof tid === 'string' ? tid : undefined, status }
}

export async function endMapping(uav: UavKey): Promise<void> {
  const resp = await apiFetch(apiUrl('/uav/end-mapping'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip: uav.ip, port: uav.port }),
  })
  const body = await readJson<{ ok?: boolean; error?: string }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.error || 'end_mapping_failed')
}

