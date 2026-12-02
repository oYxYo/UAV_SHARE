import React, { useEffect, useRef, useState } from 'react'
import { AimOutlined } from '@ant-design/icons'
import { amapKey, loadAmapApi } from './loadAmap'
import { DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM, gcj02ToWgs84, wgs84ToGcj02 } from '../geo/wgs84'
import './GpsRouteMap.css'

export type GpsMapPoint = {
  id: number
  longitude: number
  latitude: number
  photo?: boolean
}

type Props = {
  points: GpsMapPoint[]
  selectedId?: number | null
  picking?: boolean
  aircraft?: { longitude: number; latitude: number } | null
  showSearch?: boolean
  onPick?: (longitude: number, latitude: number) => void
  onSelect?: (id: number) => void
  onDragEnd?: (id: number, longitude: number, latitude: number) => void
}

const GpsRouteMap = ({
  points,
  selectedId = null,
  picking = false,
  aircraft = null,
  showSearch = true,
  onPick,
  onSelect,
  onDragEnd,
}: Props) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<any>(null)
  const overlaysRef = useRef<any[]>([])
  const centeredRef = useRef(false)
  const [mapError, setMapError] = useState<string | null>(amapKey() ? null : '未配置高德地图密钥（VITE_AMAP_KEY）')
  const [satelliteOn, setSatelliteOn] = useState(true)
  const [searchText, setSearchText] = useState('')
  const satelliteRef = useRef<any>(null)
  const roadRef = useRef<any>(null)

  const centerOnAircraft = () => {
    if (!amapKey()) return
    if (!aircraft || !Number.isFinite(aircraft.longitude) || !Number.isFinite(aircraft.latitude)) {
      setMapError('当前没有可用定位')
      return
    }
    const map = mapRef.current
    if (!map) {
      setMapError('地图尚未加载')
      return
    }
    const gcj = wgs84ToGcj02(aircraft.longitude, aircraft.latitude)
    map.setCenter([gcj.longitude, gcj.latitude])
    setMapError(null)
  }

  useEffect(() => {
    const container = containerRef.current
    if (!container || !amapKey()) return
    let cancelled = false
    void loadAmapApi()
      .then((AMap) => {
        if (cancelled || !containerRef.current) return
        const center = wgs84ToGcj02(DEFAULT_MAP_CENTER.longitude, DEFAULT_MAP_CENTER.latitude)
        const map = new AMap.Map(containerRef.current, {
          zoom: DEFAULT_MAP_ZOOM,
          center: [center.longitude, center.latitude],
          doubleClickZoom: true,
        })
        map.addControl(new AMap.Scale())
        map.addControl(new AMap.ToolBar({ position: 'RB' }))
        const satellite = new AMap.TileLayer.Satellite()
        const road = new AMap.TileLayer.RoadNet()
        map.add([satellite, road])
        satelliteRef.current = satellite
        roadRef.current = road
        mapRef.current = map
        setMapError(null)
      })
      .catch(() => {
        if (!cancelled) setMapError('高德地图加载失败')
      })
    return () => {
      cancelled = true
      mapRef.current?.destroy?.()
      mapRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    map.setStatus?.({ doubleClickZoom: !picking })
    const handle = (event: { lnglat?: { getLng: () => number; getLat: () => number } }) => {
      if (!picking || !onPick || !event.lnglat) return
      const wgs = gcj02ToWgs84(event.lnglat.getLng(), event.lnglat.getLat())
      onPick(wgs.longitude, wgs.latitude)
    }
    map.on('dblclick', handle)
    return () => map.off('dblclick', handle)
  }, [picking, onPick])

  useEffect(() => {
    satelliteRef.current?.setMap?.(satelliteOn && mapRef.current ? mapRef.current : null)
    if (satelliteOn && mapRef.current && satelliteRef.current) {
      satelliteRef.current.setMap(mapRef.current)
      roadRef.current?.setMap(mapRef.current)
    }
    if (!satelliteOn) {
      satelliteRef.current?.hide?.()
      roadRef.current?.hide?.()
    } else {
      satelliteRef.current?.show?.()
      roadRef.current?.show?.()
    }
  }, [satelliteOn, mapError])

  useEffect(() => {
    const map = mapRef.current
    const AMap = (window as { AMap?: any }).AMap
    if (!map || !AMap) return
    overlaysRef.current.forEach((item) => item.setMap?.(null))
    overlaysRef.current = []

    const path: [number, number][] = []
    for (const point of points) {
      if (!Number.isFinite(point.longitude) || !Number.isFinite(point.latitude)) continue
      const gcj = wgs84ToGcj02(point.longitude, point.latitude)
      path.push([gcj.longitude, gcj.latitude])
      const selected = point.id === selectedId
      const marker = new AMap.Marker({
        position: [gcj.longitude, gcj.latitude],
        draggable: Boolean(onDragEnd),
        offset: new AMap.Pixel(-14, -14),
        content: `<div class="gps-map-pin${point.photo ? ' is-photo' : ''}${selected ? ' is-selected' : ''}">${point.id}</div>`,
      })
      marker.on('click', () => onSelect?.(point.id))
      marker.on('dragend', (event: { lnglat?: { getLng: () => number; getLat: () => number } }) => {
        if (!event.lnglat || !onDragEnd) return
        const wgs = gcj02ToWgs84(event.lnglat.getLng(), event.lnglat.getLat())
        onDragEnd(point.id, wgs.longitude, wgs.latitude)
      })
      map.add(marker)
      overlaysRef.current.push(marker)
    }
    if (path.length >= 2) {
      const line = new AMap.Polyline({
        path,
        strokeColor: '#37d67a',
        strokeWeight: 4,
        strokeOpacity: 0.95,
      })
      map.add(line)
      overlaysRef.current.push(line)
    }
    if (aircraft && Number.isFinite(aircraft.longitude) && Number.isFinite(aircraft.latitude)) {
      const gcj = wgs84ToGcj02(aircraft.longitude, aircraft.latitude)
      const marker = new AMap.Marker({
        position: [gcj.longitude, gcj.latitude],
        offset: new AMap.Pixel(-8, -8),
        content: '<div class="gps-map-aircraft" title="无人机"></div>',
      })
      map.add(marker)
      overlaysRef.current.push(marker)
      if (!centeredRef.current && path.length === 0) {
        map.setZoomAndCenter(DEFAULT_MAP_ZOOM, [gcj.longitude, gcj.latitude])
        centeredRef.current = true
      }
    }
  }, [points, selectedId, aircraft, onDragEnd, onSelect, mapError])

  useEffect(() => {
    const map = mapRef.current
    const AMap = (window as { AMap?: any }).AMap
    if (!map || !AMap || selectedId == null) return
    const point = points.find((item) => item.id === selectedId)
    if (!point || !Number.isFinite(point.longitude) || !Number.isFinite(point.latitude)) return
    const gcj = wgs84ToGcj02(point.longitude, point.latitude)
    map.setCenter([gcj.longitude, gcj.latitude])
  }, [selectedId, points])

  const searchPlace = () => {
    const map = mapRef.current
    const AMap = (window as { AMap?: any }).AMap
    const keyword = searchText.trim()
    if (!map || !AMap || !keyword) return
    const place = new AMap.PlaceSearch({ pageSize: 1, pageIndex: 1 })
    place.search(keyword, (status: string, result: { poiList?: { pois?: Array<{ location?: { lng: number; lat: number } }> } }) => {
      const location = status === 'complete' ? result.poiList?.pois?.[0]?.location : null
      if (!location) {
        setMapError('没有找到该地点')
        return
      }
      setMapError(amapKey() ? null : mapError)
      map.setZoomAndCenter(16, [location.lng, location.lat])
    })
  }

  return (
    <div className="gps-route-map">
      <div ref={containerRef} className="gps-route-map-canvas" />
      <div className="gps-route-map-tools">
        <button type="button" className="ui-control ui-control--secondary" onClick={() => setSatelliteOn((value) => !value)}>
          {satelliteOn ? '标准图' : '卫星图'}
        </button>
        <button
          type="button"
          className="ui-control ui-control--secondary gps-route-map-locate"
          aria-label="按 GPS 居中"
          onClick={centerOnAircraft}
        >
          <AimOutlined />
        </button>
        {showSearch && (
          <form
            className="gps-route-map-search"
            onSubmit={(event) => {
              event.preventDefault()
              searchPlace()
            }}
          >
            <input
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="搜索地点"
              aria-label="搜索地点"
            />
          </form>
        )}
      </div>
      {mapError && <div className="gps-route-map-error">{mapError}</div>}
    </div>
  )
}

export default GpsRouteMap
