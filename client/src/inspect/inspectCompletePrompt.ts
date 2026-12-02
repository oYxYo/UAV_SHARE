import type { InspectTaskLocalStatus } from '../types/taskStatus'
import { parseTaskStatus, taskStatusFromResultProcess } from '../types/taskStatus'

export const INSPECT_COMPLETE_SUPPRESS_PATHS = ['/scan-map', '/manual-flight'] as const

export type InspectCompletePromptStatus = Extract<InspectTaskLocalStatus, 'succeeded' | 'failed' | 'cancelled'>

export type InspectCompletePrompt = {
  inspectTaskId: string
  status: InspectCompletePromptStatus
  sceneName?: string | null
  routeName?: string | null
  ip?: string | null
  port?: string | null
  serialNumber?: string | null
}

export function isInspectCompletePromptSuppressed(pathname: string): boolean {
  const path = String(pathname || '').split('?')[0]
  return INSPECT_COMPLETE_SUPPRESS_PATHS.some((p) => path === p || path.startsWith(`${p}/`))
}

export function inspectCompleteFailureShouldSkipPrompt(failure?: {
  code?: string | null
  message?: string | null
} | null): boolean {
  const code = String(failure?.code || failure?.message || '').trim()
  return code === 'route_not_found' || code === 'trajectory_not_found'
}

export function inspectCompleteTitle(status: InspectCompletePromptStatus): string {
  switch (status) {
    case 'succeeded':
      return '巡检任务已完成'
    case 'cancelled':
      return '巡检任务已取消'
    default:
      return '巡检任务已结束'
  }
}

export function asInspectCompletePromptStatus(status: unknown): InspectCompletePromptStatus | null {
  const parsed = parseTaskStatus(status)
  if (parsed === 'succeeded' || parsed === 'failed' || parsed === 'cancelled') return parsed
  return null
}

export function inspectCompleteStatusFromResultProcess(process: unknown): InspectCompletePromptStatus | null {
  const status = taskStatusFromResultProcess(typeof process === 'string' ? process : null)
  if (status === 'succeeded' || status === 'failed' || status === 'cancelled') return status
  return null
}

export function resolveInspectionDeepLink(args: {
  inspectTaskId?: string | null
  uavTasks: Array<{ key: string; inspectTaskId: string }>
  archiveTasks: Array<{ key: string; inspectTaskId: string; sceneKey?: string }>
  hasUav: boolean
}): { sourceTab: 'uav' | 'archive'; taskKey: string; sceneKey?: string } | null {
  const id = String(args.inspectTaskId || '').trim()
  if (!id) return null
  if (args.hasUav) {
    const uavMatch = args.uavTasks.find((t) => t.inspectTaskId === id)
    if (uavMatch) return { sourceTab: 'uav', taskKey: uavMatch.key }
  }
  const archiveMatch = args.archiveTasks.find((t) => t.inspectTaskId === id)
  if (archiveMatch) {
    return { sourceTab: 'archive', taskKey: archiveMatch.key, sceneKey: archiveMatch.sceneKey }
  }
  return null
}
