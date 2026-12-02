import * as THREE from 'three'
import type { PcdOutlierMode } from './pcdBinary'

export type RemoveOutliersOptions = {
  /**
   * 保留「到中心距离 ≤ mean + sigmaK * std」的点。
   * 默认 3.5，用于剔除远离主体的飞点，同时尽量保留细长场景边缘。
   */
  sigmaK?: number
  /** 若保留比例低于该值，则视为过度剔除并退回原几何。默认 0.15 */
  minKeepRatio?: number
  /** 采样判定时最多抽取的点数。默认 4096 */
  sampleCount?: number
}

const DEFAULT_SIGMA_K = 3.5
const DEFAULT_MIN_KEEP_RATIO = 0.15
const DEFAULT_SAMPLE_COUNT = 4096
const MIN_SAMPLE_COUNT = 256

type XyzArrays = { positions: Float32Array; colors?: Float32Array }

function readPoint(positions: Float32Array, i: number): [number, number, number] | null {
  const x = positions[i * 3]
  const y = positions[i * 3 + 1]
  const z = positions[i * 3 + 2]
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  return [x, y, z]
}

function computeCenter(positions: Float32Array, indices: number[] | null): { cx: number; cy: number; cz: number; finiteCount: number } | null {
  const n = Math.floor(positions.length / 3)
  const count = indices ? indices.length : n
  let sumX = 0
  let sumY = 0
  let sumZ = 0
  let finiteCount = 0
  for (let s = 0; s < count; s++) {
    const i = indices ? indices[s] : s
    const p = readPoint(positions, i)
    if (!p) continue
    sumX += p[0]
    sumY += p[1]
    sumZ += p[2]
    finiteCount += 1
  }
  if (finiteCount < 8) return null
  const inv = 1 / finiteCount
  return { cx: sumX * inv, cy: sumY * inv, cz: sumZ * inv, finiteCount }
}

function computeDistThreshold(
  positions: Float32Array,
  indices: number[] | null,
  center: { cx: number; cy: number; cz: number },
  sigmaK: number,
): { threshold: number; distances: Float32Array; map: Int32Array } | null {
  const n = Math.floor(positions.length / 3)
  const count = indices ? indices.length : n
  const distances = new Float32Array(count)
  const map = new Int32Array(count)
  let mean = 0
  let m2 = 0
  let finiteCount = 0
  for (let s = 0; s < count; s++) {
    const i = indices ? indices[s] : s
    const p = readPoint(positions, i)
    if (!p) continue
    const dist = Math.hypot(p[0] - center.cx, p[1] - center.cy, p[2] - center.cz)
    const idx = finiteCount
    distances[idx] = dist
    map[idx] = i
    finiteCount += 1
    const delta = dist - mean
    mean += delta / finiteCount
    m2 += delta * (dist - mean)
  }
  if (finiteCount < 8) return null
  const std = Math.sqrt(m2 / finiteCount)
  const threshold = mean + Math.max(sigmaK, 0) * std
  if (!Number.isFinite(threshold) || threshold <= 0) return null
  return { threshold, distances: distances.subarray(0, finiteCount), map: map.subarray(0, finiteCount) }
}

function sampleIndices(n: number, sampleCount: number): number[] {
  const take = Math.min(n, Math.max(MIN_SAMPLE_COUNT, sampleCount))
  if (take >= n) return Array.from({ length: n }, (_, i) => i)
  const out = new Array<number>(take)
  for (let s = 0; s < take; s++) {
    out[s] = Math.min(n - 1, Math.floor((s * n) / take))
  }
  return out
}

function sampleHasFlyers(positions: Float32Array, sigmaK: number, sampleCount: number): boolean {
  const n = Math.floor(positions.length / 3)
  if (n < 8) return false
  const indices = sampleIndices(n, sampleCount)
  const center = computeCenter(positions, indices)
  if (!center) return false
  const stats = computeDistThreshold(positions, indices, center, sigmaK)
  if (!stats) return false
  for (let i = 0; i < stats.distances.length; i++) {
    if (stats.distances[i] > stats.threshold) return true
  }
  return false
}

