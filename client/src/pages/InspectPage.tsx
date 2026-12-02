import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { createSceneOrbitControls, detachOrbitControlsPointerGuards } from '../three/orbitControlsSetup'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createDroneMarker, preloadDroneMarkerModel, setDroneMarkerPosition, type DroneMarkerHandle } from '../three/droneMarker'
import { protocolPosToThree, protocolVecToThree } from '../three/protocolCoordinates'
import { useNavigate } from 'react-router-dom'
import './InspectPage.css'
import { MissionScenePicker } from '../components/MissionScenePicker'
import { SceneRoleBadge } from '../components/SceneRoleBadge'
import { SCENE_UI_TEXT } from '../scene/sceneRoleUi'
import { LibrarySourcePicker } from '../components/LibrarySourcePicker'
import type { SceneSummary } from '../api/scenes'
import {
  isInspectTaskCanvasPreviewable,
  loadInspectSnapshot,
  loadInspectTaskPcdFile,
  saveInspectSnapshot,
} from '../storage/inspectTasksPersist'
import { useWs } from '../ws/WsProvider'
import type { RobotPositionWire, RobotStateWire } from '../types/robot'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { uavHref } from '../storage/selectedUav'
import { useUavTelemetry } from '../hooks/useUavTelemetry'
import { useClearErrorOnUavReconnect } from '../hooks/useClearErrorOnUavReconnect'
import { usePointcloudBinaryPairs } from '../hooks/usePointcloudBinaryPairs'
import { usePcdBinaryDecoder } from '../hooks/usePcdBinaryDecoder'
import { useVideoStream, videoStreamPlaceholder } from '../hooks/useVideoStream'
import { matchesUavSerial } from '../uav/matchUav'
import { commandLand, commandReturn, getTaskVideoStreamUrl, getUavDetail } from '../api/uav'
import { createInspectTask, listInspectTasks, pushRouteFile } from '../api/inspect'
import { pushTrajectoryFile, type TrajectoryCoefficientsPreview } from '../api/trajectory'
import { fetchLibraryTrajectoryByRouteName } from '../api/libraryAssets'
import { clearGroupChildren } from '../three/dispose'
import { fitCameraToSceneContent } from '../three/cameraFit'
import type { RouteWaypointWire } from '../route/types'
import { buildRouteOverlay } from '../three/routeOverlay'
import { createInspectFlightTrail, type InspectFlightTrailHandle } from '../three/inspectFlightTrail'
import {
  UiEmptyState,
  UiInlineNotice,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiBatteryBadge,
  UiStatusBadge,
  UiTextAlert,
  UiToolbarButton,
  UiVideoPlaceholder,
  type UiStatusTone,
} from '../components/ui'
import { AppShell, MainCanvasPane, ScrollRegion, SidePanelPane, SplitWorkbench } from '../components/layout'
import { parseRouteJson } from '../route/parse'
import { decimatePointGeometry } from '../pointcloud/decimate'
import {
  colorGeometryWithSceneHeight,
  createSceneHeightRangeState,
  recolorVoxelMapByHeight,
  resetSceneHeightRange,
} from '../pointcloud/heightColors'
import { mergeGeometryIntoVoxelMap, type VoxelValue } from '../pointcloud/voxelMap'
import { createVoxelAggregateRenderer } from '../pointcloud/voxelAggregate'
import { getUavTaskDisabledReason } from '../utils/uavTaskAvailability'
import { formatInspectSceneLabel, inspectSceneNameForWire } from '../inspect/inspectTaskDisplay'
import { beginWsCommandAckWait } from '../ws/waitForCommandAck'
import {
  isInFlightTaskStatus,
  isTerminalTaskStatus,
  parseTaskStatus,
  taskStatusFromResultProcess,
  type InspectTaskLocalStatus,
} from '../types/taskStatus'

type RobotState = Pick<
  RobotStateWire,
  'ip' | 'battery' | 'loc_mode' | 'flight_mode' | 'mission_state' | 'in_record' | 'in_mapping' | 'timestamp'
>

type RobotPosition = Pick<RobotPositionWire, 'ip' | 'pos' | 'quat' | 'vel' | 'timestamp'>
type CameraControlMode = 'manual' | 'follow'

const isInspectExecutingStatus = (status: InspectTaskLocalStatus) => isInFlightTaskStatus(status)
const isInspectTerminalStatus = (status: InspectTaskLocalStatus) => isTerminalTaskStatus(status)

export function inspectTaskStatusLabel(status: InspectTaskLocalStatus): string {
  switch (status) {
    case 'queued':
      return '待执行'
    case 'sent':
      return '等待 UAV 确认'
    case 'acknowledged':
      return 'UAV 已确认'
    case 'active':
      return '执行中'
    case 'ending':
      return '正在结束'
    case 'succeeded':
      return '已完成'
    case 'failed':
      return '失败'
    case 'cancelled':
      return '已取消'
    default:
      return status
  }
}

