import * as THREE from 'three'
import { clearGroupChildren } from './dispose'
import { routeWaypointToThreeVector3 } from '../route/coords'
import {
  sampleCollisionIntervalPolyline,
  sampleTrajectoryPolyline,
  type CollisionIntervalSampleInput,
  type TrajectoryCoefficients,
} from '../route/sampleTrajectory'

function addProtocolPolyline(
  group: THREE.Group,
  protocolPts: Array<[number, number, number]>,
  color: number,
) {
  if (protocolPts.length < 2) return
  const pts = protocolPts.map(([x, y, z]) => routeWaypointToThreeVector3({ x, y, z }))
  const geom = new THREE.BufferGeometry().setFromPoints(pts)
  const line = new THREE.Line(geom, new THREE.LineBasicMaterial({ color }))
  group.add(line)
}

/** Straight segments connecting draft waypoints in table order. */
export function buildDraftWaypointPath(args: {
  group: THREE.Group | null
  waypoints: Array<{ x: string | number; y: string | number; z: string | number }>
  lineColor?: number
}) {
  const group = args.group
  if (!group) return
  clearGroupChildren(group)

  const pts: THREE.Vector3[] = []
  for (const wp of args.waypoints) {
    const x = Number(wp.x)
    const y = Number(wp.y)
    const z = Number(wp.z)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    pts.push(routeWaypointToThreeVector3({ x, y, z }))
  }
  if (pts.length < 2) return

  const geom = new THREE.BufferGeometry().setFromPoints(pts)
  const line = new THREE.Line(
    geom,
    new THREE.LineBasicMaterial({ color: args.lineColor ?? 0xf97316 }),
  )
  group.add(line)
}

/** Optimized trajectory polyline plus red collision intervals on top. */
export function buildOptimizedTrajectoryPath(args: {
  group: THREE.Group | null
  trajectory: TrajectoryCoefficients | null | undefined
  collisionIntervals?: CollisionIntervalSampleInput[] | null
  pathColor?: number
  collisionColor?: number
  samplePeriodSec?: number
}) {
  const group = args.group
  if (!group) return
  clearGroupChildren(group)

  const pathPts = sampleTrajectoryPolyline(args.trajectory, args.samplePeriodSec ?? 0.05)
  addProtocolPolyline(group, pathPts, args.pathColor ?? 0x38bdf8)

  for (const interval of args.collisionIntervals || []) {
    const collisionPts = sampleCollisionIntervalPolyline(
      args.trajectory,
      interval,
      Math.min(args.samplePeriodSec ?? 0.05, 0.02),
    )
    addProtocolPolyline(group, collisionPts, args.collisionColor ?? 0xef4444)
  }
}
