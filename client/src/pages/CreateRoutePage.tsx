import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { createSceneOrbitControls, detachOrbitControlsPointerGuards } from '../three/orbitControlsSetup'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useNavigate } from 'react-router-dom'
import './CreateRoutePage.css'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { uavHref } from '../storage/selectedUav'
import { useUavTelemetry } from '../hooks/useUavTelemetry'
import { useWs } from '../ws/WsProvider'
import { getUavDetail } from '../api/uav'
import { fitCameraToObject } from '../three/cameraFit'
import { routeWaypointToThreeVector3, threeVector3ToRouteWaypoint } from '../route/coords'
import { normalizeSceneKey, parseRouteJson } from '../route/parse'
import type { RouteWaypointWire } from '../route/types'
import { LibrarySourcePicker } from '../components/LibrarySourcePicker'
import { MissionScenePicker } from '../components/MissionScenePicker'
import { pushRouteFile } from '../api/inspect'
import {
  commitRouteTrajectory,
  previewRouteTrajectory,
  pushTrajectoryFile,
  type TrajectoryPreview,
} from '../api/trajectory'
import { matchesUavSerial } from '../uav/matchUav'
import { beginWsCommandAckWait, type WsCommandAckWaiter } from '../ws/waitForCommandAck'
import {
  UiEmptyState,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiBatteryBadge,
  UiStatusBadge,
  UiTextAlert,
  type UiStatusTone,
} from '../components/ui'
import { AppShell, MainCanvasPane, SidePanelPane, SplitWorkbench } from '../components/layout'
import type { SceneSummary } from '../api/scenes'
import { usePcdBinaryDecoder } from '../hooks/usePcdBinaryDecoder'
import {
  colorGeometryWithSceneHeight,
  createSceneHeightRangeState,
  resetSceneHeightRange,
} from '../pointcloud/heightColors'
import { clearGroupChildren } from '../three/dispose'
import { applyWaypointCameraPose, createPhotoFrustumMarker } from '../three/photoFrustumMarker'
import { createWaypointNumberLabel } from '../three/waypointNumberLabel'
import {
  buildDraftWaypointPath,
  buildOptimizedTrajectoryPath,
} from '../three/trajectoryPathOverlay'
import { collectCollisionWaypointIds } from '../route/sampleTrajectory'
import {
  PREVIEW_CAMERA_NEAR,
  ensurePreviewDepthCompression,
  previewCameraFarFromSceneExtent,
  setPreviewDepthCompressionActive,
} from '../three/cameraPreviewStyle'

type WaypointType = 'ins' | 'cro'

type Waypoint = {
  id: number
  x: string
  y: string
  z: string
  yaw: string
  time: string
  photo: boolean
  type: WaypointType
  vel: string
  gimbal: string
}

type WaypointField = 'x' | 'y' | 'z' | 'yaw' | 'time' | 'type' | 'vel' | 'gimbal'
type WaypointFieldErrors = Partial<Record<WaypointField, string>>

type ParsedWaypoint = {
  id: number
  x: number
  y: number
  z: number
  yaw: number
  time: number
  photo: boolean
  type: WaypointType
  vel: number | null
  gimbal: number
}

const validateWaypoints = (
  waypoints: Waypoint[],
  bbox: THREE.Box3 | null,
  margin: number,
): { fieldErrors: Record<number, WaypointFieldErrors>; parsed: ParsedWaypoint[] } => {
  const fieldErrors: Record<number, WaypointFieldErrors> = {}
  const parsed: ParsedWaypoint[] = waypoints.map((w) => {
    const errs: WaypointFieldErrors = {}

    const x = Number(w.x)
    const y = Number(w.y)
    const z = Number(w.z)
    if (!Number.isFinite(x)) errs.x = 'X 必须是有效数字'
    if (!Number.isFinite(y)) errs.y = 'Y 必须是有效数字'
    if (!Number.isFinite(z)) errs.z = 'Z 必须是有效数字'

    const yawTrim = w.yaw.trim()
    const yaw = !w.photo ? 0 : yawTrim === '' ? 0 : Number(yawTrim)
    if (w.photo && (!Number.isFinite(yaw) || yaw < -180 || yaw > 180)) {
      errs.yaw = 'yaw 须在 -180～180 之间'
    }

    const time = Number(w.time || '3')
    if (!Number.isFinite(time) || time <= 0) {
      errs.time = 'time 必须是正数'
    } else if (time > 3600) {
      errs.time = 'time 过大（建议 ≤ 3600 秒）'
    }

    if (w.type !== 'ins' && w.type !== 'cro') {
      errs.type = 'type 须为 ins 或 cro'
    }

    const velTrim = w.vel.trim()
    const vel = velTrim === '' ? null : Number(velTrim)
    if (velTrim === '') {
      errs.vel = 'vel 不能为空'
    } else {
      const velNum = Number(velTrim)
      if (!Number.isFinite(velNum) || velNum < 0.1 || velNum > 1.5) {
        errs.vel = 'vel 须在 0.1～1.5 之间'
      }
    }

    const gimbalTrim = w.gimbal.trim()
    const gimbal = !w.photo ? 0 : gimbalTrim === '' ? 0 : Number(gimbalTrim)
    if (w.photo && (!Number.isFinite(gimbal) || gimbal < -90 || gimbal > 90)) {
      errs.gimbal = 'gimbal 须在 -90～90 之间'
    }

    if (bbox && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      const p = routeWaypointToThreeVector3({ x, y, z })
      const inX = p.x >= bbox.min.x - margin && p.x <= bbox.max.x + margin
      const inLat = p.z >= bbox.min.z - margin && p.z <= bbox.max.z + margin
      const zMin = bbox.min.y - margin
      const zMax = bbox.max.y + Math.max(10, margin)
      const inH = p.y >= zMin && p.y <= zMax
      if (!inX) errs.x = 'X 超出点云范围'
      if (!inLat) errs.y = 'Y 超出点云范围'
      if (!inH) errs.z = 'Z 超出点云范围'
    }

    if (Object.keys(errs).length > 0) {
      fieldErrors[w.id] = errs
    }

    return {
      id: w.id,
      x,
      y,
      z,
      yaw,
      time,
      photo: w.photo,
      type: w.type,
      vel,
      gimbal,
    }
  })

  return { fieldErrors, parsed }
}

const defaultWaypointFields = (): Pick<Waypoint, 'type' | 'vel' | 'gimbal'> => ({
  type: 'ins',
  vel: '',
  gimbal: '',
})

/** 用作文件名片段，去掉 Windows / 浏览器不允许的字符 */
const sanitizeFileSegment = (name: string) => {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim()
  return cleaned || 'unnamed'
}

/** 点云文件名去掉 .pcd 后缀，再 sanitize，作为「与点云同名」的文件夹名 */
const pcdFileStemForFolder = (fileName: string) => {
  const base = fileName.replace(/\.pcd$/i, '')
  return sanitizeFileSegment(base)
}

/** 保存到文件名中的时间戳：YYYY-MM-DD_HHmmss（本地时间） */
const formatTimestampForFilename = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** 地图选点正交俯视相机高度（world-space Y） */
const TOP_DOWN_CAMERA_HEIGHT = 500

const updateOrthographicFrustum = (
  camera: THREE.OrthographicCamera,
  aspect: number,
  halfHeight: number,
) => {
  const halfWidth = halfHeight * aspect
  camera.left = -halfWidth
  camera.right = halfWidth
  camera.top = halfHeight
  camera.bottom = -halfHeight
  camera.updateProjectionMatrix()
}

const computeTopDownHalfHeight = (args: {
  perspectiveCamera: THREE.PerspectiveCamera
  target: THREE.Vector3
  bbox: THREE.Box3 | null
}): number => {
  const { perspectiveCamera, target, bbox } = args
  if (bbox && !bbox.isEmpty()) {
    const size = new THREE.Vector3()
    bbox.getSize(size)
    return Math.max(size.x, size.z) * 0.55
  }
  const dist = Math.max(1, perspectiveCamera.position.distanceTo(target))
  const fovRad = (perspectiveCamera.fov * Math.PI) / 180
  return dist * Math.tan(fovRad / 2)
}

const applyTopDownCameraPose = (camera: THREE.OrthographicCamera, target: THREE.Vector3) => {
  camera.position.set(target.x, target.y + TOP_DOWN_CAMERA_HEIGHT, target.z)
  camera.up.set(1, 0, 0)
  camera.lookAt(target)
  camera.updateProjectionMatrix()
}

