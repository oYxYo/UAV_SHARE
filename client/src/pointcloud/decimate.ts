import * as THREE from 'three'

/** 按步长保留顶点，用于大点云预览降采样（仅影响显示，不修改源文件） */
export function decimatePointGeometry(source: THREE.BufferGeometry, keepRatio: number): THREE.BufferGeometry {
  const pos = source.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos || pos.count === 0) return source.clone()
  const n = pos.count
  if (keepRatio >= 0.999) return source.clone()
  const step = Math.max(1, Math.round(1 / keepRatio))
  const positions = new Float32Array(Math.ceil(n / step) * 3)
  let o = 0
  for (let i = 0; i < n; i += step) {
    positions[o++] = pos.getX(i)
    positions[o++] = pos.getY(i)
    positions[o++] = pos.getZ(i)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, o), 3))
  const col = source.getAttribute('color') as THREE.BufferAttribute | undefined
  if (col && col.count === n) {
    const colors = new Float32Array(o)
    let c = 0
    for (let i = 0; i < n; i += step) {
      colors[c++] = col.getX(i)
      colors[c++] = col.getY(i)
      colors[c++] = col.getZ(i)
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors.subarray(0, c), 3))
  }
  return g
}

