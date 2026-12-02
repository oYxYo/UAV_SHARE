import type { RouteWaypoint, RouteWaypointWire } from './types'

export function normalizeRouteWaypoints(waypoints: RouteWaypointWire[]): RouteWaypoint[] {
  return [...waypoints]
    .map((w, i) => ({
      id: typeof w.id === 'number' && Number.isFinite(w.id) ? w.id : i + 1,
      x: Number(w.x),
      y: Number(w.y),
      z: Number(w.z),
    }))
    .filter((w) => Number.isFinite(w.id) && Number.isFinite(w.x) && Number.isFinite(w.y) && Number.isFinite(w.z))
    .sort((a, b) => a.id - b.id)
}

