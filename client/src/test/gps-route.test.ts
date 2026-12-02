import { describe, expect, it } from 'vitest'
import { gcj02ToWgs84, isInsideChina, wgs84ToGcj02 } from '../geo/wgs84'
import { readUsableRobotGps } from '../geo/robotGps'
import { buildGpsRouteDocument, validateGpsWaypointDrafts, type GpsWaypointDraft } from '../route/gpsRoute'
import type { RobotStateWire } from '../types/robot'

const waypoint = (patch: Partial<GpsWaypointDraft> = {}): GpsWaypointDraft => ({
  id: 1,
  longitude: '121.473701',
  latitude: '31.230416',
  height: '18.62',
  vel: '2',
  type: 'ins',
  photo: false,
  yaw: '',
  gimbal: '',
  time: '0',
  ...patch,
})

describe('gps route coordinates', () => {
  it('round-trips WGS84 through GCJ-02 closely enough for a map click', () => {
    const original = { longitude: 121.473701, latitude: 31.230416 }
    const gcj = wgs84ToGcj02(original.longitude, original.latitude)
    const back = gcj02ToWgs84(gcj.longitude, gcj.latitude)
    expect(Math.abs(back.longitude - original.longitude)).toBeLessThan(1e-5)
    expect(Math.abs(back.latitude - original.latitude)).toBeLessThan(1e-5)
    expect(isInsideChina(original.longitude, original.latitude)).toBe(true)
  })

  it('stores longitude and latitude in x and y and allows a zero dwell', () => {
    const { fieldErrors, parsed } = validateGpsWaypointDrafts([
      waypoint(),
      waypoint({ id: 2, longitude: '121.480000', photo: true, yaw: '10', gimbal: '-20', time: '1' }),
    ])
    expect(fieldErrors).toEqual({})
    const doc = buildGpsRouteDocument({
      sceneName: '园区',
      routeName: 'loop',
      createdAt: '2026-12-02T04:00:00.000Z',
      waypoints: parsed,
    })
    expect(doc.routeType).toBe('gps')
    expect(doc.coordinateFrame).toBe('WGS84')
    expect(doc.waypoints[0]).toMatchObject({ x: 121.473701, y: 31.230416, z: 18.62, time: 0, yaw: 0 })
    expect(doc.waypoints[1]).toMatchObject({ photo: true, yaw: 10, gimbal: -20 })
  })

  it('rejects speed and coordinates outside the outdoor limits', () => {
    const { fieldErrors } = validateGpsWaypointDrafts([
      waypoint({ vel: '8', longitude: '10', latitude: '10' }),
    ])
    expect(fieldErrors[1]?.vel).toBeTruthy()
    expect(fieldErrors[1]?.longitude).toBeTruthy()
  })

  it('reads a fixed GPS solution and ignores an unfixed one', () => {
    const base = { ip: '127.0.0.1', battery: 80, loc_mode: 'RTK', mission_state: 'no_mission', in_record: false, in_mapping: false, timestamp: '2026-12-02T00:00:00.000Z' }
    const fixed: RobotStateWire = {
      ...base,
      gps: { longitude: 121.47, latitude: 31.23, heightEllipsoidM: 16, status: 'rtk_fixed' },
    }
    expect(readUsableRobotGps(fixed)?.status).toBe('rtk_fixed')
    expect(readUsableRobotGps({ ...fixed, gps: { ...fixed.gps!, status: 'no_fix' } })).toBeNull()
  })
})
