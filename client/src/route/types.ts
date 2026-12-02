export type RouteWaypointWire = {
  id?: number
  x: number | string
  y: number | string
  z: number | string
  // 兼容未来扩展字段（yaw/time/photo 等）
  [k: string]: unknown
}

export type RouteSceneWire = {
  sceneKey?: string
  sceneName?: string
  pcdFileName?: string
  [k: string]: unknown
}

export type RouteWaypoint = {
  id: number
  x: number
  y: number
  z: number
}

