import * as THREE from 'three'
import { buildGeometryFromVoxelMap, voxelMapHasColors, type VoxelValue } from './voxelMap'
import { POINT_CLOUD_POINT_SIZE } from './pointStyle'
import { disposeObject3D } from '../three/dispose'

export type VoxelAggregateRenderer = {
  ensure: () => THREE.Points | null
  rebuildNow: () => { pointCount: number; hasColor: boolean }
  scheduleRebuild: () => void
  clear: () => void
  setHasColor: (v: boolean) => void
}

export function createVoxelAggregateRenderer(args: {
  group: () => THREE.Group | null
  voxelMap: () => Map<string, VoxelValue>
  voxelHasColor: () => boolean
  setVoxelHasColor: (v: boolean) => void
  onBeforeRebuild?: () => void
  onAfterRebuild?: (pointCount: number) => void
  rebuildDebounceMs?: number
}) : VoxelAggregateRenderer {
  const debounceMs = args.rebuildDebounceMs ?? 120

  let points: THREE.Points | null = null
  let rebuildTimer: number | null = null

  const ensure = () => {
    const g = args.group()
    if (!g) return null
    if (points) return points
    const geom = new THREE.BufferGeometry()
    const mat = new THREE.PointsMaterial({ size: POINT_CLOUD_POINT_SIZE, color: 0x9ca3af })
    const pts = new THREE.Points(geom, mat)
    ;(pts as any).rotation.x = -Math.PI / 2
    g.add(pts as unknown as THREE.Object3D)
    points = pts
    return pts
  }

  const rebuildNow = () => {
    args.onBeforeRebuild?.()
    const pts = ensure()
    if (!pts) return { pointCount: 0, hasColor: false }
    const map = args.voxelMap()
    const useColor = args.voxelHasColor() || voxelMapHasColors(map)
    const { geometry, hasColor, pointCount } = buildGeometryFromVoxelMap({
      map,
      hasColor: useColor,
    })
    const old = pts.geometry as THREE.BufferGeometry
    pts.geometry = geometry
    old?.dispose?.()

    const mat0 = pts.material
    if (Array.isArray(mat0)) {
      mat0.forEach((m) => {
        if (m instanceof THREE.PointsMaterial) m.vertexColors = hasColor
      })
    } else if (mat0 instanceof THREE.PointsMaterial) {
      mat0.vertexColors = hasColor
    }

    args.onAfterRebuild?.(pointCount)
    return { pointCount, hasColor }
  }

  const scheduleRebuild = () => {
    if (rebuildTimer != null) {
      window.clearTimeout(rebuildTimer)
    }
    rebuildTimer = window.setTimeout(() => {
      rebuildTimer = null
      rebuildNow()
    }, debounceMs)
  }

  const clear = () => {
    const g = args.group()
    if (rebuildTimer != null) {
      window.clearTimeout(rebuildTimer)
      rebuildTimer = null
    }
    if (g && points) {
      g.remove(points as unknown as THREE.Object3D)
      disposeObject3D(points as unknown as THREE.Object3D)
    }
    points = null
  }

  const setHasColor = (v: boolean) => args.setVoxelHasColor(v)

  return { ensure, rebuildNow, scheduleRebuild, clear, setHasColor }
}

