import * as THREE from 'three'
import { POINT_CLOUD_POINT_SIZE } from './pointStyle'
import { runPcdDecodePipeline } from './pcdDecodePipeline'
import type { PcdBounds, PcdOutlierMode } from './pcdBinary'

export type PcdDecodeArgs = {
  rotateToThreeYUp?: boolean
  voxelSize?: number
  /** 是否解析/传回 RGB。decodePoints 默认 true；decodeDownsampledGeometry 默认 false */
  color?: boolean
  /** off 跳过；sample 先抽样，无飞点则跳过全量；full 全量过滤。decodePoints 默认 sample，几何解码默认 off */
  outliers?: PcdOutlierMode
}

/** 建图 / 巡检 / 手飞增量块：抽样离群过滤，避免飞点进入体素图。 */
export const INCREMENTAL_PCD_DECODE_ARGS: PcdDecodeArgs = { outliers: 'sample' }

export type PcdBinaryDecoder = {
  decodePoints: (buffer: ArrayBuffer, args?: PcdDecodeArgs) => Promise<THREE.Points>
  /** 解析为几何；可选体素下采样。扫图等多帧合并场景可不传 voxelSize，交给 voxelMap。 */
  decodeDownsampledGeometry: (buffer: ArrayBuffer, args?: PcdDecodeArgs) => Promise<THREE.BufferGeometry>
  dispose: () => void
}

type WorkerResponse =
  | {
      id: number
      ok: true
      positions: ArrayBuffer
      colors?: ArrayBuffer
      pointCount: number
      hasColor: boolean
      bounds: PcdBounds | null
    }
  | {
      id: number
      ok: false
      error: string
    }

type PendingDecode = {
  resolve: (value: THREE.BufferGeometry) => void
  reject: (reason?: unknown) => void
}

function applyBounds(geometry: THREE.BufferGeometry, bounds: PcdBounds | null): void {
  if (!bounds) return
  geometry.boundingBox = new THREE.Box3(
    new THREE.Vector3(bounds.boxMin[0], bounds.boxMin[1], bounds.boxMin[2]),
    new THREE.Vector3(bounds.boxMax[0], bounds.boxMax[1], bounds.boxMax[2]),
  )
  geometry.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(bounds.sphereCenter[0], bounds.sphereCenter[1], bounds.sphereCenter[2]),
    bounds.sphereRadius,
  )
}

function buildGeometryFromDecoded(decoded: {
  positions: Float32Array
  colors?: Float32Array
  bounds: PcdBounds | null
}): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(decoded.positions, 3))
  if (decoded.colors) {
    geometry.setAttribute('color', new THREE.BufferAttribute(decoded.colors, 3))
  }
  applyBounds(geometry, decoded.bounds)
  return geometry
}

function createPointsFromGeometry(geometry: THREE.BufferGeometry, rotateToThreeYUp: boolean): THREE.Points {
  const material = new THREE.PointsMaterial({ size: POINT_CLOUD_POINT_SIZE })
  if (geometry.getAttribute('color')) material.vertexColors = true
  const points = new THREE.Points(geometry, material)
  if (rotateToThreeYUp) (points as any).rotation.x = -Math.PI / 2
  return points
}

export function createPcdBinaryDecoder(): PcdBinaryDecoder {
  const worker =
    typeof Worker === 'undefined'
      ? null
      : new Worker(new URL('./pcdDecodeWorker.ts', import.meta.url), { type: 'module' })
  const pending = new Map<number, PendingDecode>()
  let nextId = 1
  let disposed = false

  if (worker) {
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data
      const item = pending.get(response.id)
      if (!item) return
      pending.delete(response.id)
      if (!response.ok) {
        item.reject(new Error(response.error))
        return
      }
      item.resolve(
        buildGeometryFromDecoded({
          positions: new Float32Array(response.positions),
          colors: response.hasColor && response.colors ? new Float32Array(response.colors) : undefined,
          bounds: response.bounds,
        }),
      )
    }
    worker.onerror = (event) => {
      const error = new Error(event.message || 'pcd_worker_failed')
      for (const pendingItem of pending.values()) pendingItem.reject(error)
      pending.clear()
    }
  }

  const decodeGeometry = async (
    buffer: ArrayBuffer,
    args: { color: boolean; outliers: PcdOutlierMode; voxelSize?: number },
  ): Promise<THREE.BufferGeometry> => {
    if (!worker || disposed) {
      return buildGeometryFromDecoded(runPcdDecodePipeline(buffer, args))
    }

    const id = nextId++
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      try {
        worker.postMessage(
          {
            id,
            buffer,
            voxelSize: args.voxelSize,
            color: args.color,
            outliers: args.outliers,
          },
          [buffer],
        )
      } catch (e) {
        pending.delete(id)
        reject(e)
      }
    })
  }

  const decodePoints: PcdBinaryDecoder['decodePoints'] = async (buffer, args) => {
    const voxelSize = args?.voxelSize
    const geometry = await decodeGeometry(buffer, {
      color: args?.color !== false,
      outliers: args?.outliers ?? 'sample',
      voxelSize: typeof voxelSize === 'number' && voxelSize > 0 ? voxelSize : undefined,
    })
    return createPointsFromGeometry(geometry, args?.rotateToThreeYUp ?? true)
  }

  const decodeDownsampledGeometry: PcdBinaryDecoder['decodeDownsampledGeometry'] = async (buffer, args) => {
    const voxelSize = args?.voxelSize
    return decodeGeometry(buffer, {
      color: args?.color === true,
      outliers: args?.outliers ?? 'off',
      voxelSize: typeof voxelSize === 'number' && voxelSize > 0 ? voxelSize : undefined,
    })
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    worker?.terminate()
    for (const item of pending.values()) item.reject(new Error('pcd_decoder_disposed'))
    pending.clear()
  }

  return { decodePoints, decodeDownsampledGeometry, dispose }
}
