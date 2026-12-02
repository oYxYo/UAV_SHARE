import type { UavInfo } from '../pages/UavPage'
import { isInFlightTaskStatus, type InspectTaskLocalStatus } from '../types/taskStatus'

/** 与 InspectPage 中 RouteFileWaypoint 一致的可 JSON 结构 */
type RouteFileWaypoint = {
  id?: number
  x: number | string
  y: number | string
  z: number | string
}

export type CanvasBindingPersist = { type: 'draft' } | { type: 'task'; taskId: string }

export type InspectTaskPersistedFields = {
  id: string
  inspectTaskId: string
  title: string
  status: InspectTaskLocalStatus
  createdAt: number
  waypoints: RouteFileWaypoint[]
  sceneName: string
  routeFileName: string
  execTimeForUav: string
  pcdFileName: string
  pcdLastModified: number
  kind?: 'indoor' | 'outdoor'
}

const DB_NAME = 'uav-inspect-tasks-v1'
const DB_VERSION = 1
const STORE_META = 'meta'
const STORE_PCD = 'pcd'

function uavKey(uav: UavInfo): string {
  return uav.serialNumber || `${uav.ip}:${String(uav.port)}`
}

function pcdRecordKey(uav: UavInfo, taskId: string): string {
  return `${uavKey(uav)}::${taskId}`
}

type SnapshotV1 = {
  v: 1
  tasks: InspectTaskPersistedFields[]
  canvasBinding: CanvasBindingPersist
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onerror = () => reject(req.error ?? new Error('idb_open_failed'))
    req.onsuccess = () => resolve(req.result)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META)
      }
      if (!db.objectStoreNames.contains(STORE_PCD)) {
        db.createObjectStore(STORE_PCD)
      }
    }
  })
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const req = tx.objectStore(storeName).get(key)
    req.onsuccess = () => resolve(req.result as T | undefined)
    req.onerror = () => reject(req.error ?? new Error('idb_get_failed'))
  })
}

/** 画布可手动预览的任务状态：待执行或执行中（不含终态） */
export function isInspectTaskCanvasPreviewable(status: InspectTaskLocalStatus): boolean {
  return status === 'queued' || isInFlightTaskStatus(status)
}

/** 与 InspectPage 中 InspectTask 同构，供恢复后 setState */
export type RestoredInspectTask = {
  id: string
  inspectTaskId: string
  title: string
  status: InspectTaskLocalStatus
  createdAt: number
  /** Point cloud content may be lazily loaded. */
  pcdFile: File | null
  /** Used to key previews/caching even when `pcdFile` is still not loaded. */
  pcdLastModified: number
  waypoints: RouteFileWaypoint[]
  sceneName: string
  routeFileName: string
  execTimeForUav: string
  kind?: 'indoor' | 'outdoor'
}

export type RestoredInspectSnapshot = {
  tasks: RestoredInspectTask[]
  canvasBinding: CanvasBindingPersist
}

/**
 * 从 IndexedDB 恢复某 UAV 下的巡检任务列表（含点云 File）与画布绑定。
 */
export async function loadInspectSnapshot(
  uav: UavInfo,
  opts?: { loadPcd?: boolean },
): Promise<RestoredInspectSnapshot | null> {
  const loadPcd = opts?.loadPcd ?? true
  try {
    const db = await openDb()
    const metaKey = uavKey(uav)
    const snap = await idbGet<SnapshotV1>(db, STORE_META, metaKey)
    if (!snap || snap.v !== 1 || !Array.isArray(snap.tasks)) {
      return null
    }

    const tasks: RestoredInspectTask[] = []
    for (const row of snap.tasks) {
      const kind = row.kind === 'outdoor' ? 'outdoor' : 'indoor'
      const pcdLastModified = row.pcdLastModified
      let file: File | null = null
      if (loadPcd && kind !== 'outdoor') {
        const buf = await idbGet<ArrayBuffer>(db, STORE_PCD, pcdRecordKey(uav, row.id))
        if (!buf) continue
        file = new File([buf], row.pcdFileName, {
          type: 'application/octet-stream',
          lastModified: row.pcdLastModified,
        })
      }
      tasks.push({
        id: row.id,
        inspectTaskId: row.inspectTaskId,
        title: row.title,
        status: row.status,
        createdAt: row.createdAt,
        kind,
        pcdFile: file,
        pcdLastModified,
        waypoints: row.waypoints,
        sceneName: row.sceneName,
        routeFileName: row.routeFileName,
        execTimeForUav: row.execTimeForUav,
      })
    }

    const canvasBinding: CanvasBindingPersist = { type: 'draft' }

    return { tasks, canvasBinding }
  } catch {
    return null
  }
}

