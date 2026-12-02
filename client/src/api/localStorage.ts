import { apiFetch, apiUrl, readJson } from './http'

export type LocalStorageEntry = {
  name: string
  fullPath: string
  isDirectory: boolean
  isRoot: boolean
}

export async function listLocalStorageEntries(args?: {
  dir?: string | null
  signal?: AbortSignal
}): Promise<{
  currentPath: string | null
  parentPath: string | null
  entries: LocalStorageEntry[]
}> {
  const params = new URLSearchParams()
  if (args?.dir) params.set('dir', args.dir)
  const query = params.toString()
  const endpoint = query ? `${apiUrl('/local/storage/list')}?${query}` : apiUrl('/local/storage/list')
  const resp = await apiFetch(endpoint, { signal: args?.signal })
  if (!resp.ok) throw new Error('load_local_storage_failed')

  const body = await readJson<{
    ok?: boolean
    data?: {
      currentPath?: unknown
      parentPath?: unknown
      entries?: unknown[]
    }
  }>(resp)
  if (!body?.ok) throw new Error('load_local_storage_failed')

  const rows = Array.isArray(body?.data?.entries) ? body.data!.entries : []
  return {
    currentPath: typeof body?.data?.currentPath === 'string' ? body.data.currentPath : null,
    parentPath: typeof body?.data?.parentPath === 'string' ? body.data.parentPath : null,
    entries: rows
      .map((item) => ({
        name: String((item as any)?.name || ''),
        fullPath: String((item as any)?.fullPath || ''),
        isDirectory: Boolean((item as any)?.isDirectory),
        isRoot: Boolean((item as any)?.isRoot),
      }))
      .filter((item) => item.name && item.fullPath),
  }
}

export async function getLocalPcdArrayBuffer(pathText: string, args?: { signal?: AbortSignal }): Promise<ArrayBuffer> {
  const params = new URLSearchParams({ path: pathText })
  const resp = await apiFetch(`${apiUrl('/local/storage/pcd')}?${params.toString()}`, { signal: args?.signal })
  if (!resp.ok) throw new Error('load_local_pcd_failed')
  return await resp.arrayBuffer()
}

export function getLocalVideoUrl(pathText: string): string {
  const params = new URLSearchParams({ path: pathText })
  return `${apiUrl('/local/storage/video')}?${params.toString()}`
}

export function getLocalImageUrl(pathText: string): string {
  const params = new URLSearchParams({ path: pathText })
  return `${apiUrl('/local/storage/image')}?${params.toString()}`
}
