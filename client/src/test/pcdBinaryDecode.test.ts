import { describe, expect, it, vi } from 'vitest'
import { computePcdBounds, decodeBinaryPcd } from '../pointcloud/pcdBinary'
import { runPcdDecodePipeline } from '../pointcloud/pcdDecodePipeline'
import { applyOutlierFilter } from '../pointcloud/removeOutliers'
import { createPcdBinaryDecoder } from '../pointcloud/pcdDecoder'

function makeBinaryPcd(
  points: Array<[number, number, number]>,
  rgb?: Array<[number, number, number]>,
): ArrayBuffer {
  const n = points.length
  const lines = [
    '# .PCD v0.7 - Point Cloud Data file format',
    'VERSION 0.7',
    rgb ? 'FIELDS x y z rgb' : 'FIELDS x y z',
    rgb ? 'SIZE 4 4 4 4' : 'SIZE 4 4 4',
    rgb ? 'TYPE F F F U' : 'TYPE F F F',
    rgb ? 'COUNT 1 1 1 1' : 'COUNT 1 1 1',
    `WIDTH ${n}`,
    'HEIGHT 1',
    `POINTS ${n}`,
    'DATA binary',
    '',
  ]
  const header = new TextEncoder().encode(lines.join('\n'))
  const row = rgb ? 16 : 12
  const body = new ArrayBuffer(n * row)
  const view = new DataView(body)
  for (let i = 0; i < n; i++) {
    const o = i * row
    view.setFloat32(o, points[i][0], true)
    view.setFloat32(o + 4, points[i][1], true)
    view.setFloat32(o + 8, points[i][2], true)
    if (rgb) {
      view.setUint8(o + 12, Math.round(rgb[i][2] * 255))
      view.setUint8(o + 13, Math.round(rgb[i][1] * 255))
      view.setUint8(o + 14, Math.round(rgb[i][0] * 255))
      view.setUint8(o + 15, 0)
    }
  }
  const out = new Uint8Array(header.byteLength + body.byteLength)
  out.set(header, 0)
  out.set(new Uint8Array(body), header.byteLength)
  return out.buffer
}

describe('decodeBinaryPcd', () => {
  it('reads xyz into a tightly packed Float32Array', () => {
    const decoded = decodeBinaryPcd(makeBinaryPcd([[1, 2, 3], [4, 5, 6]]), { color: false })
    expect(decoded).not.toBeNull()
    expect(decoded?.pointCount).toBe(2)
    expect(Array.from(decoded!.positions)).toEqual([1, 2, 3, 4, 5, 6])
    expect(decoded?.colors).toBeUndefined()
  })

  it('skips packed rgb unless color is requested', () => {
    const buffer = makeBinaryPcd(
      [[0, 0, 0]],
      [[1, 0, 0]],
    )
    expect(decodeBinaryPcd(buffer, { color: false })?.colors).toBeUndefined()
    const withColor = decodeBinaryPcd(buffer, { color: true })
    expect(withColor?.colors).toBeDefined()
    expect(withColor!.colors![0]).toBeGreaterThan(0.8)
    expect(withColor!.colors![1]).toBeCloseTo(0)
    expect(withColor!.colors![2]).toBeCloseTo(0)
  })

  it('returns null for ASCII PCD so callers can fall back', () => {
    const ascii = new TextEncoder().encode(
      [
        'VERSION .7',
        'FIELDS x y z',
        'SIZE 4 4 4',
        'TYPE F F F',
        'COUNT 1 1 1',
        'WIDTH 1',
        'HEIGHT 1',
        'POINTS 1',
        'DATA ascii',
        '0 0 0',
        '',
      ].join('\n'),
    )
    expect(decodeBinaryPcd(ascii.buffer.slice(ascii.byteOffset, ascii.byteOffset + ascii.byteLength))).toBeNull()
  })

  it('computes an AABB sphere from decoded positions', () => {
    const decoded = decodeBinaryPcd(makeBinaryPcd([[0, 0, 0], [2, 0, 0]]), { color: false })
    const bounds = computePcdBounds(decoded!.positions)
    expect(bounds?.boxMin).toEqual([0, 0, 0])
    expect(bounds?.boxMax).toEqual([2, 0, 0])
    expect(bounds?.sphereCenter).toEqual([1, 0, 0])
    expect(bounds?.sphereRadius).toBeCloseTo(1)
  })
})

describe('runPcdDecodePipeline', () => {
  it('decodes binary without building unused color or running outliers by default', () => {
    const result = runPcdDecodePipeline(makeBinaryPcd([[0, 0, 0], [1, 1, 1], [500, 0, 0]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]]), {
      color: false,
      outliers: 'off',
    })
    expect(result.pointCount).toBe(3)
    expect(result.colors).toBeUndefined()
    expect(result.bounds?.sphereRadius).toBeGreaterThan(1)
  })

  it('falls back to PCDLoader for ASCII and still returns bounds', () => {
    const asciiBytes = new TextEncoder().encode(
      [
        'VERSION .7',
        'FIELDS x y z',
        'SIZE 4 4 4',
        'TYPE F F F',
        'COUNT 1 1 1',
        'WIDTH 2',
        'HEIGHT 1',
        'POINTS 2',
        'DATA ascii',
        '0 0 0',
        '2 0 0',
        '',
      ].join('\n'),
    )
    const result = runPcdDecodePipeline(
      asciiBytes.buffer.slice(asciiBytes.byteOffset, asciiBytes.byteOffset + asciiBytes.byteLength),
      { color: false, outliers: 'off' },
    )
    expect(result.pointCount).toBe(2)
    expect(result.bounds?.sphereCenter).toEqual([1, 0, 0])
  })

  it('attaches bounding sphere on geometry so the main thread need not rescan', async () => {
    vi.stubGlobal('Worker', undefined)
    const decoder = createPcdBinaryDecoder()
    const geometry = await decoder.decodeDownsampledGeometry(makeBinaryPcd([[0, 0, 0], [2, 0, 0]]))
    expect(geometry.boundingBox?.min.toArray()).toEqual([0, 0, 0])
    expect(geometry.boundingBox?.max.toArray()).toEqual([2, 0, 0])
    expect(geometry.boundingSphere?.center.toArray()).toEqual([1, 0, 0])
    expect(geometry.boundingSphere?.radius).toBeCloseTo(1)
    decoder.dispose()
    vi.unstubAllGlobals()
  })
})

describe('applyOutlierFilter sample mode', () => {
  it('skips a compact cloud without allocating a filtered copy', () => {
    const positions = new Float32Array(3000)
    for (let i = 0; i < 1000; i++) {
      positions[i * 3] = i * 0.01
      positions[i * 3 + 1] = (i % 10) * 0.01
      positions[i * 3 + 2] = (i % 7) * 0.01
    }
    const result = applyOutlierFilter(positions, undefined, 'sample')
    expect(result.positions).toBe(positions)
  })

  it('runs a full pass when the sample contains flyers', () => {
    const n = 400
    const positions = new Float32Array(n * 3)
    for (let i = 0; i < n - 2; i++) {
      positions[i * 3] = i * 0.01
      positions[i * 3 + 1] = 0
      positions[i * 3 + 2] = 0
    }
    positions[(n - 2) * 3] = 800
    positions[(n - 1) * 3] = -900
    const result = applyOutlierFilter(positions, undefined, 'sample')
    expect(result.positions.length / 3).toBeLessThan(n)
    expect(result.positions.length / 3).toBeGreaterThanOrEqual(n - 5)
  })
})