export function inspectTaskStatusTone(status: InspectTaskLocalStatus): UiStatusTone {
  switch (status) {
    case 'queued':
      return 'neutral'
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

export type InspectCanvasPreviewKind = 'draft_empty' | 'draft_pcd' | 'draft_ready' | 'task_snapshot' | 'task_live'

export function inspectCanvasPreviewKind(args: {
  bindingType: 'draft' | 'task'
  followingRunningTask: boolean
  hasDraft: boolean
  hasPickedPcd: boolean
}): InspectCanvasPreviewKind {
  if (args.bindingType === 'draft') {
    if (args.hasDraft) return 'draft_ready'
    if (args.hasPickedPcd) return 'draft_pcd'
    return 'draft_empty'
  }
  return args.followingRunningTask ? 'task_live' : 'task_snapshot'
}

export function inspectCanvasPreviewLabel(kind: InspectCanvasPreviewKind, taskTitle?: string): string {
  switch (kind) {
    case 'draft_empty':
      return '新任务草稿（尚无内容）'
    case 'draft_pcd':
      return '新任务草稿（仅点云）'
    case 'draft_ready':
      return '新任务草稿'
    case 'task_snapshot':
      return taskTitle ? `任务快照 · ${taskTitle}` : '任务快照'
    case 'task_live':
      return taskTitle ? `正在跟随执行任务 · ${taskTitle}` : '正在跟随执行任务'
  }
}

export function inspectUavConnectionTone(status: string): UiStatusTone {
  if (status === 'success') return 'success'
  if (status === 'failed') return 'offline'
  return 'running'
}

export function inspectUavConnectionLabel(status: string): string {
  if (status === 'success') return '已连接'
  if (status === 'failed') return '已断开'
  return '连接中'
}

/** Display-only polish for enum-like telemetry strings (keeps raw value in title). */
export function formatInspectTelemetryText(value: string) {
  if (!value || value === '--') return value
  return value.replace(/_/g, ' ')
}

type InspectTask = {
  id: string
  /** Server 下发后的 TASK_INSPECT_*；排队中为空 */
  inspectTaskId: string
  title: string
  status: InspectTaskLocalStatus
  createdAt: number
  kind?: 'indoor' | 'outdoor'
  pcdFile: File | null
  /** Used for preview cache/keys even when `pcdFile` is still not loaded. */
  pcdLastModified: number
  waypoints: RouteWaypointWire[]
  sceneName: string
  routeFileName: string
  /** 与协议一致，如2026/3/24 18:00 */
  execTimeForUav: string
}

type DraftInspect = {
  pcdFile: File
  waypoints: RouteWaypointWire[]
  routeFileName: string
}

/** 谁驱动左侧主画布：草稿预览vs 某一任务的冻结快照*/
type CanvasBinding = { type: 'draft' } | { type: 'task'; taskId: string }

const newTaskId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `inspect-${Date.now()}-${Math.random().toString(16).slice(2)}`

const ROUTE_FILE_ACK_WAIT_MS = 25_000
const TRAJECTORY_FILE_ACK_WAIT_MS = 25_000
const FLIGHT_CMD_ACK_WAIT_MS = 25_000

type RouteResendPrompt = {
  failedInspectTaskId: string
  sceneName: string
  routeFileName: string
  execTimeForUav: string
  sourceLocalTaskId: string | null
}

/** 任务时间展示 / UAV 协议：2026/8/5 11:21（24 小时制） */
const formatInspectTaskDateTime = (d: Date) => {
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  const day = d.getDate()
  const h = d.getHours()
  const min = d.getMinutes()
  const pad2 = (n: number) => String(n).padStart(2, '0')
  return `${y}/${m}/${day} ${pad2(h)}:${pad2(min)}`
}

const formatExecTimeForUav = formatInspectTaskDateTime

const formatInspectMetaDateTime = (value: string | number | undefined | null): string => {
  if (value == null || value === '') return '-'
  if (value === 'now') return '立即'
  if (typeof value === 'number') {
    const d = new Date(value)
    return Number.isFinite(d.getTime()) ? formatInspectTaskDateTime(d) : '-'
  }
  const trimmed = value.trim()
  if (/^\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}$/.test(trimmed)) return trimmed
  const d = new Date(trimmed)
  return Number.isFinite(d.getTime()) ? formatInspectTaskDateTime(d) : trimmed
}

const toDateInputValue = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const clampHour24 = (n: number) => Math.min(23, Math.max(0, Number.isFinite(n) ? Math.trunc(n) : 0))
const clampMinute60 = (n: number) => Math.min(59, Math.max(0, Number.isFinite(n) ? Math.trunc(n) : 0))

const parseDateAndTimeToLocalDate = (dateStr: string, timeStr: string): Date | null => {
  if (!dateStr?.trim() || !timeStr?.trim()) return null
  const dp = dateStr.split('-').map((x) => Number(x))
  const tp = timeStr.split(':').map((x) => Number(x))
  if (dp.length < 3 || tp.length < 2) return null
  const [y, mo, day] = dp
  const [hh, mm] = tp
  if (![y, mo, day, hh, mm].every((n) => Number.isFinite(n))) return null
  const d = new Date(y, mo - 1, day, hh, mm, 0, 0)
  return Number.isNaN(d.getTime()) ? null : d
}

const parseDateHourMinuteToLocalDate = (dateStr: string, hour: number, minute: number): Date | null => {
  const pad2 = (n: number) => String(n).padStart(2, '0')
  return parseDateAndTimeToLocalDate(dateStr, `${pad2(clampHour24(hour))}:${pad2(clampMinute60(minute))}`)
}

const INITIAL_CAMERA_POSITION: [number, number, number] = [0, 120, 120]
const INITIAL_CAMERA_TARGET: [number, number, number] = [0, 0, 0]

// 点云预览下采样
const PCD_PREVIEW_KEEP_RATIO = 0.75
const SHOW_SERVER_HISTORY_PANEL = false
const sceneKeyFromPcdName = (fileName: string) =>
  fileName
    .replace(/\.pcd$/i, '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
    .replace(/^_+|_+$/g, '') || null

const InspectPage = () => {
  const navigate = useNavigate()
  const uav = useSelectedUav()
  const ws = useWs()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const pointCloudGroupRef = useRef<THREE.Group | null>(null)
  const routeGroupRef = useRef<THREE.Group | null>(null)
  const liveGroupRef = useRef<THREE.Group | null>(null)
  const flightTrailGroupRef = useRef<THREE.Group | null>(null)
  const flightTrailHandleRef = useRef<InspectFlightTrailHandle | null>(null)
  const flightTrailTaskIdRef = useRef<string | null>(null)
  const droneMarkerRef = useRef<DroneMarkerHandle | null>(null)
  /** 执行中任务：无人机推送的增量点云（与 ScanMapPage 一致，体素聚合后独立于静态任务点云） */
  const incrementalPcdGroupRef = useRef<THREE.Group | null>(null)
  const sceneHeightRangeRef = useRef(createSceneHeightRangeState())
  const voxelMapRef = useRef<Map<string, VoxelValue>>(new Map())
  const aggregateHasColorRef = useRef(false)
  const aggregateRendererRef = useRef<ReturnType<typeof createVoxelAggregateRenderer> | null>(null)
  if (aggregateRendererRef.current === null) {
    aggregateRendererRef.current = createVoxelAggregateRenderer({
      group: () => incrementalPcdGroupRef.current,
      voxelMap: () => voxelMapRef.current,
      voxelHasColor: () => aggregateHasColorRef.current,
      setVoxelHasColor: (v) => {
        aggregateHasColorRef.current = v
      },
      rebuildDebounceMs: 120,
    })
  }
  const pcdDecoderRef = usePcdBinaryDecoder()
  const VOXEL_SIZE = 0.1
  const animationFrameRef = useRef(0)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const infraredVideoRef = useRef<HTMLVideoElement | null>(null)
  /** WebSocket 回调内读取：是否画布跟随当前执行中任务*/
  const followingRunningCanvasRef = useRef(false)
  /** WebSocket 回调内读取：当前执行中任务的线侧 taskId（TASK_INSPECT_xxx）*/
  const runningInspectWireIdRef = useRef<string | null>(null)
  const draftLoadGenRef = useRef(0)
  /** 草稿预览：避免仅追加航线时重复加载点云 */
  const loadedDraftPcdKeyRef = useRef('')

  const [sceneReady, setSceneReady] = useState(false)
  const [pickedPcd, setPickedPcd] = useState<File | null>(null)
  const [pickedRoute, setPickedRoute] = useState<File | null>(null)
  const [sceneLoadError, setSceneLoadError] = useState<string | null>(null)
  const [sceneLoadPending, setSceneLoadPending] = useState(false)

  const [draft, setDraft] = useState<DraftInspect | null>(null)
  const [tasks, setTasks] = useState<InspectTask[]>([])
  const [canvasBinding, setCanvasBinding] = useState<CanvasBinding>({ type: 'draft' })
  const [previewRefreshToken, setPreviewRefreshToken] = useState(0)
  const [sceneResetToken, setSceneResetToken] = useState(0)
  /** 执行中任务：主视图点云或视频，点击PiP 小窗切换 */
  const [viewFocus, setViewFocus] = useState<'map' | 'video'>('map')
  const [cameraControlMode, setCameraControlMode] = useState<CameraControlMode>('manual')
  const followTargetRef = useRef<THREE.Vector3 | null>(null)
  const [draftNotice, setDraftNotice] = useState<string | null>(null)
  const [sceneSyncPending, setSceneSyncPending] = useState(false)
  const [execDateInput, setExecDateInput] = useState(() => toDateInputValue(new Date()))
  const [execHourInput, setExecHourInput] = useState(() => String(clampHour24(new Date().getHours())))
  const [execMinuteInput, setExecMinuteInput] = useState(() => String(clampMinute60(new Date().getMinutes())))
  const [inspectCmdError, setInspectCmdError] = useState<string | null>(null)
  const [inspectSendingTaskId, setInspectSendingTaskId] = useState<string | null>(null)
  /** 返航 / 降落 HTTP 下发中*/
  const [flightCmdPending, setFlightCmdPending] = useState<null | { taskId: string; kind: 'return' | 'land' }>(null)
  /** 开始执行前的人工确认：场景一致且无人机在航线起点 */
  const [startConfirmTaskId, setStartConfirmTaskId] = useState<string | null>(null)
  /** 无人机回报未找到航线时，询问是否补发航线并重新下发巡检 */
  const [routeResendPrompt, setRouteResendPrompt] = useState<RouteResendPrompt | null>(null)
  const [routeResendBusy, setRouteResendBusy] = useState(false)
  const routeResendPromptedRef = useRef<Set<string>>(new Set())
  /** cmd_inspect ACK/状态失败可能早于本地写入 inspectTaskId；按 wireId 暂存以便 startTask 落盘时立刻标 failed */
  const pendingInspectFailuresRef = useRef<Map<string, { reason?: string | null }>>(new Map())
  const tasksRef = useRef<InspectTask[]>([])
  const inspectSendingTaskIdRef = useRef<string | null>(null)
  /** IndexedDB 恢复完成后再写入，避免用初始空状态覆盖已存数据*/
  const [persistHydrated, setPersistHydrated] = useState(false)
  const [serverHistory, setServerHistory] = useState<
    { inspectTaskId: string; status?: string; scene_name?: string; route_name?: string; exec_time?: string; createdAt?: string }[]
  >([])
  const [serverHistoryError, setServerHistoryError] = useState<string | null>(null)
  const [missionScene, setMissionScene] = useState<SceneSummary | null>(null)
  const pickedPcdSceneKey = useMemo(
    () => missionScene?.sceneKey ?? (pickedPcd ? sceneKeyFromPcdName(pickedPcd.name) : null),
    [missionScene, pickedPcd],
  )

  useEffect(() => {
    setPickedRoute(null)
    setDraft(null)
  }, [pickedPcdSceneKey])

  const runningTask = useMemo(() => tasks.find((t) => isInspectExecutingStatus(t.status)) ?? null, [tasks])
  tasksRef.current = tasks
  inspectSendingTaskIdRef.current = inspectSendingTaskId
  const { robotState, robotPosition, uavStatus, setUavStatus } = useUavTelemetry(
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    ws,
  )
  useClearErrorOnUavReconnect(uavStatus, setInspectCmdError)

  /** 画布当前是否正在查看执行中的任务（用于决定是否接收实时视频与增量点云）*/
  const followingRunningTask = useMemo(
    () =>
      canvasBinding.type === 'task' &&
      runningTask !== null &&
      canvasBinding.taskId === runningTask.id,
    [canvasBinding, runningTask],
  )

  useEffect(() => {
    followingRunningCanvasRef.current = followingRunningTask
    runningInspectWireIdRef.current = runningTask?.inspectTaskId ?? null
  }, [followingRunningTask, runningTask])

  useEffect(() => {
    if (!followingRunningTask) setViewFocus('map')
  }, [followingRunningTask])

  useEffect(() => {
    if (!runningTask && cameraControlMode !== 'manual') {
      setCameraControlMode('manual')
    }
  }, [runningTask, cameraControlMode])

  useEffect(() => {
    const controls = controlsRef.current
    if (!controls || !sceneReady) return
    const followActive = cameraControlMode === 'follow' && followingRunningTask && !!runningTask
    const mapInteractive = (!followingRunningTask || viewFocus === 'map') && !followActive
    controls.enabled = mapInteractive
    controls.enableRotate = mapInteractive
    controls.enableZoom = mapInteractive
    controls.enablePan = mapInteractive
  }, [viewFocus, followingRunningTask, sceneReady, cameraControlMode, runningTask])

  useEffect(() => {
    const followActive = cameraControlMode === 'follow' && followingRunningTask && !!runningTask
    if (!followActive) followTargetRef.current = null
  }, [cameraControlMode, followingRunningTask, runningTask])

  useEffect(() => {
    const followActive = cameraControlMode === 'follow' && followingRunningTask && !!runningTask
    if (!followActive) return
    if (viewFocus !== 'map') return
    if (!robotPosition) return
    const camera = cameraRef.current
    if (!camera) return

    const [qx, qy, qz, qw] = robotPosition.quat
    if (![qx, qy, qz, qw].every((n) => Number.isFinite(n))) return
    const attitude = new THREE.Quaternion(qx, qy, qz, qw).normalize()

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
  }, [robotPosition, cameraControlMode, followingRunningTask, runningTask, viewFocus])

  useEffect(() => {
    const el = containerRef.current
    if (!el || !followingRunningTask) return
    const notifyResize = () => window.dispatchEvent(new Event('resize'))
    if (typeof ResizeObserver === 'undefined') {
      notifyResize()
      return
    }
    const ro = new ResizeObserver(() => notifyResize())
    ro.observe(el)
    notifyResize()
    return () => ro.disconnect()
  }, [viewFocus, followingRunningTask])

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
    // 点云视图进入 PiP 小组件时固定回初始视角，避免缩略图沿用跟随/手动视角。
    if (!followingRunningTask) return
    if (viewFocus !== 'video') return
    resetCameraToInitialView()
  }, [followingRunningTask, viewFocus, sceneReady, resetCameraToInitialView])

  const { videoWsUrl, setVideoWsUrl, streamStatus, camera, setCamera } = useVideoStream(
    ws,
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    videoRef,
    {
      enabled: !!uav && followingRunningTask,
      restoreLatestOnEnable: true,
      acceptWsResponse: () => followingRunningCanvasRef.current,
      infraredVideoRef,
    },
  )

  const clearIncrementalPointcloudLayer = () => {
    voxelMapRef.current.clear()
    resetSceneHeightRange(sceneHeightRangeRef.current)
    aggregateRendererRef.current?.setHasColor(false)
    aggregateRendererRef.current?.clear()
  }

  const mergeGeomToVoxelMap = (geom: THREE.BufferGeometry) => {
    const pos = geom.getAttribute('position') as THREE.BufferAttribute | undefined
    if (!pos || pos.count === 0) return
    const map = voxelMapRef.current
    const hadVoxels = map.size > 0
    const { range, expanded } = colorGeometryWithSceneHeight(sceneHeightRangeRef.current, geom)
    if (expanded && hadVoxels) recolorVoxelMapByHeight(map, range)
    const r = mergeGeometryIntoVoxelMap({ map, geometry: geom, voxelSize: VOXEL_SIZE })
    if (r.added > 0 || r.updated > 0 || (expanded && hadVoxels)) {
      aggregateRendererRef.current?.setHasColor(true)
      aggregateRendererRef.current?.scheduleRebuild()
    }
  }

  const clearInspectLiveExecutionLayers = useCallback(() => {
    droneMarkerRef.current?.dispose()
    droneMarkerRef.current = null
    clearGroupChildren(liveGroupRef.current)
    clearIncrementalPointcloudLayer()
  }, [])

  usePointcloudBinaryPairs(
    ws,
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    {
      enabled: !!uav && followingRunningTask,
      managePointcloudSubscription: true,
      taskId: runningTask?.inspectTaskId ?? null,
      acceptMeta: (meta) => {
        const wireId = runningInspectWireIdRef.current
        if (!wireId) return false
        const tid = typeof meta.taskId === 'string' ? meta.taskId : ''
        if (tid && tid.startsWith('TASK_MAPPING')) return false
        if (tid && tid !== wireId) return false
        return true
      },
      onPair: (_meta, buffer) => {
        if (!incrementalPcdGroupRef.current) return
        const dec = pcdDecoderRef.current
        if (!dec) return
        void dec
          .decodeDownsampledGeometry(buffer)
          .then((geom) => {
            try {
              if (!incrementalPcdGroupRef.current) return
              mergeGeomToVoxelMap(geom)
            } finally {
              geom.dispose?.()
            }
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err)
            if (msg === 'pcd_decoder_disposed') return
            console.error('巡检增量点云加载失败', err)
          })
      },
    },
  )

  /** 随「点云/航线数据」与手动刷新变化；不含 status，避免 WS 状态推送触发整场景重载 */
  const sceneSourceKey = useMemo(() => {
    if (canvasBinding.type === 'draft') {
      const f = pickedPcd
      const pcdPart = f ? `${f.name}:${f.lastModified}:r${previewRefreshToken}` : 'none'
      const routePart = draft?.waypoints?.length
        ? `${draft.routeFileName}:${draft.waypoints.length}`
        : 'none'
      return `draft:pcd:${pcdPart}:route:${routePart}`
    }
    const t = tasks.find((x) => x.id === canvasBinding.taskId)
    if (!t) return `task:missing:${canvasBinding.taskId}:refresh:${previewRefreshToken}`
    const pcdPart = t.pcdFile
      ? `pcd:${t.pcdFile.name}:${t.pcdFile.lastModified}`
      : 'pcd:pending'
    return `task:${t.id}:${t.sceneName}:${t.pcdLastModified}:${pcdPart}:${t.waypoints.length}:refresh:${previewRefreshToken}`
  }, [canvasBinding, pickedPcd, draft, tasks, previewRefreshToken])

  useEffect(() => {
    if (!uav) return
    if (!containerRef.current) return

    const container = containerRef.current
    const width = container.clientWidth
    const height = container.clientHeight
    if (width === 0 || height === 0) return

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x020617)
    sceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 5000)
    camera.position.set(...INITIAL_CAMERA_POSITION)
    camera.lookAt(new THREE.Vector3(...INITIAL_CAMERA_TARGET))
    cameraRef.current = camera

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setSize(width, height)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    container.appendChild(renderer.domElement)
    rendererRef.current = renderer

    const grid = new THREE.GridHelper(240, 48, 0x4b5563, 0x1f2937)
    scene.add(grid)

    const axes = new THREE.AxesHelper(25)
    scene.add(axes)

    const pointCloudGroup = new THREE.Group()
    scene.add(pointCloudGroup)
    pointCloudGroupRef.current = pointCloudGroup

    const routeGroup = new THREE.Group()
    scene.add(routeGroup)
    routeGroupRef.current = routeGroup

    const incrementalPcdGroup = new THREE.Group()
    scene.add(incrementalPcdGroup)
    incrementalPcdGroupRef.current = incrementalPcdGroup

    const liveGroup = new THREE.Group()
    scene.add(liveGroup)
    liveGroupRef.current = liveGroup
    const flightTrailGroup = new THREE.Group()
    scene.add(flightTrailGroup)
    flightTrailGroupRef.current = flightTrailGroup
    flightTrailHandleRef.current?.dispose()
    flightTrailHandleRef.current = createInspectFlightTrail(flightTrailGroup)
    flightTrailTaskIdRef.current = null
    preloadDroneMarkerModel()

    const controls = createSceneOrbitControls(camera, renderer.domElement)
    controlsRef.current = controls

    const animate = () => {
      animationFrameRef.current = requestAnimationFrame(animate)
      controls.update()
      renderer.render(scene, camera)
    }
    animate()

    setSceneReady(true)

    const handleResize = () => {
      if (!containerRef.current || !cameraRef.current || !rendererRef.current) return
      const w = containerRef.current.clientWidth
      const h = containerRef.current.clientHeight
      if (w === 0 || h === 0) return
      cameraRef.current.aspect = w / h
      cameraRef.current.updateProjectionMatrix()
      rendererRef.current.setSize(w, h)
    }

    window.addEventListener('resize', handleResize)

    return () => {
      cancelAnimationFrame(animationFrameRef.current)
      window.removeEventListener('resize', handleResize)
      controls.dispose()
      detachOrbitControlsPointerGuards(renderer.domElement)
      clearGroupChildren(pointCloudGroupRef.current)
      clearGroupChildren(routeGroupRef.current)
      clearIncrementalPointcloudLayer()
      droneMarkerRef.current?.dispose()
      droneMarkerRef.current = null
      clearGroupChildren(liveGroupRef.current)
      flightTrailHandleRef.current?.dispose()
      flightTrailHandleRef.current = null
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement)
      }
      renderer.dispose()
      try {
        const gl = renderer.getContext()
        const lose = (gl as WebGLRenderingContext).getExtension?.('WEBGL_lose_context')
        lose?.loseContext()
      } catch {
        // ignore
      }
      sceneRef.current = null
      cameraRef.current = null
      controlsRef.current = null
      rendererRef.current = null
      pointCloudGroupRef.current = null
      routeGroupRef.current = null
      incrementalPcdGroupRef.current = null
      liveGroupRef.current = null
      flightTrailGroupRef.current = null
      followTargetRef.current = null
      setSceneReady(false)
    }
  }, [uav, sceneResetToken])

  useEffect(() => {
    if (!uav) return

    const openRouteResendPrompt = (args: {
      failedInspectTaskId: string
      sceneName?: string | null
      routeFileName?: string | null
    }) => {
      if (routeResendPromptedRef.current.has(args.failedInspectTaskId)) return
      const local =
        tasksRef.current.find((t) => t.inspectTaskId === args.failedInspectTaskId) ||
        (inspectSendingTaskIdRef.current
          ? tasksRef.current.find((t) => t.id === inspectSendingTaskIdRef.current)
          : undefined)
      if (local?.kind === 'outdoor') {
        if (routeResendPromptedRef.current.has(args.failedInspectTaskId)) return
        routeResendPromptedRef.current.add(args.failedInspectTaskId)
        setInspectCmdError('这是室外航线。请到室外巡检页补发 GPS 航线后再下发。')
        return
      }
      const sceneName = local?.sceneName || args.sceneName || ''
      const routeFileName = local?.routeFileName || args.routeFileName || ''
      if (!routeFileName) return
      routeResendPromptedRef.current.add(args.failedInspectTaskId)
      setRouteResendPrompt({
        failedInspectTaskId: args.failedInspectTaskId,
        sceneName,
        routeFileName,
        execTimeForUav: local?.execTimeForUav || 'now',
        sourceLocalTaskId: local?.id ?? null,
      })
      setInspectCmdError('无人机未找到航线文件')
    }

    const handleMsg = (msg: {
      type?: string
      ok?: boolean
      error?: string
      data?: unknown
    }) => {
        if (msg.type === 'command_ack' && msg.data && typeof msg.data === 'object') {
          const data = msg.data as {
            serialNumber?: string
            ip?: string
            port?: string
            cmdType?: string
            taskId?: string | null
            ok?: boolean
            reason?: string | null
          }
          if (!matchesUavSerial(data, uav.serialNumber) && !(data.ip === uav.ip && String(data.port ?? '') === String(uav.port)))
            return
          if (data.cmdType === 'cmd_inspect' && data.ok === false && typeof data.taskId === 'string') {
            const wireId = data.taskId
            pendingInspectFailuresRef.current.set(wireId, { reason: data.reason })
            setTasks((prev) =>
              prev.map((t) => {
                if (t.inspectTaskId === wireId && isInspectExecutingStatus(t.status)) {
                  return { ...t, status: 'failed' as const }
                }
                // HTTP 尚未写入 inspectTaskId：挂到当前下发中的卡片
                if (
                  !t.inspectTaskId &&
                  inspectSendingTaskIdRef.current === t.id &&
                  (t.status === 'queued' || isInspectExecutingStatus(t.status))
                ) {
                  return { ...t, inspectTaskId: wireId, status: 'failed' as const }
                }
                return t
              }),
            )
            setInspectSendingTaskId(null)
            setFlightCmdPending(null)
            clearInspectLiveExecutionLayers()
            if (data.reason === 'route_not_found' || data.reason === 'trajectory_not_found') {
              openRouteResendPrompt({
                failedInspectTaskId: wireId,
              })
            } else {
              setInspectCmdError(data.reason || '巡检任务失败')
            }
          }
        }
        if (msg.type === 'inspect_result' && msg.data) {
          const data = msg.data as {
            serialNumber?: string
            ip?: string
            taskId?: string
            process?: string
            timestamp?: string
          }
          if (!matchesUavSerial(data, uav.serialNumber) && data.ip !== uav.ip) return
          const wireId = data.taskId
          if (typeof wireId !== 'string' || !wireId) return
          const resultStatus = taskStatusFromResultProcess(data.process)
          if (resultStatus) {
            setTasks((prev) =>
              prev.map((t) =>
                t.inspectTaskId === wireId && isInspectExecutingStatus(t.status) ? { ...t, status: resultStatus } : t,
              ),
            )
            clearInspectLiveExecutionLayers()
          }
        }
        if (msg.type === 'inspect_task_status' && msg.data) {
          const data = msg.data as {
            serialNumber?: string
            ip?: string
            port?: string
            inspectTaskId?: string
            taskId?: string
            status?: unknown
            scene_name?: string
            route_name?: string
            failure?: { code?: string | null; message?: string | null } | null
          }
          if (!matchesUavSerial(data, uav.serialNumber) && !(data.ip === uav.ip && String(data.port ?? '') === String(uav.port)))
            return
          const wireId = typeof data.inspectTaskId === 'string' ? data.inspectTaskId : data.taskId
          const status = parseTaskStatus(data.status)
          if (!wireId || !status) return
          setTasks((prev) => {
            const matched = prev.some((t) => t.inspectTaskId === wireId)
            if (status === 'failed' && !matched) {
              pendingInspectFailuresRef.current.set(wireId, {
                reason: data.failure?.code || data.failure?.message || null,
              })
            } else if (matched && isInspectTerminalStatus(status)) {
              pendingInspectFailuresRef.current.delete(wireId)
            }
            return prev.map((t) => (t.inspectTaskId === wireId ? { ...t, status } : t))
          })
          if (status === 'failed') {
            const failCode = data.failure?.code || ''
            const failMsg = data.failure?.message || ''
            if (
              failCode === 'route_not_found' ||
              failMsg === 'route_not_found' ||
              failCode === 'trajectory_not_found' ||
              failMsg === 'trajectory_not_found'
            ) {
              openRouteResendPrompt({
                failedInspectTaskId: wireId,
                sceneName: data.scene_name,
                routeFileName: data.route_name,
              })
            } else {
              setInspectCmdError(data.failure?.message || data.failure?.code || '巡检任务失败')
            }
            setInspectSendingTaskId(null)
            setFlightCmdPending(null)
            clearInspectLiveExecutionLayers()
          }
          if (status === 'active') {
            setInspectSendingTaskId(null)
          }
          if (status === 'ending') {
            setFlightCmdPending(null)
            clearInspectLiveExecutionLayers()
          }
          if (status === 'succeeded' || status === 'cancelled') {
            setInspectSendingTaskId(null)
            setFlightCmdPending(null)
            clearInspectLiveExecutionLayers()
          }
        }
    }

    const offAny = ws.subscribeAny((msg) => handleMsg(msg))

    return () => {
      offAny()
    }
  }, [uav, ws, clearInspectLiveExecutionLayers])

