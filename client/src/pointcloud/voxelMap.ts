import * as THREE from 'three'

export type VoxelValue = { x: number; y: number; z: number; r?: number; g?: number; b?: number }

export function voxelMapHasColors(map: Map<string, VoxelValue>): boolean {
  for (const v of map.values()) {
    if (v.r !== undefined && v.g !== undefined && v.b !== undefined) return true
  }
  return false
}

export function mergeGeometryIntoVoxelMap(args: {
  map: Map<string, VoxelValue>
  geometry: THREE.BufferGeometry
  voxelSize: number
}): { added: number; updated: number; hasColor: boolean } {
  const { map, geometry } = args
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos || pos.count === 0) return { added: 0, updated: 0, hasColor: false }

  const col = geometry.getAttribute('color') as THREE.BufferAttribute | undefined
  const hasColor = !!col
  const vs = args.voxelSize > 0 ? args.voxelSize : 0.25

  let added = 0
  let updated = 0
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const ix = Math.floor(x / vs)
    const iy = Math.floor(y / vs)
    const iz = Math.floor(z / vs)
    const key = `${ix},${iy},${iz}`
    if (map.has(key)) {
      if (col) {
        const v = map.get(key)!
        v.r = col.getX(i)
        v.g = col.getY(i)
        v.b = col.getZ(i)
        updated++
      }
      continue
    }
    if (col) {
      map.set(key, { x, y, z, r: col.getX(i), g: col.getY(i), b: col.getZ(i) })
    } else {
      map.set(key, { x, y, z })
    }
    added++
  }

  return { added, updated, hasColor }
}

export function buildGeometryFromVoxelMap(args: {
  map: Map<string, VoxelValue>
  hasColor?: boolean
}): { geometry: THREE.BufferGeometry; hasColor: boolean; pointCount: number } {
  const n = args.map.size
  const useColor = !!args.hasColor || voxelMapHasColors(args.map)
  const positions = new Float32Array(n * 3)
  const colors = useColor ? new Float32Array(n * 3) : null
  let i = 0
  for (const v of args.map.values()) {
    positions[i * 3 + 0] = v.x
    positions[i * 3 + 1] = v.y
    positions[i * 3 + 2] = v.z
    if (colors) {
      colors[i * 3 + 0] = v.r ?? 1
      colors[i * 3 + 1] = v.g ?? 1
      colors[i * 3 + 2] = v.b ?? 1
    }
    i++
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const outHasColor = !!colors
  if (colors) g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return { geometry: g, hasColor: outHasColor, pointCount: n }
}

