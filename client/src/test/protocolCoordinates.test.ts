import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  protocolPosToThree,
  protocolQuatToThree,
  protocolVecToThree,
  threePosToProtocol,
} from '../three/protocolCoordinates'

describe('protocolCoordinates', () => {
  it('maps position with negated lateral axis', () => {
    const v = protocolPosToThree([1, 2, 3])
    expect(v.x).toBe(1)
    expect(v.y).toBe(3)
    expect(v.z).toBe(-2)
  })

  it('maps vectors consistently with position', () => {
    const v = protocolVecToThree(new THREE.Vector3(1, 2, 3))
    expect(v.x).toBe(1)
    expect(v.y).toBe(3)
    expect(v.z).toBe(-2)
  })

  it('round-trips protocol ↔ three position', () => {
    const three = protocolPosToThree([1.5, -2.25, 4])
    expect(threePosToProtocol(three)).toEqual([1.5, -2.25, 4])
  })

  it('converts forward +X in protocol to +X in three for identity attitude', () => {
    const q = protocolQuatToThree([0, 0, 0, 1])
    const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(q)
    expect(forward.x).toBeCloseTo(1, 5)
    expect(forward.y).toBeCloseTo(0, 5)
    expect(forward.z).toBeCloseTo(0, 5)
  })

  it('maps proto +Y lateral through reflection on three Z', () => {
    const qProto = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2)
    const qThree = protocolQuatToThree([qProto.x, qProto.y, qProto.z, qProto.w])
    const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(qThree).normalize()
    const viaVec = protocolVecToThree(
      new THREE.Vector3(1, 0, 0).applyQuaternion(qProto).normalize(),
    ).normalize()
    expect(forward.x).toBeCloseTo(viaVec.x, 5)
    expect(forward.y).toBeCloseTo(viaVec.y, 5)
    expect(forward.z).toBeCloseTo(viaVec.z, 5)
  })
})
