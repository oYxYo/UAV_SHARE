import { describe, expect, it } from 'vitest'
import {
  PREVIEW_CAMERA_NEAR,
  PREVIEW_DEPTH_QUANTIZE_STEP,
  previewCameraFarFromSceneExtent,
  previewFogRange,
  quantizePreviewDepth,
} from '../three/cameraPreviewStyle'

describe('cameraPreviewStyle', () => {
  it('snaps depth to nearest 5cm (6→5, 9→10)', () => {
    expect(PREVIEW_DEPTH_QUANTIZE_STEP).toBe(0.05)
    expect(quantizePreviewDepth(0.06)).toBeCloseTo(0.05, 10)
    expect(quantizePreviewDepth(0.09)).toBeCloseTo(0.1, 10)
    expect(quantizePreviewDepth(0.074)).toBeCloseTo(0.05, 10)
    expect(quantizePreviewDepth(0.076)).toBeCloseTo(0.1, 10)
    expect(quantizePreviewDepth(0.024)).toBeCloseTo(PREVIEW_CAMERA_NEAR, 10)
  })

  it('clamps preview far by scene extent', () => {
    expect(previewCameraFarFromSceneExtent(3)).toBe(8)
    expect(previewCameraFarFromSceneExtent(20)).toBe(20)
    expect(previewCameraFarFromSceneExtent(100)).toBe(30)
  })

  it('builds fog range from far', () => {
    const fog = previewFogRange(20)
    expect(fog.near).toBeCloseTo(11)
    expect(fog.far).toBe(20)
  })
})
