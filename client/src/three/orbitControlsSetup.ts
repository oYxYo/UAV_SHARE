import { MOUSE, type Camera } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

export type SceneOrbitControlsOptions = {
  enablePan?: boolean
  enableZoom?: boolean
  enableRotate?: boolean
  dampingFactor?: number
}

const guardCleanups = new WeakMap<HTMLElement, () => void>()

/** Block Edge / browser mouse-gesture trails on right-button drag. */
export function attachOrbitControlsPointerGuards(domElement: HTMLElement): void {
  const prev = guardCleanups.get(domElement)
  prev?.()

  domElement.style.touchAction = 'none'

  const onContextMenu = (event: Event) => event.preventDefault()
  const blockRightButton = (event: Event) => {
    if ('button' in event && (event as MouseEvent).button === 2) event.preventDefault()
  }

  domElement.addEventListener('contextmenu', onContextMenu)
  domElement.addEventListener('pointerdown', blockRightButton)
  domElement.addEventListener('mousedown', blockRightButton)

  guardCleanups.set(domElement, () => {
    domElement.removeEventListener('contextmenu', onContextMenu)
    domElement.removeEventListener('pointerdown', blockRightButton)
    domElement.removeEventListener('mousedown', blockRightButton)
  })
}

export function detachOrbitControlsPointerGuards(domElement: HTMLElement): void {
  guardCleanups.get(domElement)?.()
  guardCleanups.delete(domElement)
}

/**
 * OrbitControls preset for scene canvases.
 * Pan: middle mouse or Shift + left drag (avoids Edge built-in right-drag gestures).
 */
export function createSceneOrbitControls(
  camera: Camera,
  domElement: HTMLCanvasElement,
  options: SceneOrbitControlsOptions = {},
): OrbitControls {
  const controls = new OrbitControls(camera, domElement)
  controls.enableDamping = true
  controls.dampingFactor = options.dampingFactor ?? 0.05
  controls.enablePan = options.enablePan ?? true
  controls.enableZoom = options.enableZoom ?? true
  controls.enableRotate = options.enableRotate ?? true
  controls.mouseButtons = {
    LEFT: MOUSE.ROTATE,
    MIDDLE: MOUSE.PAN,
    RIGHT: null,
  }
  attachOrbitControlsPointerGuards(domElement)
  return controls
}
