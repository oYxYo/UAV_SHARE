import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { buildRouteOverlay } from '../three/routeOverlay'
import { createInspectFlightTrail } from '../three/inspectFlightTrail'

describe('buildRouteOverlay dashed planned path', () => {
  it('draws the planned trajectory as a dashed line when requested', () => {
    const group = new THREE.Group()
    buildRouteOverlay({
      group,
      waypoints: [
        { x: 0, y: 0, z: 1 },
        { x: 2, y: 0, z: 1 },
      ],
      options: { dashed: true },
    })
    const line = group.children.find((child) => child instanceof THREE.Line) as THREE.Line
    expect(line).toBeTruthy()
    expect(line.material).toBeInstanceOf(THREE.LineDashedMaterial)
  })

  it('keeps a solid line by default', () => {
    const group = new THREE.Group()
    buildRouteOverlay({
      group,
      waypoints: [
        { x: 0, y: 0, z: 1 },
        { x: 2, y: 0, z: 1 },
      ],
    })
    const line = group.children.find((child) => child instanceof THREE.Line) as THREE.Line
    expect(line.material).toBeInstanceOf(THREE.LineBasicMaterial)
    expect(line.material).not.toBeInstanceOf(THREE.LineDashedMaterial)
  })
})

describe('createInspectFlightTrail', () => {
  it('appends a solid polyline from protocol positions', () => {
    const group = new THREE.Group()
    const trail = createInspectFlightTrail(group)
    trail.appendProtocolPos([0, 0, 1])
    trail.appendProtocolPos([2, 0, 1])
    const line = group.children[0] as THREE.Line
    expect(line.visible).toBe(true)
    expect(line.material).toBeInstanceOf(THREE.LineBasicMaterial)
    const pos = line.geometry.getAttribute('position')
    expect(pos.count).toBe(2)
    trail.reset()
    expect(line.visible).toBe(false)
    trail.dispose()
    expect(group.children.length).toBe(0)
  })
})
