/** 高德底图使用 GCJ-02。航线文件和 robot_state.gps 使用 WGS84，只在这组函数里换算。 */

const PI = Math.PI
const A = 6378245.0
const EE = 0.00669342162296594323

export type LngLat = { longitude: number; latitude: number }

function outOfChina(longitude: number, latitude: number) {
  return longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271
}

function transformLatitude(longitude: number, latitude: number) {
  let value =
    -100.0 +
    2.0 * longitude +
    3.0 * latitude +
    0.2 * latitude * latitude +
    0.1 * longitude * latitude +
    0.2 * Math.sqrt(Math.abs(longitude))
  value += ((20.0 * Math.sin(6.0 * longitude * PI) + 20.0 * Math.sin(2.0 * longitude * PI)) * 2.0) / 3.0
  value += ((20.0 * Math.sin(latitude * PI) + 40.0 * Math.sin((latitude / 3.0) * PI)) * 2.0) / 3.0
  value += ((160.0 * Math.sin((latitude / 12.0) * PI) + 320 * Math.sin((latitude * PI) / 30.0)) * 2.0) / 3.0
  return value
}

function transformLongitude(longitude: number, latitude: number) {
  let value =
    300.0 +
    longitude +
    2.0 * latitude +
    0.1 * longitude * longitude +
    0.1 * longitude * latitude +
    0.1 * Math.sqrt(Math.abs(longitude))
  value += ((20.0 * Math.sin(6.0 * longitude * PI) + 20.0 * Math.sin(2.0 * longitude * PI)) * 2.0) / 3.0
  value += ((20.0 * Math.sin(longitude * PI) + 40.0 * Math.sin((longitude / 3.0) * PI)) * 2.0) / 3.0
  value += ((150.0 * Math.sin((longitude / 12.0) * PI) + 300.0 * Math.sin((longitude / 30.0) * PI)) * 2.0) / 3.0
  return value
}

export function wgs84ToGcj02(longitude: number, latitude: number): LngLat {
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || outOfChina(longitude, latitude)) {
    return { longitude, latitude }
  }
  let dLat = transformLatitude(longitude - 105.0, latitude - 35.0)
  let dLng = transformLongitude(longitude - 105.0, latitude - 35.0)
  const radLat = (latitude / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI)
  dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI)
  return { longitude: longitude + dLng, latitude: latitude + dLat }
}

export function gcj02ToWgs84(longitude: number, latitude: number): LngLat {
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || outOfChina(longitude, latitude)) {
    return { longitude, latitude }
  }
  let wgsLongitude = longitude
  let wgsLatitude = latitude
  for (let step = 0; step < 2; step += 1) {
    const gcj = wgs84ToGcj02(wgsLongitude, wgsLatitude)
    wgsLongitude -= gcj.longitude - longitude
    wgsLatitude -= gcj.latitude - latitude
  }
  return { longitude: wgsLongitude, latitude: wgsLatitude }
}

/** 地面站允许保存的中国范围矩形（含南海一带），不是精确国界。 */
export const CHINA_LON_MIN = 73.5
export const CHINA_LON_MAX = 135.1
export const CHINA_LAT_MIN = 3.8
export const CHINA_LAT_MAX = 53.6
export const ELLIPSOID_HEIGHT_MIN = -500
export const ELLIPSOID_HEIGHT_MAX = 9000

export const DEFAULT_MAP_CENTER: LngLat = { longitude: 116.397428, latitude: 39.90923 }
export const DEFAULT_MAP_ZOOM = 16

export function isInsideChina(longitude: number, latitude: number) {
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= CHINA_LON_MIN &&
    longitude <= CHINA_LON_MAX &&
    latitude >= CHINA_LAT_MIN &&
    latitude <= CHINA_LAT_MAX
  )
}

export function isEllipsoidHeightInRange(height: number) {
  return Number.isFinite(height) && height >= ELLIPSOID_HEIGHT_MIN && height <= ELLIPSOID_HEIGHT_MAX
}
