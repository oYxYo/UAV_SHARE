import * as THREE from 'three'

type DisposableObject = THREE.Object3D & {
  geometry?: { dispose?: () => void }
  material?: { dispose?: () => void } | Array<{ dispose?: () => void }>
}

function disposeMaterial(mat: { dispose?: () => void; map?: { dispose?: () => void } | null } | undefined) {
  if (!mat) return
  mat.map?.dispose?.()
  mat.dispose?.()
}

export function disposeObject3D(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const anyObj = o as DisposableObject
    anyObj.geometry?.dispose?.()
    const mat = anyObj.material
    if (Array.isArray(mat)) mat.forEach((m) => disposeMaterial(m))
    else disposeMaterial(mat)
  })
}

export function clearGroupChildren(group: THREE.Group | null) {
  if (!group) return
  while (group.children.length > 0) {
    const ch = group.children[0]
    group.remove(ch)
    disposeObject3D(ch)
  }
}

