import type { RobotStateWire } from '../types/robot'

export type UsableRobotGps = {
  longitude: number
  latitude: number
  heightEllipsoidM: number
  status: 'gps' | 'rtk_float' | 'rtk_fixed'
}

const USABLE_STATUS = new Set(['gps', 'rtk_float', 'rtk_fixed'])

/** 只在有定位解时返回 WGS84 坐标。no_fix 或坐标缺失时不在地图上标飞机。 */
export function readUsableRobotGps(state: RobotStateWire | null | undefined): UsableRobotGps | null {
  const gps = state?.gps
  if (!gps || !USABLE_STATUS.has(gps.status)) return null
  const longitude = Number(gps.longitude)
  const latitude = Number(gps.latitude)
  const heightEllipsoidM = Number(gps.heightEllipsoidM)
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return null
  return {
    longitude,
    latitude,
    heightEllipsoidM: Number.isFinite(heightEllipsoidM) ? heightEllipsoidM : 0,
    status: gps.status as UsableRobotGps['status'],
  }
}