type CreateModalStep = 'setup' | 'import'
type ImportMode = 'blank' | 'library'

const wireWaypointsToForm = (wps: RouteWaypointWire[]): Waypoint[] =>
  wps.map((w, index) => {
    const x = Number(w.x)
    const y = Number(w.y)
    const z = Number(w.z)
    const yaw = 'yaw' in w ? Number((w as RouteWaypointWire).yaw) : 0
    const time = 'time' in w ? Number((w as RouteWaypointWire).time) : 3
    const rawType = (w as RouteWaypointWire).type
    const type: WaypointType = rawType === 'cro' ? 'cro' : 'ins'
    const velRaw = (w as RouteWaypointWire).vel
    const gimbalRaw = (w as RouteWaypointWire).gimbal
    return {
      id: index + 1,
      x: Number.isFinite(x) ? String(x) : '',
      y: Number.isFinite(y) ? String(y) : '',
      z: Number.isFinite(z) ? String(z) : '',
      yaw: Number.isFinite(yaw) ? String(yaw) : '',
      time: Number.isFinite(time) && time > 0 ? String(time) : '3',
      photo: Boolean((w as RouteWaypointWire).photo),
      type,
      vel: velRaw == null || velRaw === '' ? '' : String(velRaw),
      gimbal: gimbalRaw == null || gimbalRaw === '' ? '' : String(gimbalRaw),
    }
  })

const ROUTE_FILE_ACK_WAIT_MS = 25_000
const TRAJECTORY_FILE_ACK_WAIT_MS = 25_000

type PendingRoutePush = {
  routeFileName: string
  sceneName: string
}

type RoutePipelinePhase =
  | 'awaiting_create'
  | 'editing'
  | 'optimizing'
  | 'collision_risk'
  | 'awaiting_confirm'
  | 'confirming'
  | 'saved_ok'
  | 'saved_push_failed'
  | 'retrying'
  | 'request_failed'

type RoutePipelineStatus = {
  phase: RoutePipelinePhase
  tone: UiStatusTone
  label: string
}

/** Explicit phase → tone mapping for the route planning workbench (no string matching). */
export function deriveRoutePipelineStatus(args: {
  routeName: string | null
  saving: boolean
  routePushBusy: boolean
  pendingRoutePush: PendingRoutePush | null
  trajectoryPreview: TrajectoryPreview | null
  saveError: string | null
  saveInfo: string | null
}): RoutePipelineStatus {
  const { routeName, saving, routePushBusy, pendingRoutePush, trajectoryPreview, saveError, saveInfo } = args

  if (!routeName) {
    return { phase: 'awaiting_create', tone: 'neutral', label: '待创建' }
  }
  if (saving) {
    return { phase: 'optimizing', tone: 'running', label: '优化中' }
  }
  if (routePushBusy && pendingRoutePush) {
    return { phase: 'retrying', tone: 'running', label: '正在重新推送' }
  }
  if (routePushBusy) {
    return { phase: 'confirming', tone: 'running', label: '正在确认保存' }
  }
  if (pendingRoutePush) {
    return { phase: 'saved_push_failed', tone: 'warning', label: '资源库已保存，下发失败' }
  }
  if (trajectoryPreview && !trajectoryPreview.collisionFree) {
    return { phase: 'collision_risk', tone: 'danger', label: '检测到碰撞风险' }
  }
  if (trajectoryPreview?.collisionFree && !trajectoryPreview.trajectoryAccepted) {
    return { phase: 'awaiting_confirm', tone: 'success', label: '本次检测未发现碰撞风险，待确认' }
  }
  if (trajectoryPreview?.trajectoryAccepted) {
    const label =
      saveInfo && saveInfo.includes('同步')
        ? '已保存并同步成功'
        : '已保存到资源库'
    return { phase: 'saved_ok', tone: 'success', label }
  }
  if (saveError) {
    return { phase: 'request_failed', tone: 'danger', label: '请求失败' }
  }
  return { phase: 'editing', tone: 'neutral', label: '编辑中／待优化' }
}

const routePushErrorMessage = (code: string) => {
  const map: Record<string, string> = {
    'uav not connected': '无人机未连接，航线未同步到机载',
    uav_not_connected: '无人机未连接，航线未同步到机载',
    send_failed: '发送到无人机失败',
    route_push_failed: '航线推送失败',
    route_save_failed: '无人机保存航线失败',
    trajectory_save_failed: '无人机保存轨迹失败',
    invalid_route: '航线文件无效',
    invalid_trajectory: '轨迹文件无效',
    trajectory_not_found: '资源库中未找到该航线的轨迹文件',
    route_not_found: '资源库中未找到该航线',
    ack_timeout: '等待无人机确认超时',
    invalid_route_taskId: '航线推送返回的任务 ID 无效',
    invalid_trajectory_taskId: '轨迹推送返回的任务 ID 无效',
    trajectory_push_failed: '轨迹推送失败',
    trajectory_exe_missing: '轨迹优化工具不可用',
    trajectory_timeout: '轨迹优化超时',
    trajectory_config_invalid: '轨迹规划配置无效',
    pcd_unsupported: '场景点云格式不受轨迹工具支持',
    map_too_large: '点云范围过大，无法建立轨迹规划地图',
    corridor_failed: '无法生成安全走廊，请调整航点',
    optimization_failed: '轨迹优化失败，请调整航点',
    collision_scan_limit: '航线碰撞检测采样数超过上限',
    trajectory_internal: '轨迹优化服务异常',
    mission_scene_changed: '优化期间任务点云发生变化，请重新优化',
    trajectory_collision_detected: '轨迹仍存在碰撞风险，不能保存',
    route_asset_exists: '同名航线快照已存在，请重新保存生成新时间戳',
    trajectory_commit_failed: '轨迹资产落盘失败',
    route_file_too_large: '航线文件过大',
  }
  return map[code] || code
}

