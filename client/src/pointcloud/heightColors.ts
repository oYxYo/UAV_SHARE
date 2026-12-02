import * as THREE from 'three'
import type { VoxelValue } from './voxelMap'

export type HeightAxis = 'x' | 'y' | 'z'

export type SceneHeightRange = { min: number; max: number }

export type SceneHeightRangeState = { current: SceneHeightRange | null }

export type HeightRangeOptions = {
  heightAxis?: HeightAxis
  /**
   * 仅 heightAxis=z 时生效：低于此高度不参与区间估计。
   * 默认 HEIGHT_Z_FLOOR（近地原点下留 2m）。传 -Infinity 可关闭。
   */
  zFloor?: number
}

/** 超出此绝对值的高度视为飞点，不参与着色区间 */
export const HEIGHT_ABS_LIMIT = 1e4
/** 近地原点场景：地面以下只留 2m，更低的点仍绘制但不撑着色区间 */
export const HEIGHT_Z_FLOOR = -2
/** 样本足够时丢掉两端各 0.5%，避免稀疏远点撑爆区间 */
const HEIGHT_TRIM_RATIO = 0.005
/** 大点云只抽样估计分位，避免主线程排序千万点 */
const HEIGHT_SAMPLE_CAP = 131_072
const HEIGHT_ROBUST_MIN_COUNT = 8
/** 全局重算后，区间变化小于该绝对值则跳过整图重上色 */
const HEIGHT_RANGE_MIN_ABS_CHANGE = 0.3
/** 或小于当前跨度的该比例时视为抖动 */
const HEIGHT_RANGE_REL_CHANGE = 0.05

/** 将归一化高度 t∈[0,1] 映射为 RGB（低→蓝，高→红） */
export function heightTToRgb(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t))
  if (x < 0.25) {
    const u = x / 0.25
    return [0, u, 1]
  }
  if (x < 0.5) {
    const u = (x - 0.25) / 0.25
    return [0, 1, 1 - u]
  }
  if (x < 0.75) {
    const u = (x - 0.5) / 0.25
    return [u, 1, 0]
  }
  const u = (x - 0.75) / 0.25
  return [1, 1 - u, 0]
}

export function createSceneHeightRangeState(): SceneHeightRangeState {
  return { current: null }
}

export function resetSceneHeightRange(state: SceneHeightRangeState): void {
  state.current = null
}

function readAxisHeight(pos: THREE.BufferAttribute, i: number, axis: HeightAxis): number {
  if (axis === 'x') return pos.getX(i)
  if (axis === 'y') return pos.getY(i)
  return pos.getZ(i)
}

function readVoxelHeight(v: VoxelValue, axis: HeightAxis): number {
  if (axis === 'x') return v.x
  if (axis === 'y') return v.y
  return v.z
}

function resolveAxis(options?: HeightRangeOptions): HeightAxis {
  return options?.heightAxis ?? 'z'
}

function resolveZFloor(axis: HeightAxis, options?: HeightRangeOptions): number {
  if (axis !== 'z') return Number.NEGATIVE_INFINITY
  return options?.zFloor ?? HEIGHT_Z_FLOOR
}

function isUsableHeight(h: number, zFloor: number): boolean {
  return Number.isFinite(h) && Math.abs(h) <= HEIGHT_ABS_LIMIT && h >= zFloor
}

function rangeFromSamples(samples: number[]): SceneHeightRange | null {
  if (samples.length === 0) return null
  samples.sort((a, b) => a - b)
  if (samples.length < HEIGHT_ROBUST_MIN_COUNT) {
    return { min: samples[0], max: samples[samples.length - 1] }
  }

  const trimCount = Math.floor(samples.length * HEIGHT_TRIM_RATIO)
  const lo = trimCount
  const hi = samples.length - 1 - trimCount
  if (hi <= lo) return { min: samples[0], max: samples[samples.length - 1] }
  return { min: samples[lo], max: samples[hi] }
}

function collectGeometryHeights(
  pos: THREE.BufferAttribute,
  axis: HeightAxis,
  zFloor: number,
): number[] {
  const stride = Math.max(1, Math.ceil(pos.count / HEIGHT_SAMPLE_CAP))
  const samples: number[] = []
  for (let i = 0; i < pos.count; i += stride) {
    const h = readAxisHeight(pos, i, axis)
    if (!isUsableHeight(h, zFloor)) continue
    samples.push(h)
  }
  return samples
}

