import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  applyHeightColorsToGeometry,
  colorGeometryWithCurrentSceneHeight,
  colorGeometryWithSceneHeight,
  computeRobustHeightRange,
  computeRobustHeightRangeFromVoxelMap,
  createSceneHeightRangeState,
  expandSceneHeightRangeFromGeometry,
  HEIGHT_Z_FLOOR,
  heightTToRgb,
  recolorVoxelMapByHeight,
  refreshVoxelMapHeightColors,
  resetSceneHeightRange,
} from '../pointcloud/heightColors'
import { mergeGeometryIntoVoxelMap, type VoxelValue } from '../pointcloud/voxelMap'

function makeGeom(positions: number[]) {
  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
  return geom
}

function makeZGeom(heights: number[]) {
  const positions: number[] = []
  for (const z of heights) positions.push(0, 0, z)
  return makeGeom(positions)
}

describe('scene height range', () => {
  it('expands global min/max across geometries', () => {
    const state = createSceneHeightRangeState()
    const a = expandSceneHeightRangeFromGeometry(state, makeGeom([0, 0, 0, 0, 0, 2]))
    expect(a.expanded).toBe(true)
    expect(a.range).toEqual({ min: 0, max: 2 })

    const b = expandSceneHeightRangeFromGeometry(state, makeGeom([0, 0, 1, 0, 0, 1.5]))
    expect(b.expanded).toBe(false)
    expect(b.range).toEqual({ min: 0, max: 2 })

    const c = expandSceneHeightRangeFromGeometry(state, makeGeom([0, 0, -1, 0, 0, 4]))
    expect(c.expanded).toBe(true)
    expect(c.range).toEqual({ min: -1, max: 4 })
  })

  it('colors new chunk with global range and recolors voxels when range expands', () => {
    const state = createSceneHeightRangeState()
    const map = new Map<string, VoxelValue>()

    const first = makeGeom([0, 0, 0, 0, 0, 1])
    const r1 = colorGeometryWithSceneHeight(state, first)
    expect(r1.range).toEqual({ min: 0, max: 1 })
    mergeGeometryIntoVoxelMap({ map, geometry: first, voxelSize: 0.25 })

    const low = map.get('0,0,0')!
    const high = [...map.values()].find((v) => v.z === 1)!
    expect(low.r).toBeCloseTo(0)
    expect(low.b).toBeCloseTo(1)
    expect(high.r).toBeCloseTo(1)
    expect(high.b).toBeCloseTo(0)

    const second = makeGeom([0, 0, 2])
    const r2 = colorGeometryWithSceneHeight(state, second)
    expect(r2.expanded).toBe(true)
    expect(r2.range).toEqual({ min: 0, max: 2 })
    recolorVoxelMapByHeight(map, r2.range)
    mergeGeometryIntoVoxelMap({ map, geometry: second, voxelSize: 0.25 })

    const mid = [...map.values()].find((v) => v.z === 1)!
    const [mr, mg, mb] = heightTToRgb(0.5)
    expect(mid.r).toBeCloseTo(mr)
    expect(mid.g).toBeCloseTo(mg)
    expect(mid.b).toBeCloseTo(mb)
  })

  it('reset clears range so next chunk starts fresh', () => {
    const state = createSceneHeightRangeState()
    expandSceneHeightRangeFromGeometry(state, makeGeom([0, 0, 5]))
    resetSceneHeightRange(state)
    const next = expandSceneHeightRangeFromGeometry(state, makeGeom([0, 0, 1]))
    expect(next.range).toEqual({ min: 1, max: 1 })
  })

  it('explicit min/max ignores per-geometry relative span', () => {
    const geom = makeGeom([0, 0, 1, 0, 0, 1.2])
    applyHeightColorsToGeometry(geom, { min: 0, max: 2 })
    const col = geom.getAttribute('color') as THREE.BufferAttribute
    const [r0, g0, b0] = heightTToRgb(0.5)
    expect(col.getX(0)).toBeCloseTo(r0)
    expect(col.getY(0)).toBeCloseTo(g0)
    expect(col.getZ(0)).toBeCloseTo(b0)
  })

  it('ignores 1e16 flyers when estimating the color range', () => {
    const heights: number[] = []
    for (let i = 0; i < 40; i++) heights.push((i / 39) * 3)
    heights.push(1e16, -2.8e16, Number.POSITIVE_INFINITY, Number.NaN)
    const range = computeRobustHeightRange(makeZGeom(heights))
    expect(range).not.toBeNull()
    expect(range!.min).toBeCloseTo(0, 5)
    expect(range!.max).toBeCloseTo(3, 5)
  })

  it('trims sparse far-but-finite points once the sample is large enough', () => {
    const heights: number[] = []
    for (let i = 0; i < 400; i++) heights.push((i / 399) * 3)
    heights.push(-48, 67)
    const range = computeRobustHeightRange(makeZGeom(heights))
    expect(range).not.toBeNull()
    expect(range!.min).toBeGreaterThan(-1)
    expect(range!.max).toBeLessThan(4)
  })

  it('does not let a flyer-only chunk expand an existing scene range', () => {
    const state = createSceneHeightRangeState()
    const first = expandSceneHeightRangeFromGeometry(state, makeZGeom([0, 1.5, 3]))
    expect(first.range).toEqual({ min: 0, max: 3 })

    const poisoned = expandSceneHeightRangeFromGeometry(state, makeZGeom([1e16, -1e16]))
    expect(poisoned.expanded).toBe(false)
    expect(poisoned.range).toEqual({ min: 0, max: 3 })
  })

  it('keeps inlier blue-to-red contrast when a chunk contains extreme flyers', () => {
    const state = createSceneHeightRangeState()
    const heights: number[] = []
    for (let i = 0; i < 40; i++) heights.push((i / 39) * 3)
    heights.push(1e16, -1e16)
    const geom = makeZGeom(heights)
    const result = colorGeometryWithSceneHeight(state, geom)
    expect(result.range.min).toBeCloseTo(0, 5)
    expect(result.range.max).toBeCloseTo(3, 5)

    const col = geom.getAttribute('color') as THREE.BufferAttribute
    const [lr, lg, lb] = heightTToRgb(0)
    const [hr, hg, hb] = heightTToRgb(1)
    expect(col.getX(0)).toBeCloseTo(lr)
    expect(col.getY(0)).toBeCloseTo(lg)
    expect(col.getZ(0)).toBeCloseTo(lb)
    expect(col.getX(39)).toBeCloseTo(hr)
    expect(col.getY(39)).toBeCloseTo(hg)
    expect(col.getZ(39)).toBeCloseTo(hb)
  })

  it('ignores underground flyers below zFloor when estimating the color range', () => {
    const heights: number[] = []
    for (let i = 0; i < 40; i++) heights.push((i / 39) * 3)
    heights.push(-49, -12)
    const range = computeRobustHeightRange(makeZGeom(heights))
    expect(range).not.toBeNull()
    expect(range!.min).toBeGreaterThanOrEqual(HEIGHT_Z_FLOOR)
    expect(range!.min).toBeCloseTo(0, 5)
    expect(range!.max).toBeCloseTo(3, 5)
  })

  it('does not let an incoming chunk expand the live range', () => {
    const state = createSceneHeightRangeState()
    const first = makeZGeom([0, 1.5, 3])
    colorGeometryWithCurrentSceneHeight(state, first)
    expect(state.current).toEqual({ min: 0, max: 3 })

    const taller = makeZGeom([0, 8])
    colorGeometryWithCurrentSceneHeight(state, taller)
    expect(state.current).toEqual({ min: 0, max: 3 })
  })

  it('recomputes and shrinks the scene range from the voxel map', () => {
    const state = createSceneHeightRangeState()
    state.current = { min: -49, max: 3 }

    const map = new Map<string, VoxelValue>()
    const positions: number[] = []
    for (let i = 0; i < 40; i++) {
      positions.push(i * 0.3, 0, (i / 39) * 3)
    }
    positions.push(20, 0, -49)
    mergeGeometryIntoVoxelMap({ map, geometry: makeGeom(positions), voxelSize: 0.25 })

    const fromMap = computeRobustHeightRangeFromVoxelMap(map)
    expect(fromMap).not.toBeNull()
    expect(fromMap!.min).toBeGreaterThanOrEqual(HEIGHT_Z_FLOOR)
    expect(fromMap!.max).toBeLessThan(4)

    const result = refreshVoxelMapHeightColors(state, map)
    expect(result.changed).toBe(true)
    expect(result.range.min).toBeGreaterThan(-1)
    expect(result.range.max).toBeLessThan(4)

    const low = [...map.values()].find((v) => Math.abs(v.z) < 0.2)!
    const high = [...map.values()].find((v) => v.z > 2.8)!
    expect(low.b).toBeCloseTo(1)
    expect(high.r).toBeCloseTo(1)
  })

  it('skips recolor when the voxel-map range only jitters', () => {
    const state = createSceneHeightRangeState()
    state.current = { min: 0, max: 3 }
    const map = new Map<string, VoxelValue>()
    const positions: number[] = []
    for (let i = 0; i < 20; i++) positions.push(i * 0.3, 0, (i / 19) * 3.05)
    mergeGeometryIntoVoxelMap({ map, geometry: makeGeom(positions), voxelSize: 0.25 })
    map.forEach((v) => {
      v.r = 0.4
      v.g = 0.4
      v.b = 0.4
    })

    const result = refreshVoxelMapHeightColors(state, map)
    expect(result.changed).toBe(false)
    expect([...map.values()][0].r).toBeCloseTo(0.4)
  })
})
