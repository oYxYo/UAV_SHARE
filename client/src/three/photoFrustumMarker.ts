import * as THREE from 'three'
import { protocolVecToThree } from './protocolCoordinates'

/**
 * 协议系拍照朝向：yaw=0 沿 +X，正 yaw 转向 +Y；gimbal=0 水平，正值抬头，-90 竖直向下。
 * 返回 Three 世界中的视线方向（经协议→Three 基变换）。
 */
export function cameraLookDirectionFromYawGimbal(yawDeg: number, gimbalDeg: number): THREE.Vector3 {
  const yaw = THREE.MathUtils.degToRad(yawDeg)
  const pitch = THREE.MathUtils.degToRad(gimbalDeg)
  const cp = Math.cos(pitch)
  const sp = Math.sin(pitch)
  const lookProto = new THREE.Vector3(cp * Math.cos(yaw), cp * Math.sin(yaw), sp)
  return protocolVecToThree(lookProto).normalize()
}

/**
 * 将 PerspectiveCamera 摆到航点相机位姿（相机沿 -Z 看向 yaw/gimbal 方向）。
 */
export function applyWaypointCameraPose(
  camera: THREE.PerspectiveCamera,
  eye: THREE.Vector3,
  yawDeg: number,
  gimbalDeg: number,
) {
  const look = cameraLookDirectionFromYawGimbal(yawDeg, gimbalDeg)
  camera.position.copy(eye)
  camera.up.copy(Math.abs(look.y) > 0.95 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0))
  camera.lookAt(eye.clone().add(look))
}

/**
 * 仿真软件风格的相机线框四棱锥：顶点在原点，底面沿朝向；仅边无线面。
 * 局部 +Z 为视线方向（与 Object3D.lookAt 非相机约定一致）。
 */
export function createPhotoFrustumMarker(args: {
  yawDeg: number
  gimbalDeg: number
  color: number
  length?: number
  halfWidth?: number
  halfHeight?: number
}): THREE.LineSegments {
  const length = args.length ?? 0.4
  const halfWidth = args.halfWidth ?? 0.14
  const halfHeight = args.halfHeight ?? 0.1

  const corners = [
    new THREE.Vector3(-halfWidth, -halfHeight, length),
    new THREE.Vector3(halfWidth, -halfHeight, length),
    new THREE.Vector3(halfWidth, halfHeight, length),
    new THREE.Vector3(-halfWidth, halfHeight, length),
  ]
  const apex = new THREE.Vector3(0, 0, 0)

  const positions: number[] = []
  for (const c of corners) {
    positions.push(apex.x, apex.y, apex.z, c.x, c.y, c.z)
  }
  for (let i = 0; i < 4; i++) {
    const a = corners[i]
    const b = corners[(i + 1) % 4]
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z)
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  const material = new THREE.LineBasicMaterial({ color: args.color, depthTest: true })
  const lines = new THREE.LineSegments(geometry, material)

  const look = cameraLookDirectionFromYawGimbal(args.yawDeg, args.gimbalDeg)
  const target = look.clone()
  // 非相机 Object3D.lookAt：matrix.lookAt(target, eye, up)，使局部 +Z 朝向 target
  const up =
    Math.abs(look.y) > 0.95 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0)
  const m = new THREE.Matrix4()
  m.lookAt(target, apex, up)
  lines.quaternion.setFromRotationMatrix(m)

  return lines
}
