import { apiFetch } from './http'

const API_BASE_RAW = (import.meta as any).env?.VITE_API_BASE as string | undefined
const API_BASE = (API_BASE_RAW ? String(API_BASE_RAW) : '').replace(/\/$/, '')

const apiUrl = (path: string) => `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`

export type CollisionInterval = {
  trajectoryIndex?: number
  trajectoryNumber?: number
  polynomialIndex?: number
  polynomialNumber?: number
  sourceWaypointIds?: number[]
  polynomialTime?: { start?: number; end?: number }
  startPosition?: [number, number, number]
  endPosition?: [number, number, number]
  bounds?: { min?: [number, number, number]; max?: [number, number, number] }
  voxelStates?: string[]
  samples?: Array<{ position?: [number, number, number] }>
}

export type TrajectoryCoefficientsPreview = {
  format?: string
  version?: number
  totalDuration?: number | null
  trajectories?: Array<{
    trajectoryIndex?: number
    polynomials?: Array<{
      polynomialIndex?: number
      duration?: number
      coefficients?: number[][]
    }>
  }>
}

export type TrajectoryPreview = {
  jobId: string
  status: string
  process: string | null
  collisionFree: boolean
  trajectoryAccepted: boolean
  stem: string
  sceneKey: string
  routeName: string
  mapBound: number[] | null
  summary: {
    trajectoryCount?: number
    polynomialCount?: number
    totalDuration?: number
    checkedSampleCount?: number
    collisionSampleCount?: number
    collisionIntervalCount?: number
  } | null
  collisionIntervals: CollisionInterval[]
  trajectory?: TrajectoryCoefficientsPreview | null
  assetId?: string | null
}

async function parseResponse(resp: Response): Promise<TrajectoryPreview> {
  const body = (await resp.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    data?: TrajectoryPreview
  }
  if (!resp.ok || !body.ok || !body.data) {
    throw new Error(typeof body.error === 'string' ? body.error : 'trajectory_request_failed')
  }
  return body.data
}

export async function previewRouteTrajectory(file: File): Promise<TrajectoryPreview> {
  const data = new FormData()
  data.append('file', file)
  return parseResponse(
    await apiFetch(apiUrl('/library/trajectory/preview'), {
      method: 'POST',
      body: data,
    }),
  )
}

export async function commitRouteTrajectory(jobId: string): Promise<TrajectoryPreview> {
  return parseResponse(
    await apiFetch(
      apiUrl(`/library/trajectory/jobs/${encodeURIComponent(jobId)}/commit`),
      { method: 'POST' },
    ),
  )
}

export async function pushTrajectoryFile(payload: {
  ip: string
  port: string
  route_name: string
  scene_name?: string
}): Promise<{ taskId: string }> {
  const resp = await apiFetch(apiUrl('/uav/trajectory-file'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const body = (await resp.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    data?: { taskId?: string }
  }
  if (!resp.ok || !body.ok) throw new Error(body.error || 'trajectory_push_failed')
  const taskId = body.data?.taskId
  if (typeof taskId !== 'string' || !taskId.startsWith('TASK_TRAJECTORY_')) {
    throw new Error('invalid_trajectory_taskId')
  }
  return { taskId }
}
