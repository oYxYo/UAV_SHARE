import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { removeOutlierPointsGeometry } from '../pointcloud/removeOutliers'

function geometryFromPoints(points: Array<[number, number, number]>): THREE.BufferGeometry {
  const positions = new Float32Array(points.length * 3)
  for (let i = 0; i < points.length; i++) {
    positions[i * 3] = points[i][0]
    positions[i * 3 + 1] = points[i][1]
    positions[i * 3 + 2] = points[i][2]
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  return g
}

describe('removeOutlierPointsGeometry', () => {
  it('removes distant flyers while keeping the main cluster', () => {
    const points: Array<[number, number, number]> = []
    for (let i = 0; i < 200; i++) {
      points.push([i * 0.01, (i % 10) * 0.01, (i % 7) * 0.01])
    }
    points.push([500, 0, 0], [0, 800, 0], [-1000, -1000, -1000])

    const source = geometryFromPoints(points)
    const filtered = removeOutlierPointsGeometry(source)
    const pos = filtered.getAttribute('position') as THREE.BufferAttribute
    expect(pos.count).toBeLessThan(points.length)
    expect(pos.count).toBeGreaterThanOrEqual(180)

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i)
      const y = pos.getY(i)
      const z = pos.getZ(i)
      expect(Math.hypot(x, y, z)).toBeLessThan(50)
    }
  })

  it('returns source when cloud is compact', () => {
    const points: Array<[number, number, number]> = []
    for (let i = 0; i < 50; i++) {
      points.push([i * 0.1, i * 0.05, i * 0.02])
    }
    const source = geometryFromPoints(points)
    const filtered = removeOutlierPointsGeometry(source)
    expect(filtered).toBe(source)
  })

  it('sample mode returns the source geometry for a compact cloud', () => {
    const points: Array<[number, number, number]> = []
    for (let i = 0; i < 50; i++) {
      points.push([i * 0.1, i * 0.05, i * 0.02])
    }
    const source = geometryFromPoints(points)
    const filtered = removeOutlierPointsGeometry(source, { mode: 'sample' })
    expect(filtered).toBe(source)
  })
})
