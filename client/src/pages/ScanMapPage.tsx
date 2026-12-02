import React, { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { createSceneOrbitControls, detachOrbitControlsPointerGuards } from '../three/orbitControlsSetup'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useNavigate } from 'react-router-dom'
import './ScanMapPage.css'
import { useWs } from '../ws/WsProvider'
import type { RobotPositionWire, RobotStateWire } from '../types/robot'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { uavHref } from '../storage/selectedUav'
import type { UavInfo } from './UavPage'
import { useUavTelemetry } from '../hooks/useUavTelemetry'
import { useClearErrorOnUavReconnect } from '../hooks/useClearErrorOnUavReconnect'
import { usePointcloudBinaryPairs } from '../hooks/usePointcloudBinaryPairs'
import { usePcdBinaryDecoder } from '../hooks/usePcdBinaryDecoder'
import { useVideoStream, videoStreamPlaceholder } from '../hooks/useVideoStream'
import { matchesUavSerial } from '../uav/matchUav'
import { commandLand, commandReturn, getLatestVideoStreams, getTaskVideoStreamUrl, getUavDetail } from '../api/uav'
import {
  checkMappingMapName,
  endMapping,
  getMappingHistory,
  getMappingSnapshot,
  startMapping,
} from '../api/mapping'
import { mapNameToSceneKey } from '../utils/sceneKey'
import {
  colorGeometryWithCurrentSceneHeight,
  createSceneHeightRangeState,
  refreshVoxelMapHeightColors,
  resetSceneHeightRange,
} from '../pointcloud/heightColors'
import { INCREMENTAL_PCD_DECODE_ARGS } from '../pointcloud/pcdDecoder'
import { mergeGeometryIntoVoxelMap, type VoxelValue } from '../pointcloud/voxelMap'
import { createVoxelAggregateRenderer } from '../pointcloud/voxelAggregate'
import { POINT_CLOUD_POINT_SIZE } from '../pointcloud/pointStyle'
import { SCENE_UI_TEXT } from '../scene/sceneRoleUi'
import {
  UiEmptyState,
  UiMetricCard,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiBatteryBadge,
  UiStatusBadge,
  UiToolbarButton,
  UiVideoPlaceholder,
  type UiStatusTone,
} from '../components/ui'
import { AppShell, MainCanvasPane, ScrollRegion, SidePanelPane, SplitWorkbench } from '../components/layout'
import { clearGroupChildren } from '../three/dispose'
import {
  createDroneMarker,
  preloadDroneMarkerModel,
  setDroneMarkerPosition,
  type DroneMarkerHandle,
} from '../three/droneMarker'
import { protocolPosToThree, protocolVecToThree } from '../three/protocolCoordinates'
import { getUavTaskDisabledReason } from '../utils/uavTaskAvailability'
import { parseTaskStatus, type TaskStatus } from '../types/taskStatus'

type RobotState = Pick<
  RobotStateWire,
  'ip' | 'battery' | 'loc_mode' | 'flight_mode' | 'mission_state' | 'in_record' | 'in_mapping' | 'timestamp'
>

type RobotPosition = Pick<RobotPositionWire, 'ip' | 'pos' | 'quat' | 'vel' | 'timestamp'>
type CameraControlMode = 'manual' | 'follow'
type MappingTaskStatusWire = {
  taskId?: string
  mappingTaskId?: string
  serialNumber?: string
  ip?: string
  port?: string
  status?: TaskStatus
  failure?: { code?: string | null; message?: string | null } | null
}

const scanMapTaskStatsKey = (uav: UavInfo, taskId: string) =>
  `scanMapTaskCloudStats:${uav.serialNumber || `${uav.ip}:${uav.port}`}:${taskId}`

const scanMapTaskMapNameKey = (uav: UavInfo, taskId: string) =>
  `scanMapTaskMapName:${uav.serialNumber || `${uav.ip}:${uav.port}`}:${taskId}`

function loadScanMapTaskMapName(uav: UavInfo, taskId: string): string | null {
  try {
    const raw = localStorage.getItem(scanMapTaskMapNameKey(uav, taskId))
    const name = typeof raw === 'string' ? raw.trim() : ''
    return name || null
  } catch {
    return null
  }
}

function saveScanMapTaskMapName(uav: UavInfo, taskId: string, mapName: string) {
  try {
    const trimmed = mapName.trim()
    if (!trimmed) return
    localStorage.setItem(scanMapTaskMapNameKey(uav, taskId), trimmed)
  } catch {
    // ignore quota / private mode
  }
}

function loadScanMapTaskStats(uav: UavInfo, taskId: string): { chunkCount: number; voxelCount: number } {
  try {
    const raw = localStorage.getItem(scanMapTaskStatsKey(uav, taskId))
    if (!raw) return { chunkCount: 0, voxelCount: 0 }
    const o = JSON.parse(raw) as { chunkCount?: unknown; voxelCount?: unknown }
    return {
      chunkCount:
        typeof o.chunkCount === 'number' && Number.isFinite(o.chunkCount) ? Math.max(0, Math.floor(o.chunkCount)) : 0,
      voxelCount:
        typeof o.voxelCount === 'number' && Number.isFinite(o.voxelCount)
          ? Math.max(0, Math.floor(o.voxelCount))
          : 0,
    }
  } catch {
    return { chunkCount: 0, voxelCount: 0 }
  }
}

function saveScanMapTaskStats(uav: UavInfo, taskId: string, chunkCount: number, voxelCount: number) {
  try {
    localStorage.setItem(
      scanMapTaskStatsKey(uav, taskId),
      JSON.stringify({
        chunkCount: Math.max(0, Math.floor(chunkCount)),
        voxelCount: Math.max(0, Math.floor(voxelCount)),
      }),
    )
  } catch {
    // 跳过单个失败块，避免一个损坏文件拖慢整段历史回放
  }
}

function toApiErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : ''
  const code = String(raw || 'unknown_error').trim()
  const norm = code.toLowerCase()
  const labelByCode: Record<string, string> = {
    invalid_request: '请求参数不合法',
    unauthorized: '未授权',
    'uav not connected': '无人机未连接',
    uav_not_connected: '无人机未连接',
    send_failed: '指令下发失败',
    load_failed: '服务端不可用',
    start_mapping_failed: '开始建图失败',
    end_mapping_failed: '结束建图失败',
    no_mapping_task: '没有进行中的建图任务',
    map_name_duplicate: '场景名称已存在',
    check_failed: '名称校验失败',
  }
  const label = labelByCode[norm] || '操作失败'
  return `${label}（${code}）`
}

function mappingStatusText(status: TaskStatus | null) {
  if (status === 'sent') return '指令已下发，等待 UAV 确认'
  if (status === 'acknowledged') return 'UAV 已确认，等待进入建图'
  if (status === 'active') return '进行中'
  if (status === 'ending') return '正在结束'
  if (status === 'succeeded') return '已完成'
  if (status === 'failed') return '失败'
  if (status === 'cancelled') return '已取消'
  return '未开始'
}

function mappingStatusTone(status: TaskStatus | null): UiStatusTone {
  switch (status) {
    case 'sent':
    case 'acknowledged':
    case 'active':
      return 'running'
    case 'ending':
      return 'warning'
    case 'succeeded':
      return 'success'
    case 'failed':
      return 'danger'
    case 'cancelled':
      return 'warning'
    default:
      return 'neutral'
  }
}

function uavConnectionTone(status: string): UiStatusTone {
  if (status === 'success') return 'success'
  if (status === 'failed') return 'offline'
  return 'running'
}

function uavConnectionLabel(status: string) {
  if (status === 'success') return '已连接'
  if (status === 'failed') return '已断开'
  return '连接中'
}

function formatTelemetryText(value: string) {
  if (!value || value === '--') return value
  return value.replace(/_/g, ' ')
}

const INITIAL_CAMERA_POSITION: [number, number, number] = [0, 120, 120]
const INITIAL_CAMERA_TARGET: [number, number, number] = [0, 0, 0]

