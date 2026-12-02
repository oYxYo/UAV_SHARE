import type { RouteSceneWire, RouteWaypointWire } from './types'

export function normalizeSceneKey(raw: string): string | null {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return s || null
}

const asSceneKey = (scene: RouteSceneWire) => {
  return normalizeSceneKey(String(scene.sceneKey || scene.sceneName || ''))
}

export function isValidRouteJsonData(data: unknown): data is { scene: RouteSceneWire; waypoints: RouteWaypointWire[] } {
  if (!data || typeof data !== 'object') return false
  const d = data as any
  if (!d.scene || typeof d.scene !== 'object') return false
  if (!asSceneKey(d.scene as RouteSceneWire)) return false
  if (!Array.isArray(d.waypoints)) return false
  if (d.waypoints.length === 0) return false
  for (const w of d.waypoints) {
    if (!w || typeof w !== 'object') return false
    const x = Number((w as any).x)
    const y = Number((w as any).y)
    const z = Number((w as any).z)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false
    if ('yaw' in (w as any)) {
      const yaw = Number((w as any).yaw)
      if (!Number.isFinite(yaw) || yaw < -180 || yaw > 180) return false
    }
    if ('time' in (w as any)) {
      const t = Number((w as any).time)
      if (!Number.isFinite(t) || t <= 0) return false
    }
  }
  return true
}

export function parseRouteJson(text: string): { scene: RouteSceneWire & { sceneKey: string }; waypoints: RouteWaypointWire[] } {
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('route_json_invalid')
  }
  if (!isValidRouteJsonData(data)) throw new Error('route_schema_invalid')
  const scene = data.scene as RouteSceneWire
  return {
    scene: {
      ...scene,
      sceneKey: asSceneKey(scene) as string,
    },
    waypoints: data.waypoints as RouteWaypointWire[],
  }
}

