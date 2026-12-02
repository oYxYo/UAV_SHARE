import protocol from '../../../shared/taskProtocol.json'

export type TaskStatus =
  | 'sent'
  | 'acknowledged'
  | 'active'
  | 'ending'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type CommandStatus = 'sent' | 'acknowledged' | 'rejected' | 'timed_out'
export type TaskResultProcess = 'success' | 'failed' | 'cancelled'
export type InspectDraftStatus = 'queued'
export type InspectTaskLocalStatus = TaskStatus | InspectDraftStatus

const taskStatuses = new Set<string>(protocol.taskStatuses)
const inFlightTaskStatuses = new Set<string>(protocol.inFlightTaskStatuses)
const terminalTaskStatuses = new Set<string>(protocol.terminalTaskStatuses)
const resultProcesses = new Set<string>(protocol.resultProcesses)

export function parseTaskStatus(value: unknown): TaskStatus | null {
  return typeof value === 'string' && taskStatuses.has(value) ? (value as TaskStatus) : null
}

export function isInFlightTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && inFlightTaskStatuses.has(value)
}

export function isTerminalTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && terminalTaskStatuses.has(value)
}

export function isBusyTaskStatus(value: unknown): boolean {
  return isInFlightTaskStatus(value)
}

export function parseTaskResultProcess(value: unknown): TaskResultProcess | null {
  return typeof value === 'string' && resultProcesses.has(value) ? (value as TaskResultProcess) : null
}

export function taskStatusFromResultProcess(value: unknown): TaskStatus | null {
  const process = parseTaskResultProcess(value)
  if (process === 'success') return 'succeeded'
  if (process === 'failed') return 'failed'
  if (process === 'cancelled') return 'cancelled'
  return null
}
