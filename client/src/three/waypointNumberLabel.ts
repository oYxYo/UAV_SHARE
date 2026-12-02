import * as THREE from 'three'

/**
 * Canvas sprite showing a waypoint index next to the marker sphere.
 * Always faces the camera; scale is in world units.
 */
export function createWaypointNumberLabel(args: {
  index: number
  accentColor?: string
  worldScale?: number
}): THREE.Sprite {
  const text = String(args.index)
  const accent = args.accentColor ?? '#ffd166'
  const worldScale = args.worldScale ?? 0.22

  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    const empty = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, opacity: 0 }))
    empty.scale.set(0, 0, 0)
    return empty
  }

  ctx.clearRect(0, 0, size, size)
  ctx.beginPath()
  ctx.arc(size / 2, size / 2, size / 2 - 6, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)'
  ctx.fill()
  ctx.lineWidth = 8
  ctx.strokeStyle = accent
  ctx.stroke()

  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const fontSize = text.length >= 3 ? 48 : text.length === 2 ? 58 : 68
  ctx.font = `bold ${fontSize}px system-ui, Segoe UI, sans-serif`
  ctx.fillText(text, size / 2, size / 2 + 2)

  const texture = new THREE.CanvasTexture(canvas)
  texture.needsUpdate = true
  texture.colorSpace = THREE.SRGBColorSpace

  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  })
  const sprite = new THREE.Sprite(material)
  sprite.name = 'waypoint-number-label'
  sprite.scale.set(worldScale, worldScale, worldScale)
  return sprite
}
