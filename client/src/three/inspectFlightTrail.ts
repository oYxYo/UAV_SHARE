import * as THREE from 'three'
import { protocolPosToThree } from './protocolCoordinates'

const MIN_STEP_M = 0.08

export type InspectFlightTrailHandle = {
  appendProtocolPos: (pos: [number, number, number] | number[]) => void
  reset: () => void
  dispose: () => void
}

/** Solid polyline of the UAV's actual inspect path (protocol XYZ). */
export function createInspectFlightTrail(
  group: THREE.Group,
  color = 0xf97316,
): InspectFlightTrailHandle {
  const pts: THREE.Vector3[] = []
  const geom = new THREE.BufferGeometry()
  const mat = new THREE.LineBasicMaterial({ color })
  const line = new THREE.Line(geom, mat)
  line.name = 'inspect-actual-flight'
  line.visible = false
  group.add(line)

  const sync = () => {
    if (pts.length < 2) {
      line.visible = false
      return
    }
    geom.setFromPoints(pts)
    line.visible = true
  }

  return {
    appendProtocolPos(pos) {
      if (!pos || pos.length < 3) return
      const x = Number(pos[0])
      const y = Number(pos[1])
      const z = Number(pos[2])
      if (![x, y, z].every(Number.isFinite)) return
      const next = protocolPosToThree([x, y, z])
      const prev = pts[pts.length - 1]
      if (prev && prev.distanceToSquared(next) < MIN_STEP_M * MIN_STEP_M) return
      pts.push(next)
      sync()
    },
    reset() {
      pts.length = 0
      geom.setFromPoints([])
      line.visible = false
    },
    dispose() {
      group.remove(line)
      geom.dispose()
      mat.dispose()
    },
  }
}
