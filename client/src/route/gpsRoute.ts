import {
  CHINA_LAT_MAX,
  CHINA_LAT_MIN,
  CHINA_LON_MAX,
  CHINA_LON_MIN,
  isEllipsoidHeightInRange,
} from '../geo/wgs84'
import { normalizeSceneKey } from './parse'

export type GpsWaypointType = 'ins' | 'cro'

export type GpsWaypointDraft = {
  id: number
  longitude: string
  latitude: string
  height: string
  vel: string
  type: GpsWaypointType
  photo: boolean
  yaw: string
  gimbal: string
  time: string
}

export type GpsWaypointField =
  | 'longitude'
  | 'latitude'
  | 'height'
  | 'vel'
  | 'type'
  | 'yaw'
  | 'gimbal'
  | 'time'

export type GpsRouteDocument = {
  routeType: 'gps'
  coordinateFrame: 'WGS84'
  altitudeReference: 'ellipsoid'
  scene: { sceneKey: string; sceneName?: string }
  routeName: string
  createdAt: string
  waypoints: Array<{
    id: number
    x: number
    y: number
    z: number
    yaw: number
    time: number
    photo: boolean
    type: GpsWaypointType
    vel: number
    gimbal: number
  }>
}

const SPEED_MIN = 0.1
const SPEED_MAX = 6

export function isGpsRouteDocument(data: unknown): data is GpsRouteDocument {
  if (!data || typeof data !== 'object') return false
  const row = data as { routeType?: unknown }
  return row.routeType === 'gps'
}

export function validateGpsWaypointDrafts(waypoints: GpsWaypointDraft[]) {
  const fieldErrors: Record<number, Partial<Record<GpsWaypointField, string>>> = {}
  const parsed: GpsRouteDocument['waypoints'] = []

  for (const waypoint of waypoints) {
    const errs: Partial<Record<GpsWaypointField, string>> = {}
    const longitude = Number(waypoint.longitude)
    const latitude = Number(waypoint.latitude)
    const height = Number(waypoint.height)
    if (!Number.isFinite(longitude)) errs.longitude = '经度必须是有效数字'
    else if (longitude < CHINA_LON_MIN || longitude > CHINA_LON_MAX) errs.longitude = '经度超出允许范围'
    if (!Number.isFinite(latitude)) errs.latitude = '纬度必须是有效数字'
    else if (latitude < CHINA_LAT_MIN || latitude > CHINA_LAT_MAX) errs.latitude = '纬度超出允许范围'
    if (!isEllipsoidHeightInRange(height)) errs.height = '椭球高须在 -500～9000 米'

    const vel = Number(waypoint.vel)
    if (!Number.isFinite(vel) || vel < SPEED_MIN || vel > SPEED_MAX) {
      errs.vel = '速度须在 0.1～6 m/s'
    }

    if (waypoint.type !== 'ins' && waypoint.type !== 'cro') errs.type = 'type 须为 ins 或 cro'

    const yaw = waypoint.photo ? Number(waypoint.yaw === '' ? 0 : waypoint.yaw) : 0
    if (waypoint.photo && (!Number.isFinite(yaw) || yaw < -180 || yaw > 180)) {
      errs.yaw = 'yaw 须在 -180～180 之间'
    }
    const gimbal = waypoint.photo ? Number(waypoint.gimbal === '' ? 0 : waypoint.gimbal) : 0
    if (waypoint.photo && (!Number.isFinite(gimbal) || gimbal < -90 || gimbal > 90)) {
      errs.gimbal = 'gimbal 须在 -90～90 之间'
    }

    const time = Number(waypoint.time === '' ? 0 : waypoint.time)
    if (!Number.isFinite(time) || time < 0 || time > 3600) {
      errs.time = 'time 须在 0～3600 秒'
    }

    if (Object.keys(errs).length > 0) fieldErrors[waypoint.id] = errs
    if (
      Number.isFinite(longitude) &&
      Number.isFinite(latitude) &&
      Number.isFinite(height) &&
      Number.isFinite(vel) &&
      Number.isFinite(yaw) &&
      Number.isFinite(gimbal) &&
      Number.isFinite(time)
    ) {
      parsed.push({
        id: waypoint.id,
        x: longitude,
        y: latitude,
        z: height,
        yaw,
        time,
        photo: waypoint.photo,
        type: waypoint.type === 'cro' ? 'cro' : 'ins',
        vel,
        gimbal,
      })
    }
  }

  return { fieldErrors, parsed }
}

export function buildGpsRouteDocument(args: {
  sceneName: string
  routeName: string
  createdAt: string
  waypoints: GpsRouteDocument['waypoints']
}): GpsRouteDocument {
  const sceneKey = normalizeSceneKey(args.sceneName) || 'outdoor'
  return {
    routeType: 'gps',
    coordinateFrame: 'WGS84',
    altitudeReference: 'ellipsoid',
    scene: { sceneKey, sceneName: args.sceneName.trim() || sceneKey },
    routeName: args.routeName.trim(),
    createdAt: args.createdAt,
    waypoints: args.waypoints,
  }
}

export function parseGpsRouteText(text: string): GpsRouteDocument {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('航线文件不是合法 JSON')
  }
  if (!isGpsRouteDocument(data)) throw new Error('这不是 GPS 航线')
  if (data.coordinateFrame !== 'WGS84' || data.altitudeReference !== 'ellipsoid') {
    throw new Error('GPS 航线坐标系无效')
  }
  const sceneKey = normalizeSceneKey(String(data.scene?.sceneKey || data.scene?.sceneName || ''))
  if (!sceneKey) throw new Error('GPS 航线缺少场景')
  if (!Array.isArray(data.waypoints) || data.waypoints.length === 0) throw new Error('航线中没有任何航点')
  return data
}

export function draftsFromGpsDocument(doc: GpsRouteDocument): GpsWaypointDraft[] {
  return doc.waypoints.map((waypoint) => ({
    id: waypoint.id,
    longitude: String(waypoint.x),
    latitude: String(waypoint.y),
    height: String(waypoint.z),
    vel: waypoint.vel == null ? '' : String(waypoint.vel),
    type: waypoint.type === 'cro' ? 'cro' : 'ins',
    photo: Boolean(waypoint.photo),
    yaw: waypoint.photo ? String(waypoint.yaw ?? 0) : '',
    gimbal: waypoint.photo ? String(waypoint.gimbal ?? 0) : '',
    time: String(waypoint.time ?? 0),
  }))
}