// 点云预览下采样
  useEffect(() => {
    if (!uav) return
    setServerHistoryError(null)
    const ac = new AbortController()
    void listInspectTasks({ ip: uav.ip, port: String(uav.port) }, { limit: 200, signal: ac.signal })
      .then((rows) => setServerHistory(rows))
      .catch(() => setServerHistoryError('服务端任务历史加载失败'))
    return () => ac.abort()
  }, [uav])

  useEffect(() => {
    if (!uav) return
    getUavDetail({ ip: uav.ip, port: String(uav.port) })
      .then((d) => {
        if (d.status) setUavStatus(d.status)
      })
      .catch(() => {})
  }, [uav, setUavStatus])

  useEffect(() => {
    if (!uav || !followingRunningTask || !runningTask?.inspectTaskId) return
    const ac = new AbortController()
    void getTaskVideoStreamUrl({ ip: uav.ip, port: String(uav.port) }, runningTask.inspectTaskId, { signal: ac.signal })
      .then((url) => {
        if (ac.signal.aborted) return
        if (url) setVideoWsUrl(url)
      })
      .catch(() => {})
    return () => ac.abort()
  }, [uav, followingRunningTask, runningTask?.inspectTaskId, setVideoWsUrl])

  /** 按需从IndexedDB 加载任务点云（仅用户预览或恢复执行中任务时触发） */
  const ensureTaskPcdLoaded = useCallback(
    async (task: Pick<InspectTask, 'id' | 'sceneName' | 'pcdLastModified' | 'pcdFile'>) => {
      if (!uav || task.pcdFile) return
      const file = await loadInspectTaskPcdFile(uav, task.id, task.sceneName, task.pcdLastModified)
      if (!file) return
      setTasks((prev) => prev.map((t) => (t.id === task.id && !t.pcdFile ? { ...t, pcdFile: file } : t)))
    },
    [uav],
  )

  /** 按UAV 从IndexedDB 恢复任务列表（返回UAV 再进入仍可看到任务卡片；预览区默认空白） */
  useEffect(() => {
    if (!uav) {
      setPersistHydrated(false)
      return
    }
    setPersistHydrated(false)
    setTasks([])
    setDraft(null)
    setPickedPcd(null)
    setPickedRoute(null)
    setDraftNotice(null)
    setCanvasBinding({ type: 'draft' })
    let cancelled = false
    void loadInspectSnapshot(uav, { loadPcd: false }).then((snap) => {
      if (cancelled) return
      if (snap && snap.tasks.length > 0) {
        setTasks(snap.tasks as InspectTask[])
        const running = snap.tasks.find((t) => isInspectExecutingStatus(t.status))
        if (running) {
          setCanvasBinding({ type: 'task', taskId: running.id })
          if (!running.pcdFile) {
            void loadInspectTaskPcdFile(uav, running.id, running.sceneName, running.pcdLastModified).then((file) => {
              if (cancelled || !file) return
              setTasks((prev) => prev.map((t) => (t.id === running.id && !t.pcdFile ? { ...t, pcdFile: file } : t)))
            })
          }
        }
      }
      setPersistHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [uav])

  /**
   * 持久化恢复后：若列表里仍有「执行中」，向服务端查询对应 task 的 resultProcess / status，
   * 以修正刷新/重进后状态滞后（含 ACK 失败无 inspect_result 的情况）。
   * 不把 tasks 列入依赖：仅在 persistHydrated 变为 true 当次渲染的快照上请求一次，避免随 tasks 抖动重复拉取。
   */
  useEffect(() => {
    if (!uav || !persistHydrated) return
    const running = tasks.filter((t) => isInspectExecutingStatus(t.status))
    if (running.length === 0) return
    const ac = new AbortController()
    void listInspectTasks({ ip: uav.ip, port: String(uav.port) }, { signal: ac.signal })
      .then((rows) => {
        const results = Object.fromEntries(
          rows
            .filter((r) => running.some((t) => t.inspectTaskId === r.inspectTaskId))
            .map((r) => [r.inspectTaskId, { process: r.resultProcess, status: r.status }]),
        )
        setTasks((prev) => {
          let clearLive = false
          const next = prev.map((t) => {
            if (!isInspectExecutingStatus(t.status)) return t
            const r = results[t.inspectTaskId]
            if (!r) return t
            const resultStatus = taskStatusFromResultProcess(r.process)
            if (resultStatus) {
              clearLive = true
              return { ...t, status: resultStatus }
            }
            const serverStatus = parseTaskStatus(r.status)
            if (serverStatus && isInspectTerminalStatus(serverStatus)) {
              clearLive = true
              return { ...t, status: serverStatus }
            }
            return t
          })
          if (clearLive) queueMicrotask(() => clearInspectLiveExecutionLayers())
          return next
        })
      })
      .catch(() => {})
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 见上方注释：对账只用 hydrate 当帧的tasks
  }, [uav, persistHydrated, clearInspectLiveExecutionLayers])

  /** 任务列表或画布绑定变化后写入 IndexedDB（按 ip:port 分桶）*/
  useEffect(() => {
    if (!uav || !persistHydrated) return
    const timer = window.setTimeout(() => {
      void saveInspectSnapshot(uav, tasks, canvasBinding).catch(() => {})
    }, 450)
    return () => window.clearTimeout(timer)
  }, [uav, tasks, canvasBinding, persistHydrated])

  /** 无人机回报未找到航线时，询问是否补发航线并重新下发巡检 */
  useEffect(() => {
    if (canvasBinding.type !== 'task') return
    const task = tasks.find((t) => t.id === canvasBinding.taskId)
    if (!task || !isInspectTaskCanvasPreviewable(task.status)) {
      setCanvasBinding({ type: 'draft' })
    }
  }, [canvasBinding, tasks])

  const fitCameraToSceneContentNow = useCallback(() => {
    const camera = cameraRef.current
    const controls = controlsRef.current
    if (!camera || !controls) return
    fitCameraToSceneContent({
      camera,
      controls,
      objects: [pointCloudGroupRef.current, routeGroupRef.current],
      distanceMultiplier: 1.6,
    })
  }, [])

  const loadPcdIntoScene = useCallback(async (file: File | null): Promise<void> => {
    const decoder = pcdDecoderRef.current
    const pcgroup = pointCloudGroupRef.current
    if (!decoder || !pcgroup) throw new Error('三维场景尚未就绪')
    if (!file) throw new Error('pcd_missing')

    clearGroupChildren(pcgroup)
    const buffer = await file.arrayBuffer()
    const points = await decoder.decodePoints(buffer, { rotateToThreeYUp: true, color: false })
    const sourceGeometry = points.geometry as THREE.BufferGeometry
    const decimatedGeometry = decimatePointGeometry(sourceGeometry, PCD_PREVIEW_KEEP_RATIO)
    decimatedGeometry.deleteAttribute('color')
    points.geometry = decimatedGeometry
    if (decimatedGeometry !== sourceGeometry) {
      sourceGeometry.dispose()
    }
    const mat = points.material
    if (Array.isArray(mat)) {
      mat.forEach((m) => {
        if (m instanceof THREE.PointsMaterial) {
          m.vertexColors = false
          m.color.set(0xffffff)
        }
      })
    } else if (mat instanceof THREE.PointsMaterial) {
      mat.vertexColors = false
      mat.color.set(0xffffff)
    }
    pcgroup.add(points)
  }, [])

  const rebuildRouteOverlay = useCallback(
    async (
      waypoints: RouteWaypointWire[],
      opts?: { routeFileName?: string; sceneKey?: string | null },
    ) => {
      let trajectory: TrajectoryCoefficientsPreview | null = null
      if (opts?.routeFileName) {
        try {
          trajectory = await fetchLibraryTrajectoryByRouteName({
            routeName: opts.routeFileName,
            sceneKey: opts.sceneKey,
          })
        } catch {
          trajectory = null
        }
      }
      buildRouteOverlay({
        group: routeGroupRef.current,
        waypoints,
        trajectory,
        options: { dashed: true },
      })
    },
    [],
  )

  /** 按canvasBinding 同步点云+航线（不因任务状态字段变化而重复加载） */
  useEffect(() => {
    if (!sceneReady) return

    let cancelled = false
    setSceneSyncPending(true)

    const run = async () => {
      clearIncrementalPointcloudLayer()

      if (canvasBinding.type === 'draft') {
        const pcdFile = pickedPcd
        if (!pcdFile) {
          loadedDraftPcdKeyRef.current = ''
          clearGroupChildren(pointCloudGroupRef.current)
          clearGroupChildren(routeGroupRef.current)
          return
        }
        const pcdKey = `${pcdFile.name}:${pcdFile.lastModified}:r${previewRefreshToken}`
        const pcdChanged = loadedDraftPcdKeyRef.current !== pcdKey
        try {
          if (pcdChanged) {
            await loadPcdIntoScene(pcdFile)
            if (cancelled) return
            loadedDraftPcdKeyRef.current = pcdKey
          }
          if (draft?.waypoints?.length) {
            await rebuildRouteOverlay(draft.waypoints, {
              routeFileName: draft.routeFileName,
              sceneKey: sceneKeyFromPcdName(draft.pcdFile.name),
            })
          } else {
            clearGroupChildren(routeGroupRef.current)
          }
          if (pcdChanged || (draft?.waypoints?.length ?? 0) > 0) {
            fitCameraToSceneContentNow()
          }
        } catch {
          if (!cancelled) {
            loadedDraftPcdKeyRef.current = ''
            clearGroupChildren(pointCloudGroupRef.current)
            clearGroupChildren(routeGroupRef.current)
          }
        }
        return
      }

      const task = tasks.find((t) => t.id === canvasBinding.taskId)
      if (!task || task.kind === 'outdoor') {
        clearGroupChildren(pointCloudGroupRef.current)
        clearGroupChildren(routeGroupRef.current)
        return
      }
      const taskSceneKey = inspectSceneNameForWire(task.sceneName) || task.sceneName
      try {
        await loadPcdIntoScene(task.pcdFile)
        if (cancelled) return
        await rebuildRouteOverlay(task.waypoints, {
          routeFileName: task.routeFileName,
          sceneKey: taskSceneKey,
        })
        fitCameraToSceneContentNow()
      } catch {
        if (cancelled) return
        // 仅点云缺失时：不清空航线叠加（便于用户先看到路径信息）
        if (task.pcdFile == null) {
          clearGroupChildren(pointCloudGroupRef.current)
          clearGroupChildren(routeGroupRef.current)
          await rebuildRouteOverlay(task.waypoints, {
            routeFileName: task.routeFileName,
            sceneKey: taskSceneKey,
          })
        } else {
          clearGroupChildren(pointCloudGroupRef.current)
          clearGroupChildren(routeGroupRef.current)
        }
      }
    }

    run().finally(() => {
      if (!cancelled) setSceneSyncPending(false)
    })

    return () => {
      cancelled = true
    }
    // 仅 sceneSourceKey：绑定/点云/航线/手动刷新变化时同步；tasks 状态更新不改变 key
    // eslint-disable-next-line react-hooks/exhaustive-deps -- canvasBinding/draft/tasks 由sceneSourceKey 派生
  }, [sceneReady, sceneSourceKey, loadPcdIntoScene, rebuildRouteOverlay, fitCameraToSceneContentNow])

  /** 仅在与画布绑定的任务为running 时绘制实时机位（与航点坐标约定一致：three 为x, z, y）*/
  useEffect(() => {
    const live = liveGroupRef.current
    if (!live || !sceneReady) return

    const shouldShow =
      canvasBinding.type === 'task' &&
      (() => {
        const task = tasks.find((t) => t.id === canvasBinding.taskId)
        return !!task && isInspectExecutingStatus(task.status) && !!robotPosition
      })()

    if (!shouldShow || !robotPosition) {
      droneMarkerRef.current?.dispose()
      droneMarkerRef.current = null
      return
    }

    const pos = robotPosition.pos
    let marker = droneMarkerRef.current
    if (!marker) {
      marker = createDroneMarker()
      droneMarkerRef.current = marker
      live.add(marker.root)
    }
    setDroneMarkerPosition(marker.root, pos, robotPosition.quat)
  }, [robotPosition, canvasBinding, tasks, sceneReady])

  /** Solid line: actual UAV path while the bound inspect task is in flight. */
  useEffect(() => {
    const handle = flightTrailHandleRef.current
    if (!handle || !sceneReady) return

    const executingTask =
      canvasBinding.type === 'task'
        ? tasks.find((t) => t.id === canvasBinding.taskId && isInspectExecutingStatus(t.status))
        : undefined
    const trailId = executingTask?.inspectTaskId || executingTask?.id || null
    if (!trailId) {
      handle.reset()
      flightTrailTaskIdRef.current = null
      return
    }
    if (flightTrailTaskIdRef.current !== trailId) {
      handle.reset()
      flightTrailTaskIdRef.current = trailId
    }
    if (robotPosition?.pos) handle.appendProtocolPos(robotPosition.pos)
  }, [robotPosition, canvasBinding, tasks, sceneReady])

  /** 点云 + 航线均选定后解析航线并写入草稿；点云加载由 sceneSourceKey 的 effect 负责 */
  useEffect(() => {
    if (!pickedPcd || !pickedRoute) {
      setSceneLoadPending(false)
      return
    }

    const gen = ++draftLoadGenRef.current
    let cancelled = false
    setSceneLoadPending(true)
    setSceneLoadError(null)

    ;(async () => {
      try {
        const text = await pickedRoute.text()
        let waypoints: RouteWaypointWire[]
        let routeSceneKey = ''
        try {
          const parsedRoute = parseRouteJson(text)
          waypoints = parsedRoute.waypoints
          routeSceneKey = parsedRoute.scene.sceneKey
        } catch (e) {
          const code = e instanceof Error ? e.message : ''
          if (code === 'route_json_invalid') throw new Error('航线文件不是合法 JSON')
          if (code === 'route_schema_invalid') {
            throw new Error('航线文件格式无效：需要包含scene 绑定信息与waypoints 数组')
          }
          throw e
        }
        if (waypoints.length === 0) {
          throw new Error('航线中没有任何航点')
        }
        const currentSceneKey = pickedPcd ? sceneKeyFromPcdName(pickedPcd.name) : null
        if (!currentSceneKey || routeSceneKey !== currentSceneKey) {
          throw new Error('航线与当前点云场景不匹配，请选择同场景绑定的航线')
        }
        if (cancelled) return

        setDraft({
          pcdFile: pickedPcd,
          waypoints,
          routeFileName: pickedRoute.name,
        })

        if (canvasBinding.type === 'task') {
          setDraftNotice('草稿已更新。当前预览区仍显示任务视图，任务结束或移除后会自动回到草稿视图。')
        }
      } catch (err) {
        if (cancelled) return
        const raw = err instanceof Error ? err.message : String(err)
        const msg =
          raw === 'pcd_load_failed' || /pcd|PCD|parse/i.test(raw)
            ? '点云/航线处理失败：请确认航线为合法 JSON，点云为有效 .pcd'
            : raw || '加载失败'
        setSceneLoadError(msg)
        setDraft(null)
      } finally {
        if (!cancelled && draftLoadGenRef.current === gen) setSceneLoadPending(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [pickedPcd, pickedRoute, canvasBinding.type])

  const submitDraftToQueue = () => {
    if (!draft) return
    const execDate =
      parseDateHourMinuteToLocalDate(
        execDateInput,
        clampHour24(Number(execHourInput.trim() === '' ? 0 : execHourInput)),
        clampMinute60(Number(execMinuteInput.trim() === '' ? 0 : execMinuteInput)),
      ) ?? new Date()
    const execTimeForUav = formatExecTimeForUav(execDate)
    const id = newTaskId()
    const title = draft.routeFileName.replace(/\.(route\.)?json$/i, '') || `巡检任务 ${tasks.length + 1}`
    setTasks((prev) => [
      ...prev,
      {
        id,
        inspectTaskId: '',
        title,
        status: 'queued',
        createdAt: Date.now(),
        kind: 'indoor',
        pcdFile: draft.pcdFile,
        pcdLastModified: draft.pcdFile.lastModified,
        waypoints: draft.waypoints.map((w) => ({ ...w })),
        sceneName: inspectSceneNameForWire(draft.pcdFile.name) || draft.pcdFile.name,
        routeFileName: draft.routeFileName,
        execTimeForUav,
      },
    ])
    setDraft(null)
    setPickedPcd(null)
    setPickedRoute(null)
    setDraftNotice(null)
    const runningId = runningTask?.id
    setCanvasBinding((prev) => {
      if (prev.type === 'task' && runningId && prev.taskId === runningId) {
        return prev
      }
      return { type: 'task', taskId: id }
    })
  }

  const inspectErrorMessage = (code: string) => {
    const map: Record<string, string> = {
      missing_fields: '参数不完整',
      'ip, port are required': '参数不完整',
      invalid_taskId: '任务 ID 格式无效',
      'uav not connected': '无人机未连接',
      uav_not_connected: '无人机未连接',
      mission_scene_unavailable: '该场景未从无人机同步，请先在 UAV 页面执行「同步场景」',
      send_failed: '发送到无人机失败',
      route_not_found: '资源库中未找到该航线，请重新上传后再试',
      route_push_failed: '航线补发失败',
      route_save_failed: '无人机保存航线失败',
      trajectory_not_found: '资源库或无人机中缺少该航线的轨迹文件',
      trajectory_push_failed: '轨迹补发失败',
      trajectory_save_failed: '无人机保存轨迹失败',
      invalid_trajectory: '轨迹文件无效',
      invalid_route: '航线文件无效',
      ack_timeout: '等待无人机确认超时',
      invalid_route_taskId: '航线补发返回的任务ID 无效',
      invalid_trajectory_taskId: '轨迹补发返回的任务 ID 无效',
      unknown: '请求失败',
    }
    return map[code] || code
  }

  const dismissRouteResendPrompt = () => {
    if (routeResendBusy) return
    setRouteResendPrompt(null)
  }

  /** 巡检任务下发：仅 ready 允许 */
  const inspectDisabledReason = getUavTaskDisabledReason(robotState, 'inspect')
  /** 返航/降落：与建图同约束（unready 禁用；manual/auto 可用） */
  const controlDisabledReason = getUavTaskDisabledReason(robotState, 'mapping')

  /** 航线补发：先 route_file ACK，再 POST /uav/inspect（Server 生成新 TASK_INSPECT_*） */
  const confirmRouteAndInspectResend = async () => {
    if (!uav || !routeResendPrompt) return
    if (inspectDisabledReason) {
      setInspectCmdError(inspectDisabledReason)
      return
    }
    if (tasks.some((t) => isInspectExecutingStatus(t.status))) {
      setInspectCmdError('无人机未找到航线文件')
      return
    }

    const prompt = routeResendPrompt
    const source = prompt.sourceLocalTaskId
      ? tasks.find((t) => t.id === prompt.sourceLocalTaskId)
      : null

    setRouteResendBusy(true)
    setInspectCmdError(null)
    const ackWait = beginWsCommandAckWait(ws.subscribeAny, ROUTE_FILE_ACK_WAIT_MS)
    try {
      const { taskId: routeTaskId } = await pushRouteFile({
        ip: uav.ip,
        port: String(uav.port),
        route_name: prompt.routeFileName,
        scene_name: prompt.sceneName || undefined,
      })

      const routeAck = await ackWait.wait(
        (data) =>
          data.cmdType === 'route_file' &&
          data.taskId === routeTaskId &&
          (matchesUavSerial(data, uav.serialNumber) ||
            (data.ip === uav.ip && String(data.port ?? '') === String(uav.port))),
      )
      if (!routeAck.ok) {
        throw new Error(routeAck.reason || 'route_save_failed')
      }
      ackWait.cancel()

      const trajectoryAckWait = beginWsCommandAckWait(
        ws.subscribeAny,
        TRAJECTORY_FILE_ACK_WAIT_MS,
      )
      try {
        const { taskId: trajectoryTaskId } = await pushTrajectoryFile({
          ip: uav.ip,
          port: String(uav.port),
          route_name: prompt.routeFileName,
          scene_name: prompt.sceneName || undefined,
        })
        const trajectoryAck = await trajectoryAckWait.wait(
          (data) =>
            data.cmdType === 'trajectory_file' &&
            data.taskId === trajectoryTaskId &&
            (matchesUavSerial(data, uav.serialNumber) ||
              (data.ip === uav.ip && String(data.port ?? '') === String(uav.port))),
        )
        if (!trajectoryAck.ok) {
          throw new Error(trajectoryAck.reason || 'trajectory_save_failed')
        }
      } finally {
        trajectoryAckWait.cancel()
      }

      const id = newTaskId()
      const title =
        prompt.routeFileName.replace(/\.(route\.)?json$/i, '') || `巡检任务 ${tasks.length + 1}`
      const nextTask: InspectTask = {
        id,
        inspectTaskId: '',
        title: `${title}（重发）`,
        status: 'queued',
        createdAt: Date.now(),
        pcdFile: source?.pcdFile ?? null,
        pcdLastModified: source?.pcdLastModified ?? 0,
        waypoints: source?.waypoints?.map((w) => ({ ...w })) ?? [],
        sceneName: prompt.sceneName || source?.sceneName || '',
        routeFileName: prompt.routeFileName,
        execTimeForUav: prompt.execTimeForUav || source?.execTimeForUav || 'now',
      }

      setTasks((prev) => [...prev, nextTask])
      setRouteResendPrompt(null)

      setInspectSendingTaskId(id)
      setVideoWsUrl(null)
      try {
        const { taskId: wireTaskId } = await createInspectTask({
          ip: uav.ip,
          port: String(uav.port),
          scene_name: inspectSceneNameForWire(nextTask.sceneName) || nextTask.sceneName,
          route_name: nextTask.routeFileName,
          exec_time: nextTask.execTimeForUav,
        })
        const pendingFail = pendingInspectFailuresRef.current.get(wireTaskId)
        if (pendingFail) pendingInspectFailuresRef.current.delete(wireTaskId)
        setTasks((prev) =>
          prev.map((t) =>
            t.id === id && t.status === 'queued'
              ? {
                  ...t,
                  inspectTaskId: wireTaskId,
                  status: pendingFail ? ('failed' as const) : ('sent' as const),
                }
              : t,
          ),
        )
        if (pendingFail) {
          clearInspectLiveExecutionLayers()
          if (
            (pendingFail.reason === 'route_not_found' ||
              pendingFail.reason === 'trajectory_not_found') &&
            nextTask.routeFileName
          ) {
            if (!routeResendPromptedRef.current.has(wireTaskId)) {
              routeResendPromptedRef.current.add(wireTaskId)
              setRouteResendPrompt({
                failedInspectTaskId: wireTaskId,
                sceneName: nextTask.sceneName,
                routeFileName: nextTask.routeFileName,
                execTimeForUav: nextTask.execTimeForUav,
                sourceLocalTaskId: id,
              })
              setInspectCmdError('无人机未找到航线文件')
            }
          } else if (pendingFail.reason) {
            setInspectCmdError(pendingFail.reason)
          }
        }
        setCanvasBinding({ type: 'task', taskId: id })
      } catch (e) {
        const code = e instanceof Error ? e.message : 'unknown'
        setInspectCmdError(inspectErrorMessage(code))
        setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, status: 'failed' as const } : t)))
      } finally {
        setInspectSendingTaskId(null)
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : 'unknown'
      setInspectCmdError(inspectErrorMessage(code))
    } finally {
      ackWait.cancel()
      setRouteResendBusy(false)
    }
  }

  const requestStartTask = (taskId: string) => {
    if (inspectDisabledReason) {
      setInspectCmdError(inspectDisabledReason)
      return
    }
    if (tasks.some((t) => isInspectExecutingStatus(t.status)) || inspectSendingTaskId !== null) return
    const task = tasks.find((t) => t.id === taskId)
    if (!task || task.status !== 'queued') return
    setStartConfirmTaskId(taskId)
  }

  const startTask = async (taskId: string) => {
    if (!uav) return
    if (inspectDisabledReason) {
      setInspectCmdError(inspectDisabledReason)
      return
    }
    if (tasks.some((t) => isInspectExecutingStatus(t.status))) return
    const task = tasks.find((t) => t.id === taskId)
    if (!task || task.status !== 'queued') return

    setInspectCmdError(null)
    setInspectSendingTaskId(taskId)
    setVideoWsUrl(null)
    try {
      if (!task.pcdFile) {
        await ensureTaskPcdLoaded(task)
      }
      try {
        const { taskId: wireTaskId } = await createInspectTask({
        ip: uav.ip,
        port: String(uav.port),
        scene_name: inspectSceneNameForWire(task.sceneName) || task.sceneName,
        route_name: task.routeFileName,
        exec_time: task.execTimeForUav,
        })
        const pendingFail = pendingInspectFailuresRef.current.get(wireTaskId)
        if (pendingFail) pendingInspectFailuresRef.current.delete(wireTaskId)
        setTasks((prev) =>
          prev.map((t) =>
            t.id === taskId && t.status === 'queued'
              ? {
                  ...t,
                  inspectTaskId: wireTaskId,
                  status: pendingFail ? ('failed' as const) : ('sent' as const),
                }
              : t,
          ),
        )
        if (pendingFail) {
          clearInspectLiveExecutionLayers()
          if (
            (pendingFail.reason === 'route_not_found' ||
              pendingFail.reason === 'trajectory_not_found') &&
            task.routeFileName
          ) {
            if (!routeResendPromptedRef.current.has(wireTaskId)) {
              routeResendPromptedRef.current.add(wireTaskId)
              setRouteResendPrompt({
                failedInspectTaskId: wireTaskId,
                sceneName: task.sceneName,
                routeFileName: task.routeFileName,
                execTimeForUav: task.execTimeForUav,
                sourceLocalTaskId: taskId,
              })
              setInspectCmdError('无人机未找到航线文件')
            }
          } else if (pendingFail.reason) {
            setInspectCmdError(pendingFail.reason)
          }
        }
      } catch (e) {
        const code = e instanceof Error ? e.message : 'unknown'
        throw new Error(inspectErrorMessage(code))
      }

      setCanvasBinding({ type: 'task', taskId })
    } catch (e) {
      setInspectCmdError(e instanceof Error ? e.message : '巡检指令下发失败')
    } finally {
      setInspectSendingTaskId(null)
    }
  }

  const confirmStartTakeoff = () => {
    const taskId = startConfirmTaskId
    if (!taskId) return
    setStartConfirmTaskId(null)
    void startTask(taskId)
  }

  /** 服务端经 UAV WebSocket 下发 cmd_return；ACK 成功后由 inspect_task_status 进入 ending，本地不乐观改状态 */
  const sendReturnForRunningTask = async (taskId: string) => {
    if (!uav) return
    if (controlDisabledReason) {
      setInspectCmdError(controlDisabledReason)
      return
    }
    if (!tasks.some((t) => t.id === taskId && isInspectExecutingStatus(t.status))) return
    setInspectCmdError(null)
    setFlightCmdPending({ taskId, kind: 'return' })
    const ackWait = beginWsCommandAckWait(ws.subscribeAny, FLIGHT_CMD_ACK_WAIT_MS)
    try {
      const { taskId: returnTaskId } = await commandReturn({ ip: uav.ip, port: String(uav.port) }).catch((e) => {
        const code = e instanceof Error ? e.message : 'unknown'
        throw new Error(inspectErrorMessage(code))
      })
      const ack = await ackWait.wait(
        (data) =>
          data.cmdType === 'cmd_return' &&
          data.taskId === returnTaskId &&
          (matchesUavSerial(data, uav.serialNumber) ||
            (data.ip === uav.ip && String(data.port ?? '') === String(uav.port))),
      )
      if (!ack.ok) {
        throw new Error(ack.reason || '无人机拒绝返航')
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : 'unknown'
      setInspectCmdError(inspectErrorMessage(code))
    } finally {
      ackWait.cancel()
      setFlightCmdPending(null)
    }
  }

  /** 服务端经 UAV WebSocket 下发 cmd_land；ACK 成功后由 inspect_task_status 进入 ending，本地不乐观改状态 */
  const sendLandForRunningTask = async (taskId: string) => {
    if (!uav) return
    if (controlDisabledReason) {
      setInspectCmdError(controlDisabledReason)
      return
    }
    if (!tasks.some((t) => t.id === taskId && isInspectExecutingStatus(t.status))) return
    setInspectCmdError(null)
    setFlightCmdPending({ taskId, kind: 'land' })
    const ackWait = beginWsCommandAckWait(ws.subscribeAny, FLIGHT_CMD_ACK_WAIT_MS)
    try {
      const { taskId: landTaskId } = await commandLand({ ip: uav.ip, port: String(uav.port) }).catch((e) => {
        const code = e instanceof Error ? e.message : 'unknown'
        throw new Error(inspectErrorMessage(code))
      })
      const ack = await ackWait.wait(
        (data) =>
          data.cmdType === 'cmd_land' &&
          data.taskId === landTaskId &&
          (matchesUavSerial(data, uav.serialNumber) ||
            (data.ip === uav.ip && String(data.port ?? '') === String(uav.port))),
      )
      if (!ack.ok) {
        throw new Error(ack.reason || '无人机拒绝降落')
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : 'unknown'
      setInspectCmdError(inspectErrorMessage(code))
    } finally {
      ackWait.cancel()
      setFlightCmdPending(null)
    }
  }

  /** 移除待执行 / 已完成 / 失败 / 已取消 任务（不请求 UAV）；画布若正绑定该任务会自动回到草稿视图 */
  const removeDeletableTask = (taskId: string) => {
    if (inspectSendingTaskId === taskId) return
    const task = tasks.find((t) => t.id === taskId)
    if (!task) return
    const deletable: InspectTaskLocalStatus[] = ['queued', 'succeeded', 'failed', 'cancelled']
    if (!deletable.includes(task.status)) return
    setTasks((prev) => prev.filter((t) => t.id !== taskId))
  }

  const refreshPreviewArea = () => {
    setCanvasBinding({ type: 'draft' })
    clearInspectLiveExecutionLayers()
    setVideoWsUrl(null)
    setSceneResetToken((n) => n + 1)
    setPreviewRefreshToken((n) => n + 1)
    setDraftNotice(null)
  }

  const previewTask = (taskId: string) => {
    const task = tasks.find((t) => t.id === taskId)
    setCanvasBinding({ type: 'task', taskId })
    setDraftNotice(null)
    if (task) void ensureTaskPcdLoaded(task)
  }

  const previewKind = inspectCanvasPreviewKind({
    bindingType: canvasBinding.type,
    followingRunningTask,
    hasDraft: !!draft,
    hasPickedPcd: !!pickedPcd,
  })
  const headerMissionText = robotState ? robotState.mission_state : '--'
  const headerPositionText = robotPosition
    ? `${robotPosition.pos[0].toFixed(2)}, ${robotPosition.pos[1].toFixed(2)}, ${robotPosition.pos[2].toFixed(2)}`
    : '--'
  const headerLocModeText = robotState ? robotState.loc_mode : '--'
  const headerFlightStatusText = robotState?.flight_mode ?? '--'
  const headerVelocityText = robotPosition
    ? `${robotPosition.vel[0].toFixed(2)}, ${robotPosition.vel[1].toFixed(2)}, ${robotPosition.vel[2].toFixed(2)}`
    : '--'

  const runningTasks = tasks.filter((t) => isInspectExecutingStatus(t.status))
  const queuedTasks = tasks.filter((t) => t.status === 'queued')
  const flightSafetyDisabled =
    !runningTask || flightCmdPending !== null || runningTask.status === 'ending' || !!controlDisabledReason
  const startTaskDisabled = !!runningTask || inspectSendingTaskId !== null || !!inspectDisabledReason

  const renderTaskCard = (t: InspectTask) => {
    const isBound = canvasBinding.type === 'task' && canvasBinding.taskId === t.id
    const isExecuting = isInspectExecutingStatus(t.status)
    const isSending = inspectSendingTaskId === t.id
    return (
      <li
        key={t.id}
        className={`inspect-task-row${isBound ? ' is-preview' : ''}${isExecuting ? ' is-executing' : ''}${isSending ? ' is-busy' : ''}`}
        data-task-status={t.status}
        data-preview={isBound ? 'true' : 'false'}
        aria-busy={isSending || undefined}
      >
        <div className="inspect-task-row-main">
          <span className="inspect-task-title" title={t.title}>
            {t.title}
          </span>
          <div className="inspect-task-row-flags">
            {isBound && (
              <UiStatusBadge tone="running" withDot={false} className="inspect-task-flag">
                当前预览
              </UiStatusBadge>
            )}
            {isSending && (
              <UiStatusBadge tone="running" className="inspect-task-flag">
                下发中
              </UiStatusBadge>
            )}
            <UiStatusBadge tone={inspectTaskStatusTone(t.status)}>{inspectTaskStatusLabel(t.status)}</UiStatusBadge>
          </div>
        </div>
        <dl className="inspect-task-meta">
          <div className="inspect-task-meta-primary">
            <div>
              <dt>场景</dt>
              <dd title={t.sceneName}>{t.sceneName || '—'}</dd>
            </div>
            <div>
              <dt>航线</dt>
              <dd title={t.routeFileName}>{t.routeFileName || '—'}</dd>
            </div>
          </div>
          <div className="inspect-task-meta-secondary">
            <div>
              <dt>计划时间</dt>
              <dd>{formatInspectMetaDateTime(t.execTimeForUav)}</dd>
            </div>
            <div>
              <dt>创建时间</dt>
              <dd>{formatInspectMetaDateTime(t.createdAt)}</dd>
            </div>
            <div>
              <dt>服务器任务编号</dt>
              <dd className="inspect-task-wire-id">{t.inspectTaskId || '—'}</dd>
            </div>
          </div>
          {isExecuting && robotState && (
            <p className="inspect-task-live">UAV 工作状态（实时）：{formatInspectTelemetryText(robotState.mission_state)}</p>
          )}
        </dl>
        <div className="inspect-task-actions">
          {t.kind === 'outdoor' ? (
            <UiToolbarButton
              className="ui-control ui-control--text inspect-task-action"
              onClick={() => {
                if (!uav) return
                navigate(uavHref('/outdoor-inspect', uav), { state: { uav, focusTaskId: t.id } })
              }}
            >
              室外巡检页
            </UiToolbarButton>
          ) : (
            <UiToolbarButton className="ui-control ui-control--text inspect-task-action" onClick={() => previewTask(t.id)}>
              预览
            </UiToolbarButton>
          )}
          {t.kind === 'outdoor' && t.status === 'queued' && (
            <UiToolbarButton
              className="ui-control ui-control--danger-soft inspect-task-action"
              onClick={() => removeDeletableTask(t.id)}
            >
              从列表移除
            </UiToolbarButton>
          )}
          {t.kind !== 'outdoor' && t.status === 'queued' && (
            <>
              <UiToolbarButton
                className="ui-control ui-control--primary inspect-task-action"
                onClick={() => requestStartTask(t.id)}
                disabled={startTaskDisabled}
                title={inspectDisabledReason ?? undefined}
              >
                {isSending ? '下发中…' : '开始执行'}
              </UiToolbarButton>
              <UiToolbarButton
                className="ui-control ui-control--danger-soft inspect-task-action"
                disabled={isSending}
                onClick={() => removeDeletableTask(t.id)}
              >
                从列表移除
              </UiToolbarButton>
            </>
          )}
          {isInspectTerminalStatus(t.status) && (
            <UiToolbarButton
              className="ui-control ui-control--danger-soft inspect-task-action"
              onClick={() => removeDeletableTask(t.id)}
            >
              从列表移除
            </UiToolbarButton>
          )}
        </div>
      </li>
    )
  }

  if (!uav) {
    return (
      <AppShell className="ui-v2 inspect-page app-shell--centered app-shell--scrollable-sm">
        <UiPageHeader
          title="巡检任务"
          description="配置巡检草稿、管理本地队列，并跟随当前 UAV 的执行状态。"
          actions={
            <button type="button" className="ui-control ui-control--secondary inspect-back-btn" onClick={() => navigate('/')}>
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
    <AppShell className="ui-v2 inspect-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        className="inspect-page-header"
        title="巡检任务"
        description={`${uav.id} · ${uav.ip}:${uav.port} · 当前 UAV 实时遥测与巡检任务控制`}
        actions={
          <>
            <UiStatusBadge tone={inspectUavConnectionTone(uavStatus)} title="无人机连接状态">
              {inspectUavConnectionLabel(uavStatus)}
            </UiStatusBadge>
            <UiBatteryBadge battery={robotState?.battery} />
            <button
              type="button"
              className="ui-control ui-control--secondary inspect-back-btn"
              onClick={() => navigate(uavHref('/uav', uav), { state: { uav } })}
            >
              返回 UAV 页面
            </button>
          </>
        }
      />

      <section className="inspect-telemetry" aria-label="当前 UAV 实时信息">
        <ul className="inspect-telemetry-strip">
          <li className="inspect-telemetry-cell">
            <span className="inspect-telemetry-label">工作状态</span>
            <span className="inspect-telemetry-value" title={headerMissionText}>
              {formatInspectTelemetryText(headerMissionText)}
            </span>
          </li>
          <li className="inspect-telemetry-cell">
            <span className="inspect-telemetry-label">飞行状态</span>
            <span className="inspect-telemetry-value" title={headerFlightStatusText}>
              {formatInspectTelemetryText(headerFlightStatusText)}
            </span>
          </li>
          <li className="inspect-telemetry-cell">
            <span className="inspect-telemetry-label">定位模式</span>
            <span className="inspect-telemetry-value" title={headerLocModeText}>
              {formatInspectTelemetryText(headerLocModeText)}
            </span>
          </li>
          <li className="inspect-telemetry-cell inspect-telemetry-cell--wide">
            <span className="inspect-telemetry-label">位置</span>
            <span className="inspect-telemetry-value inspect-mono" title={headerPositionText}>
              {headerPositionText}
            </span>
          </li>
          <li className="inspect-telemetry-cell inspect-telemetry-cell--wide">
            <span className="inspect-telemetry-label">速度</span>
            <span className="inspect-telemetry-value inspect-mono" title={headerVelocityText}>
              {headerVelocityText}
            </span>
          </li>
        </ul>
      </section>

      <SplitWorkbench className="inspect-main-workbench split-workbench--canvas-inspector" keepRow>
        <MainCanvasPane
          className={`inspect-left inspect-left--inverted-canvas ${
            followingRunningTask ? (viewFocus === 'video' ? 'is-video-focused' : 'is-map-focused') : ''
          }`}
        >
          <div
            className={`inspect-view-layer inspect-map-layer ${followingRunningTask && viewFocus === 'video' ? 'is-pip' : 'is-primary'}`}
            onClick={followingRunningTask && viewFocus === 'video' ? () => setViewFocus('map') : undefined}
            onKeyDown={
              followingRunningTask && viewFocus === 'video'
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setViewFocus('map')
                    }
                  }
                : undefined
            }
            role={followingRunningTask && viewFocus === 'video' ? 'button' : undefined}
            tabIndex={followingRunningTask && viewFocus === 'video' ? 0 : undefined}
            aria-label={followingRunningTask && viewFocus === 'video' ? '展开点云视图' : undefined}
          >
            <div ref={containerRef} className="inspect-canvas" />
            {canvasBinding.type === 'task' &&
              tasks.find((task) => task.id === canvasBinding.taskId)?.kind === 'outdoor' && (
                <p className="inspect-outdoor-banner">室外任务的地图在室外巡检页。返航和降落仍可在本页操作。</p>
              )}
            {followingRunningTask && viewFocus === 'video' && (
              <span className="inspect-view-pip-hint">点击展开点云</span>
            )}
          </div>
          {followingRunningTask && (
            <UiVideoPlaceholder
              wrapperClassName={`inspect-video-wrapper inspect-view-layer ${viewFocus === 'video' ? 'is-primary' : 'is-pip'}`}
              videoRef={videoRef}
              infraredVideoRef={infraredVideoRef}
              camera={camera}
              onCameraChange={setCamera}
              videoClassName="inspect-video-canvas"
              showPlaceholder={videoStreamPlaceholder(streamStatus, !!videoWsUrl).show}
              placeholderClassName="inspect-video-placeholder"
              placeholderText={videoStreamPlaceholder(streamStatus, !!videoWsUrl).text}
              onWrapperClick={viewFocus === 'map' ? () => setViewFocus('video') : undefined}
              wrapperAriaLabel={viewFocus === 'map' ? '展开视频视图' : undefined}
            />
          )}

          {previewKind === 'draft_empty' && !sceneSyncPending && (
            <UiEmptyState
              overlay
              subtle
              className="inspect-canvas-empty"
              title="尚未选择预览对象"
              description="在右侧选择场景与航线以预览新任务草稿，或打开队列中的任务快照。"
            />
          )}

          <div
            className={`inspect-canvas-chrome ${followingRunningTask ? 'has-video' : ''} ${
              followingRunningTask ? (viewFocus === 'video' ? 'is-video-focused' : 'is-map-focused') : ''
            }`}
            data-view-focus={followingRunningTask ? viewFocus : undefined}
            data-preview-kind={previewKind}
            data-following-running={followingRunningTask ? 'true' : 'false'}
          >
            {sceneSyncPending && <UiStatusBadge tone="running">场景同步中…</UiStatusBadge>}
            {followingRunningTask && (
              <div className="inspect-path-legend" role="note">
                <span className="inspect-path-legend-item inspect-path-legend-item--planned">既定航线</span>
                <span className="inspect-path-legend-item inspect-path-legend-item--actual">实际飞行</span>
              </div>
            )}
            {followingRunningTask && (
              <UiToolbarButton
                className="ui-control ui-control--secondary inspect-view-mode-btn"
                onClick={() => setCameraControlMode((m) => (m === 'manual' ? 'follow' : 'manual'))}
              >
                视角：{cameraControlMode === 'manual' ? '鼠标操纵' : '视角跟随'}
              </UiToolbarButton>
            )}
            <UiInlineNotice
              open={!!draftNotice}
              rootClassName="inspect-draft-notice"
              message={draftNotice}
              dismissClassName="ui-control ui-control--text inspect-draft-notice-dismiss"
              onDismiss={() => setDraftNotice(null)}
            />
          </div>
        </MainCanvasPane>

        <SidePanelPane className="inspect-right">
          <ScrollRegion className="inspect-right-scroll">
            <UiTextAlert open={!!inspectCmdError} className="inspect-cmd-error">
              {inspectCmdError}
            </UiTextAlert>

            <UiPanel className="inspect-exec-panel" title="当前执行任务">
              {runningTasks.length === 0 ? (
                <p className="inspect-hint">从待执行队列启动任务后，状态与安全操作会出现在这里。</p>
              ) : (
                <ul className="inspect-task-list">{runningTasks.map(renderTaskCard)}</ul>
              )}

              <div className="inspect-ops-divider" role="separator" aria-label="飞行安全操作" />
              <div className="inspect-ops-group inspect-ops-group--flight" role="group" aria-label="飞行安全操作">
                <p className="inspect-ops-group-label">飞行安全</p>
                <UiToolbarButton
                  className="ui-control ui-control--secondary inspect-op-btn"
                  disabled={flightSafetyDisabled}
                  title={controlDisabledReason ?? (!runningTask ? '没有正在执行的巡检任务' : undefined)}
                  onClick={() => {
                    if (!runningTask) return
                    void sendReturnForRunningTask(runningTask.id)
                  }}
                >
                  {flightCmdPending?.kind === 'return' ? '返航中…' : '返航'}
                </UiToolbarButton>
                <UiToolbarButton
                  className="ui-control ui-control--danger-soft inspect-op-btn inspect-op-btn--land"
                  disabled={flightSafetyDisabled}
                  title={controlDisabledReason ?? (!runningTask ? '没有正在执行的巡检任务' : undefined)}
                  onClick={() => {
                    if (!runningTask) return
                    void sendLandForRunningTask(runningTask.id)
                  }}
                >
                  {flightCmdPending?.kind === 'land' ? '降落中…' : '降落'}
                </UiToolbarButton>
                {controlDisabledReason && (
                  <p className="inspect-ops-disabled-reason" role="status">
                    {controlDisabledReason}
                  </p>
                )}
              </div>
            </UiPanel>

            <UiPanel
              className="inspect-composer-card"
              title="新任务配置"
              actions={
                <UiToolbarButton className="ui-control ui-control--text inspect-refresh-btn" onClick={refreshPreviewArea}>
                  刷新预览
                </UiToolbarButton>
              }
            >
              <MissionScenePicker
                layout="inspect"
                label="点云场景"
                labelAddon={<SceneRoleBadge role="mission" size="sm" />}
                disabled={!sceneReady || sceneLoadPending}
                value={pickedPcd}
                onChange={(f) => {
                  setPickedPcd(f)
                  setPickedRoute(null)
                  setDraft(null)
                  setSceneLoadError(null)
                }}
                onSceneSelect={setMissionScene}
              />
              <LibrarySourcePicker
                layout="inspect"
                label="航线文件"
                libraryOnly
                showUploadButton={false}
                routeTypeFilter="local"
                disabled={!sceneReady || sceneLoadPending || !pickedPcd}
                routeSceneKey={pickedPcdSceneKey}
                value={pickedRoute}
                onChange={(f) => {
                  setPickedRoute(f)
                  setSceneLoadError(null)
                }}
              />

              <UiTextAlert open={!!sceneLoadError} className="inspect-config-error">
                {sceneLoadError}
              </UiTextAlert>
              {sceneLoadPending && (
                <p className="inspect-hint" role="status">
                  正在解析航线并准备预览…
                </p>
              )}

              <div className="inspect-field">
                <span className="inspect-label">计划执行时间（0:00–23:59，24 小时制）</span>
                <div className="inspect-exec-datetime-row">
                  <input
                    type="date"
                    className="inspect-datetime-input inspect-date-input"
                    value={execDateInput}
                    onChange={(e) => setExecDateInput(e.target.value)}
                    aria-label="执行日期"
                  />
                  <div className="inspect-24h-time" role="group" aria-label="执行时刻 00:00–23:59">
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      className="inspect-datetime-input inspect-hour-input"
                      value={execHourInput}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^\d]/g, '').slice(0, 2)
                        setExecHourInput(raw)
                      }}
                      onBlur={(e) => {
                        const raw = e.target.value.trim()
                        const n = raw === '' ? 0 : clampHour24(Number(raw))
                        setExecHourInput(String(n).padStart(2, '0'))
                      }}
                      aria-label="时（0–23）"
                    />
                    <span className="inspect-24h-sep" aria-hidden>
                      :
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      className="inspect-datetime-input inspect-minute-input"
                      value={execMinuteInput}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^\d]/g, '').slice(0, 2)
                        setExecMinuteInput(raw)
                      }}
                      onBlur={(e) => {
                        const raw = e.target.value.trim()
                        const n = raw === '' ? 0 : clampMinute60(Number(raw))
                        setExecMinuteInput(String(n).padStart(2, '0'))
                      }}
                      aria-label="分（0–59）"
                    />
                  </div>
                </div>
              </div>

              <UiToolbarButton
                className="ui-control ui-control--secondary inspect-queue-btn"
                onClick={submitDraftToQueue}
                disabled={!draft}
              >
                加入队列
              </UiToolbarButton>
              {!draft && (
                <p className="inspect-hint">
                  {pickedPcd
                    ? '点云已加载，请选择航线；解析成功后可加入队列，不会开始执行。'
                    : '请先选择点云场景，再选择航线文件。加入队列不会开始执行。'}
                </p>
              )}
            </UiPanel>

            <UiPanel className="inspect-queue-panel" title="待执行队列" meta={String(queuedTasks.length)}>
              {inspectDisabledReason && (
                <p className="inspect-ops-disabled-reason" role="status">
                  {inspectDisabledReason}
                </p>
              )}
              {queuedTasks.length === 0 ? (
                <p className="inspect-queue-empty" role="status">
                  配置新任务并加入队列后，可在此预览或开始执行。
                </p>
              ) : (
                <ul className="inspect-task-list">{queuedTasks.map(renderTaskCard)}</ul>
              )}
            </UiPanel>

            {SHOW_SERVER_HISTORY_PANEL && (
              <UiPanel className="inspect-server-history-panel" title="服务端任务历史（审计/多端同步）">
                {serverHistoryError ? (
                  <p className="inspect-task-empty">{serverHistoryError}</p>
                ) : serverHistory.length === 0 ? (
                  <p className="inspect-task-empty">暂无记录</p>
                ) : (
                  <ul className="inspect-task-list">
                    {serverHistory.slice(0, 20).map((t) => {
                      const historyStatus = parseTaskStatus(t.status) ?? 'queued'
                      return (
                        <li key={t.inspectTaskId} className="inspect-task-row">
                          <div className="inspect-task-row-main">
                            <span className="inspect-task-title">{t.route_name || t.inspectTaskId}</span>
                            <UiStatusBadge tone={inspectTaskStatusTone(historyStatus)}>
                              {inspectTaskStatusLabel(historyStatus)}
                            </UiStatusBadge>
                          </div>
                          <div className="inspect-task-meta">
                            创建：{formatInspectMetaDateTime(t.createdAt)}
                            <br />
                            场景：{t.scene_name || '-'}
                            <br />
                            航线：{t.route_name || '-'}
                            <br />
                            计划：{formatInspectMetaDateTime(t.exec_time)}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </UiPanel>
            )}
          </ScrollRegion>
        </SidePanelPane>
      </SplitWorkbench>

      <UiModal
        open={!!startConfirmTaskId}
        backdropClassName="inspect-modal-backdrop"
        panelClassName="inspect-modal"
        role="dialog"
        ariaModal
        aria-labelledby="inspect-start-confirm-title"
        onBackdropClick={() => setStartConfirmTaskId(null)}
      >
        <h3 className="inspect-modal-title" id="inspect-start-confirm-title">
          确认起飞
        </h3>
        <p className="inspect-modal-hint">
          {`请人工确认当前无人机位于【${formatInspectSceneLabel(
            tasks.find((t) => t.id === startConfirmTaskId)?.sceneName,
          )}】，与航线所属场景一致，并确认无人机放置在航线起点处。点击起飞即视为已确认。`}
        </p>
        <div className="inspect-modal-actions">
          <button
            type="button"
            className="ui-control ui-control--secondary inspect-modal-btn"
            onClick={() => setStartConfirmTaskId(null)}
          >
            取消
          </button>
          <button
            type="button"
            className="ui-control ui-control--primary inspect-modal-btn"
            onClick={confirmStartTakeoff}
            disabled={startTaskDisabled}
            title={inspectDisabledReason ?? undefined}
          >
            起飞
          </button>
        </div>
      </UiModal>

      <UiModal
        open={!!routeResendPrompt}
        backdropClassName="inspect-modal-backdrop"
        panelClassName="inspect-modal"
        role="dialog"
        ariaModal
        aria-labelledby="inspect-resend-title"
        onBackdropClick={dismissRouteResendPrompt}
      >
        <h3 className="inspect-modal-title" id="inspect-resend-title">
          未找到航线文件
        </h3>
        <p className="inspect-modal-hint">
          无人机侧未找到航线文件
          {routeResendPrompt ? `「${routeResendPrompt.routeFileName}」` : ''}
          。是否重新发送航线并再次下发巡检任务？
        </p>
        <div className="inspect-modal-actions">
          <button
            type="button"
            className="ui-control ui-control--secondary inspect-modal-btn"
            onClick={dismissRouteResendPrompt}
            disabled={routeResendBusy}
          >
            取消
          </button>
          <button
            type="button"
            className="ui-control ui-control--primary inspect-modal-btn"
            onClick={() => void confirmRouteAndInspectResend()}
            disabled={routeResendBusy || !!inspectDisabledReason}
            title={inspectDisabledReason ?? undefined}
          >
            {routeResendBusy ? '重发中…' : '重新发送'}
          </button>
        </div>
      </UiModal>
    </AppShell>
  )
}

export default InspectPage