function filterByThreshold(
  positions: Float32Array,
  colors: Float32Array | undefined,
  stats: { threshold: number; distances: Float32Array; map: Int32Array },
  finiteCount: number,
  minKeepRatio: number,
): XyzArrays {
  const n = Math.floor(positions.length / 3)
  const keep = new Uint8Array(n)
  let keepCount = 0
  for (let i = 0; i < stats.distances.length; i++) {
    if (stats.distances[i] <= stats.threshold) {
      keep[stats.map[i]] = 1
      keepCount += 1
    }
  }
  if (keepCount === n) return { positions, colors }
  if (keepCount < Math.max(8, Math.floor(finiteCount * minKeepRatio))) return { positions, colors }

  const nextPositions = new Float32Array(keepCount * 3)
  const hasColor = !!colors && colors.length === positions.length
  const nextColors = hasColor ? new Float32Array(keepCount * 3) : undefined
  let o = 0
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue
    const d = o * 3
    const s = i * 3
    nextPositions[d] = positions[s]
    nextPositions[d + 1] = positions[s + 1]
    nextPositions[d + 2] = positions[s + 2]
    if (nextColors && colors) {
      nextColors[d] = colors[s]
      nextColors[d + 1] = colors[s + 1]
      nextColors[d + 2] = colors[s + 2]
    }
    o += 1
  }
  return { positions: nextPositions, colors: nextColors }
}

function runFullFilter(positions: Float32Array, colors: Float32Array | undefined, options?: RemoveOutliersOptions): XyzArrays {
  const sigmaK = options?.sigmaK ?? DEFAULT_SIGMA_K
  const minKeepRatio = options?.minKeepRatio ?? DEFAULT_MIN_KEEP_RATIO
  const center = computeCenter(positions, null)
  if (!center) return { positions, colors }
  const stats = computeDistThreshold(positions, null, center, sigmaK)
  if (!stats) return { positions, colors }
  return filterByThreshold(positions, colors, stats, center.finiteCount, minKeepRatio)
}

/** 对 xyz(+rgb) TypedArray 做离群过滤。mode=off 立即返回；sample 先抽样，无飞点则跳过全量扫描。 */
export function applyOutlierFilter(
  positions: Float32Array,
  colors: Float32Array | undefined,
  mode: PcdOutlierMode = 'off',
  options?: RemoveOutliersOptions,
): XyzArrays {
  if (mode === 'off' || positions.length < 24) return { positions, colors }
  const sampleCount = options?.sampleCount ?? DEFAULT_SAMPLE_COUNT
  const sigmaK = options?.sigmaK ?? DEFAULT_SIGMA_K
  if (mode === 'sample' && !sampleHasFlyers(positions, sigmaK, sampleCount)) {
    return { positions, colors }
  }
  return runFullFilter(positions, colors, options)
}

/**
 * 基于到均值中心距离的 sigma 裁剪，剔除离群点（仅影响显示用几何）。
 * 默认 full；与 applyOutlierFilter 共用判定。
 */
export function removeOutlierPointsGeometry(
  source: THREE.BufferGeometry,
  options?: RemoveOutliersOptions & { mode?: PcdOutlierMode },
): THREE.BufferGeometry {
  const pos = source.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos || pos.count === 0) return source
  const positions =
    pos.array instanceof Float32Array
      ? pos.array.byteOffset === 0 && pos.array.byteLength === pos.array.buffer.byteLength
        ? pos.array
        : new Float32Array(pos.array)
      : new Float32Array(pos.array as ArrayLike<number>)
  const col = source.getAttribute('color') as THREE.BufferAttribute | undefined
  const colors =
    col && col.count === pos.count
      ? col.array instanceof Float32Array
        ? col.array.byteOffset === 0 && col.array.byteLength === col.array.buffer.byteLength
          ? col.array
          : new Float32Array(col.array)
        : new Float32Array(col.array as ArrayLike<number>)
      : undefined
  const filtered = applyOutlierFilter(positions, colors, options?.mode ?? 'full', options)
  if (filtered.positions === positions) return source

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(filtered.positions, 3))
  if (filtered.colors) {
    g.setAttribute('color', new THREE.BufferAttribute(filtered.colors, 3))
  }
  return g
}
