import * as THREE from 'three'

/**
 * 体素下采样：每个体素格子仅保留第一个点（用于“快而稳”的显示降采样）。
 * 该算法只处理 position/color，其它 attribute 会被丢弃（与原页面逻辑一致）。
 */
export function voxelDownsampleGeometry(source: THREE.BufferGeometry, voxelSize: number): THREE.BufferGeometry {
  const pos = source.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos || pos.count === 0) return source.clone()

  const col = source.getAttribute('color') as THREE.BufferAttribute | undefined
  const hasColor = !!col
  const vs = voxelSize > 0 ? voxelSize : 0.25

  const seen = new Set<string>()
  const positions: number[] = []
  const colors: number[] = []

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const ix = Math.floor(x / vs)
    const iy = Math.floor(y / vs)
    const iz = Math.floor(z / vs)
    const key = `${ix},${iy},${iz}`
    if (seen.has(key)) continue
    seen.add(key)
    positions.push(x, y, z)
    if (hasColor && col) {
      colors.push(col.getX(i), col.getY(i), col.getZ(i))
    }
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
  if (hasColor && colors.length === positions.length) {
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3))
  }
  return g
}

