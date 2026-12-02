import * as THREE from 'three'
import { clearGroupChildren } from './dispose'
import { routeWaypointToThreeVector3 } from '../route/coords'
import { normalizeRouteWaypoints } from '../route/normalize'
import type { RouteWaypointWire } from '../route/types'
import {
  sampleTrajectoryPolyline,
  type TrajectoryCoefficients,
} from '../route/sampleTrajectory'

function addPolyline(
  group: THREE.Group,
  pts: THREE.Vector3[],
  color: number,
  dashed: boolean,
) {
  if (pts.length < 2) return
  const lineGeom = new THREE.BufferGeometry().setFromPoints(pts)
  const material = dashed
    ? new THREE.LineDashedMaterial({ color, dashSize: 0.55, gapSize: 0.32 })
    : new THREE.LineBasicMaterial({ color })
  const line = new THREE.Line(lineGeom, material)
  if (dashed) line.computeLineDistances()
  group.add(line)
}

export function buildRouteOverlay(args: {
  group: THREE.Group | null
  waypoints: RouteWaypointWire[]
  /** When present, draw the optimized path instead of straight waypoint segments. */
  trajectory?: TrajectoryCoefficients | null
  options?: {
    pointColor?: number
    lineColor?: number
    optimizedLineColor?: number
    pointRadius?: number
    samplePeriodSec?: number
    /** Planned path as a dashed line (inspect live view). */
    dashed?: boolean
  }
}) {
  const group = args.group
  if (!group) return

  clearGroupChildren(group)

  const sorted = normalizeRouteWaypoints(args.waypoints)
  if (sorted.length === 0 && !(args.trajectory?.trajectories?.length)) return

  const pointColor = args.options?.pointColor ?? 0xffd166
  const lineColor = args.options?.lineColor ?? 0xf97316
  const optimizedLineColor = args.options?.optimizedLineColor ?? 0x38bdf8
  const pointRadius = args.options?.pointRadius ?? 0.1
  const dashed = Boolean(args.options?.dashed)

  for (const wp of sorted) {
    const g = new THREE.SphereGeometry(pointRadius, 12, 12)
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: pointColor }))
    mesh.position.copy(routeWaypointToThreeVector3(wp))
    group.add(mesh)
  }

  const optimizedPts = sampleTrajectoryPolyline(
    args.trajectory,
    args.options?.samplePeriodSec ?? 0.05,
  )
  if (optimizedPts.length >= 2) {
    const pts = optimizedPts.map(([x, y, z]) => routeWaypointToThreeVector3({ x, y, z }))
    addPolyline(group, pts, optimizedLineColor, dashed)
    return
  }

  if (sorted.length >= 2) {
    addPolyline(group, sorted.map(routeWaypointToThreeVector3), lineColor, dashed)
  }
}
