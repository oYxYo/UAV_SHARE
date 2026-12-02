export type PcdOutlierMode = 'off' | 'sample' | 'full'

export type PcdBounds = {
  boxMin: [number, number, number]
  boxMax: [number, number, number]
  sphereCenter: [number, number, number]
  sphereRadius: number
}

export type BinaryPcdArrays = {
  positions: Float32Array
  colors?: Float32Array
  pointCount: number
}

const HEADER_SCAN_LIMIT = 65536

function parseHeaderValue(headerText: string, key: string): string {
  const match = new RegExp(`^${key}[ \\t]+(.+)$`, 'im').exec(headerText)
  return match ? String(match[1] || '').trim() : ''
}

function parseNumberList(headerText: string, key: string): number[] {
  const raw = parseHeaderValue(headerText, key)
  if (!raw) return []
  return raw
    .split(/\s+/)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
}

function srgbToLinear(c: number): number {
  const x = Math.max(0, Math.min(1, c))
  return x <= 0.04045 ? x * 0.0773993808 : Math.pow(x * 0.9478672986 + 0.0521327014, 2.4)
}

function findHeader(buffer: ArrayBuffer): { headerText: string; headerEnd: number; dataType: string } | null {
  const bytes = new Uint8Array(buffer)
  const max = Math.min(bytes.length, HEADER_SCAN_LIMIT)
  let headerText = ''
  let line = ''
  for (let i = 0; i < max; i++) {
    const char = String.fromCharCode(bytes[i])
    if (char === '\n' || char === '\r') {
      const trimmed = line.trim()
      headerText += `${line}\n`
      if (/^DATA[ \t]+\S+/i.test(trimmed)) {
        const dataType = String(/^DATA[ \t]+(\S+)/i.exec(trimmed)?.[1] || '').toLowerCase()
        let headerEnd = i + 1
        if (char === '\r' && headerEnd < bytes.length && bytes[headerEnd] === 0x0a) headerEnd += 1
        return { headerText, headerEnd, dataType }
      }
      line = ''
      if (char === '\r' && i + 1 < max && bytes[i + 1] === 0x0a) i += 1
    } else {
      line += char
    }
  }
  return null
}

function readNumeric(view: DataView, offset: number, type: string, size: number): number {
  const t = type.toUpperCase()
  if (t === 'F') {
    if (size === 8) return view.getFloat64(offset, true)
    return view.getFloat32(offset, true)
  }
  if (t === 'I') {
    if (size === 1) return view.getInt8(offset)
    if (size === 2) return view.getInt16(offset, true)
    return view.getInt32(offset, true)
  }
  if (size === 1) return view.getUint8(offset)
  if (size === 2) return view.getUint16(offset, true)
  return view.getUint32(offset, true)
}

function readPackedRgb(view: DataView, offset: number): [number, number, number] {
  const b = view.getUint8(offset) / 255
  const g = view.getUint8(offset + 1) / 255
  const r = view.getUint8(offset + 2) / 255
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)]
}

/** 仅解析 DATA binary 的 xyz（及可选 packed rgb / r g b）。ASCII 与 compressed 返回 null。 */
export function decodeBinaryPcd(buffer: ArrayBuffer, options?: { color?: boolean }): BinaryPcdArrays | null {
  if (!buffer || buffer.byteLength === 0) return null
  const header = findHeader(buffer)
  if (!header || header.dataType !== 'binary') return null

  const fields = parseHeaderValue(header.headerText, 'FIELDS').split(/\s+/).filter(Boolean)
  const types = parseHeaderValue(header.headerText, 'TYPE').split(/\s+/).filter(Boolean)
  const sizes = parseNumberList(header.headerText, 'SIZE')
  const countsRaw = parseNumberList(header.headerText, 'COUNT')
  if (fields.length === 0 || sizes.length === 0 || types.length === 0) return null
  if (fields.length !== sizes.length || fields.length !== types.length) return null
  const counts = countsRaw.length === fields.length ? countsRaw : fields.map(() => 1)

  const offset: Record<string, number> = {}
  let rowSize = 0
  for (let i = 0; i < fields.length; i++) {
    offset[fields[i]] = rowSize
    rowSize += sizes[i] * counts[i]
  }
  if (rowSize <= 0) return null

  const pointsRaw = Number(parseHeaderValue(header.headerText, 'POINTS'))
  const points = Number.isFinite(pointsRaw) && pointsRaw > 0 ? Math.trunc(pointsRaw) : 0
  if (points <= 0) return null
  if (offset.x === undefined || offset.y === undefined || offset.z === undefined) return null

  const expectedBytes = points * rowSize
  if (header.headerEnd + expectedBytes > buffer.byteLength) return null

  const view = new DataView(buffer, header.headerEnd)
  const xIndex = fields.indexOf('x')
  const yIndex = fields.indexOf('y')
  const zIndex = fields.indexOf('z')
  const positions = new Float32Array(points * 3)
  const wantColor = options?.color !== false
  const hasPackedRgb = wantColor && offset.rgb !== undefined
  const hasSplitRgb = wantColor && offset.r !== undefined && offset.g !== undefined && offset.b !== undefined
  const colors = hasPackedRgb || hasSplitRgb ? new Float32Array(points * 3) : undefined

  for (let i = 0, row = 0; i < points; i++, row += rowSize) {
    const o = i * 3
    positions[o] = readNumeric(view, row + offset.x, types[xIndex], sizes[xIndex])
    positions[o + 1] = readNumeric(view, row + offset.y, types[yIndex], sizes[yIndex])
    positions[o + 2] = readNumeric(view, row + offset.z, types[zIndex], sizes[zIndex])
    if (!colors) continue
    if (hasPackedRgb) {
      const rgb = readPackedRgb(view, row + offset.rgb)
      colors[o] = rgb[0]
      colors[o + 1] = rgb[1]
      colors[o + 2] = rgb[2]
    } else if (hasSplitRgb) {
      const rIndex = fields.indexOf('r')
      const gIndex = fields.indexOf('g')
      const bIndex = fields.indexOf('b')
      const r = readNumeric(view, row + offset.r, types[rIndex], sizes[rIndex])
      const g = readNumeric(view, row + offset.g, types[gIndex], sizes[gIndex])
      const b = readNumeric(view, row + offset.b, types[bIndex], sizes[bIndex])
      const scale = r > 1 || g > 1 || b > 1 ? 1 / 255 : 1
      colors[o] = srgbToLinear(r * scale)
      colors[o + 1] = srgbToLinear(g * scale)
      colors[o + 2] = srgbToLinear(b * scale)
    }
  }

  return { positions, colors, pointCount: points }
}

export function computePcdBounds(positions: Float32Array): PcdBounds | null {
  const n = Math.floor(positions.length / 3)
  if (n <= 0) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    const z = positions[i * 3 + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null
  const cx = (minX + maxX) * 0.5
  const cy = (minY + maxY) * 0.5
  const cz = (minZ + maxZ) * 0.5
  const radius = Math.hypot(maxX - cx, maxY - cy, maxZ - cz)
  return {
    boxMin: [minX, minY, minZ],
    boxMax: [maxX, maxY, maxZ],
    sphereCenter: [cx, cy, cz],
    sphereRadius: Number.isFinite(radius) ? radius : 0,
  }
}
