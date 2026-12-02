import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

export function fitPerspectiveCameraToBox(args: {
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  box: THREE.Box3
  /** 与现有页面保持一致：默认 1.6 */
  distanceMultiplier?: number
}) {
  const { camera, controls, box } = args
  const distanceMultiplier = args.distanceMultiplier ?? 1.6

  if (box.isEmpty()) return

  const size = new THREE.Vector3()
  const center = new THREE.Vector3()
  box.getSize(size)
  box.getCenter(center)

  const maxDim = Math.max(size.x, size.y, size.z)
  if (!Number.isFinite(maxDim) || maxDim <= 0) return

  const fov = (camera.fov * Math.PI) / 180
  const distance = (maxDim / 2) / Math.tan(fov / 2)

  const dir = new THREE.Vector3(1, 1, 1).normalize()
  const newPos = center.clone().add(dir.multiplyScalar(distance * distanceMultiplier))
  camera.position.copy(newPos)
  camera.near = Math.max(0.1, distance / 1000)
  camera.far = Math.max(5000, distance * 20)
  camera.updateProjectionMatrix()

  controls.target.copy(center)
  controls.update()
}

export function fitCameraToObject(args: {
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  object: THREE.Object3D
  distanceMultiplier?: number
}) {
  const box = new THREE.Box3().setFromObject(args.object)
  fitPerspectiveCameraToBox({ camera: args.camera, controls: args.controls, box, distanceMultiplier: args.distanceMultiplier })
}

export function fitCameraToSceneContent(args: {
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  objects: Array<THREE.Object3D | null | undefined>
  distanceMultiplier?: number
}) {
  const box = new THREE.Box3()
  for (const obj of args.objects) {
    if (!obj) continue
    obj.updateMatrixWorld(true)
    const b = new THREE.Box3().setFromObject(obj)
    if (!b.isEmpty()) box.union(b)
  }
  fitPerspectiveCameraToBox({ camera: args.camera, controls: args.controls, box, distanceMultiplier: args.distanceMultiplier })
}