const CreateRoutePage = () => {
  const navigate = useNavigate()
  const uav = useSelectedUav()
  const ws = useWs()
  const { uavStatus, setUavStatus, robotState } = useUavTelemetry(
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    ws,
  )

  const containerRef = useRef<HTMLDivElement | null>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const pcdDecoderRef = usePcdBinaryDecoder()
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const topDownCameraRef = useRef<THREE.OrthographicCamera | null>(null)
  /** 正交俯视 frustum 半高（world units，zoom=1 时） */
  const topDownHalfHeightRef = useRef(120)
  const previewCameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const previewRtRef = useRef<THREE.WebGLRenderTarget | null>(null)
  const previewPixelBufferRef = useRef<Uint8Array | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const pointCloudGroupRef = useRef<THREE.Group | null>(null)
  const waypointMarkersGroupRef = useRef<THREE.Group | null>(null)
  const routePathGroupRef = useRef<THREE.Group | null>(null)
  const decorGroupRef = useRef<THREE.Group | null>(null)
  const previewPoseRef = useRef<{
    x: number
    y: number
    z: number
    yaw: number
    gimbal: number
    id: number
  } | null>(null)

  const [sceneReady, setSceneReady] = useState(false)
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)
  const [createModalStep, setCreateModalStep] = useState<CreateModalStep>('setup')
  const [createSubmitting, setCreateSubmitting] = useState(false)
  const [importMode, setImportMode] = useState<ImportMode>('blank')
  const [importRouteFile, setImportRouteFile] = useState<File | null>(null)
  const [pendingSceneKey, setPendingSceneKey] = useState<string | null>(null)
  const [routeNameInput, setRouteNameInput] = useState('')
  const [pcdFileInput, setPcdFileInput] = useState<File | null>(null)
  const [missionScene, setMissionScene] = useState<SceneSummary | null>(null)

  const [routeName, setRouteName] = useState<string | null>(null)
  /** 与点云文件同名（不含扩展名）的场景名，用作航线文件名前缀 */
  const [pcdFolderName, setPcdFolderName] = useState<string | null>(null)
  const [waypoints, setWaypoints] = useState<Waypoint[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveInfo, setSaveInfo] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [routePushBusy, setRoutePushBusy] = useState(false)
  const [trajectoryPreview, setTrajectoryPreview] = useState<TrajectoryPreview | null>(null)
  const previewWaypointFingerprintRef = useRef<string | null>(null)
  /** 资源库已落盘，但机载 route_file 未确认成功时可按原文件名重推 */
  const [pendingRoutePush, setPendingRoutePush] = useState<PendingRoutePush | null>(null)

  useEffect(() => {
    if (!trajectoryPreview || !previewWaypointFingerprintRef.current) return
    if (previewWaypointFingerprintRef.current === JSON.stringify(waypoints)) return
    previewWaypointFingerprintRef.current = null
    setTrajectoryPreview(null)
    setSaveInfo(null)
    setSaveError(null)
  }, [trajectoryPreview, waypoints])
  const [mapPickingMode, setMapPickingMode] = useState(false)
  const [editingWaypointId, setEditingWaypointId] = useState<number | null>(null)
  const [waypointErrors, setWaypointErrors] = useState<Record<number, WaypointFieldErrors>>({})
  const [previewPanelOpen, setPreviewPanelOpen] = useState(true)
  const previewPanelOpenRef = useRef(true)

  const mapPickingModeRef = useRef(false)
  const prevCameraStateRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null)
  /** 点云尺度下的 Points 射线阈值（默认 1 对大场景几乎必不中） */
  const pointsPickThresholdRef = useRef(4)
  /** 点云射线未命中时，与水平面求交的 world-space Y（点云包围盒中心高度） */
  const pickFallbackPlaneYRef = useRef<number | null>(null)
  /** 已加载点云的 world-space bbox（points 已做 -PI/2 旋转后的坐标系） */
  const pcdBboxRef = useRef<THREE.Box3 | null>(null)
  const sceneHeightRangeRef = useRef(createSceneHeightRangeState())

  useEffect(() => {
    mapPickingModeRef.current = mapPickingMode
  }, [mapPickingMode])

  useEffect(() => {
    previewPanelOpenRef.current = previewPanelOpen
  }, [previewPanelOpen])

  useEffect(() => {
    const st = uav?.status
    if (st === 'success' || st === 'failed' || st === 'connecting') setUavStatus(st)
  }, [uav?.ip, uav?.port, uav?.status, setUavStatus])

  useEffect(() => {
    if (!uav) return
    let cancelled = false
    getUavDetail({ ip: uav.ip, port: String(uav.port) })
      .then((d) => {
        if (!cancelled && d.status) setUavStatus(d.status)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [uav, setUavStatus])

  const canCreateRoute = useMemo(() => {
    return Boolean(routeNameInput.trim() && pcdFileInput)
  }, [routeNameInput, pcdFileInput])

  const canFinishCreate = useMemo(() => {
    if (importMode === 'blank') return true
    return Boolean(importRouteFile)
  }, [importMode, importRouteFile])

  const resetCreateModal = () => {
    setCreateModalStep('setup')
    setCreateSubmitting(false)
    setImportMode('blank')
    setImportRouteFile(null)
    setPendingSceneKey(null)
    setLoadError(null)
  }

  const openCreateModal = () => {
    resetCreateModal()
    setIsCreateModalOpen(true)
  }

  useEffect(() => {
    if (!containerRef.current) return

    const container = containerRef.current
    const width = container.clientWidth
    const height = container.clientHeight

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x020617)
    sceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 5000)
    ;(camera as any).position.set(0, 120, 120)
    camera.lookAt(new THREE.Vector3(0, 0, 0))
    cameraRef.current = camera

    const topDownCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, TOP_DOWN_CAMERA_HEIGHT * 4)
    topDownCameraRef.current = topDownCamera

    const previewCamera = new THREE.PerspectiveCamera(70, 16 / 9, PREVIEW_CAMERA_NEAR, 5000)
    previewCameraRef.current = previewCamera

    const PREVIEW_RT_W = 640
    const PREVIEW_RT_H = 360
    const previewRt = new THREE.WebGLRenderTarget(PREVIEW_RT_W, PREVIEW_RT_H, {
      samples: 0,
      depthBuffer: true,
      stencilBuffer: false,
    })
    previewRtRef.current = previewRt
    previewPixelBufferRef.current = new Uint8Array(PREVIEW_RT_W * PREVIEW_RT_H * 4)

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setSize(width, height)
    renderer.setPixelRatio(window.devicePixelRatio)
    container.appendChild(renderer.domElement as unknown as Node)
    rendererRef.current = renderer

    const decorGroup = new THREE.Group()
    decorGroup.name = 'create-route-decor'
    const grid = new THREE.GridHelper(240, 48, 0x4b5563, 0x1f2937)
    decorGroup.add(grid as unknown as THREE.Object3D)
    const axes = new THREE.AxesHelper(25)
    decorGroup.add(axes as unknown as THREE.Object3D)
    scene.add(decorGroup)
    decorGroupRef.current = decorGroup

    const pointCloudGroup = new THREE.Group()
    scene.add(pointCloudGroup as unknown as THREE.Object3D)
    pointCloudGroupRef.current = pointCloudGroup

    const waypointMarkersGroup = new THREE.Group()
    scene.add(waypointMarkersGroup as unknown as THREE.Object3D)
    waypointMarkersGroupRef.current = waypointMarkersGroup

    const routePathGroup = new THREE.Group()
    scene.add(routePathGroup as unknown as THREE.Object3D)
    routePathGroupRef.current = routePathGroup

    setSceneReady(true)

    const controls = createSceneOrbitControls(camera, renderer.domElement as HTMLCanvasElement)
    controlsRef.current = controls

    const blitPreviewToCanvas = () => {
      const canvas = previewCanvasRef.current
      const rt = previewRtRef.current
      const buffer = previewPixelBufferRef.current
      if (!canvas || !rt || !buffer) return
      const w = rt.width
      const h = rt.height
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, buffer)
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const imageData = ctx.createImageData(w, h)
      // WebGL 原点在左下，Canvas 在左上，逐行翻转
      for (let y = 0; y < h; y++) {
        const src = (h - 1 - y) * w * 4
        const dst = y * w * 4
        imageData.data.set(buffer.subarray(src, src + w * 4), dst)
      }
      ctx.putImageData(imageData, 0, 0)
    }

    const clearPreviewCanvas = () => {
      const canvas = previewCanvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.fillStyle = '#0b1220'
      ctx.fillRect(0, 0, canvas.width || PREVIEW_RT_W, canvas.height || PREVIEW_RT_H)
    }

    let raf = 0
    const animate = () => {
      controls.update()
      renderer.setRenderTarget(null)
      const sceneCamera =
        mapPickingModeRef.current && topDownCameraRef.current ? topDownCameraRef.current : camera
      renderer.render(scene, sceneCamera)

      const pose = previewPoseRef.current
      const previewCam = previewCameraRef.current
      const markers = waypointMarkersGroupRef.current
      const pathOverlay = routePathGroupRef.current
      const decor = decorGroupRef.current
      const rt = previewRtRef.current
      if (pose && previewCam && rt && previewPanelOpenRef.current) {
        applyWaypointCameraPose(
          previewCam,
          routeWaypointToThreeVector3({ x: pose.x, y: pose.y, z: pose.z }),
          pose.yaw,
          pose.gimbal,
        )
        previewCam.aspect = rt.width / rt.height
        previewCam.updateProjectionMatrix()

        const prevMarkersVisible = markers?.visible ?? true
        const prevPathVisible = pathOverlay?.visible ?? true
        const prevDecorVisible = decor?.visible ?? true
        if (markers) markers.visible = false
        if (pathOverlay) pathOverlay.visible = false
        if (decor) decor.visible = false

        const pcGroup = pointCloudGroupRef.current
        setPreviewDepthCompressionActive(pcGroup, true)
        renderer.setRenderTarget(rt)
        renderer.clear()
        renderer.render(scene, previewCam)
        renderer.setRenderTarget(null)
        setPreviewDepthCompressionActive(pcGroup, false)

        if (markers) markers.visible = prevMarkersVisible
        if (pathOverlay) pathOverlay.visible = prevPathVisible
        if (decor) decor.visible = prevDecorVisible

        blitPreviewToCanvas()
      }

      raf = requestAnimationFrame(animate)
    }
    animate()
    clearPreviewCanvas()

    const handleResize = () => {
      if (!containerRef.current || !rendererRef.current) return
      const w = containerRef.current.clientWidth
      const h = containerRef.current.clientHeight
      const aspect = w / h
      if (cameraRef.current) {
        cameraRef.current.aspect = aspect
        cameraRef.current.updateProjectionMatrix()
      }
      if (topDownCameraRef.current && mapPickingModeRef.current) {
        updateOrthographicFrustum(topDownCameraRef.current, aspect, topDownHalfHeightRef.current)
      }
      rendererRef.current.setSize(w, h)
    }

    const pickWorldPoint = (clientX: number, clientY: number): THREE.Vector3 | null => {
      if (!pointCloudGroupRef.current) return null

      const rect = (renderer.domElement as HTMLCanvasElement).getBoundingClientRect()
      const mouse = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      )

      const activeCamera = controls.object
      if (!(activeCamera instanceof THREE.Camera)) return null

      const raycaster = new THREE.Raycaster()
      raycaster.setFromCamera(mouse, activeCamera)
      raycaster.params.Points.threshold = pointsPickThresholdRef.current

      const group = pointCloudGroupRef.current
      group.updateMatrixWorld(true)

      const intersects = raycaster.intersectObject(group, true)
      if (intersects.length) return intersects[0].point

      const planeY = pickFallbackPlaneYRef.current
      if (planeY != null && Number.isFinite(planeY)) {
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY)
        const hit = new THREE.Vector3()
        if (raycaster.ray.intersectPlane(plane, hit)) return hit
      }

      return null
    }

    /** 用两次按下检测双击（比 canvas 的 dblclick 更稳，且与 OrbitControls 不冲突） */
    let lastPickDownTime = 0
    let lastPickDownX = 0
    let lastPickDownY = 0
    const doubleClickMs = 450
    const doubleClickPx = 12

    const handlePointerDownPick = (event: PointerEvent) => {
      if (!mapPickingModeRef.current) return
      if (event.button !== 0) return
      const now = performance.now()
      const dt = now - lastPickDownTime
      const dx = event.clientX - lastPickDownX
      const dy = event.clientY - lastPickDownY
      lastPickDownTime = now
      lastPickDownX = event.clientX
      lastPickDownY = event.clientY
      if (dt > doubleClickMs || Math.hypot(dx, dy) > doubleClickPx) return

      event.preventDefault()
      event.stopPropagation()
      lastPickDownTime = 0
      const p = pickWorldPoint(event.clientX, event.clientY)
      if (!p) return

      const proto = threeVector3ToRouteWaypoint(p)
      setWaypoints((prev) => [
        ...prev,
        {
          id: prev.length + 1,
          x: proto.x.toFixed(2),
          y: proto.y.toFixed(2),
          z: '1',
          yaw: '',
          time: '3',
          photo: false,
          ...defaultWaypointFields(),
        },
      ])
    }

    window.addEventListener('resize', handleResize)
    renderer.domElement.addEventListener('pointerdown', handlePointerDownPick, true)

    return () => {
      window.removeEventListener('resize', handleResize)
      renderer.domElement.removeEventListener('pointerdown', handlePointerDownPick, true)
      cancelAnimationFrame(raf)
      controls.dispose()
      detachOrbitControlsPointerGuards(renderer.domElement)
      container.removeChild(renderer.domElement as unknown as Node)
      renderer.dispose()
      sceneRef.current = null
      cameraRef.current = null
      topDownCameraRef.current = null
      previewCameraRef.current = null
      previewRtRef.current?.dispose()
      previewRtRef.current = null
      previewPixelBufferRef.current = null
      controlsRef.current = null
      rendererRef.current = null
      pointCloudGroupRef.current = null
      waypointMarkersGroupRef.current = null
      routePathGroupRef.current = null
      decorGroupRef.current = null
      setSceneReady(false)
    }
  }, [])

  const clearPointCloudGroup = () => {
    pickFallbackPlaneYRef.current = null
    pointsPickThresholdRef.current = 4
    pcdBboxRef.current = null
    resetSceneHeightRange(sceneHeightRangeRef.current)
    const group = pointCloudGroupRef.current
    if (!group) return
    while (group.children.length) {
      const child = group.children[0]
      group.remove(child)
      child.traverse((obj) => {
        const anyObj = obj as any
        if (anyObj.geometry && typeof anyObj.geometry.dispose === 'function') anyObj.geometry.dispose()
        if (anyObj.material) {
          if (Array.isArray(anyObj.material)) anyObj.material.forEach((m: any) => m?.dispose?.())
          else anyObj.material.dispose?.()
        }
      })
    }
  }

  const collisionWaypointIds = useMemo(
    () => collectCollisionWaypointIds(trajectoryPreview?.collisionIntervals),
    [trajectoryPreview],
  )

  const syncWaypointMarkers = useCallback(() => {
    const group = waypointMarkersGroupRef.current
    if (!group) return

    clearGroupChildren(group)

    const defaultColor = 0xffd166
    const editingColor = 0x22c55e
    const collisionColor = 0xef4444
    const frustumColor = 0x38bdf8
    const collisionFrustumColor = 0xf87171

    waypoints.forEach((wp) => {
      const x = Number(wp.x)
      const y = Number(wp.y)
      const z = Number(wp.z)
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return

      const isEditing = wp.id === editingWaypointId
      const isCollisionRisk = collisionWaypointIds.has(wp.id)
      const color = isEditing ? editingColor : isCollisionRisk ? collisionColor : defaultColor
      const pos = routeWaypointToThreeVector3({ x, y, z })

      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.05, 12, 12),
        new THREE.MeshBasicMaterial({ color }),
      )
      mesh.position.copy(pos)
      group.add(mesh)

      const label = createWaypointNumberLabel({
        index: wp.id,
        accentColor: isEditing ? '#22c55e' : isCollisionRisk ? '#ef4444' : '#ffd166',
      })
      // Offset slightly above/beside the sphere so the number stays readable.
      label.position.set(pos.x + 0.12, pos.y + 0.14, pos.z)
      group.add(label)

      const yawRaw = !wp.photo || wp.yaw.trim() === '' ? 0 : Number(wp.yaw)
      const gimbalRaw = !wp.photo || wp.gimbal.trim() === '' ? 0 : Number(wp.gimbal)
      const yaw = Number.isFinite(yawRaw) ? yawRaw : 0
      const gimbal = Number.isFinite(gimbalRaw) ? gimbalRaw : 0

      const frustum = createPhotoFrustumMarker({
        yawDeg: yaw,
        gimbalDeg: gimbal,
        color: isEditing
          ? editingColor
          : isCollisionRisk
            ? collisionFrustumColor
            : frustumColor,
      })
      frustum.position.copy(pos)
      group.add(frustum)
    })
  }, [waypoints, editingWaypointId, collisionWaypointIds])

  const syncRoutePathOverlay = useCallback(() => {
    const group = routePathGroupRef.current
    if (!group) return

    const hasOptimized =
      Boolean(trajectoryPreview?.trajectory) &&
      Array.isArray(trajectoryPreview?.trajectory?.trajectories) &&
      (trajectoryPreview?.trajectory?.trajectories?.length ?? 0) > 0

    if (hasOptimized && trajectoryPreview) {
      buildOptimizedTrajectoryPath({
        group,
        trajectory: trajectoryPreview.trajectory,
        collisionIntervals: trajectoryPreview.collisionIntervals,
      })
      return
    }

    buildDraftWaypointPath({ group, waypoints })
  }, [waypoints, trajectoryPreview])

  useEffect(() => {
    if (editingWaypointId == null) {
      previewPoseRef.current = null
      return
    }
    const wp = waypoints.find((w) => w.id === editingWaypointId)
    if (!wp) {
      previewPoseRef.current = null
      return
    }
    const x = Number(wp.x)
    const y = Number(wp.y)
    const z = Number(wp.z)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      previewPoseRef.current = null
      return
    }
    const yawRaw = !wp.photo || wp.yaw.trim() === '' ? 0 : Number(wp.yaw)
    const gimbalRaw = !wp.photo || wp.gimbal.trim() === '' ? 0 : Number(wp.gimbal)
    previewPoseRef.current = {
      id: wp.id,
      x,
      y,
      z,
      yaw: Number.isFinite(yawRaw) ? yawRaw : 0,
      gimbal: Number.isFinite(gimbalRaw) ? gimbalRaw : 0,
    }
  }, [waypoints, editingWaypointId])

  const previewWaypointLabel = useMemo(() => {
    const pose = editingWaypointId == null ? null : waypoints.find((w) => w.id === editingWaypointId)
    if (!pose) return null
    const x = Number(pose.x)
    const y = Number(pose.y)
    const z = Number(pose.z)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return `航点 #${pose.id}`
  }, [waypoints, editingWaypointId])

  const fitCameraToObjectNow = (object: THREE.Object3D) => {
    const camera = cameraRef.current
    const controls = controlsRef.current
    if (!camera || !controls) return
    fitCameraToObject({ camera, controls, object, distanceMultiplier: 1.6 })
  }

  const exitPickingMode = () => {
    const camera = cameraRef.current
    const controls = controlsRef.current
    const prev = prevCameraStateRef.current
    if (!camera || !controls) return

    controls.object = camera
    controls.enabled = true
    controls.enableRotate = true
    controls.minZoom = 0
    controls.maxZoom = Infinity
    if (prev) {
      camera.position.copy(prev.position)
      controls.target.copy(prev.target)
      camera.up.set(0, 1, 0)
      camera.updateProjectionMatrix()
      controls.update()
    }
    prevCameraStateRef.current = null
  }

  const loadLocalPcd = async (file: File) => {
    const decoder = pcdDecoderRef.current
    if (!decoder || !pointCloudGroupRef.current) throw new Error('scene_not_ready')
    setLoadError(null)

    const buffer = await file.arrayBuffer()
    const points = await decoder.decodePoints(buffer, { rotateToThreeYUp: true, color: false })
    const geometry = points.geometry as THREE.BufferGeometry

    clearPointCloudGroup()
    // 与 ScanMapPage 一致：按几何 Z（PCD 高度轴）扩展场景高度区间并赋色
    colorGeometryWithSceneHeight(sceneHeightRangeRef.current, geometry)
    const mat = points.material
    if (Array.isArray(mat)) {
      mat.forEach((m) => {
        if (m instanceof THREE.PointsMaterial) {
          m.vertexColors = true
          m.needsUpdate = true
        }
      })
    } else if (mat instanceof THREE.PointsMaterial) {
      mat.vertexColors = true
      mat.needsUpdate = true
    }
    pointCloudGroupRef.current.add(points as unknown as THREE.Object3D)
    ensurePreviewDepthCompression(pointCloudGroupRef.current)
    points.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(points)
    pcdBboxRef.current = box.clone()
    const size = new THREE.Vector3()
    const center = new THREE.Vector3()
    box.getSize(size)
    box.getCenter(center)
    const maxDim = Math.max(size.x, size.y, size.z)
    if (Number.isFinite(maxDim) && maxDim > 0) {
      pointsPickThresholdRef.current = Math.min(Math.max(maxDim * 0.018, 1.5), 150)
      pickFallbackPlaneYRef.current = center.y
      const previewCam = previewCameraRef.current
      if (previewCam) {
        previewCam.far = previewCameraFarFromSceneExtent(maxDim)
        previewCam.near = PREVIEW_CAMERA_NEAR
        previewCam.updateProjectionMatrix()
      }
    }
    fitCameraToObjectNow(points)
  }

  const onCreateRouteSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pcdFileInput) return
    if (!routeNameInput.trim()) return
    if (!sceneReady) return

    setCreateSubmitting(true)
    setLoadError(null)
    try {
      await loadLocalPcd(pcdFileInput)
      const folder = missionScene?.sceneKey ?? pcdFileStemForFolder(pcdFileInput.name)
      const sceneKey = normalizeSceneKey(folder) ?? folder.toLowerCase()
      setPendingSceneKey(sceneKey)
      setImportMode('blank')
      setImportRouteFile(null)
      setWaypoints([])
      setCreateModalStep('import')
    } catch {
      setLoadError('点云加载失败：请确认选择的是 .pcd 文件（PCD 格式）。')
    } finally {
      setCreateSubmitting(false)
    }
  }

  const onFinishCreateRoute = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canFinishCreate) return

    setLoadError(null)
    if (importMode === 'library' && importRouteFile) {
      try {
        const text = await importRouteFile.text()
        const parsed = parseRouteJson(text)
        if (pendingSceneKey && parsed.scene.sceneKey !== pendingSceneKey) {
          setLoadError('所选航线不属于当前场景，请重新选择或从零开始编辑。')
          return
        }
        setWaypoints(wireWaypointsToForm(parsed.waypoints))
      } catch {
        setLoadError('航线文件解析失败，请确认是有效的 .route.json 格式。')
        return
      }
    } else {
      setWaypoints([])
    }

    if (pcdFileInput) {
      setPcdFolderName(
        pendingSceneKey ?? missionScene?.sceneKey ?? pcdFileStemForFolder(pcdFileInput.name),
      )
    }
    setRouteName(routeNameInput.trim())
    setIsCreateModalOpen(false)
    resetCreateModal()
  }

  const addWaypointRow = () => {
    setWaypoints((prev) => [
      ...prev,
      { id: prev.length + 1, x: '', y: '', z: '', yaw: '', time: '3', photo: false, ...defaultWaypointFields() },
    ])
  }

  const updateWaypoint = (id: number, patch: Partial<Waypoint>) => {
    setWaypoints((prev) => prev.map((wp) => (wp.id === id ? { ...wp, ...patch } : wp)))
  }

  const removeWaypoint = (id: number) => {
    setWaypoints((prev) =>
      prev
        .filter((wp) => wp.id !== id)
        .map((wp, index) => ({ ...wp, id: index + 1 })),
    )
  }

  const clearWaypoints = () => {
    setWaypoints([])
    setEditingWaypointId(null)
  }

  const matchRouteFileAck = useCallback(
    (taskId: string) => (data: {
      cmdType?: string
      taskId?: string | null
      serialNumber?: string
      ip?: string
      port?: string
    }) =>
      data.cmdType === 'route_file' &&
      data.taskId === taskId &&
      !!uav &&
      (matchesUavSerial(data, uav.serialNumber) ||
        (data.ip === uav.ip && String(data.port ?? '') === String(uav.port))),
    [uav],
  )

  const waitRouteFileAck = useCallback(
    async (taskId: string, waiter: WsCommandAckWaiter) => {
      const routeAck = await waiter.wait(matchRouteFileAck(taskId))
      if (!routeAck.ok) {
        throw new Error(routeAck.reason || 'route_save_failed')
      }
    },
    [matchRouteFileAck],
  )

  const matchTrajectoryFileAck = useCallback(
    (taskId: string) => (data: {
      cmdType?: string
      taskId?: string | null
      serialNumber?: string
      ip?: string
      port?: string
    }) =>
      data.cmdType === 'trajectory_file' &&
      data.taskId === taskId &&
      !!uav &&
      (matchesUavSerial(data, uav.serialNumber) ||
        (data.ip === uav.ip && String(data.port ?? '') === String(uav.port))),
    [uav],
  )

  const pushCommittedRouteToUav = useCallback(
    async (pending: PendingRoutePush) => {
      if (!uav) return
      const routeAckWait = beginWsCommandAckWait(ws.subscribeAny, ROUTE_FILE_ACK_WAIT_MS)
      try {
        const routeResult = await pushRouteFile({
          ip: uav.ip,
          port: String(uav.port),
          route_name: pending.routeFileName,
          scene_name: pending.sceneName || undefined,
        })
        await waitRouteFileAck(routeResult.taskId, routeAckWait)
      } finally {
        routeAckWait.cancel()
      }

      const trajectoryAckWait = beginWsCommandAckWait(ws.subscribeAny, TRAJECTORY_FILE_ACK_WAIT_MS)
      try {
        const trajectoryResult = await pushTrajectoryFile({
          ip: uav.ip,
          port: String(uav.port),
          route_name: pending.routeFileName,
          scene_name: pending.sceneName || undefined,
        })
        const trajectoryAck = await trajectoryAckWait.wait(matchTrajectoryFileAck(trajectoryResult.taskId))
        if (!trajectoryAck.ok) {
          throw new Error(trajectoryAck.reason || 'trajectory_save_failed')
        }
      } finally {
        trajectoryAckWait.cancel()
      }
    },
    [matchTrajectoryFileAck, uav, waitRouteFileAck, ws.subscribeAny],
  )

  const retryPushRouteToUav = useCallback(async () => {
    if (!uav || !pendingRoutePush || routePushBusy || saving) return
    setRoutePushBusy(true)
    setSaveError(null)
    setSaveInfo(null)
    try {
      await pushCommittedRouteToUav(pendingRoutePush)
      setPendingRoutePush(null)
      setSaveInfo(`已将航线及轨迹「${pendingRoutePush.routeFileName}」重新推送到无人机`)
    } catch (e) {
      const code = e instanceof Error ? e.message : 'route_push_failed'
      setSaveError(`资源库已保存，但${routePushErrorMessage(code)}`)
    } finally {
      setRoutePushBusy(false)
    }
  }, [pendingRoutePush, pushCommittedRouteToUav, routePushBusy, saving, uav])

  const saveWaypoints = async () => {
    if (!routeName) return
    setSaveError(null)
    setSaveInfo(null)
    setPendingRoutePush(null)
    setTrajectoryPreview(null)

    const bbox = pcdBboxRef.current
    const bboxSize = bbox ? new THREE.Vector3().subVectors(bbox.max, bbox.min) : null
    const bboxMaxDim = bboxSize ? Math.max(bboxSize.x, bboxSize.y, bboxSize.z) : 0
    const margin = bbox ? Math.max(bboxMaxDim * 0.02, 0.5) : 0

    const { fieldErrors, parsed } = validateWaypoints(waypoints, bbox, margin)

    setWaypointErrors(fieldErrors)
    if (Object.keys(fieldErrors).length > 0) {
      setSaveError('航点存在无效数值，请先修正后再保存')
      return
    }

    const savedAt = new Date()
    const folder = sanitizeFileSegment(pcdFolderName ?? 'pointcloud')
    const sceneName = pcdFileInput?.name ?? folder
    const payload = {
      scene: {
        sceneKey: folder,
        sceneName,
        pcdFileName: pcdFileInput?.name ?? null,
      },
      routeName,
      createdAt: savedAt.toISOString(),
      waypoints: parsed.map((w) => ({
        id: w.id,
        x: w.x,
        y: w.y,
        z: w.z,
        yaw: w.yaw,
        time: w.time,
        photo: Boolean(w.photo),
        type: w.type,
        vel: w.vel,
        gimbal: w.gimbal,
      })),
    }

    const safeRoute = sanitizeFileSegment(routeName)
    const ts = formatTimestampForFilename(savedAt)
    /** 与资源库上传一致：地图名_航线名_时间戳（例 b3_r1_2026-03-23_162743.route.json） */
    const routeFileStem = `${folder}_${safeRoute}_${ts}`
    const fileName = `${routeFileStem}.route.json`

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    // 先生成临时优化作业；确认安全后才正式入库并下发。
    const file = new File([blob], fileName, { type: 'application/json' })
    setSaving(true)
    try {
      const preview = await previewRouteTrajectory(file)
      previewWaypointFingerprintRef.current = JSON.stringify(waypoints)
      setTrajectoryPreview(preview)
      if (preview.collisionFree) {
        setSaveInfo('轨迹优化完成且未发现碰撞风险，请确认后保存')
      } else {
        const count = preview.summary?.collisionIntervalCount ?? preview.collisionIntervals.length
        setSaveError(`轨迹优化完成，但发现 ${count} 处碰撞风险，请修改航点后重新优化`)
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : 'trajectory_request_failed'
      setSaveError(`轨迹优化失败：${routePushErrorMessage(code)}`)
    } finally {
      setSaving(false)
    }
  }

  const confirmTrajectory = async () => {
    if (!trajectoryPreview?.collisionFree || routePushBusy || saving) return
    setRoutePushBusy(true)
    setSaveError(null)
    setSaveInfo(null)
    try {
      const committed = await commitRouteTrajectory(trajectoryPreview.jobId)
      setTrajectoryPreview(committed)
      const pending: PendingRoutePush = {
        routeFileName: committed.routeName,
        sceneName: committed.sceneKey,
      }
      if (!uav) {
        setSaveInfo('航线、轨迹和碰撞报告已保存到资源库')
        return
      }
      try {
        await pushCommittedRouteToUav(pending)
        setPendingRoutePush(null)
        setSaveInfo('已保存到资源库，并已将航线及轨迹同步到无人机')
      } catch (error) {
        setPendingRoutePush(pending)
        const code = error instanceof Error ? error.message : 'route_push_failed'
        setSaveError(`资源库已保存，但${routePushErrorMessage(code)}`)
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : 'trajectory_commit_failed'
      setSaveError(`确认保存失败：${routePushErrorMessage(code)}`)
    } finally {
      setRoutePushBusy(false)
    }
  }

  const toggleMapPickingMode = () => {
    const perspectiveCamera = cameraRef.current
    const topDownCamera = topDownCameraRef.current
    const controls = controlsRef.current
    const container = containerRef.current
    if (!perspectiveCamera || !topDownCamera || !controls) return

    if (mapPickingMode) {
      mapPickingModeRef.current = false
      setMapPickingMode(false)
      setEditingWaypointId(null)
      exitPickingMode()
      return
    }

    mapPickingModeRef.current = true
    setMapPickingMode(true)

    prevCameraStateRef.current = {
      position: perspectiveCamera.position.clone(),
      target: controls.target.clone(),
    }

    const target = controls.target.clone()
    const aspect = container && container.clientHeight > 0
      ? container.clientWidth / container.clientHeight
      : 1
    const halfHeight = computeTopDownHalfHeight({
      perspectiveCamera,
      target,
      bbox: pcdBboxRef.current,
    })
    topDownHalfHeightRef.current = halfHeight

    topDownCamera.zoom = 1
    updateOrthographicFrustum(topDownCamera, aspect, halfHeight)
    applyTopDownCameraPose(topDownCamera, target)

    controls.object = topDownCamera
    controls.target.copy(target)
    controls.enabled = true
    controls.enableRotate = false
    controls.minZoom = 0.25
    controls.maxZoom = 16
    // 保持 controls 启用以便滚轮缩放；选点靠 capture 阶段双击检测，不依赖整控件禁用
    controls.update()

    setEditingWaypointId(null)
  }

  useEffect(() => {
    if (!sceneReady) return
    syncWaypointMarkers()
    syncRoutePathOverlay()
  }, [sceneReady, syncWaypointMarkers, syncRoutePathOverlay])

  const pipelineStatus = deriveRoutePipelineStatus({
    routeName,
    saving,
    routePushBusy,
    pendingRoutePush,
    trajectoryPreview,
    saveError,
    saveInfo,
  })
  const canConfirmSave = Boolean(
    trajectoryPreview?.collisionFree && !trajectoryPreview.trajectoryAccepted,
  )
  const sceneLabel = pcdFileInput?.name ?? pcdFolderName ?? null
  const uavConnTone: UiStatusTone =
    uavStatus === 'success' ? 'success' : uavStatus === 'failed' ? 'offline' : 'running'
  const uavConnLabel =
    uavStatus === 'success' ? '已连接' : uavStatus === 'failed' ? '已断开' : '连接中'
  const headerSummary = [
    uav ? `${uav.id} · ${uav.ip}:${uav.port}` : null,
    sceneLabel,
    routeName,
  ]
    .filter(Boolean)
    .join(' · ')
  const waypointFieldErrorList = Object.entries(waypointErrors).flatMap(([id, errs]) =>
    Object.entries(errs).map(([field, msg]) => ({
      id: Number(id),
      field,
      msg: msg as string,
      key: `wp-${id}-${field}`,
    })),
  )

  if (!uav) {
    return (
      <AppShell className="ui-v2 create-route-page app-shell--centered app-shell--scrollable-sm">
        <UiPageHeader
          title="创建航线"
          description="在点云中规划航点，优化轨迹后确认保存并下发。"
          actions={
            <button
              type="button"
              className="ui-control ui-control--secondary create-route-back-btn"
              onClick={() => navigate('/')}
            >
              返回首页
            </button>
          }
        />
        <UiEmptyState
          centered
          title="未选择无人机"
          description="请从首页或 UAV 页面进入本页，以便绑定场景并创建航线。"
        />
      </AppShell>
    )
  }

  return (
    <AppShell className="ui-v2 create-route-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        className="create-route-header"
        title="创建航线"
        description={headerSummary || '在点云中规划航点，优化轨迹后确认保存并下发。'}
        actions={
          <>
            <UiStatusBadge tone={uavConnTone} title="无人机连接状态">
              {uavConnLabel}
            </UiStatusBadge>
            <UiBatteryBadge battery={robotState?.battery} />
            <button
              type="button"
              className="ui-control ui-control--secondary create-route-back-btn"
              onClick={() => navigate(uavHref('/uav', uav), { state: { uav } })}
            >
              返回 UAV 页面
            </button>
          </>
        }
      />

      <SplitWorkbench className="create-route-page-main split-workbench--route-editor" keepRow>
        <MainCanvasPane className="create-route-left create-route-left--inverted-canvas">
          <div ref={containerRef} className="create-route-canvas" />
          {!sceneReady && (
            <div className="create-route-canvas-mode" aria-live="polite">
              <UiStatusBadge tone="running" className="create-route-canvas-status">
                场景初始化中
              </UiStatusBadge>
            </div>
          )}
          {sceneReady && mapPickingMode && (
            <div className="create-route-picking-hint" role="status">
              地图选点：在画布上<strong>快速双击</strong>（左键）添加航点；侧栏点「退出选点」结束。选点期间仍可滚轮缩放。
            </div>
          )}
          {routeName && (
            <div className={`create-route-preview-overlay ${previewPanelOpen ? 'is-open' : ''}`}>
              <button
                type="button"
                className="create-route-preview-toggle"
                aria-expanded={previewPanelOpen}
                onClick={() => setPreviewPanelOpen((v) => !v)}
              >
                <span className="create-route-preview-toggle-title">相机预览</span>
                <span className="create-route-preview-chevron" aria-hidden>
                  {previewPanelOpen ? '▾' : '▸'}
                </span>
              </button>
              {previewPanelOpen && (
                <div
                  className={`create-route-preview-frame ${
                    previewWaypointLabel ? 'has-pose' : 'is-empty'
                  }`}
                >
                  <div className="create-route-preview-viewport">
                    <canvas
                      ref={previewCanvasRef}
                      className="create-route-preview-canvas"
                      aria-hidden={!previewWaypointLabel}
                    />
                    {previewWaypointLabel && (
                      <div className="create-route-preview-meta">{previewWaypointLabel}</div>
                    )}
                  </div>
                  {!previewWaypointLabel && (
                    <div className="create-route-preview-empty">
                      选中表格中的航点，预览该姿态下的点云画面
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </MainCanvasPane>

        <SidePanelPane className="create-route-right">
          <div className="create-route-editor-head">
            <div className="create-route-editor-head-row">
              <div className="create-route-editor-meta">
                <h2 className="create-route-editor-title">{routeName ?? '未创建航线'}</h2>
                <p className="create-route-editor-sub">
                  {sceneLabel ? `场景 ${sceneLabel}` : '尚未绑定点云场景'}
                  {routeName ? ` · ${waypoints.length} 个航点` : ''}
                </p>
              </div>
              <div className="create-route-editor-actions">
                <button
                  type="button"
                  className={`ui-control ${
                    canConfirmSave || pendingRoutePush ? 'ui-control--secondary' : 'ui-control--primary'
                  }`}
                  onClick={() => void saveWaypoints()}
                  disabled={!routeName || waypoints.length < 2 || saving || routePushBusy}
                >
                  {saving ? '轨迹优化中…' : '优化航线'}
                </button>
                {canConfirmSave && (
                  <button
                    type="button"
                    className="ui-control ui-control--primary"
                    onClick={() => void confirmTrajectory()}
                    disabled={saving || routePushBusy}
                  >
                    {routePushBusy
                      ? '确认保存中…'
                      : uav
                        ? '确认保存并下发'
                        : '确认保存到资源库'}
                  </button>
                )}
                <button type="button" className="ui-control ui-control--secondary" onClick={openCreateModal}>
                  新建航线
                </button>
              </div>
            </div>

            <div className="create-route-phase-row">
              <UiStatusBadge tone={pipelineStatus.tone}>{pipelineStatus.label}</UiStatusBadge>
            </div>

            <UiTextAlert open={!!loadError && !isCreateModalOpen} className="create-route-alert create-route-alert--danger">
              {loadError}
            </UiTextAlert>
            <UiTextAlert open={!!saveError} className="create-route-alert create-route-alert--danger">
              {saveError}
            </UiTextAlert>

            {pendingRoutePush && (
              <div className="create-route-push-retry">
                <span className="create-route-push-retry-hint">
                  资源库已保存「{pendingRoutePush.routeFileName}」，可重新推送到无人机
                </span>
                <button
                  type="button"
                  className="ui-control ui-control--primary"
                  onClick={() => void retryPushRouteToUav()}
                  disabled={saving || routePushBusy || !uav}
                >
                  {routePushBusy ? '推送中…' : '重新推送到无人机'}
                </button>
              </div>
            )}
          </div>

          {!routeName ? (
            <UiEmptyState
              className="create-route-empty"
              title="尚未开始编辑"
              description="点击「新建航线」选择任务或优化点云与航线名称，然后添加航点并优化轨迹。"
            />
          ) : (
            <UiPanel
              className="create-route-waypoints-panel"
              title="航点编辑"
              actions={
                <div className="create-route-waypoint-ops">
                  <button
                    type="button"
                    className="ui-control ui-control--secondary"
                    onClick={addWaypointRow}
                    disabled={mapPickingMode}
                  >
                    添加航点
                  </button>
                  <button
                    type="button"
                    className={`ui-control ui-control--secondary ${mapPickingMode ? 'is-active' : ''}`}
                    onClick={toggleMapPickingMode}
                    aria-pressed={mapPickingMode}
                  >
                    {mapPickingMode ? '退出选点' : '地图选点'}
                  </button>
                  <button
                    type="button"
                    className="ui-control ui-control--danger-soft"
                    onClick={clearWaypoints}
                    disabled={waypoints.length === 0 || mapPickingMode}
                  >
                    清空
                  </button>
                </div>
              }
            >
              {waypointFieldErrorList.length > 0 && (
                <ul className="create-route-field-errors" aria-live="polite">
                  {waypointFieldErrorList.map((item) => (
                    <li key={item.key} id={`waypoint-${item.id}-${item.field}-error`}>
                      航点 {item.id} {item.field.toUpperCase()}：{item.msg}
                    </li>
                  ))}
                </ul>
              )}
              <div className="waypoint-table-wrap">
                <table className="waypoint-table">
                  <colgroup>
                    <col className="waypoint-col-id" />
                    <col className="waypoint-col-num" />
                    <col className="waypoint-col-num" />
                    <col className="waypoint-col-num" />
                    <col className="waypoint-col-num-sm" />
                    <col className="waypoint-col-type" />
                    <col className="waypoint-col-toggle" />
                    <col className="waypoint-col-num" />
                    <col className="waypoint-col-num-sm" />
                    <col className="waypoint-col-num-sm" />
                    <col className="waypoint-col-action" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">ID</th>
                      <th scope="col">X</th>
                      <th scope="col">Y</th>
                      <th scope="col">Z</th>
                      <th scope="col">Vel</th>
                      <th scope="col">Type</th>
                      <th scope="col">Photo</th>
                      <th scope="col">YAW</th>
                      <th scope="col">Gimbal</th>
                      <th scope="col">Time(s)</th>
                      <th scope="col">
                        <span className="visually-hidden">操作</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {waypoints.length === 0 ? (
                      <tr>
                        <td colSpan={11} className="empty">
                          还没有航点：可点击「添加航点」，或「地图选点」后在点云上双击添加。
                        </td>
                      </tr>
                    ) : (
                      waypoints.map((wp) => {
                        const fieldErr = waypointErrors[wp.id]
                        const isEditing = wp.id === editingWaypointId
                        const isCollision = collisionWaypointIds.has(wp.id)
                        const rowClass = [
                          isEditing ? 'is-editing' : '',
                          isCollision ? 'is-collision-risk' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')
                        const fieldProps = (field: WaypointField, label: string) => {
                          const err = fieldErr?.[field]
                          const errId = `waypoint-${wp.id}-${field}-error`
                          return {
                            className: err ? 'invalid' : undefined,
                            'aria-label': `航点${wp.id} ${label}`,
                            'aria-invalid': err ? true : undefined,
                            'aria-describedby': err ? errId : undefined,
                            title: err || undefined,
                          }
                        }
                        return (
                          <tr
                            key={wp.id}
                            data-waypoint-id={wp.id}
                            className={rowClass || undefined}
                            onMouseDown={() => setEditingWaypointId(wp.id)}
                            onFocus={() => setEditingWaypointId(wp.id)}
                          >
                            <td className="mono">{wp.id}</td>
                            <td>
                              <input
                                value={wp.x}
                                inputMode="decimal"
                                disabled={mapPickingMode}
                                onChange={(e) => updateWaypoint(wp.id, { x: e.target.value })}
                                {...fieldProps('x', 'X坐标')}
                              />
                            </td>
                            <td>
                              <input
                                value={wp.y}
                                inputMode="decimal"
                                disabled={mapPickingMode}
                                onChange={(e) => updateWaypoint(wp.id, { y: e.target.value })}
                                {...fieldProps('y', 'Y坐标')}
                              />
                            </td>
                            <td>
                              <input
                                value={wp.z}
                                inputMode="decimal"
                                disabled={mapPickingMode}
                                onChange={(e) => updateWaypoint(wp.id, { z: e.target.value })}
                                {...fieldProps('z', 'Z坐标')}
                              />
                            </td>
                            <td>
                              <input
                                value={wp.vel}
                                inputMode="decimal"
                                disabled={mapPickingMode}
                                placeholder="0.1-1.5"
                                onChange={(e) => updateWaypoint(wp.id, { vel: e.target.value })}
                                {...fieldProps('vel', '速度Vel')}
                              />
                            </td>
                            <td>
                              <select
                                value={wp.type}
                                disabled={mapPickingMode}
                                onChange={(e) =>
                                  updateWaypoint(wp.id, { type: e.target.value as WaypointType })
                                }
                                {...fieldProps('type', '类型')}
                              >
                                <option value="ins">ins</option>
                                <option value="cro">cro</option>
                              </select>
                            </td>
                            <td className="center">
                              <label
                                className="toggle toggle-photo"
                                aria-label={`航点${wp.id} 拍照${wp.photo ? '开启' : '关闭'}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={wp.photo}
                                  disabled={mapPickingMode}
                                  onChange={(e) => updateWaypoint(wp.id, { photo: e.target.checked })}
                                />
                              </label>
                            </td>
                            <td>
                              <input
                                value={wp.photo ? wp.yaw : ''}
                                inputMode="decimal"
                                disabled={mapPickingMode || !wp.photo}
                                placeholder={wp.photo ? '-180~180' : 'photo off → 0'}
                                onChange={(e) => updateWaypoint(wp.id, { yaw: e.target.value })}
                                {...fieldProps('yaw', 'YAW')}
                              />
                            </td>
                            <td>
                              <input
                                value={wp.photo ? wp.gimbal : ''}
                                inputMode="decimal"
                                disabled={mapPickingMode || !wp.photo}
                                placeholder={wp.photo ? '-90~90' : 'photo off → 0'}
                                onChange={(e) => updateWaypoint(wp.id, { gimbal: e.target.value })}
                                {...fieldProps('gimbal', 'Gimbal')}
                              />
                            </td>
                            <td>
                              <input
                                value={wp.time}
                                inputMode="numeric"
                                disabled={mapPickingMode}
                                onChange={(e) => updateWaypoint(wp.id, { time: e.target.value })}
                                {...fieldProps('time', '停留时间')}
                              />
                            </td>
                            <td className="center">
                              <div className="waypoint-row-actions">
                                <button
                                  type="button"
                                  className="ui-control ui-control--text waypoint-row-delete-btn"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    removeWaypoint(wp.id)
                                  }}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  aria-label={`删除航点${wp.id}`}
                                  title={`删除航点${wp.id}`}
                                >
                                  <svg viewBox="0 0 24 24" aria-hidden="true">
                                    <path
                                      d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14zM10 11v6M14 11v6"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.8"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </UiPanel>
          )}
        </SidePanelPane>
      </SplitWorkbench>

      <UiModal
        open={isCreateModalOpen}
        backdropClassName="create-route-modal-backdrop"
        panelClassName="create-route-modal"
        role="dialog"
        ariaModal
        aria-labelledby="create-route-modal-title"
      >
        <div className="create-route-modal-head">
          <div id="create-route-modal-title" className="create-route-modal-title">
            创建航线
          </div>
          <p className="create-route-modal-step">
            步骤 {createModalStep === 'setup' ? '1 / 2' : '2 / 2'}
          </p>
          <p className="create-route-modal-subtitle">
            {createModalStep === 'setup'
              ? '先选择点云场景，再填写航线名称用于保存与后续任务调用。'
              : '点云已加载。可从零开始规划航点，或导入该场景下已有航线继续编辑。'}
          </p>
        </div>
        {createModalStep === 'setup' ? (
          <form onSubmit={onCreateRouteSubmit} className="create-route-modal-form">
            <section className="create-route-modal-section">
              <MissionScenePicker
                label="点云场景（.pcd）"
                layout="modal"
                sceneUse="route"
                disabled={!sceneReady || createSubmitting}
                value={pcdFileInput}
                onChange={setPcdFileInput}
                onSceneSelect={setMissionScene}
              />
            </section>

            <section className="create-route-modal-section">
              <label className="field create-route-field">
                <div className="label">航线名称</div>
                <input
                  value={routeNameInput}
                  onChange={(e) => setRouteNameInput(e.target.value)}
                  placeholder="例如：route_01"
                  disabled={createSubmitting}
                />
              </label>
            </section>

            <UiTextAlert open={!!loadError} className="create-route-alert create-route-alert--danger">
              {loadError}
            </UiTextAlert>

            <div className="create-route-modal-actions">
              <button
                type="button"
                className="ui-control ui-control--secondary"
                disabled={createSubmitting}
                onClick={() => {
                  setIsCreateModalOpen(false)
                  resetCreateModal()
                }}
              >
                取消
              </button>
              <button
                type="submit"
                className="ui-control ui-control--primary"
                disabled={!canCreateRoute || createSubmitting}
              >
                {createSubmitting ? '加载点云中…' : '确认提交'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={onFinishCreateRoute} className="create-route-modal-form">
            <section className="create-route-modal-section create-route-import-summary">
              <div className="create-route-import-summary-row">
                <span className="label">场景</span>
                <span>{pcdFileInput?.name ?? '—'}</span>
              </div>
              <div className="create-route-import-summary-row">
                <span className="label">航线名称</span>
                <span>{routeNameInput.trim() || '—'}</span>
              </div>
            </section>

            <section className="create-route-modal-section">
              <div className="label create-route-import-mode-label">航点来源</div>
              <div className="create-route-import-mode" role="radiogroup" aria-label="航点来源">
                <label className="create-route-import-option">
                  <input
                    type="radio"
                    name="importMode"
                    checked={importMode === 'blank'}
                    onChange={() => {
                      setImportMode('blank')
                      setImportRouteFile(null)
                      setLoadError(null)
                    }}
                  />
                  <span>从零开始（空白航点表）</span>
                </label>
                <label className="create-route-import-option">
                  <input
                    type="radio"
                    name="importMode"
                    checked={importMode === 'library'}
                    onChange={() => {
                      setImportMode('library')
                      setLoadError(null)
                    }}
                  />
                  <span>导入该场景下已有航线</span>
                </label>
              </div>
              {importMode === 'library' && (
                <div className="create-route-import-picker">
                  <LibrarySourcePicker
                    label="已有航线（.route.json）"
                    layout="modal"
                    libraryOnly
                    showUploadButton={false}
                    disabled={!pendingSceneKey}
                    routeSceneKey={pendingSceneKey}
                    value={importRouteFile}
                    onChange={setImportRouteFile}
                  />
                </div>
              )}
            </section>

            <UiTextAlert open={!!loadError} className="create-route-alert create-route-alert--danger">
              {loadError}
            </UiTextAlert>

            <div className="create-route-modal-actions">
              <button
                type="button"
                className="ui-control ui-control--secondary"
                onClick={() => {
                  setCreateModalStep('setup')
                  setImportMode('blank')
                  setImportRouteFile(null)
                  setLoadError(null)
                }}
              >
                上一步
              </button>
              <button type="submit" className="ui-control ui-control--primary" disabled={!canFinishCreate}>
                开始编辑
              </button>
            </div>
          </form>
        )}
      </UiModal>
    </AppShell>
  )
}

export default CreateRoutePage
