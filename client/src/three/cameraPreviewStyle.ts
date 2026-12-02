import * as THREE from 'three'

/** 预览相机近裁剪（米）——与量化步长对齐 */
export const PREVIEW_CAMERA_NEAR = 0.05
/** 相机预览深度就近量化步长（米）：6cm→5cm，9cm→10cm */
export const PREVIEW_DEPTH_QUANTIZE_STEP = 0.05
/** 主视图不量化 */
export const PREVIEW_DEPTH_QUANTIZE_OFF = 0
/** 大场景预览工作距离上限（米） */
export const PREVIEW_FAR_DEFAULT = 30
/** 小场景最小预览视距（米） */
export const PREVIEW_FAR_MIN = 8
/** 雾从 far 的该比例处开始淡出 */
export const PREVIEW_FOG_START_RATIO = 0.55

const PREVIEW_DEPTH_PATCH_TAG = '/* __preview_depth_quant__ */'
const USERDATA_KEY = 'previewDepthQuantUniforms'

type PreviewDepthUniforms = {
  previewDepthStep: { value: number }
  previewNear: { value: number }
}

/** Round camera-space depth to the nearest step (meters), clamped to near plane. */
export function quantizePreviewDepth(
  depth: number,
  step: number = PREVIEW_DEPTH_QUANTIZE_STEP,
  near: number = PREVIEW_CAMERA_NEAR,
): number {
  if (!(depth > 0) || !(step > 0)) return depth
  const quantized = Math.round(depth / step) * step
  return Math.max(near, quantized)
}

export function previewCameraFarFromSceneExtent(maxDim: number): number {
  if (!Number.isFinite(maxDim) || maxDim <= 0) return PREVIEW_FAR_DEFAULT
  return Math.min(PREVIEW_FAR_DEFAULT, Math.max(PREVIEW_FAR_MIN, maxDim))
}

export function previewFogRange(far: number): { near: number; far: number } {
  const safeFar = Number.isFinite(far) && far > 0 ? far : PREVIEW_FAR_DEFAULT
  return { near: safeFar * PREVIEW_FOG_START_RATIO, far: safeFar }
}

function ensureMaterialDepthQuant(material: THREE.PointsMaterial): PreviewDepthUniforms {
  const existing = material.userData[USERDATA_KEY] as PreviewDepthUniforms | undefined
  if (existing) return existing

  const uniforms: PreviewDepthUniforms = {
    previewDepthStep: { value: PREVIEW_DEPTH_QUANTIZE_OFF },
    previewNear: { value: PREVIEW_CAMERA_NEAR },
  }
  material.userData[USERDATA_KEY] = uniforms

  const prevCompile = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer)
    if (!shader.vertexShader.includes(PREVIEW_DEPTH_PATCH_TAG)) {
      shader.uniforms.previewDepthStep = uniforms.previewDepthStep
      shader.uniforms.previewNear = uniforms.previewNear
      shader.vertexShader = shader.vertexShader
        .replace(
          'void main() {',
          `uniform float previewDepthStep;
uniform float previewNear;
void main() {`,
        )
        .replace(
          '#include <project_vertex>',
          `${PREVIEW_DEPTH_PATCH_TAG}
	vec4 mvPosition = vec4( transformed, 1.0 );
	#ifdef USE_BATCHING
		mvPosition = batchingMatrix * mvPosition;
	#endif
	#ifdef USE_INSTANCING
		mvPosition = instanceMatrix * mvPosition;
	#endif
	mvPosition = modelViewMatrix * mvPosition;
	float depth = max( -mvPosition.z, 1e-5 );
	float quantized = depth;
	if ( previewDepthStep > 1e-8 ) {
		quantized = max( floor( depth / previewDepthStep + 0.5 ) * previewDepthStep, previewNear );
	}
	mvPosition.xyz *= quantized / depth;
	gl_Position = projectionMatrix * mvPosition;`,
        )
    } else {
      shader.uniforms.previewDepthStep = uniforms.previewDepthStep
      shader.uniforms.previewNear = uniforms.previewNear
    }
  }
  material.customProgramCacheKey = () => `${prevKey?.() ?? material.uuid}:preview-depth-quant-v1`
  material.needsUpdate = true
  return uniforms
}

/** 给点云组挂上可切换的深度就近量化 shader（幂等）。 */
export function ensurePreviewDepthCompression(root: THREE.Object3D | null) {
  if (!root) return
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Points)) return
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
    for (const mat of materials) {
      if (mat instanceof THREE.PointsMaterial) ensureMaterialDepthQuant(mat)
    }
  })
}

/** 预览帧：启用 5cm 就近量化；主视图帧：关闭。 */
export function setPreviewDepthCompressionActive(root: THREE.Object3D | null, active: boolean) {
  if (!root) return
  const step = active ? PREVIEW_DEPTH_QUANTIZE_STEP : PREVIEW_DEPTH_QUANTIZE_OFF
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Points)) return
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
    for (const mat of materials) {
      if (!(mat instanceof THREE.PointsMaterial)) continue
      const uniforms = mat.userData[USERDATA_KEY] as PreviewDepthUniforms | undefined
      if (uniforms) uniforms.previewDepthStep.value = step
    }
  })
}
