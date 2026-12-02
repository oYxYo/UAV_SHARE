import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { routeWaypointToThreeVector3, threeVector3ToRouteWaypoint } from '../route/coords'
import { protocolPosToThree } from '../three/protocolCoordinates'

describe('route/coords', () => {
  it('matches protocolPosToThree for waypoints', () => {
    const wp = { x: 1, y: 2, z: 3 }
    const a = routeWaypointToThreeVector3(wp)
    const b = protocolPosToThree([1, 2, 3])
    expect(a.x).toBe(b.x)
    expect(a.y).toBe(b.y)
    expect(a.z).toBe(b.z)
  })

  it('round-trips pick point through three ↔ route', () => {
    const hit = new THREE.Vector3(4, 1.2, -7)
    const wp = threeVector3ToRouteWaypoint(hit)
    const back = routeWaypointToThreeVector3(wp)
    expect(back.x).toBeCloseTo(hit.x, 8)
    expect(back.y).toBeCloseTo(hit.y, 8)
    expect(back.z).toBeCloseTo(hit.z, 8)
  })
})
