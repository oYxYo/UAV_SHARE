import * as THREE from 'three'
import type { RouteWaypoint } from './types'
import { protocolPosToThree, threePosToProtocol } from '../three/protocolCoordinates'

/**
 * 航点与机载/协议坐标系一致：`(x, y, z)` 且 `z` 为高度。
 * 显示到 Three（Y-up）时与 PCD / UAV 位姿共用 {@link protocolPosToThree}：`(x, z, -y)`。
 */
export function routeWaypointToThreeVector3(wp: Pick<RouteWaypoint, 'x' | 'y' | 'z'>): THREE.Vector3 {
  return protocolPosToThree([wp.x, wp.y, wp.z])
}

/** Three 世界点 → 协议航点坐标（选点写入表格用）。 */
export function threeVector3ToRouteWaypoint(pos: THREE.Vector3): Pick<RouteWaypoint, 'x' | 'y' | 'z'> {
  const [x, y, z] = threePosToProtocol(pos)
  return { x, y, z }
}
