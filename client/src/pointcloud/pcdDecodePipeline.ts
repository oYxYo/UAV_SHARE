import * as THREE from 'three'
import { PCDLoader } from 'three/examples/jsm/loaders/PCDLoader.js'
import { computePcdBounds, decodeBinaryPcd, type PcdBounds, type PcdOutlierMode } from './pcdBinary'
import { applyOutlierFilter } from './removeOutliers'
import { voxelDownsampleGeometry } from './voxelDownsample'

export type PcdDecodePipelineOptions = {
  color?: boolean
  outliers?: PcdOutlierMode
  voxelSize?: number
}

export type PcdDecodePipelineResult = {
  positions: Float32Array
  colors?: Float32Array
  pointCount: number
  bounds: PcdBounds | null
}

function copyFloat32(value: ArrayLike<number>): Float32Array {
  if (value instanceof Float32Array && value.byteOffset === 0 && value.byteLength === value.buffer.byteLength) {
    return value
  }
  return new Float32Array(value)
}

function arraysFromGeometry(geometry: THREE.BufferGeometry, wantColor: boolean): {
  positions: Float32Array
  colors?: Float32Array
} {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos || pos.count === 0) return { positions: new Float32Array() }
  const positions = copyFloat32(pos.array)
  const col = geometry.getAttribute('color') as THREE.BufferAttribute | undefined
  const colors = wantColor && col && col.count === pos.count ? copyFloat32(col.array) : undefined
  return { positions, colors }
}

function downsampleArrays(
  positions: Float32Array,
  colors: Float32Array | undefined,
  voxelSize: number,
): { positions: Float32Array; colors?: Float32Array } {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  if (colors) geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const down = voxelDownsampleGeometry(geometry, voxelSize)
  if (down !== geometry) geometry.dispose?.()
  const next = arraysFromGeometry(down, !!colors)
  down.dispose?.()
  return next
}

export function runPcdDecodePipeline(buffer: ArrayBuffer, options: PcdDecodePipelineOptions = {}): PcdDecodePipelineResult {
  const wantColor = options.color === true
  const outliers: PcdOutlierMode = options.outliers ?? 'off'

  let positions: Float32Array
  let colors: Float32Array | undefined
  const binary = decodeBinaryPcd(buffer, { color: wantColor })
  if (binary) {
    positions = binary.positions
    colors = binary.colors
  } else {
    const loader = new PCDLoader()
    const points = loader.parse(buffer)
    const geometry = points.geometry as THREE.BufferGeometry
    const extracted = arraysFromGeometry(geometry, wantColor)
    positions = extracted.positions
    colors = extracted.colors
    geometry.dispose?.()
    const mat = points.material
    if (Array.isArray(mat)) mat.forEach((item) => item.dispose?.())
    else mat?.dispose?.()
  }

  const filtered = applyOutlierFilter(positions, colors, outliers)
  positions = filtered.positions
  colors = filtered.colors

  if (typeof options.voxelSize === 'number' && options.voxelSize > 0 && positions.length > 0) {
    const down = downsampleArrays(positions, colors, options.voxelSize)
    positions = down.positions
    colors = down.colors
  }

  return {
    positions,
    colors,
    pointCount: Math.floor(positions.length / 3),
    bounds: computePcdBounds(positions),
  }
}
