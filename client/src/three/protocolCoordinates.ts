import * as THREE from 'three'

/**
 * 协议坐标 (x, y, z) → Three 世界坐标 (x, z, -y)。
 * y 取反与 PCD rotation.x = -π/2 后的横向轴约定一致。
 */
export function protocolPosToThree(pos: [number, number, number]): THREE.Vector3 {
  const [px, py, pz] = pos
  return new THREE.Vector3(px, pz, -py)
}

/** 协议向量 → Three 向量，与 {@link protocolPosToThree} 使用同一基变换。 */
export function protocolVecToThree(v: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.z, -v.y)
}

/** Three 世界坐标 → 协议坐标，与 {@link protocolPosToThree} 互逆。 */
export function threePosToProtocol(pos: THREE.Vector3): [number, number, number] {
  return [pos.x, -pos.z, pos.y]
}

const PROTOCOL_TO_THREE = new THREE.Matrix4().set(
  1, 0, 0, 0,
  0, 0, 1, 0,
  0, -1, 0, 0,
  0, 0, 0, 1,
)

const THREE_TO_PROTOCOL = new THREE.Matrix4().set(
  1, 0, 0, 0,
  0, 0, -1, 0,
  0, 1, 0, 0,
  0, 0, 0, 1,
)

/**
 * 协议四元数 → Three 四元数：R_three = M · R_proto · M⁻¹。
 * 不可直接复用协议 quat 分量，否则横向（yaw）会与位置映射不一致。
 */
export function protocolQuatToThree(quat: [number, number, number, number]): THREE.Quaternion {
  const rotProto = new THREE.Matrix4().makeRotationFromQuaternion(
    new THREE.Quaternion(quat[0], quat[1], quat[2], quat[3]).normalize(),
  )
  const rotThree = new THREE.Matrix4()
    .multiplyMatrices(PROTOCOL_TO_THREE, rotProto)
    .multiply(THREE_TO_PROTOCOL)
  return new THREE.Quaternion().setFromRotationMatrix(rotThree).normalize()
}