function collectVoxelHeights(
  map: Map<string, VoxelValue>,
  axis: HeightAxis,
  zFloor: number,
): number[] {
  const n = map.size
  if (n === 0) return []
  const stride = Math.max(1, Math.ceil(n / HEIGHT_SAMPLE_CAP))
  const samples: number[] = []
  let i = 0
  for (const v of map.values()) {
    if (i % stride === 0) {
      const h = readVoxelHeight(v, axis)
      if (isUsableHeight(h, zFloor)) samples.push(h)
    }
    i += 1
  }
  return samples
}

function computeRangeWithZFloorFallback(
  collect: (zFloor: number) => number[],
  axis: HeightAxis,
  options?: HeightRangeOptions,
): SceneHeightRange | null {
  const zFloor = resolveZFloor(axis, options)
  let samples = collect(zFloor)
  if (samples.length === 0 && zFloor !== Number.NEGATIVE_INFINITY) {
    samples = collect(Number.NEGATIVE_INFINITY)
  }
  return rangeFromSamples(samples)
}

/**
 * 从 geometry 估计用于着色的高度区间：丢掉非有限 / 超量级飞点 / 近地场景地下飞点，
 * 样本足够时再用 0.5%～99.5% 分位，避免原始 min/max 把整场涂成单色。
 */
export function computeRobustHeightRange(
  geometry: THREE.BufferGeometry,
  options?: HeightRangeOptions,
): SceneHeightRange | null {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos || pos.count === 0) return null
  const axis = resolveAxis(options)
  return computeRangeWithZFloorFallback((zFloor) => collectGeometryHeights(pos, axis, zFloor), axis, options)
}

/** 从累计体素图估计高度区间，允许比历史全局区间更窄。 */
export function computeRobustHeightRangeFromVoxelMap(
  map: Map<string, VoxelValue>,
  options?: HeightRangeOptions,
): SceneHeightRange | null {
  if (map.size === 0) return null
  const axis = resolveAxis(options)
  return computeRangeWithZFloorFallback((zFloor) => collectVoxelHeights(map, axis, zFloor), axis, options)
}

export function heightRangeMeaningfullyChanged(
  prev: SceneHeightRange | null,
  next: SceneHeightRange,
): boolean {
  if (!prev) return true
  const span = Math.max(next.max - next.min, prev.max - prev.min, 1e-6)
  const tol = Math.max(HEIGHT_RANGE_MIN_ABS_CHANGE, span * HEIGHT_RANGE_REL_CHANGE)
  return Math.abs(prev.min - next.min) > tol || Math.abs(prev.max - next.max) > tol
}

/**
 * 用 geometry 的高度扩展场景级 min/max。
 * @returns expanded 表示范围相对已有状态发生了扩大（含首次建立）
 */
export function expandSceneHeightRangeFromGeometry(
  state: SceneHeightRangeState,
  geometry: THREE.BufferGeometry,
  options?: HeightRangeOptions,
): { range: SceneHeightRange; expanded: boolean } {
  const local = computeRobustHeightRange(geometry, options)
  if (!local) {
    const fallback = state.current ?? { min: 0, max: 1 }
    return { range: fallback, expanded: false }
  }

  if (state.current == null) {
    state.current = { min: local.min, max: local.max }
    return { range: state.current, expanded: true }
  }

  const nextMin = Math.min(state.current.min, local.min)
  const nextMax = Math.max(state.current.max, local.max)
  const expanded = nextMin < state.current.min || nextMax > state.current.max
  if (expanded) state.current = { min: nextMin, max: nextMax }
  return { range: state.current, expanded }
}

/**
 * 按几何高度为点云顶点赋色。
 * 默认使用 Z 轴：与 Points.rotation.x = -π/2 配合时对应画面中的竖直高度。
 * 传入 min/max 时按场景统一高度区间着色。
 */
