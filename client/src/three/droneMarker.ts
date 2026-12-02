import * as THREE from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { disposeObject3D } from './dispose'
import { protocolPosToThree, protocolQuatToThree } from './protocolCoordinates'

const DRONE_MODEL_URL = '/drone.stl'
const FALLBACK_RADIUS = 0.55
const FALLBACK_COLOR = 0x22c55e
const MODEL_SCALE = 0.005
const MODEL_COLOR = 0x22c55e
/** STL 朝向校正：绕 Three.js 蓝色轴（Z 轴）+90° */
const MODEL_ROTATION: [number, number, number] = [-Math.PI / 2, 0, Math.PI / 2]

let cachedModel: THREE.Object3D | null = null
let modelLoadFailed = false
let modelLoadPromise: Promise<THREE.Object3D | null> | null = null

function createFallbackMesh(): THREE.Mesh {
  const geom = new THREE.SphereGeometry(FALLBACK_RADIUS, 16, 16)
  const mat = new THREE.MeshBasicMaterial({ color: FALLBACK_COLOR })
  return new THREE.Mesh(geom, mat)
}

/** 将模型几何中心挪到原点，使坐标点落在视觉中心 */
function centerModelAtOrigin(root: THREE.Object3D) {
  root.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(root)
  const center = box.getCenter(new THREE.Vector3())
  root.position.sub(center)
}

function loadDroneModelTemplate(): Promise<THREE.Object3D | null> {
  if (cachedModel) return Promise.resolve(cachedModel)
  if (modelLoadFailed) return Promise.resolve(null)
  if (!modelLoadPromise) {
    modelLoadPromise = new Promise((resolve) => {
      new STLLoader().load(
        DRONE_MODEL_URL,
        (geometry) => {
          geometry.scale(MODEL_SCALE, MODEL_SCALE, MODEL_SCALE)
          const mesh = new THREE.Mesh(
            geometry,
            new THREE.MeshBasicMaterial({ color: MODEL_COLOR }),
          )
          const pivot = new THREE.Group()
          pivot.name = 'drone-model-pivot'
          pivot.rotation.set(...MODEL_ROTATION)
          pivot.add(mesh)
          const group = new THREE.Group()
          group.add(pivot)
          centerModelAtOrigin(group)
          cachedModel = group
          resolve(cachedModel)
        },
        undefined,
        () => {
          modelLoadFailed = true
          resolve(null)
        },
      )
    })
  }
  return modelLoadPromise
}

export function preloadDroneMarkerModel(): void {
  void loadDroneModelTemplate()
}

export type DroneMarkerHandle = {
  root: THREE.Group
  dispose: () => void
}

export function createDroneMarker(): DroneMarkerHandle {
  const root = new THREE.Group()
  root.name = 'drone-marker'
  const fallback = createFallbackMesh()
  root.add(fallback)

  let disposed = false

  void loadDroneModelTemplate().then((template) => {
    if (disposed || !template) return
    const model = template.clone(true)
    root.remove(fallback)
    disposeObject3D(fallback)
    root.add(model)
  })

  return {
    root,
    dispose: () => {
      disposed = true
      disposeObject3D(root)
    },
  }
}

/** 用协议 pos/quat 更新 marker 位姿（坐标与机头朝向均经协议→Three 变换）。 */
export function setDroneMarkerPosition(
  root: THREE.Group,
  pos: [number, number, number],
  quat: [number, number, number, number],
) {
  root.position.copy(protocolPosToThree(pos))
  const [qx, qy, qz, qw] = quat
  if (![qx, qy, qz, qw].every((n) => Number.isFinite(n))) return
  root.quaternion.copy(protocolQuatToThree(quat))
}
