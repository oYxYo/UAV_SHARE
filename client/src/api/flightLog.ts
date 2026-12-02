import { apiFetch, apiUrl, readJson } from './http'
import type { UavKey } from './uav'
import type { FlightLogEvent, FlightLogEventType } from '../types/flightLog'

export async function listFlightLogEvents(
  uav: UavKey,
  args?: {
    limit?: number
    taskId?: string
    types?: FlightLogEventType[]
    sinceTs?: string
    signal?: AbortSignal
  },
): Promise<FlightLogEvent[]> {
  const params = new URLSearchParams({
    ip: uav.ip,
    port: String(uav.port),
  })
  if (args?.limit != null) params.set('limit', String(args.limit))
  if (args?.taskId) params.set('taskId', args.taskId)
  if (args?.types && args.types.length > 0) params.set('types', args.types.join(','))
  if (args?.sinceTs) params.set('since', args.sinceTs)

  const resp = await apiFetch(`${apiUrl('/uav/flight-log')}?${params.toString()}`, { signal: args?.signal })
  const body = await readJson<{ ok?: boolean; data?: { events?: unknown } }>(resp)
  if (!resp.ok || body?.ok === false) throw new Error(body?.data ? 'load_failed' : 'load_failed')

  const events = Array.isArray(body?.data?.events) ? (body.data!.events as FlightLogEvent[]) : []
  return events
}