const ScanMapPage = () => {
  const navigate = useNavigate()
  const uav = useSelectedUav()
  const ws = useWs()

  const containerRef = useRef<HTMLDivElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const infraredVideoRef = useRef<HTMLVideoElement | null>(null)
  const realtimeGroupRef = useRef<THREE.Group | null>(null)
  const liveGroupRef = useRef<THREE.Group | null>(null)
  const droneMarkerRef = useRef<DroneMarkerHandle | null>(null)
  const pcdDecoderRef = usePcdBinaryDecoder()
  const rafIdRef = useRef<number>(0)
  const controlsRef = useRef<OrbitControls | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const followTargetRef = useRef<THREE.Vector3 | null>(null)
  const voxelMapRef = useRef<Map<string, VoxelValue>>(new Map())
  const sceneHeightRangeRef = useRef(createSceneHeightRangeState())
  const aggregateHasColorRef = useRef(false)
  const mappingTaskIdRef = useRef<string | null>(null)
  const taskChunkTotalRef = useRef(0)
  const uavRef = useRef<UavInfo | null>(null)
  const historyLoadInFlightRef = useRef(false)

  const aggregateRendererRef = useRef<ReturnType<typeof createVoxelAggregateRenderer> | null>(null)
  if (aggregateRendererRef.current === null) {
    aggregateRendererRef.current = createVoxelAggregateRenderer({
      group: () => realtimeGroupRef.current,
      voxelMap: () => voxelMapRef.current,
      voxelHasColor: () => aggregateHasColorRef.current,
      setVoxelHasColor: (v) => {
        aggregateHasColorRef.current = v
      },
      rebuildDebounceMs: 120,
      onBeforeRebuild: () => {
        refreshVoxelMapHeightColors(sceneHeightRangeRef.current, voxelMapRef.current)
      },
      onAfterRebuild: (pointCount) => {
        setRealtimePointCount(pointCount)
        const tid = mappingTaskIdRef.current
        const u = uavRef.current
        if (tid && u) saveScanMapTaskStats(u, tid, taskChunkTotalRef.current, pointCount)
      },
    })
  }

  const [sceneReady, setSceneReady] = useState(false)
  const [isLoadingHistory, setIsLoadingHistory] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [mappingHistoryError, setMappingHistoryError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [syncHint, setSyncHint] = useState<string | null>(null)
  const [actionPending, setActionPending] = useState<'return' | 'land' | null>(null)
  const [realtimeChunkCount, setRealtimeChunkCount] = useState(0)
  const [realtimePointCount, setRealtimePointCount] = useState(0)
  const [isMappingModalOpen, setIsMappingModalOpen] = useState(false)
  const [mappingName, setMappingName] = useState('')
  const [mappingNameDuplicate, setMappingNameDuplicate] = useState<boolean | null>(null)
  const [mappingNameSceneKey, setMappingNameSceneKey] = useState<string | null>(null)
  const [mappingNameCheckPending, setMappingNameCheckPending] = useState(false)
  const [mappingRecordOnUav, setMappingRecordOnUav] = useState(false)
  const [mappingTaskId, setMappingTaskId] = useState<string | null>(null)
  const [mappingPending, setMappingPending] = useState<'start' | 'end' | null>(null)
  const [mappingTaskStatus, setMappingTaskStatus] = useState<TaskStatus | null>(null)
  /** 当前建图显示名（开始建图后保留；恢复任务时从本地读取） */
  const [activeMapName, setActiveMapName] = useState<string | null>(null)
  /** 已为当前 UAV 拉取过 getMappingHistory，才允许按 mappingTaskId 拉 snapshot */
  const [mappingHistoryReady, setMappingHistoryReady] = useState(false)
  /** 主视图：点云画布 或 视频；点击 PiP 小窗可切换 */
  const [viewFocus, setViewFocus] = useState<'map' | 'video'>('map')
  const [cameraControlMode, setCameraControlMode] = useState<CameraControlMode>('manual')

  const { robotState, robotPosition, uavStatus, setUavStatus } = useUavTelemetry(
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    ws,
  )
  useClearErrorOnUavReconnect(uavStatus, setActionError)

  const { videoWsUrl, setVideoWsUrl, applyCameraStreams, streamStatus, camera, setCamera } = useVideoStream(
    ws,
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    videoRef,
    { enabled: true, infraredVideoRef },
  )

  const resetCameraToInitialView = useCallback(() => {
    const camera = cameraRef.current
    if (!camera) return

    camera.position.set(...INITIAL_CAMERA_POSITION)
    camera.lookAt(new THREE.Vector3(...INITIAL_CAMERA_TARGET))

    const controls = controlsRef.current
    if (controls) {
      controls.target.set(...INITIAL_CAMERA_TARGET)
      controls.update()
    }
  }, [])

  useEffect(() => {
    uavRef.current = uav
  }, [uav])

  useEffect(() => {
    mappingTaskIdRef.current = mappingTaskId
    if (!uav || !mappingTaskId) {
      taskChunkTotalRef.current = 0
      setRealtimeChunkCount(0)
      setRealtimePointCount(0)
      setMappingTaskStatus(null)
      return
    }
    const p = loadScanMapTaskStats(uav, mappingTaskId)
    taskChunkTotalRef.current = p.chunkCount
    setRealtimeChunkCount(p.chunkCount)
    setRealtimePointCount(p.voxelCount)
    setActiveMapName((prev) => prev || loadScanMapTaskMapName(uav, mappingTaskId))
  }, [mappingTaskId, uav])

  useEffect(() => {
    if (!uav) setActiveMapName(null)
  }, [uav])

  const VOXEL_SIZE = 0.1 // 按体素网格聚合，0.1 表示每个 0.1m 立方体保留一个点。

  useEffect(() => {
    const controls = controlsRef.current
    if (!controls) return
    const followActive = cameraControlMode === 'follow' && !!robotState?.in_mapping
    controls.enabled = viewFocus === 'map' && !followActive
  }, [viewFocus, sceneReady, cameraControlMode, robotState?.in_mapping])

  useEffect(() => {
    if (cameraControlMode !== 'follow') {
      followTargetRef.current = null
    }
  }, [cameraControlMode])

  useEffect(() => {
    if (!robotState?.in_mapping) {
      followTargetRef.current = null
    }
  }, [robotState?.in_mapping])

  useEffect(() => {
    if (cameraControlMode !== 'follow') return
    if (!robotState?.in_mapping) return
    if (viewFocus !== 'map') return
    if (!robotPosition) return
    const camera = cameraRef.current
    if (!camera) return

    const [qx, qy, qz, qw] = robotPosition.quat
    if (![qx, qy, qz, qw].every((n) => Number.isFinite(n))) return
    const attitude = new THREE.Quaternion(qx, qy, qz, qw).normalize()

    // 协议坐标系中机头前向近似为 +X，转换后再映射到 Three 坐标系。
    const forwardProto = new THREE.Vector3(1, 0, 0).applyQuaternion(attitude).normalize()
    const upProto = new THREE.Vector3(0, 0, 1).applyQuaternion(attitude).normalize()
    const forwardThree = protocolVecToThree(forwardProto).normalize()
    const upThree = protocolVecToThree(upProto).normalize()

    const dronePos = protocolPosToThree(robotPosition.pos)
    const lookTarget = dronePos.clone().add(forwardThree.clone().multiplyScalar(8))
    const desiredCameraPos = dronePos
      .clone()
      .add(upThree.clone().multiplyScalar(1.6))
      .add(forwardThree.clone().multiplyScalar(-4.5))

    camera.position.lerp(desiredCameraPos, 0.3)
    if (followTargetRef.current === null) {
      followTargetRef.current = lookTarget
    } else {
      followTargetRef.current.lerp(lookTarget, 0.3)
    }
    camera.lookAt(followTargetRef.current)

    const controls = controlsRef.current
    if (controls) {
      controls.target.copy(followTargetRef.current)
      controls.update()
    }
  }, [robotPosition, robotState?.in_mapping, cameraControlMode, viewFocus])

  /** 建图进行中时绘制无人机实时机位（与航点坐标约定一致：three 为x, z, y）*/
  useEffect(() => {
    const live = liveGroupRef.current
    if (!live || !sceneReady) return

    const shouldShow = !!robotState?.in_mapping && !!robotPosition

    if (!shouldShow) {
      droneMarkerRef.current?.dispose()
      droneMarkerRef.current = null
      clearGroupChildren(live)
      return
    }

    const pos = robotPosition!.pos
    let marker = droneMarkerRef.current
    if (!marker) {
      marker = createDroneMarker()
      droneMarkerRef.current = marker
      live.add(marker.root)
    }
    setDroneMarkerPosition(marker.root, pos, robotPosition.quat)
  }, [robotPosition, robotState?.in_mapping, sceneReady])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const notifyResize = () => window.dispatchEvent(new Event('resize'))
    if (typeof ResizeObserver === 'undefined') {
      notifyResize()
      return
    }
    const ro = new ResizeObserver(() => notifyResize())
    ro.observe(el)
    notifyResize()
    return () => ro.disconnect()
  }, [viewFocus])

  useEffect(() => {
    // 点云视图作为 PiP 小组件时，固定回初始视角，避免缩略图视角漂移。
    if (viewFocus !== 'video') return
    resetCameraToInitialView()
  }, [viewFocus, sceneReady, resetCameraToInitialView])

  const mergeGeomToVoxelMap = (geom: THREE.BufferGeometry) => {
    const pos = geom.getAttribute('position') as THREE.BufferAttribute | undefined
    if (!pos || pos.count === 0) return

    const map = voxelMapRef.current
    colorGeometryWithCurrentSceneHeight(sceneHeightRangeRef.current, geom)
    const r = mergeGeometryIntoVoxelMap({ map, geometry: geom, voxelSize: VOXEL_SIZE })
    if (r.added > 0 || r.updated > 0) {
      aggregateRendererRef.current?.setHasColor(true)
      aggregateRendererRef.current?.scheduleRebuild()
    }
  }

  const clearRealtimeLayer = () => {
    const group = realtimeGroupRef.current
    if (!group) return
    voxelMapRef.current.clear()
    resetSceneHeightRange(sceneHeightRangeRef.current)
    aggregateRendererRef.current?.setHasColor(false)
    aggregateRendererRef.current?.clear()

    const tid = mappingTaskIdRef.current
    const u = uavRef.current
    if (tid && u) {
      const p = loadScanMapTaskStats(u, tid)
      taskChunkTotalRef.current = p.chunkCount
      setRealtimeChunkCount(p.chunkCount)
      setRealtimePointCount(p.voxelCount)
    } else {
      taskChunkTotalRef.current = 0
      setRealtimeChunkCount(0)
      setRealtimePointCount(0)
    }
  }

  const persistMappingTaskId = useCallback((taskId: string | null) => {
    mappingTaskIdRef.current = taskId
    setMappingTaskId(taskId)
    if (!uav) return
    const storageKey = `lastMappingTaskId:${uav.ip}:${uav.port}`
    try {
      if (taskId) {
        localStorage.setItem(storageKey, taskId)
      } else {
        localStorage.removeItem(storageKey)
      }
    } catch {
      // 跳过单个失败块，避免一个损坏文件拖慢整段历史回放
    }
  }, [uav])

  useEffect(() => {
    if (!uav) return
    const off = ws.subscribe('mapping_task_status', (msg) => {
      const data = msg.data as MappingTaskStatusWire | undefined
      if (!data) return
      if (!matchesUavSerial(data, uav.serialNumber) && !(data.ip === uav.ip && String(data.port ?? '') === String(uav.port)))
        return
      const tid = typeof data.mappingTaskId === 'string' ? data.mappingTaskId : data.taskId
      if (mappingTaskIdRef.current && tid && tid !== mappingTaskIdRef.current) return
      const status = parseTaskStatus(data.status)
      setMappingTaskStatus(status)
      if (tid) persistMappingTaskId(tid)
      if (status === 'active') {
        setMappingPending((p) => (p === 'start' ? null : p))
      }
      if (status === 'ending') {
        setMappingPending('end')
      }
      if (status === 'succeeded' || status === 'cancelled') {
        setMappingPending(null)
        setVideoWsUrl(null)
        persistMappingTaskId(null)
        setActionError(null)
        if (status === 'succeeded') setSyncHint(SCENE_UI_TEXT.mappingFinishedHint)
      }
      if (status === 'failed') {
        const reason = data.failure?.message || data.failure?.code || 'mapping_failed'
        setActionError(`建图失败：${reason}`)
        setMappingPending(null)
        setVideoWsUrl(null)
      }
    })
    return () => off()
  }, [uav, ws, persistMappingTaskId, setVideoWsUrl])

  useEffect(() => {
    if (!containerRef.current) return

    const container = containerRef.current
    const width = container.clientWidth
    const height = container.clientHeight

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x020617)

    const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 500)
    ;(camera as any).position.set(...INITIAL_CAMERA_POSITION)
    camera.lookAt(new THREE.Vector3(...INITIAL_CAMERA_TARGET))
    cameraRef.current = camera

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setSize(width, height)
    renderer.setPixelRatio(window.devicePixelRatio)
    container.appendChild(renderer.domElement as unknown as Node)

    // 网格尺寸与当前点云范围（x,y 在 ±50 左右）匹配一些
    const grid = new THREE.GridHelper(120, 24, 0x4b5563, 0x1f2937)
    scene.add(grid as unknown as THREE.Object3D)

    const axes = new THREE.AxesHelper(15)
    scene.add(axes as unknown as THREE.Object3D)

    const geometry = new THREE.BufferGeometry()
    const positions = new Float32Array([
      0, 0, 0, //
      1, 0.2, -1,
      -1, 0.1, -1.5,
    ])
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const material = new THREE.PointsMaterial({ color: 0x60a5fa, size: POINT_CLOUD_POINT_SIZE })
    const points = new THREE.Points(geometry, material)
    scene.add(points as unknown as THREE.Object3D)

    const realtimeGroup = new THREE.Group()
    scene.add(realtimeGroup as unknown as THREE.Object3D)
    realtimeGroupRef.current = realtimeGroup

    const liveGroup = new THREE.Group()
    scene.add(liveGroup as unknown as THREE.Object3D)
    liveGroupRef.current = liveGroup
    preloadDroneMarkerModel()

    setSceneReady(true)

    const controls = createSceneOrbitControls(camera, renderer.domElement as HTMLCanvasElement)
    controlsRef.current = controls

    const animate = () => {
      controls.update()
      renderer.render(scene, camera)
      rafIdRef.current = requestAnimationFrame(animate)
    }
    animate()

    const handleResize = () => {
      if (!containerRef.current) return
      const w = containerRef.current.clientWidth
      const h = containerRef.current.clientHeight
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    }

    window.addEventListener('resize', handleResize)

    return () => {
      window.removeEventListener('resize', handleResize)
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = 0
      }
      try {
        controlsRef.current?.dispose()
      } catch {
        // 跳过单个失败块，避免一个损坏文件拖慢整段历史回放
      }
      detachOrbitControlsPointerGuards(renderer.domElement)
      controlsRef.current = null
      cameraRef.current = null
      followTargetRef.current = null

      // 清理实时点云，避免切页后累积
      try {
        clearRealtimeLayer()
      } catch {
        // 跳过单个失败块，避免一个损坏文件拖慢整段历史回放
      }

      droneMarkerRef.current?.dispose()
      droneMarkerRef.current = null
      clearGroupChildren(liveGroupRef.current)

      container.removeChild(renderer.domElement as unknown as Node)
      renderer.dispose()
      try {
        const gl = renderer.getContext()
        const lose = (gl as WebGLRenderingContext).getExtension?.('WEBGL_lose_context')
        lose?.loseContext()
      } catch {
        // ignore
      }
      geometry.dispose()
      material.dispose()
      realtimeGroupRef.current = null
      liveGroupRef.current = null
      setSceneReady(false)
    }
  }, [])

  usePointcloudBinaryPairs(
    ws,
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    {
      enabled: !!uav,
      managePointcloudSubscription: true,
      taskId: mappingTaskId || null,
      acceptMeta: (meta) => {
        const tid = mappingTaskIdRef.current
        const mt = typeof meta.taskId === 'string' ? meta.taskId : ''
        if (tid && mt && mt !== tid) return false
        return true
      },
      onPair: (_meta, buffer) => {
        if (!realtimeGroupRef.current) return
        const dec = pcdDecoderRef.current
        if (!dec) return
        void dec.decodeDownsampledGeometry(buffer, INCREMENTAL_PCD_DECODE_ARGS)
          .then((geom) => {
            mergeGeomToVoxelMap(geom)
            const tid = mappingTaskIdRef.current
            if (tid) {
              taskChunkTotalRef.current += 1
              setRealtimeChunkCount(taskChunkTotalRef.current)
            } else {
              setRealtimeChunkCount((c) => c + 1)
            }
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err)
            if (msg === 'pcd_decoder_disposed') return
            console.error('加载 PCD 点云失败', err)
          })
      },
    },
  )

  // 进入 / 刷新扫描页面：先 getMappingHistory 校准 taskId，再触发历史点云加载
  useEffect(() => {
    if (!uav) return
    if (!mappingHistoryReady) return
    if (!mappingTaskId) return
    if (!sceneReady) return
    if (!realtimeGroupRef.current || !pcdDecoderRef.current) return
    if (historyLoadInFlightRef.current) return
    historyLoadInFlightRef.current = true

    let cancelled = false
    const ac = new AbortController()
    let mergedHistoryCount = 0
    setIsLoadingHistory(true)
    setHistoryError(null)

    const loadHistory = async () => {
      try {
        const snapshot = await getMappingSnapshot(mappingTaskId, { signal: ac.signal })
        if (cancelled) return
        const dec = pcdDecoderRef.current
        if (!dec) return
        if (snapshot.arrayBuffer.byteLength > 0) {
          const geom = await dec.decodeDownsampledGeometry(snapshot.arrayBuffer, INCREMENTAL_PCD_DECODE_ARGS)
          if (cancelled) {
            geom.dispose?.()
            return
          }
          mergeGeomToVoxelMap(geom)
          geom.dispose?.()
        }
        mergedHistoryCount = snapshot.chunkCount
      } catch (e) {
        if (cancelled || (e instanceof Error && e.name === 'AbortError')) return
        console.error('加载历史点云失败', e)
        setHistoryError('建图历史加载失败，请稍后重试')
      } finally {
        historyLoadInFlightRef.current = false
        if (!cancelled) {
          if (uav) {
            const p = loadScanMapTaskStats(uav, mappingTaskId)
            const nextChunk = Math.max(p.chunkCount, mergedHistoryCount, taskChunkTotalRef.current)
            taskChunkTotalRef.current = nextChunk
            const v = voxelMapRef.current.size
            // 空历史索引不应把实时 WS 已写入的体素显示重置为无色
            if (mergedHistoryCount > 0 || v > 0) {
              aggregateRendererRef.current?.setHasColor(true)
              aggregateRendererRef.current?.rebuildNow()
            }
            saveScanMapTaskStats(uav, mappingTaskId, nextChunk, v)
            setRealtimeChunkCount(nextChunk)
            setRealtimePointCount(v)
          }
          setIsLoadingHistory(false)
        }
      }
    }

    loadHistory()

    return () => {
      cancelled = true
      ac.abort()
    }
  }, [uav, mappingTaskId, sceneReady, mappingHistoryReady])

  // 视频流播放由 useVideoStream 统一管理

  // 进入 / 刷新扫描页面：先 getMappingHistory 校准 taskId，再触发历史点云加载
  useEffect(() => {
    if (!uav) {
      setMappingHistoryReady(false)
      return
    }

    let cancelled = false
    setMappingHistoryReady(false)
    setMappingHistoryError(null)
    persistMappingTaskId(null)

    getUavDetail({ ip: uav.ip, port: String(uav.port) })
      .then((d) => {
        if (!cancelled && d.status) setUavStatus(d.status)
      })
      .catch(() => {
        // ignore fetch error, keep default/WS-updated status
      })

    getMappingHistory({ ip: uav.ip, port: String(uav.port) })
      .then(async ({ mappingTaskId: serverTaskId, status }) => {
        if (cancelled) return
        setMappingHistoryError(null)
        if (serverTaskId) {
          persistMappingTaskId(serverTaskId)
          setMappingTaskStatus(parseTaskStatus(status))
          const taskUrl = await getTaskVideoStreamUrl({ ip: uav.ip, port: String(uav.port) }, serverTaskId)
          const latest = await getLatestVideoStreams({ ip: uav.ip, port: String(uav.port) })
          if (cancelled) return
          if (taskUrl) {
            applyCameraStreams({ visible: taskUrl, infrared: latest?.infrared ?? null })
            return
          }
          if (latest) applyCameraStreams(latest)
        } else {
          persistMappingTaskId(null)
          setMappingTaskStatus(null)
          setVideoWsUrl(null)
        }
      })
      .catch(() => {
        if (!cancelled) setMappingHistoryError('建图历史状态加载失败（无法判断是否存在未完成任务）')
      })
      .finally(() => {
        if (!cancelled) setMappingHistoryReady(true)
      })

    return () => {
      cancelled = true
      setMappingHistoryReady(false)
    }
  }, [uav, persistMappingTaskId, setUavStatus, setVideoWsUrl, applyCameraStreams])

  const resetMappingNameCheck = useCallback(() => {
    setMappingNameDuplicate(null)
    setMappingNameSceneKey(null)
    setMappingNameCheckPending(false)
  }, [])

  useEffect(() => {
    if (!isMappingModalOpen) return
    const raw = mappingName.trim()
    if (!raw) {
      setMappingNameDuplicate(null)
      setMappingNameSceneKey(null)
      setMappingNameCheckPending(false)
      return
    }

    const ac = new AbortController()
    setMappingNameCheckPending(true)
    const timer = window.setTimeout(() => {
      checkMappingMapName(raw, { signal: ac.signal })
        .then(({ sceneKey, exists }) => {
          setMappingNameSceneKey(sceneKey)
          setMappingNameDuplicate(exists)
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === 'AbortError') return
          if (err instanceof Error && err.name === 'AbortError') return
          setMappingNameDuplicate(null)
          setMappingNameSceneKey(mapNameToSceneKey(raw))
        })
        .finally(() => {
          if (!ac.signal.aborted) setMappingNameCheckPending(false)
        })
    }, 400)

    return () => {
      ac.abort()
      window.clearTimeout(timer)
    }
  }, [mappingName, isMappingModalOpen])

  const taskDisabledReason = getUavTaskDisabledReason(robotState, 'mapping')

  const beginMappingWithName = useCallback(
    async (name: string) => {
      if (!uav) return
      if (taskDisabledReason) {
        setActionError(taskDisabledReason)
        return
      }
      if (mappingNameDuplicate === true) {
        const key = mappingNameSceneKey || mapNameToSceneKey(name)
        setActionError(`场景「${key}」已存在，请更换名称`)
        return
      }
      if (mappingNameCheckPending) {
        setActionError('正在校验建图名称，请稍候')
        return
      }

      try {
        const { exists, sceneKey } = await checkMappingMapName(name)
        if (exists) {
          setMappingNameDuplicate(true)
          setMappingNameSceneKey(sceneKey)
          setActionError(`场景「${sceneKey}」已存在，请更换名称`)
          return
        }
      } catch {
        setActionError('建图名称校验失败，请稍后重试')
        return
      }

      setMappingPending('start')
      setActionError(null)
      try {
        const { mappingTaskId, status } = await startMapping(
          { ip: uav.ip, port: String(uav.port) },
          name,
          mappingRecordOnUav,
        )
        if (mappingTaskId) {
          persistMappingTaskId(mappingTaskId)
          saveScanMapTaskMapName(uav, mappingTaskId, name)
        }
        setActiveMapName(name)
        if (status === 'sent' || status === 'acknowledged' || status === 'active') {
          setMappingTaskStatus(status)
        }
        clearRealtimeLayer()
        setIsMappingModalOpen(false)
        setMappingName('')
        setMappingRecordOnUav(false)
        resetMappingNameCheck()
      } catch (err) {
        console.error('开始建图失败', err)
        setActionError(`开始建图失败：${toApiErrorMessage(err)}`)
        setMappingPending(null)
      }
    },
    [
      uav,
      mappingNameDuplicate,
      mappingNameSceneKey,
      mappingNameCheckPending,
      mappingRecordOnUav,
      persistMappingTaskId,
      resetMappingNameCheck,
      clearRealtimeLayer,
      taskDisabledReason,
    ],
  )

  const mappingNameHint = (() => {
    const raw = mappingName.trim()
    if (!raw) return null
    if (mappingNameCheckPending) return '正在校验名称…'
    if (mappingNameDuplicate === true) {
      const key = mappingNameSceneKey || mapNameToSceneKey(raw)
      const normalized =
        key !== raw.toLowerCase().replace(/\.pcd$/i, '').trim() ? `（存储目录：${key}）` : ''
      return `场景「${key}」已存在，请更换名称${normalized}`
    }
    if (mappingNameDuplicate === false) return '名称可用'
    return null
  })()

  const canConfirmMappingName =
    !!mappingName.trim() &&
    !mappingPending &&
    !mappingNameCheckPending &&
    mappingNameDuplicate !== true

  const headerMissionText = robotState ? robotState.mission_state : '--'
  const headerPositionText = robotPosition
    ? `${robotPosition.pos[0].toFixed(2)}, ${robotPosition.pos[1].toFixed(2)}, ${robotPosition.pos[2].toFixed(2)}`
    : '--'
  const headerLocModeText = robotState ? robotState.loc_mode : '--'
  const headerFlightStatusText = robotState?.flight_mode ?? '--'
  const headerVelocityText = robotPosition
    ? `${robotPosition.vel[0].toFixed(2)}, ${robotPosition.vel[1].toFixed(2)}, ${robotPosition.vel[2].toFixed(2)}`
    : '--'
  const mappingIsRunning = mappingTaskStatus === 'active' || mappingTaskStatus === 'ending'
  const historyLoadLabel = historyError ? '失败' : isLoadingHistory ? '加载中' : '完成'
  const errorModalOpen = !!(actionError || historyError || mappingHistoryError)

  const dismissErrorModal = () => {
    setActionError(null)
    setMappingHistoryError(null)
    setHistoryError(null)
  }

  const retryHistoryLoad = () => {
    if (!mappingTaskId) return
    clearRealtimeLayer()
    setHistoryError(null)
    // 触发重新加载：解除 loading gate
    setIsLoadingHistory(false)
  }

  if (!uav) {
    return (
      <AppShell className="ui-v2 scan-page app-shell--centered app-shell--scrollable-sm">
        <UiPageHeader
          title="实时建图"
          description="查看实时点云与视频，并控制建图任务。"
          actions={
            <button type="button" className="ui-control ui-control--secondary scan-back-btn" onClick={() => navigate('/')}>
              返回首页
            </button>
          }
        />
        <UiEmptyState
          centered
          title="未选择无人机"
          description="请从首页或 UAV 页面进入本页，以便连接遥测、视频与点云。"
        />
      </AppShell>
    )
  }

  return (
    <AppShell className="ui-v2 scan-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        className="scan-page-header"
        title="实时建图"
        description={`${uav.id} · ${uav.ip}:${uav.port} · 实时点云、视频与建图控制`}
        actions={
          <>
            <UiStatusBadge tone={uavConnectionTone(uavStatus)} title="无人机连接状态">
              {uavConnectionLabel(uavStatus)}
            </UiStatusBadge>
            <UiBatteryBadge battery={robotState?.battery} />
            <button
              type="button"
              className="ui-control ui-control--secondary scan-back-btn"
              onClick={() => navigate(uavHref('/uav', uav), { state: { uav } })}
            >
              返回 UAV 页面
            </button>
          </>
        }
      />

      <section className="scan-telemetry" aria-label="无人机遥测">
        <ul className="scan-telemetry-strip">
          <li className="scan-telemetry-cell">
            <span className="scan-telemetry-label">工作状态</span>
            <span className="scan-telemetry-value" title={headerMissionText}>
              {formatTelemetryText(headerMissionText)}
            </span>
          </li>
          <li className="scan-telemetry-cell">
            <span className="scan-telemetry-label">飞行状态</span>
            <span className="scan-telemetry-value" title={headerFlightStatusText}>
              {formatTelemetryText(headerFlightStatusText)}
            </span>
          </li>
          <li className="scan-telemetry-cell">
            <span className="scan-telemetry-label">定位</span>
            <span className="scan-telemetry-value" title={headerLocModeText}>
              {formatTelemetryText(headerLocModeText)}
            </span>
          </li>
          <li className="scan-telemetry-cell scan-telemetry-cell--wide">
            <span className="scan-telemetry-label">位置</span>
            <span className="scan-telemetry-value scan-mono" title={headerPositionText}>
              {headerPositionText}
            </span>
          </li>
          <li className="scan-telemetry-cell scan-telemetry-cell--wide">
            <span className="scan-telemetry-label">速度</span>
            <span className="scan-telemetry-value scan-mono" title={headerVelocityText}>
              {headerVelocityText}
            </span>
          </li>
        </ul>
      </section>

      <SplitWorkbench className="scan-main-workbench split-workbench--canvas-inspector" keepRow>
        <MainCanvasPane
          className={`scan-main scan-main--inverted-canvas ${viewFocus === 'video' ? 'is-video-focused' : 'is-map-focused'}`}
        >
          <div
            className={`scan-view-layer scan-map-layer ${viewFocus === 'map' ? 'is-primary' : 'is-pip'}`}
            onClick={viewFocus === 'video' ? () => setViewFocus('map') : undefined}
            onKeyDown={
              viewFocus === 'video'
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setViewFocus('map')
                    }
                  }
                : undefined
            }
            role={viewFocus === 'video' ? 'button' : undefined}
            tabIndex={viewFocus === 'video' ? 0 : undefined}
            aria-label={viewFocus === 'video' ? '展开点云视图' : undefined}
          >
            <div ref={containerRef} className="scan-canvas" />
            {viewFocus === 'video' && <span className="scan-view-pip-hint">点击展开点云</span>}
          </div>

          <UiVideoPlaceholder
            wrapperClassName={`scan-video-wrapper scan-view-layer ${viewFocus === 'video' ? 'is-primary' : 'is-pip'}`}
            videoRef={videoRef}
            infraredVideoRef={infraredVideoRef}
            camera={camera}
            onCameraChange={setCamera}
            videoClassName="scan-video-canvas"
            showPlaceholder={videoStreamPlaceholder(streamStatus, !!videoWsUrl).show}
            placeholderClassName="scan-video-placeholder"
            placeholderText={videoStreamPlaceholder(streamStatus, !!videoWsUrl).text}
            onWrapperClick={viewFocus === 'map' ? () => setViewFocus('video') : undefined}
            wrapperAriaLabel={viewFocus === 'map' ? '展开视频视图' : undefined}
          />

          <div className="scan-canvas-chrome">
            {activeMapName && (
              <div className="scan-map-title" aria-label="建图名称">
                {activeMapName}
              </div>
            )}
          </div>
        </MainCanvasPane>

        <SidePanelPane className="scan-side">
          <ScrollRegion className="scan-side-scroll">
            <UiPanel
              className="scan-status-panel"
              title="建图状态"
              meta={<UiStatusBadge tone={mappingStatusTone(mappingTaskStatus)}>{mappingStatusText(mappingTaskStatus)}</UiStatusBadge>}
            >
              <div className="ui-metric-row scan-status-metrics">
                <UiMetricCard label="实时点云" value={`${realtimeChunkCount} 块`} />
                <UiMetricCard label="体素点数" value={realtimePointCount.toLocaleString()} />
                <UiMetricCard
                  label="历史点云"
                  value={historyLoadLabel}
                  hint={isLoadingHistory ? '正在合并历史快照' : historyError ? '可在提示弹窗中重试' : undefined}
                />
              </div>
            </UiPanel>

            <UiPanel className="scan-ops-panel" title="任务操作">
              <div className="scan-ops-group" role="group" aria-label="建图任务操作">
                <UiToolbarButton
                  className="ui-control ui-control--secondary scan-op-btn"
                  onClick={() => setCameraControlMode((m) => (m === 'manual' ? 'follow' : 'manual'))}
                >
                  {cameraControlMode === 'manual' ? '切换为视角跟随' : '切换为鼠标操纵'}
                </UiToolbarButton>
                {mappingIsRunning ? (
                  <UiToolbarButton
                    className="ui-control ui-control--primary scan-op-btn"
                    onClick={() => {
                      if (!uav || mappingPending) return
                      if (taskDisabledReason) {
                        setActionError(taskDisabledReason)
                        return
                      }
                      setMappingPending('end')
                      setActionError(null)
                      endMapping({ ip: uav.ip, port: String(uav.port) })
                        .catch((err) => {
                          console.error('结束建图失败', err)
                          setActionError(`结束建图失败：${toApiErrorMessage(err)}`)
                          setMappingPending(null)
                        })
                    }}
                    disabled={!!mappingPending || !!taskDisabledReason}
                    title={taskDisabledReason ?? undefined}
                  >
                    {mappingPending === 'end' ? '结束建图中...' : '结束建图'}
                  </UiToolbarButton>
                ) : (
                  <UiToolbarButton
                    className="ui-control ui-control--primary scan-op-btn"
                    onClick={() => {
                      if (mappingPending) return
                      if (taskDisabledReason) {
                        setActionError(taskDisabledReason)
                        return
                      }
                      setMappingName('')
                      setMappingRecordOnUav(false)
                      resetMappingNameCheck()
                      setIsMappingModalOpen(true)
                    }}
                    disabled={!!mappingPending || !!taskDisabledReason}
                    title={taskDisabledReason ?? undefined}
                  >
                    {mappingPending === 'start' ? '开始建图中...' : '开始建图'}
                  </UiToolbarButton>
                )}
                {taskDisabledReason && (
                  <p className="scan-ops-disabled-reason" role="status">
                    {taskDisabledReason}
                  </p>
                )}
              </div>

              <div className="scan-ops-divider" role="separator" aria-label="飞行安全操作" />

              <div className="scan-ops-group scan-ops-group--flight" role="group" aria-label="飞行安全操作">
                <p className="scan-ops-group-label">飞行安全</p>
                <UiToolbarButton
                  className="ui-control ui-control--secondary scan-op-btn"
                  onClick={() => {
                    if (!uav) return
                    if (mappingPending) return
                    if (actionPending) return
                    if (taskDisabledReason) {
                      setActionError(taskDisabledReason)
                      return
                    }
                    setActionError(null)
                    setActionPending('return')
                    commandReturn({ ip: uav.ip, port: String(uav.port) })
                      .catch((err) => {
                        console.error('发送返航指令失败', err)
                        setActionError(`返航失败：${toApiErrorMessage(err)}`)
                      })
                      .finally(() => setActionPending(null))
                  }}
                  disabled={!!mappingPending || actionPending === 'return' || !!taskDisabledReason}
                  title={taskDisabledReason ?? undefined}
                >
                  {actionPending === 'return' ? '返航中...' : '返航'}
                </UiToolbarButton>
                <UiToolbarButton
                  className="ui-control ui-control--danger-soft scan-op-btn scan-op-btn--land"
                  onClick={() => {
                    if (!uav) return
                    if (mappingPending) return
                    if (actionPending) return
                    if (taskDisabledReason) {
                      setActionError(taskDisabledReason)
                      return
                    }
                    setActionError(null)
                    setActionPending('land')
                    commandLand({ ip: uav.ip, port: String(uav.port) })
                      .catch((err) => {
                        console.error('发送返航指令失败', err)
                        setActionError(`返航失败：${toApiErrorMessage(err)}`)
                      })
                      .finally(() => setActionPending(null))
                  }}
                  disabled={!!mappingPending || actionPending === 'land' || !!taskDisabledReason}
                  title={taskDisabledReason ?? undefined}
                >
                  {actionPending === 'land' ? '降落中...' : '降落'}
                </UiToolbarButton>
              </div>
            </UiPanel>
          </ScrollRegion>
        </SidePanelPane>
      </SplitWorkbench>

      <UiModal
        open={errorModalOpen && !isMappingModalOpen && !syncHint}
        backdropClassName="scan-modal-backdrop"
        panelClassName="scan-modal scan-message-modal scan-message-modal--danger"
        role="dialog"
        ariaModal
        onBackdropClick={dismissErrorModal}
      >
        <h2 className="scan-message-modal-title" id="scan-error-modal-title">
          需要处理
        </h2>
        <div className="scan-message-modal-body" role="alert">
          {actionError && <p className="scan-message-modal-line">{actionError}</p>}
          {mappingHistoryError && <p className="scan-message-modal-line">{mappingHistoryError}</p>}
          {historyError && <p className="scan-message-modal-line">{historyError}</p>}
        </div>
        <div className="scan-message-modal-actions">
          {historyError && (
            <button
              type="button"
              className="ui-control ui-control--secondary scan-modal-btn"
              disabled={isLoadingHistory || !mappingTaskId}
              onClick={retryHistoryLoad}
            >
              重试
            </button>
          )}
          <button
            type="button"
            className="ui-control ui-control--primary scan-modal-btn"
            onClick={dismissErrorModal}
          >
            知道了
          </button>
        </div>
      </UiModal>

      <UiModal
        open={!!syncHint}
        backdropClassName="scan-modal-backdrop"
        panelClassName="scan-modal scan-message-modal"
        role="dialog"
        ariaModal
        onBackdropClick={() => setSyncHint(null)}
      >
        <h2 className="scan-message-modal-title" id="scan-sync-hint-title">
          建图完成
        </h2>
        <p className="scan-message-modal-body" role="status">
          {syncHint}
        </p>
        <div className="scan-message-modal-actions">
          <button
            type="button"
            className="ui-control ui-control--primary scan-modal-btn"
            onClick={() => setSyncHint(null)}
            autoFocus
          >
            知道了
          </button>
        </div>
      </UiModal>

      <UiModal
        open={isMappingModalOpen}
        backdropClassName="scan-modal-backdrop"
        panelClassName="scan-modal"
        role="dialog"
        ariaModal
        onBackdropClick={() => {
          if (mappingPending) return
          setIsMappingModalOpen(false)
          setMappingName('')
          setMappingRecordOnUav(false)
          resetMappingNameCheck()
        }}
      >
        <h2 className="scan-modal-title" id="scan-mapping-modal-title">
          输入建图名称
        </h2>
        <label className="scan-modal-field-label" htmlFor="scan-mapping-name-input">
          建图名称
        </label>
        <input
          id="scan-mapping-name-input"
          className="scan-modal-input"
          type="text"
          placeholder="例如：机场东侧仓库"
          value={mappingName}
          aria-describedby={mappingNameHint ? 'scan-mapping-name-hint' : undefined}
          onChange={(e) => setMappingName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canConfirmMappingName) {
              void beginMappingWithName(mappingName.trim())
            }
          }}
        />
        {mappingNameHint ? (
          <p
            id="scan-mapping-name-hint"
            className={
              mappingNameDuplicate === true
                ? 'scan-modal-hint scan-modal-hint--error'
                : mappingNameDuplicate === false
                  ? 'scan-modal-hint scan-modal-hint--success'
                  : 'scan-modal-hint'
            }
            role="status"
          >
            {mappingNameDuplicate === false && (
              <UiStatusBadge tone="success" className="scan-modal-hint-badge">
                可用
              </UiStatusBadge>
            )}
            {mappingNameDuplicate === true && (
              <UiStatusBadge tone="danger" className="scan-modal-hint-badge">
                重复
              </UiStatusBadge>
            )}
            <span>{mappingNameHint}</span>
          </p>
        ) : null}
        <label className="scan-modal-record">
          <input
            type="checkbox"
            checked={mappingRecordOnUav}
            onChange={(e) => setMappingRecordOnUav(e.target.checked)}
          />
          <span>无人机端录像</span>
        </label>

        <div className="scan-modal-actions">
          <button
            type="button"
            className="ui-control ui-control--secondary scan-modal-btn"
            onClick={() => {
              setIsMappingModalOpen(false)
              setMappingName('')
              setMappingRecordOnUav(false)
              resetMappingNameCheck()
            }}
          >
            取消
          </button>
          <button
            type="button"
            className="ui-control ui-control--primary scan-modal-btn"
            onClick={() => {
              const name = mappingName.trim()
              if (!name) return
              void beginMappingWithName(name)
            }}
            disabled={!canConfirmMappingName || !!taskDisabledReason}
            title={taskDisabledReason ?? undefined}
          >
            确认
          </button>
        </div>
      </UiModal>
    </AppShell>
  )
}

export default ScanMapPage