type InspectTaskLike = {
  id: string
  inspectTaskId: string
  title: string
  status: InspectTaskLocalStatus
  createdAt: number
  pcdFile?: File | null
  pcdLastModified: number
  waypoints: RouteFileWaypoint[]
  sceneName: string
  routeFileName: string
  execTimeForUav: string
  kind?: 'indoor' | 'outdoor'
}

/**
 * 按需加载某个任务的点云内容（IndexedDB -> File）。
 * @param fileName 从任务元信息传入，避免再次读 meta store
 */
export async function loadInspectTaskPcdFile(
  uav: UavInfo,
  taskId: string,
  fileName: string,
  lastModified: number,
): Promise<File | null> {
  try {
    const db = await openDb()
    const buf = await idbGet<ArrayBuffer>(db, STORE_PCD, pcdRecordKey(uav, taskId))
    if (!buf) return null
    return new File([buf], fileName, {
      type: 'application/octet-stream',
      lastModified,
    })
  } catch {
    return null
  }
}

/**
 * 将当前任务列表与画布绑定写入 IndexedDB（按 UAV 分 key）。
 */
export async function saveInspectSnapshot(
  uav: UavInfo,
  tasks: InspectTaskLike[],
  _canvasBinding?: CanvasBindingPersist,
): Promise<void> {
  const db = await openDb()
  const key = uavKey(uav)

  const prev = await idbGet<SnapshotV1>(db, STORE_META, key)
  const prevIds = new Set((prev?.tasks ?? []).map((t) => t.id))
  const nextIds = new Set(tasks.map((t) => t.id))

  const buffers: { taskId: string; buf: ArrayBuffer }[] = []
  for (const t of tasks) {
    if (!t.pcdFile) continue
    buffers.push({ taskId: t.id, buf: await t.pcdFile.arrayBuffer() })
  }

  const serialized: InspectTaskPersistedFields[] = tasks.map((t) => ({
    id: t.id,
    inspectTaskId: t.inspectTaskId,
    title: t.title,
    status: t.status,
    createdAt: t.createdAt,
    waypoints: t.waypoints,
    sceneName: t.sceneName,
    routeFileName: t.routeFileName,
    execTimeForUav: t.execTimeForUav,
    pcdFileName: t.kind === 'outdoor' ? '' : t.pcdFile?.name ?? t.sceneName,
    pcdLastModified: t.pcdLastModified,
    kind: t.kind === 'outdoor' ? 'outdoor' : 'indoor',
  }))

  const snapshot: SnapshotV1 = {
    v: 1,
    tasks: serialized,
    // 预览区绑定不持久化：刷新/重进后默认空白，由页面按执行中任务或用户操作决定
    canvasBinding: { type: 'draft' },
  }

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_PCD], 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('idb_tx_failed'))

    const metaStore = tx.objectStore(STORE_META)
    const pcdStore = tx.objectStore(STORE_PCD)

    for (const id of prevIds) {
      if (!nextIds.has(id)) {
        pcdStore.delete(pcdRecordKey(uav, id))
      }
    }

    for (const { taskId, buf } of buffers) {
      pcdStore.put(buf, pcdRecordKey(uav, taskId))
    }

    if (tasks.length === 0) {
      metaStore.delete(key)
    } else {
      metaStore.put(snapshot, key)
    }
  })
}
