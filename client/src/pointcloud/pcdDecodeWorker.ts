/// <reference lib="webworker" />

import { runPcdDecodePipeline } from './pcdDecodePipeline'
import type { PcdBounds, PcdOutlierMode } from './pcdBinary'

export type DecodeRequest = {
  id: number
  buffer: ArrayBuffer
  voxelSize?: number
  color?: boolean
  outliers?: PcdOutlierMode
}

export type DecodeSuccess = {
  id: number
  ok: true
  positions: ArrayBuffer
  colors?: ArrayBuffer
  pointCount: number
  hasColor: boolean
  bounds: PcdBounds | null
}

type DecodeFailure = {
  id: number
  ok: false
  error: string
}

const ctx = self as DedicatedWorkerGlobalScope

ctx.onmessage = (event: MessageEvent<DecodeRequest>) => {
  const { id, buffer, voxelSize, color, outliers } = event.data

  try {
    const decoded = runPcdDecodePipeline(buffer, { color, outliers, voxelSize })
    const positions = decoded.positions.byteOffset === 0 && decoded.positions.byteLength === decoded.positions.buffer.byteLength
      ? decoded.positions.buffer
      : decoded.positions.slice().buffer
    const colors =
      decoded.colors &&
      (decoded.colors.byteOffset === 0 && decoded.colors.byteLength === decoded.colors.buffer.byteLength
        ? decoded.colors.buffer
        : decoded.colors.slice().buffer)
    const response: DecodeSuccess = {
      id,
      ok: true,
      positions,
      colors,
      pointCount: decoded.pointCount,
      hasColor: !!colors,
      bounds: decoded.bounds,
    }
    const transfer = colors ? [positions, colors] : [positions]
    ctx.postMessage(response, transfer)
  } catch (e) {
    const response: DecodeFailure = {
      id,
      ok: false,
      error: e instanceof Error ? e.message : 'pcd_decode_failed',
    }
    ctx.postMessage(response)
  }
}
