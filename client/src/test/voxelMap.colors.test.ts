import { describe, expect, it } from 'vitest'
import { buildGeometryFromVoxelMap, mergeGeometryIntoVoxelMap, voxelMapHasColors } from '../pointcloud/voxelMap'
import * as THREE from 'three'
import { applyHeightColorsToGeometry } from '../pointcloud/heightColors'

describe('voxelMap colors', () => {
  it('detects height colors stored in voxels even when hasColor flag is false', () => {
    const map = new Map<string, { x: number; y: number; z: number; r?: number; g?: number; b?: number }>()
    map.set('0,0,0', { x: 0, y: 0, z: 1, r: 0, g: 0, b: 1 })
    map.set('1,0,0', { x: 1, y: 0, z: 2, r: 1, g: 0, b: 0 })

    expect(voxelMapHasColors(map)).toBe(true)

    const { geometry, hasColor } = buildGeometryFromVoxelMap({ map, hasColor: false })
    expect(hasColor).toBe(true)
    expect(geometry.getAttribute('color')).toBeTruthy()
  })

  it('merges geometry with height colors applied, ignoring prior PCD rgb', () => {
    const geom = new THREE.BufferGeometry()
    geom.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.5, 0, 1]), 3),
    )
    geom.setAttribute(
      'color',
      new THREE.BufferAttribute(new Float32Array([1, 1, 1, 1, 1, 1]), 3),
    )

    applyHeightColorsToGeometry(geom)
    const map = new Map<string, { x: number; y: number; z: number; r?: number; g?: number; b?: number }>()
    const r = mergeGeometryIntoVoxelMap({ map, geometry: geom, voxelSize: 0.25 })

    expect(r.added).toBe(2)
    expect(r.hasColor).toBe(true)
    expect(voxelMapHasColors(map)).toBe(true)
    const first = map.values().next().value
    expect(first).toEqual(expect.objectContaining({ r: 0, g: 0, b: 1 }))
  })
})
