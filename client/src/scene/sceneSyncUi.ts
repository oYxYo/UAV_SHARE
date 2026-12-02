import type { SceneRouteEgress, SceneSyncChangeItem, SceneSyncResult } from '../api/scenes'

export type SceneSyncResultSection = {
  title: string
  items: string[]
  tone?: 'default' | 'error'
}

const SYNC_ERROR_LABELS: Record<string, string> = {
  pcd_not_found: '未找到点云文件',
  refined_pcd_not_found: '未找到优化点云',
  sync_failed: '同步失败',
  network_unreachable: '网络文件夹不可达',
  scene_folder_missing: '缺少 scenes 目录',
  read_failed: '读取目录失败',
  read_scene_root_failed: '无法读取 scene 根目录',
  sync_preview_failed: '对比失败',
  push_failed: '备份失败',
  push_preview_failed: '备份对比失败',
  compare_failed: '对比失败',
}

export function formatRouteEgress(egress: SceneRouteEgress | null | undefined): string | null {
  if (!egress) return null
  const alias = egress.interfaceAlias?.trim() || ''
  if (egress.kind === 'ethernet') {
    return alias && alias !== '以太网' ? `出口：以太网（${alias}）` : '出口：以太网'
  }
  if (egress.kind === 'wifi') {
    return alias && !/^wi-?fi$/i.test(alias) ? `出口：Wi-Fi（${alias}）` : '出口：Wi-Fi'
  }
  if (egress.kind === 'other') return alias ? `出口：${alias}` : '出口：其他网卡'
  if (egress.kind === 'none') return '出口：无到该 IP 的路由'
  if (egress.kind === 'unsupported') return '出口：当前系统无法检测'
  return '出口：未能检测'
}

export function formatSceneSyncError(code: string): string {
  const key = String(code || '').trim()
  return SYNC_ERROR_LABELS[key] || key || '未知错误'
}

export function formatSyncFileSize(bytes?: number): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatSyncChangeAction(action: SceneSyncChangeItem['action']): string {
  return action === 'added' ? '新增' : '覆盖'
}

export function formatSyncChangeKind(kind: SceneSyncChangeItem['kind']): string {
  if (kind === 'pcd') return '点云'
  if (kind === 'metadatas') return 'metadatas'
  if (kind === 'route') return '航线'
  if (kind === 'mappingVideo') return '建图视频'
  return '巡检归档'
}

export function groupSyncChangesByScene(changes: SceneSyncChangeItem[]): Array<{
  sceneKey: string
  items: SceneSyncChangeItem[]
}> {
  const map = new Map<string, SceneSyncChangeItem[]>()
  for (const item of changes) {
    const list = map.get(item.sceneKey) ?? []
    list.push(item)
    map.set(item.sceneKey, list)
  }
  return [...map.entries()].map(([sceneKey, items]) => ({ sceneKey, items }))
}

export type SceneSyncSelectFile = {
  type: 'file'
  item: SceneSyncChangeItem
  label: string
}

export type SceneSyncSelectTask = {
  type: 'inspectTask'
  taskId: string
  label: string
  items: Array<{ item: SceneSyncChangeItem; label: string }>
}

export type SceneSyncSelectRow = SceneSyncSelectFile | SceneSyncSelectTask

function inspectTaskParts(item: SceneSyncChangeItem): { taskId: string; fileLabel: string } | null {
  if (item.kind !== 'inspect') return null
  const rel = String(item.relPath || '').replace(/\\/g, '/').replace(/^\/+/, '')
  const slash = rel.indexOf('/')
  if (slash <= 0 || slash >= rel.length - 1) return null
  return { taskId: rel.slice(0, slash), fileLabel: rel.slice(slash + 1) }
}

/** 场景内的普通文件保持原样；同一巡检任务的文件收进一个文件夹。 */
export function splitSceneSyncRows(items: SceneSyncChangeItem[]): SceneSyncSelectRow[] {
  const files: SceneSyncSelectFile[] = []
  const folders = new Map<string, SceneSyncSelectTask>()
  const folderOrder: string[] = []

  for (const item of items) {
    const task = inspectTaskParts(item)
    if (!task) {
      files.push({ type: 'file', item, label: item.label })
      continue
    }
    let folder = folders.get(task.taskId)
    if (!folder) {
      folder = {
        type: 'inspectTask',
        taskId: task.taskId,
        label: `inspect-result/${task.taskId}`,
        items: [],
      }
      folders.set(task.taskId, folder)
      folderOrder.push(task.taskId)
    }
    folder.items.push({ item, label: task.fileLabel })
  }

  return [
    ...files,
    ...folderOrder.flatMap((taskId) => {
      const folder = folders.get(taskId)
      return folder ? [folder] : []
    }),
  ]
}

export function buildSceneSyncResultSections(result: SceneSyncResult): SceneSyncResultSection[] {
  const sections: SceneSyncResultSection[] = []

  if (result.added.length > 0) {
    sections.push({ title: `新增场景（${result.added.length}）`, items: [...result.added] })
  }
  if (result.updated.length > 0) {
    sections.push({ title: `更新场景（${result.updated.length}）`, items: [...result.updated] })
  }
  if (result.skipped.length > 0) {
    sections.push({
      title: `跳过场景（${result.skipped.length}）`,
      items: [...result.skipped],
    })
  }
  if (result.errors.length > 0) {
    sections.push({
      title: `失败（${result.errors.length}）`,
      tone: 'error',
      items: result.errors.map((e) => {
        const scene = e.sceneKey?.trim() || '—'
        return `${scene}：${formatSceneSyncError(e.error)}`
      }),
    })
  }

  const ir = result.inspectResults
  if (ir && ir.tasks > 0) {
    const items: string[] = [`共 ${ir.tasks} 个巡检任务`]
    if (ir.copied > 0) items.push(`覆盖 ${ir.copied} 个归档文件`)
    if (ir.skipped > 0) items.push(`跳过 ${ir.skipped} 个归档文件（哈希相同）`)
    if (ir.failed > 0) items.push(`归档失败 ${ir.failed} 个文件`)
    sections.push({ title: '巡检归档', items })
  }

  return sections
}

export function sceneSyncHasChanges(result: SceneSyncResult): boolean {
  if (result.added.length || result.updated.length || result.errors.length) return true
  const ir = result.inspectResults
  return Boolean(ir && ir.copied > 0)
}

export function formatSyncElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  const rem = s % 60
  return rem > 0 ? `${m} 分 ${rem} 秒` : `${m} 分`
}

/** 进行中弹窗最短展示，避免请求过快时与下一窗同帧拆装而卡住 */
export const MIN_SCENE_SYNC_BUSY_MS = 400

export function remainingSceneSyncBusyMs(
  startedAt: number,
  minMs: number = MIN_SCENE_SYNC_BUSY_MS,
  now: number = Date.now(),
): number {
  if (!Number.isFinite(startedAt) || !Number.isFinite(minMs) || minMs < 0) return 0
  return Math.max(0, minMs - (now - startedAt))
}

/** 即使剩余 0ms 也走 setTimeout，把下一窗推到下一个宏任务再挂载 */
export function scheduleAfterMinBusy(
  startedAt: number,
  reveal: () => void,
  minMs: number = MIN_SCENE_SYNC_BUSY_MS,
): number {
  return window.setTimeout(reveal, remainingSceneSyncBusyMs(startedAt, minMs))
}