export function applyHeightColorsToGeometry(
  geometry: THREE.BufferGeometry,
  options?: HeightRangeOptions & { min?: number; max?: number },
): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos || pos.count === 0) return geometry

  // 丢弃 PCD 自带 rgb，统一按高度重新赋色
  geometry.deleteAttribute('color')

  const axis = resolveAxis(options)
  const readHeight = (i: number) => readAxisHeight(pos, i, axis)

  let min = options?.min
  let max = options?.max
  if (min === undefined || max === undefined) {
    const robust = computeRobustHeightRange(geometry, options)
    min = robust?.min ?? 0
    max = robust?.max ?? 1
  }
  const range = max - min || 1

  const colors = new Float32Array(pos.count * 3)
  for (let i = 0; i < pos.count; i++) {
    const t = (readHeight(i) - min) / range
    const [r, g, b] = heightTToRgb(t)
    colors[i * 3] = r
    colors[i * 3 + 1] = g
    colors[i * 3 + 2] = b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geometry
}

export function applyHeightColorsToPoints(
  points: THREE.Points,
  options?: HeightRangeOptions & { min?: number; max?: number },
): THREE.Points {
  applyHeightColorsToGeometry(points.geometry as THREE.BufferGeometry, options)
  const mat = points.material
  if (Array.isArray(mat)) {
    mat.forEach((m) => {
      if (m instanceof THREE.PointsMaterial) m.vertexColors = true
    })
  } else if (mat instanceof THREE.PointsMaterial) {
    mat.vertexColors = true
  }
  return points
}

/** 按场景统一高度区间重写体素 RGB */
export function recolorVoxelMapByHeight(
  map: Map<string, VoxelValue>,
  range: SceneHeightRange,
  options?: HeightRangeOptions,
): void {
  const axis = resolveAxis(options)
  const span = range.max - range.min || 1
  for (const v of map.values()) {
    const t = (readVoxelHeight(v, axis) - range.min) / span
    const [r, g, b] = heightTToRgb(t)
    v.r = r
    v.g = g
    v.b = b
  }
}

/**
 * 入块先按当前场景区间着色（无当前区间则从本块引导）。
 * 不扩大全局区间；累计后的收缩/纠正由 {@link refreshVoxelMapHeightColors} 完成。
 */
export function colorGeometryWithCurrentSceneHeight(
  state: SceneHeightRangeState,
  geometry: THREE.BufferGeometry,
  options?: HeightRangeOptions,
): SceneHeightRange {
  if (state.current == null) {
    const local = computeRobustHeightRange(geometry, options)
    state.current = local ?? { min: 0, max: 1 }
  }
  applyHeightColorsToGeometry(geometry, { ...options, min: state.current.min, max: state.current.max })
  return state.current
}

/**
 * 按全局体素图重算高度区间（可收缩）。区间明显变化时重写全部体素颜色。
 * 与体素 GPU 重建同一拍调用。
 */
export function refreshVoxelMapHeightColors(
  state: SceneHeightRangeState,
  map: Map<string, VoxelValue>,
  options?: HeightRangeOptions,
): { range: SceneHeightRange; changed: boolean } {
  const next = computeRobustHeightRangeFromVoxelMap(map, options)
  if (!next) {
    const fallback = state.current ?? { min: 0, max: 1 }
    return { range: fallback, changed: false }
  }
  if (!heightRangeMeaningfullyChanged(state.current, next)) {
    return { range: state.current ?? next, changed: false }
  }
  state.current = next
  recolorVoxelMapByHeight(map, next, options)
  return { range: next, changed: true }
}

/** 按场景统一高度区间重写 Group 内已有 Points（多块实时点云） */
export function recolorPointsInGroupByHeight(
  group: THREE.Object3D,
  range: SceneHeightRange,
  options?: HeightRangeOptions,
): void {
  group.traverse((obj) => {
    const pts = obj as THREE.Points
    if (!(pts as { isPoints?: boolean }).isPoints) return
    applyHeightColorsToPoints(pts, { ...options, min: range.min, max: range.max })
  })
}

/**
 * 扩展场景高度范围并为当前 geometry 赋色。
 * 若范围扩大，调用方应重算已累积点/体素颜色。
 */
export function colorGeometryWithSceneHeight(
  state: SceneHeightRangeState,
  geometry: THREE.BufferGeometry,
  options?: HeightRangeOptions,
): { range: SceneHeightRange; expanded: boolean } {
  const { range, expanded } = expandSceneHeightRangeFromGeometry(state, geometry, options)
  applyHeightColorsToGeometry(geometry, { ...options, min: range.min, max: range.max })
  return { range, expanded }
}
