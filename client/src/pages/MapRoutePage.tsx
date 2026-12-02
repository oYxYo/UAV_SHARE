import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { createSceneOrbitControls, detachOrbitControlsPointerGuards } from '../three/orbitControlsSetup'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useNavigate } from 'react-router-dom'
import './MapRoutePage.css'
import {
  uploadPreviewScenePcd,
  deleteScene,
  fetchScenePcdFile,
  getCurrentSceneRefine,
  getSceneMappingVideoUrl,
  getSceneRefine,
  listScenes,
  startSceneRefine,
  type SceneDeleteMode,
  type SceneRefineBackup,
  type SceneSummary,
} from '../api/scenes'
import { deleteLibraryAsset, fetchLibraryAssetBlob, fetchLibraryAssetTrajectory, fetchLibraryTrajectoryByRouteName, listLibraryAssets, type LibraryAsset } from '../api/libraryAssets'
import { commitRouteTrajectory, previewRouteTrajectory, type TrajectoryCoefficientsPreview } from '../api/trajectory'
import { SCENE_UI_TEXT, sceneRolesFromSummary, pickScenePcdRole } from '../scene/sceneRoleUi'
import { SceneRoleBadgeGroup } from '../components/SceneRoleBadge'
import {
  UiCanvasToolbar,
  UiEmptyState,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiStatusBadge,
  UiTextAlert,
} from '../components/ui'
import { RecordedCameraVideo } from '../components/ui/RecordedCameraVideo'
import type { VideoCamera } from '../hooks/useVideoStream'
import { AppShell, MainCanvasPane, ScrollRegion, SidePanelPane, SplitWorkbench } from '../components/layout'
import { useWs } from '../ws/WsProvider'
import type { RobotPositionWire, RobotStateWire } from '../types/robot'
import { getUavDetail } from '../api/uav'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { uavHref } from '../storage/selectedUav'
import { usePcdBinaryDecoder } from '../hooks/usePcdBinaryDecoder'
import { clearGroupChildren } from '../three/dispose'
import { fitCameraToSceneContent } from '../three/cameraFit'
import { decimatePointGeometry } from '../pointcloud/decimate'
import { POINT_CLOUD_POINT_SIZE } from '../pointcloud/pointStyle'
import type { RouteWaypointWire } from '../route/types'
import { buildRouteOverlay } from '../three/routeOverlay'
import { normalizeSceneKey, parseRouteJson } from '../route/parse'
import { useUavTelemetry } from '../hooks/useUavTelemetry'
import { formatBytes } from '../utils/formatBytes'

type RobotState = Pick<
  RobotStateWire,
  'ip' | 'battery' | 'loc_mode' | 'flight_mode' | 'mission_state' | 'in_record' | 'in_mapping' | 'timestamp'
>

type RobotPosition = Pick<RobotPositionWire, 'ip' | 'pos' | 'quat' | 'vel' | 'timestamp'>

const formatTime = (t: number) => {
  try {
    return new Date(t).toLocaleString()
  } catch {
    return '—'
  }
}

function mappingVideoEntryTitle(scene: SceneSummary): string {
  const visible = Boolean(scene.mappingVideo?.available)
  const infrared = Boolean(scene.mappingInfraredVideo?.available)
  if (visible && infrared) return '回放建图录制（可见光、红外）'
  if (visible) return '回放建图录制（可见光）'
  if (infrared) return '回放建图录制（红外）'
  return '暂无建图录制'
}

/** Format trajectory `totalDuration` (seconds) for the route catalog. */
export function formatRouteDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainder = seconds % 60
  if (hours > 0) {
    return minutes > 0 ? `${hours} 时 ${minutes} 分` : `${hours} 时`
  }
  if (minutes > 0) {
    const secs = Math.round(remainder)
    return secs > 0 ? `${minutes} 分 ${secs} 秒` : `${minutes} 分`
  }
  const rounded = Math.round(seconds * 10) / 10
  return Number.isInteger(rounded) ? `${rounded} 秒` : `${rounded.toFixed(1)} 秒`
}

const displaySceneName = (name: string) => name.replace(/\.pcd$/i, '')
const displayRouteName = (name: string) => name.replace(/\.route\.json$/i, '')

const uploadErrorText = (code: string) => {
  const m: Record<string, string> = {
    expected_pcd: '请上传 .pcd 文件',
    expected_json: '请上传 .json 航线文件',
    invalid_route_schema: '航线 JSON 缺少 scene/waypoints 绑定信息',
    missing_scene_binding: '航线缺少 scene 绑定信息',
    invalid_route_json_content: '航线 JSON 内容无效',
    invalid_kind: '类型无效',
    no_file: '未选择文件',
    upload_failed: '上传失败',
    mission_scene_unavailable: '该航线绑定的任务点云不可用',
    trajectory_exe_missing: '轨迹优化工具不可用',
    trajectory_timeout: '轨迹优化超时',
    map_too_large: '场景范围过大，无法生成轨迹',
    corridor_failed: '无法生成安全走廊，请调整航点',
    optimization_failed: '轨迹优化失败，请调整航点',
    invalid_route_yaw: '航点 yaw 须在 -180～180 之间',
    expected_route_json: '请上传 .route.json 航线文件',
    mission_scene_changed: '优化期间任务点云发生变化，请重新上传',
    route_asset_exists: '同名航线快照已存在',
  }
  return m[code] || code
}

const catalogDeleteErrorText = (code: string) => {
  const m: Record<string, string> = {
    route_in_use: '该航线正被未完成的巡检任务使用，请待任务结束后再删除。',
    not_found: '资源不存在或已被删除',
    delete_failed: '删除失败，请稍后重试',
  }
  return m[code] || '删除失败，请稍后重试'
}

export function refineDoneText(displayName: string, backup?: SceneRefineBackup | null): string {
  const base = `「${displaySceneName(displayName)}」优化完成，结果已写入 refined。`
  if (backup?.reachable && (backup.action === 'added' || backup.action === 'updated')) {
    return `${base}已将优化点云、校验文件和 vynor 备份到无人机。`
  }
  if (backup?.reachable && backup.action === 'skipped') {
    return `${base}无人机上已是同一份优化点云。`
  }
  if (backup?.error === 'network_unreachable' || backup?.error === 'scene_folder_missing') {
    return `${base}网络文件夹不可达，未备份到无人机。`
  }
  if (backup?.error) {
    return `${base}备份到无人机失败。`
  }
  return base
}

const refineErrorText = (code: string) => {
  const m: Record<string, string> = {
    mission_pcd_missing: '该场景没有任务点云',
    refine_input_missing: '场景目录中没有 metadatas，请先在同步场景中同步该文件夹。',
    refine_tool_missing: '未找到点云优化程序',
    refine_busy: '已有场景正在优化，请稍后再试',
    refine_timeout: '点云优化超时',
    invalid_input: '建图原始观测不符合优化程序要求',
    optimization_failed: '点云优化失败',
    output_failed: '优化结果写出失败',
    invalid_request: '优化请求无效',
    invalid_arguments: '优化请求无效',
    refine_failed: '点云优化失败，请稍后重试',
  }
  return m[code] || '点云优化失败，请稍后重试'
}

function triggerBrowserDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
const sceneKeyFromPcdName = (fileName: string) =>
  fileName
    .replace(/\.pcd$/i, '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
    .replace(/^_+|_+$/g, '') || null

const MapRoutePage = () => {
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
  const pcdDecoderRef = usePcdBinaryDecoder()
  const animationFrameRef = useRef(0)

  const fullPcdGeometryRef = useRef<THREE.BufferGeometry | null>(null)
  const pcdMaterialRef = useRef<THREE.Material | THREE.Material[] | null>(null)
  const loadedPcdKeyRef = useRef('')

  const batchImportRef = useRef<HTMLInputElement | null>(null)

  const [sceneReady, setSceneReady] = useState(false)
  const { robotState, robotPosition, uavStatus, setUavStatus } = useUavTelemetry(
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    ws,
  )

  const [previewPcd, setPreviewPcd] = useState<File | null>(null)
  const [previewRoute, setPreviewRoute] = useState<File | null>(null)
  const [routeWaypoints, setRouteWaypoints] = useState<RouteWaypointWire[] | null>(null)
  const [routeTrajectory, setRouteTrajectory] = useState<TrajectoryCoefficientsPreview | null>(null)
  const [decimateRatio, setDecimateRatio] = useState(1)
  const [pcdLoadError, setPcdLoadError] = useState<string | null>(null)
  const [routeLoadError, setRouteLoadError] = useState<string | null>(null)
  const [sceneBusy, setSceneBusy] = useState(false)

  const [sceneCatalog, setSceneCatalog] = useState<SceneSummary[]>([])
  const [routeCatalog, setRouteCatalog] = useState<LibraryAsset[]>([])
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogLoadError, setCatalogLoadError] = useState<string | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchMessage, setBatchMessage] = useState<string | null>(null)
  const [deletingAssetId, setDeletingAssetId] = useState<string | null>(null)
  const [exportingAssetId, setExportingAssetId] = useState<string | null>(null)
  const [catalogActionError, setCatalogActionError] = useState<string | null>(null)
  const [refineMessage, setRefineMessage] = useState<string | null>(null)
  const [refiningSceneKey, setRefiningSceneKey] = useState<string | null>(null)
  const [refinePhase, setRefinePhase] = useState<string | null>(null)
  const refinePollRef = useRef<number | null>(null)
  const [sceneDeleteTarget, setSceneDeleteTarget] = useState<SceneSummary | null>(null)
  const [sceneDeleteMode, setSceneDeleteMode] = useState<SceneDeleteMode>('preview')
  const [sceneDeleteBusy, setSceneDeleteBusy] = useState(false)
  const [sceneDeleteError, setSceneDeleteError] = useState<string | null>(null)
  const [previewingPcdSceneKey, setPreviewingPcdSceneKey] = useState<string | null>(null)
  const [scenePreviewBusyKey, setScenePreviewBusyKey] = useState<string | null>(null)
  const [previewingRouteAssetId, setPreviewingRouteAssetId] = useState<string | null>(null)
  const [routeCatalogPreviewBusyId, setRouteCatalogPreviewBusyId] = useState<string | null>(null)
  const [playingMappingVideoSceneKey, setPlayingMappingVideoSceneKey] = useState<string | null>(null)
  const [mappingVideoMissing, setMappingVideoMissing] = useState(false)
  const [mappingInfraredMissing, setMappingInfraredMissing] = useState(false)
  const [mappingVideoCamera, setMappingVideoCamera] = useState<VideoCamera>('visible')
  const [mappingVideoLoadToken, setMappingVideoLoadToken] = useState(0)
  const previewPcdSceneKey = previewingPcdSceneKey ?? (previewPcd ? sceneKeyFromPcdName(previewPcd.name) : null)

  const playingMappingVideoScene = useMemo(
    () => sceneCatalog.find((s) => s.sceneKey === playingMappingVideoSceneKey) ?? null,
    [sceneCatalog, playingMappingVideoSceneKey],
  )

  const mappingVideoUrl = useMemo(() => {
    if (!playingMappingVideoSceneKey) return null
    return getSceneMappingVideoUrl(playingMappingVideoSceneKey, 'visible')
  }, [playingMappingVideoSceneKey])

  const mappingInfraredVideoUrl = useMemo(() => {
    if (!playingMappingVideoSceneKey) return null
    return getSceneMappingVideoUrl(playingMappingVideoSceneKey, 'infrared')
  }, [playingMappingVideoSceneKey])

  const activeMappingRecording =
    mappingVideoCamera === 'infrared'
      ? playingMappingVideoScene?.mappingInfraredVideo
      : playingMappingVideoScene?.mappingVideo

  const visibleRouteCatalog = useMemo(() => {
    if (!previewPcdSceneKey) return routeCatalog
    return routeCatalog.filter((a) => normalizeSceneKey(a.sceneKey || '') === previewPcdSceneKey)
  }, [routeCatalog, previewPcdSceneKey])

  const refreshCatalog = useCallback(async () => {
    setCatalogLoading(true)
    setCatalogLoadError(null)
    try {
      const [scenes, routes] = await Promise.all([listScenes('all'), listLibraryAssets()])
      setSceneCatalog(scenes)
      setRouteCatalog(routes)
    } catch (e) {
      setCatalogLoadError(e instanceof Error ? e.message : '资源库加载失败')
    } finally {
      setCatalogLoading(false)
    }
  }, [])

  const stopRefinePoll = useCallback(() => {
    if (refinePollRef.current != null) {
      window.clearInterval(refinePollRef.current)
      refinePollRef.current = null
    }
  }, [])

  const watchRefineJob = useCallback(
    (sceneKey: string, displayName: string) => {
      stopRefinePoll()
      setRefiningSceneKey(sceneKey)
      const tick = async () => {
        try {
          const job = await getSceneRefine(sceneKey)
          if (job.status === 'running') {
            setRefinePhase(job.phase || null)
            return
          }
          stopRefinePoll()
          setRefiningSceneKey(null)
          setRefinePhase(null)
          if (job.status === 'succeeded') {
            setCatalogActionError(null)
            setRefineMessage(refineDoneText(displayName, job.backup))
            await refreshCatalog()
          } else {
            setRefineMessage(null)
            setCatalogActionError(refineErrorText(job.error || 'refine_failed'))
          }
        } catch (e) {
          stopRefinePoll()
          setRefiningSceneKey(null)
          setRefinePhase(null)
          setRefineMessage(null)
          setCatalogActionError(refineErrorText(e instanceof Error ? e.message : 'refine_failed'))
        }
      }
      void tick()
      refinePollRef.current = window.setInterval(() => {
        void tick()
      }, 2000)
    },
    [refreshCatalog, stopRefinePoll],
  )

  useEffect(() => {
    let cancelled = false
    void getCurrentSceneRefine()
      .then((job) => {
        if (cancelled || !job || job.status !== 'running') return
        watchRefineJob(job.sceneKey, job.sceneKey)
      })
      .catch(() => {})
    return () => {
      cancelled = true
      stopRefinePoll()
    }
  }, [stopRefinePoll, watchRefineJob])

  const handleRefineScene = useCallback(
    async (scene: SceneSummary) => {
      if (!scene.metadatas?.available || refiningSceneKey) return
      setRefineMessage(null)
      setCatalogActionError(null)
      setRefinePhase(null)
      setRefiningSceneKey(scene.sceneKey)
      try {
        await startSceneRefine(scene.sceneKey, uav?.ip)
        watchRefineJob(scene.sceneKey, scene.displayName)
      } catch (e) {
        setRefiningSceneKey(null)
        setRefinePhase(null)
        setCatalogActionError(refineErrorText(e instanceof Error ? e.message : 'refine_failed'))
      }
    },
    [refiningSceneKey, uav, watchRefineJob],
  )

  useEffect(() => {
    void refreshCatalog()
  }, [refreshCatalog])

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
    camera.position.set(0, 120, 120)
    camera.lookAt(0, 0, 0)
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
      fullPcdGeometryRef.current?.dispose()
      fullPcdGeometryRef.current = null
      loadedPcdKeyRef.current = ''
      clearGroupChildren(pointCloudGroupRef.current)
      clearGroupChildren(routeGroupRef.current)
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement)
      }
      renderer.dispose()
      sceneRef.current = null
      cameraRef.current = null
      controlsRef.current = null
      rendererRef.current = null
      pointCloudGroupRef.current = null
      routeGroupRef.current = null
      setSceneReady(false)
    }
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
    setPreviewRoute(null)
    setPreviewingRouteAssetId(null)
    setRouteLoadError(null)
  }, [previewPcdSceneKey])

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

  const rebuildRouteOverlay = useCallback(
    (waypoints: RouteWaypointWire[], trajectory?: TrajectoryCoefficientsPreview | null) => {
      buildRouteOverlay({ group: routeGroupRef.current, waypoints, trajectory })
    },
    [],
  )

  const rebuildDecimatedPcd = useCallback(() => {
    const pcgroup = pointCloudGroupRef.current
    const full = fullPcdGeometryRef.current
    if (!pcgroup || !full) return

    clearGroupChildren(pcgroup)
    const decimated = decimatePointGeometry(full, decimateRatio)
    const mat0 = pcdMaterialRef.current
    let mat: THREE.Material
    if (Array.isArray(mat0)) {
      mat = mat0[0].clone()
    } else if (mat0) {
      mat = mat0.clone()
    } else {
      mat = new THREE.PointsMaterial({ size: POINT_CLOUD_POINT_SIZE, color: 0x9ca3af })
    }
    if (mat instanceof THREE.PointsMaterial && decimated.getAttribute('color')) {
      mat.vertexColors = true
    }
    const pts = new THREE.Points(decimated, mat)
    pts.rotation.x = -Math.PI / 2
    pcgroup.add(pts)
    fitCameraToSceneContentNow()
  }, [decimateRatio, fitCameraToSceneContentNow])

  useEffect(() => {
    if (!sceneReady || !uav) return

    if (!previewPcd) {
      loadedPcdKeyRef.current = ''
      fullPcdGeometryRef.current?.dispose()
      fullPcdGeometryRef.current = null
      pcdMaterialRef.current = null
      clearGroupChildren(pointCloudGroupRef.current)
      setPcdLoadError(null)
      return
    }

    const key = `${previewPcd.name}:${previewPcd.size}:${previewPcd.lastModified}`

    if (loadedPcdKeyRef.current === key && fullPcdGeometryRef.current) {
      rebuildDecimatedPcd()
      return
    }

    let cancelled = false
    setSceneBusy(true)
    setPcdLoadError(null)

    const decoder = pcdDecoderRef.current
    const pcgroup = pointCloudGroupRef.current
    if (!decoder || !pcgroup) {
      setSceneBusy(false)
      return
    }

    loadedPcdKeyRef.current = ''
    fullPcdGeometryRef.current?.dispose()
    fullPcdGeometryRef.current = null
    pcdMaterialRef.current = null
    clearGroupChildren(pcgroup)

    void (async () => {
      try {
        const buffer = await previewPcd.arrayBuffer()
        if (cancelled) return
        const geometry = await decoder.decodeDownsampledGeometry(buffer, { color: true, outliers: 'sample' })
        if (cancelled) {
          geometry.dispose?.()
          return
        }
        fullPcdGeometryRef.current = geometry
        pcdMaterialRef.current = new THREE.PointsMaterial({
          size: POINT_CLOUD_POINT_SIZE,
          color: 0x9ca3af,
          vertexColors: !!geometry.getAttribute('color'),
        })
        loadedPcdKeyRef.current = key
        rebuildDecimatedPcd()
      } catch {
        if (!cancelled) {
          setPcdLoadError('无法加载该 .pcd 文件')
          loadedPcdKeyRef.current = ''
          fullPcdGeometryRef.current?.dispose()
          fullPcdGeometryRef.current = null
        }
      } finally {
        if (!cancelled) setSceneBusy(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [sceneReady, uav, previewPcd, rebuildDecimatedPcd])

  useEffect(() => {
    if (!previewRoute) {
      setRouteWaypoints(null)
      setRouteTrajectory(null)
      clearGroupChildren(routeGroupRef.current)
      return
    }

    let cancelled = false
    ;(async () => {
      try {
        const text = await previewRoute.text()
        const data = parseRouteJson(text)
        if (cancelled) return
        setRouteWaypoints(data.waypoints as RouteWaypointWire[])

        let trajectory: TrajectoryCoefficientsPreview | null = null
        try {
          if (previewingRouteAssetId) {
            trajectory = await fetchLibraryAssetTrajectory(previewingRouteAssetId)
          }
          if (!trajectory) {
            trajectory = await fetchLibraryTrajectoryByRouteName({
              routeName: previewRoute.name,
              sceneKey: data.scene.sceneKey,
            })
          }
        } catch {
          trajectory = null
        }
        if (cancelled) return
        setRouteTrajectory(trajectory)
      } catch {
        if (!cancelled) {
          setRouteWaypoints(null)
          setRouteTrajectory(null)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [previewRoute, previewingRouteAssetId])

  useEffect(() => {
    if (!sceneReady) return
    if (!routeWaypoints?.length) {
      clearGroupChildren(routeGroupRef.current)
      return
    }
    rebuildRouteOverlay(routeWaypoints, routeTrajectory)
    fitCameraToSceneContentNow()
  }, [sceneReady, routeWaypoints, routeTrajectory, rebuildRouteOverlay, fitCameraToSceneContentNow])

  const bindingLabel =
    previewPcd || previewRoute
      ? `点云：${previewPcd?.name ?? '—'} · 航线：${previewRoute?.name ?? '—'}`
      : '在下方场景列表中点「查看」预览点云与航线'

  const handleClearCanvas = useCallback(() => {
    if (!previewPcd && !previewRoute) return
    setPreviewPcd(null)
    setPreviewRoute(null)
    setRouteWaypoints(null)
    setRouteTrajectory(null)
    setPreviewingPcdSceneKey(null)
    setPreviewingRouteAssetId(null)
    setPcdLoadError(null)
    setRouteLoadError(null)

    const camera = cameraRef.current
    const controls = controlsRef.current
    if (camera && controls) {
      camera.position.set(0, 120, 120)
      controls.target.set(0, 0, 0)
      camera.lookAt(0, 0, 0)
      controls.update()
    }
  }, [previewPcd, previewRoute])

  const uploadFilesSequentially = async (files: FileList | File[]) => {
    const arr = Array.from(files)
    let ok = 0
    const failed: string[] = []
    for (const f of arr) {
      const lower = f.name.toLowerCase()
      try {
        if (lower.endsWith('.pcd')) {
          const sceneKey = sceneKeyFromPcdName(f.name)
          if (!sceneKey) {
            failed.push(`${f.name}（无法从文件名推断场景名）`)
            continue
          }
          await uploadPreviewScenePcd(sceneKey, f)
          ok++
        } else if (lower.endsWith('.route.json')) {
          const preview = await previewRouteTrajectory(f)
          if (!preview.collisionFree) {
            const count = preview.summary?.collisionIntervalCount ?? preview.collisionIntervals.length
            failed.push(`${f.name}（检测到 ${count} 处碰撞风险，请在画航线页修改航点）`)
            continue
          }
          const accepted = window.confirm(
            `航线「${f.name}」轨迹优化完成且未发现碰撞风险，是否确认保存到资源库？`,
          )
          if (!accepted) {
            failed.push(`${f.name}（用户取消保存）`)
            continue
          }
          await commitRouteTrajectory(preview.jobId)
          ok++
        } else if (lower.endsWith('.json')) {
          failed.push(`${f.name}（请上传以 .route.json 结尾的航线文件）`)
        }
      } catch (e) {
        const code = e instanceof Error ? e.message : 'upload_failed'
        failed.push(`${f.name}（${uploadErrorText(code)}）`)
      }
    }
    return { ok, failed, total: arr.length }
  }

  const handleDeleteCatalogAsset = async (a: LibraryAsset) => {
    if (!window.confirm(`确定从资源库删除「${a.name}」？此操作不可恢复。`)) return
    setCatalogActionError(null)
    setDeletingAssetId(a.id)
    try {
      await deleteLibraryAsset(a.id)
      if (previewingRouteAssetId === a.id) {
        setPreviewRoute(null)
        setPreviewingRouteAssetId(null)
      }
      await refreshCatalog()
    } catch (e) {
      const code = e instanceof Error ? e.message : 'delete_failed'
      setCatalogActionError(catalogDeleteErrorText(code))
    } finally {
      setDeletingAssetId(null)
    }
  }

  const handleExportCatalogAsset = async (a: LibraryAsset) => {
    setCatalogActionError(null)
    setExportingAssetId(a.id)
    try {
      const blob = await fetchLibraryAssetBlob(a.id)
      const fileName = String(a.name || '').trim() || 'route.json'
      triggerBrowserDownload(blob, fileName)
    } catch (e) {
      setCatalogActionError(e instanceof Error ? e.message : '导出失败，请稍后重试')
    } finally {
      setExportingAssetId(null)
    }
  }

  const openSceneDeleteModal = (scene: SceneSummary) => {
    const defaultMode: SceneDeleteMode = scene.preview.available
      ? 'preview'
      : scene.mission.available
        ? 'mission'
        : scene.refined?.available
          ? 'refined'
          : scene.metadatas?.available
            ? 'metadatas'
            : 'all'
    setSceneDeleteTarget(scene)
    setSceneDeleteMode(defaultMode)
    setSceneDeleteError(null)
  }

  const closeSceneDeleteModal = () => {
    if (sceneDeleteBusy) return
    setSceneDeleteTarget(null)
    setSceneDeleteError(null)
  }

  const handleConfirmSceneDelete = async () => {
    if (!sceneDeleteTarget) return
    const scene = sceneDeleteTarget
    const mode = sceneDeleteMode
    if (mode === 'preview' && !scene.preview.available) {
      setSceneDeleteError('该场景没有预览点云')
      return
    }
    if (mode === 'mission' && !scene.mission.available) {
      setSceneDeleteError('该场景没有任务点云')
      return
    }
    if (mode === 'refined' && !scene.refined?.available) {
      setSceneDeleteError('该场景没有优化点云')
      return
    }
    if (mode === 'metadatas' && !scene.metadatas?.available) {
      setSceneDeleteError('该场景没有点云原始数据')
      return
    }

    setSceneDeleteBusy(true)
    setSceneDeleteError(null)
    try {
      await deleteScene(scene.sceneKey, mode)
      if (previewingPcdSceneKey === scene.sceneKey) {
        setPreviewPcd(null)
        setPreviewingPcdSceneKey(null)
        setPreviewRoute(null)
        setPreviewingRouteAssetId(null)
      }
      if (playingMappingVideoSceneKey === scene.sceneKey && mode === 'all') {
        setPlayingMappingVideoSceneKey(null)
        setMappingVideoMissing(false)
      }
      setSceneDeleteTarget(null)
      await refreshCatalog()
    } catch (e) {
      setSceneDeleteError(e instanceof Error ? e.message : '删除失败，请稍后重试')
    } finally {
      setSceneDeleteBusy(false)
    }
  }

  const handlePreviewScenePcd = useCallback(
    async (scene: SceneSummary) => {
      if (!sceneReady || sceneBusy) return

      if (previewingPcdSceneKey === scene.sceneKey) {
        setPreviewPcd(null)
        setPreviewingPcdSceneKey(null)
        return
      }

      const role = pickScenePcdRole(scene)
      setPcdLoadError(null)
      setScenePreviewBusyKey(scene.sceneKey)
      try {
        const file = await fetchScenePcdFile(scene, role)
        setPreviewRoute(null)
        setPreviewingRouteAssetId(null)
        setRouteLoadError(null)
        setPreviewPcd(file)
        setPreviewingPcdSceneKey(scene.sceneKey)
      } catch (e) {
        setPcdLoadError(e instanceof Error ? e.message : '读取场景点云失败')
        setPreviewingPcdSceneKey(null)
      } finally {
        setScenePreviewBusyKey(null)
      }
    },
    [previewingPcdSceneKey, sceneBusy, sceneReady],
  )

  const handlePlayMappingVideo = useCallback((scene: SceneSummary) => {
    if (playingMappingVideoSceneKey === scene.sceneKey) {
      setPlayingMappingVideoSceneKey(null)
      setMappingVideoMissing(false)
      setMappingInfraredMissing(false)
      return
    }
    setMappingVideoMissing(false)
    setMappingInfraredMissing(false)
    setMappingVideoCamera(scene.mappingVideo?.available ? 'visible' : 'infrared')
    setPlayingMappingVideoSceneKey(scene.sceneKey)
    setMappingVideoLoadToken((n) => n + 1)
  }, [playingMappingVideoSceneKey])

  const handleCloseMappingVideo = useCallback(() => {
    setPlayingMappingVideoSceneKey(null)
    setMappingVideoMissing(false)
    setMappingInfraredMissing(false)
  }, [])

  const handlePreviewCatalogRoute = useCallback(
    async (a: LibraryAsset) => {
      if (a.kind !== 'route') return
      if (!sceneReady) return

      if (previewingRouteAssetId === a.id) {
        setPreviewRoute(null)
        setPreviewingRouteAssetId(null)
        setRouteLoadError(null)
        return
      }

      setRouteLoadError(null)
      setRouteCatalogPreviewBusyId(a.id)
      try {
        const blob = await fetchLibraryAssetBlob(a.id)
        const file = new File([blob], a.name, { type: 'application/json' })
        if (previewPcdSceneKey) {
          const text = await file.text()
          const data = parseRouteJson(text)
          if (data.scene.sceneKey !== previewPcdSceneKey) {
            setRouteLoadError('航线与当前点云场景不匹配')
            setPreviewingRouteAssetId(null)
            return
          }
        }
        setPreviewRoute(file)
        setPreviewingRouteAssetId(a.id)
      } catch (e) {
        setRouteLoadError(e instanceof Error ? e.message : '从资源库读取航线失败')
        setPreviewingRouteAssetId(null)
      } finally {
        setRouteCatalogPreviewBusyId(null)
      }
    },
    [previewPcdSceneKey, previewingRouteAssetId, sceneReady],
  )

  const onBatchFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    // 必须先拷贝：随后清空 value 会让 live FileList 变空，导致无上传、无提示
    const list = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (!list.length) return
    setBatchBusy(true)
    setBatchMessage(null)
    try {
      const r = await uploadFilesSequentially(list)
      if (r.failed.length === 0) {
        setBatchMessage(`已上传 ${r.ok} / ${r.total} 个文件到资源库`)
      } else {
        const brief = r.failed.slice(0, 2).join('；')
        const suffix = r.failed.length > 2 ? `；另有 ${r.failed.length - 2} 个失败` : ''
        setBatchMessage(`上传完成：成功 ${r.ok} / ${r.total}。失败：${brief}${suffix}`)
      }
      await refreshCatalog()
    } finally {
      setBatchBusy(false)
    }
  }

  if (!uav) {
    return (
      <AppShell className="ui-v2 map-route-page app-shell--centered app-shell--scrollable-sm">
        <UiPageHeader
          title="地图与航线"
          description="在点云中预览航线，并管理场景点云与航线文件。"
          actions={
            <button
              type="button"
              className="ui-control ui-control--secondary map-route-back-btn"
              onClick={() => navigate('/')}
            >
              返回首页
            </button>
          }
        />
        <UiEmptyState
          centered
          title="未选择无人机"
          description="请从首页或 UAV 页面进入本页，以便加载场景点云与航线资源。"
        />
      </AppShell>
    )
  }

  return (
    <AppShell className="ui-v2 map-route-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        className="map-route-header"
        title="地图与航线"
        description={
          uav
            ? `${uav.id} · ${uav.ip}:${uav.port} · 在点云中预览航线，并管理场景与航线文件`
            : '在点云中预览航线，并管理场景点云与航线文件。'
        }
        actions={
          <button
            type="button"
            className="ui-control ui-control--secondary map-route-back-btn"
            onClick={() => navigate(uavHref('/uav', uav), { state: { uav } })}
          >
            返回 UAV 页面
          </button>
        }
      />

      <SplitWorkbench className="map-route-main split-workbench--canvas-inspector" keepRow>
        <MainCanvasPane className="map-route-left map-route-left--inverted-canvas">
          <div ref={containerRef} className="map-route-canvas" />
          <div className="map-route-overlay-top">
            <UiCanvasToolbar
              className="map-route-binding-bar"
              aria-label="画布场景摘要"
              leading={<span className="map-route-binding-label">{bindingLabel}</span>}
            >
              {sceneBusy && (
                <UiStatusBadge tone="running" className="map-route-canvas-status">
                  加载点云中
                </UiStatusBadge>
              )}
              <button
                type="button"
                className="ui-control ui-control--secondary map-route-clear-btn"
                disabled={(!previewPcd && !previewRoute) || sceneBusy}
                onClick={handleClearCanvas}
              >
                清空画布
              </button>
            </UiCanvasToolbar>
          </div>
          {(pcdLoadError || routeLoadError) && (
            <div className="map-route-canvas-alert" role="alert">
              {pcdLoadError && <span>{pcdLoadError}</span>}
              {routeLoadError && <span>{routeLoadError}</span>}
            </div>
          )}
        </MainCanvasPane>

        <SidePanelPane className="map-route-right">
          <div className="map-route-panel-head">
            <h2 className="map-route-panel-title">资源库</h2>
            <button
              type="button"
              className="ui-control ui-control--secondary map-route-batch-btn"
              disabled={batchBusy}
              onClick={() => batchImportRef.current?.click()}
            >
              {batchBusy ? '上传中…' : '上传文件'}
            </button>
            <input
              ref={batchImportRef}
              type="file"
              accept=".pcd,.json,application/json"
              multiple
              className="map-route-batch-hidden"
              onChange={onBatchFiles}
            />
          </div>

          <UiTextAlert open={!!batchMessage} className="map-route-batch-alert">
            {batchMessage}
          </UiTextAlert>
          <UiTextAlert open={!!catalogActionError} className="map-route-error">
            {catalogActionError}
          </UiTextAlert>
          <UiTextAlert open={!!refineMessage} className="map-route-batch-alert">
            {refineMessage}
          </UiTextAlert>

          <div className="map-route-decimate-block">
            <label className="map-route-decimate-label" htmlFor="map-route-decimate-slider">
              点云预览密度
            </label>
            <div className="map-route-decimate">
              <input
                id="map-route-decimate-slider"
                type="range"
                className="map-route-decimate-slider"
                min={10}
                max={100}
                step={5}
                value={Math.round(decimateRatio * 100)}
                disabled={!previewPcd || sceneBusy}
                aria-valuemin={10}
                aria-valuemax={100}
                aria-valuenow={Math.round(decimateRatio * 100)}
                aria-valuetext={`${Math.round(decimateRatio * 100)}%`}
                onChange={(e) => setDecimateRatio(Number(e.target.value) / 100)}
              />
              <span className="map-route-decimate-value">{Math.round(decimateRatio * 100)}%</span>
            </div>
          </div>

          {playingMappingVideoSceneKey && (
            <UiPanel
              className="map-route-video-panel"
              title={
                playingMappingVideoScene
                  ? `建图录制 · ${displaySceneName(playingMappingVideoScene.displayName)}`
                  : '建图录制'
              }
              actions={
                <button type="button" className="ui-control ui-control--text" onClick={handleCloseMappingVideo}>
                  关闭
                </button>
              }
            >
              {playingMappingVideoScene &&
              (!playingMappingVideoScene.mappingVideo?.available || mappingVideoMissing) &&
              (!playingMappingVideoScene.mappingInfraredVideo?.available || mappingInfraredMissing) ? (
                <UiEmptyState title="暂无建图录制视频" description="该场景没有建图录像。" />
              ) : mappingVideoUrl && mappingInfraredVideoUrl ? (
                <>
                  <div className="map-route-video-wrap">
                    <RecordedCameraVideo
                      visibleSrc={mappingVideoUrl}
                      infraredSrc={mappingInfraredVideoUrl}
                      visibleAvailable={Boolean(playingMappingVideoScene?.mappingVideo?.available) && !mappingVideoMissing}
                      infraredAvailable={
                        Boolean(playingMappingVideoScene?.mappingInfraredVideo?.available) && !mappingInfraredMissing
                      }
                      videoClassName="map-route-local-video"
                      reloadToken={mappingVideoLoadToken}
                      onCameraChange={setMappingVideoCamera}
                      onVisibleError={() => setMappingVideoMissing(true)}
                      onInfraredError={() => setMappingInfraredMissing(true)}
                    />
                  </div>
                  {activeMappingRecording?.available && activeMappingRecording.size != null && (
                    <p className="map-route-hint">
                      {mappingVideoCamera === 'infrared' ? '红外' : '可见光'}
                      {' · 大小 '}
                      {formatBytes(activeMappingRecording.size)}
                      {activeMappingRecording.updatedAt
                        ? ` · ${formatTime(Date.parse(activeMappingRecording.updatedAt))}`
                        : ''}
                    </p>
                  )}
                </>
              ) : (
                <UiEmptyState title="无法加载视频" description="视频地址不可用。" />
              )}
            </UiPanel>
          )}

          <ScrollRegion className="map-route-catalog-stack">
          <div className="map-route-catalog">
            <div className="map-route-catalog-head">
              <h3>资源库 · 场景</h3>
              <button
                type="button"
                className="ui-control ui-control--text map-route-refresh-btn"
                disabled={catalogLoading}
                onClick={() => void refreshCatalog()}
              >
                {catalogLoading ? '刷新中…' : '刷新列表'}
              </button>
            </div>
            <div className="map-route-table-wrap">
              <table className="map-route-table map-route-table--scenes">
                <colgroup>
                  <col className="map-route-col-name" />
                  <col className="map-route-col-type" />
                  <col className="map-route-col-size" />
                  <col className="map-route-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>类型</th>
                    <th>大小</th>
                    <th className="map-route-table-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {catalogLoadError ? (
                    <tr>
                      <td colSpan={4}>
                        <UiEmptyState className="map-route-inline-empty" title="场景列表加载失败" description={catalogLoadError} />
                      </td>
                    </tr>
                  ) : sceneCatalog.length === 0 ? (
                    <tr>
                      <td colSpan={4}>
                        <UiEmptyState
                          className="map-route-inline-empty"
                          title="暂无场景"
                          description={SCENE_UI_TEXT.emptySceneCatalog}
                        />
                      </td>
                    </tr>
                  ) : (
                    sceneCatalog.map((s) => {
                      const roles = sceneRolesFromSummary(s)
                      const size = s.mission.available
                        ? s.mission.pcdSize
                        : s.preview.available
                          ? s.preview.pcdSize
                          : s.refined?.pcdSize
                      const hasMappingVideo = Boolean(
                        s.mappingVideo?.available || s.mappingInfraredVideo?.available,
                      )
                      const isPlayingVideo = playingMappingVideoSceneKey === s.sceneKey
                      const isPreviewing = previewingPcdSceneKey === s.sceneKey
                      return (
                        <tr key={s.sceneKey} className={isPreviewing ? 'is-selected' : undefined}>
                          <td>
                            <span className="map-route-asset-name">{displaySceneName(s.displayName)}</span>
                            {isPreviewing && (
                              <UiStatusBadge tone="running" className="map-route-row-badge">
                                预览中
                              </UiStatusBadge>
                            )}
                          </td>
                          <td>
                            <SceneRoleBadgeGroup roles={roles} />
                          </td>
                          <td className="map-route-mono">{size != null ? formatBytes(size) : '—'}</td>
                          <td className="map-route-table-actions">
                            <div className="map-route-table-actions-inner">
                              <button
                                type="button"
                                className="ui-control ui-control--secondary map-route-preview-btn map-route-optimize-btn"
                                disabled={!s.metadatas?.available || refiningSceneKey !== null || catalogLoading}
                                title={
                                  !s.metadatas?.available
                                    ? '需先同步 metadatas'
                                    : refiningSceneKey && refiningSceneKey !== s.sceneKey
                                      ? '已有场景正在优化'
                                      : '使用 metadatas 优化并写入 refined，完成后若网络文件夹可达则备份到无人机'
                                }
                                onClick={() => void handleRefineScene(s)}
                              >
                                {refiningSceneKey === s.sceneKey
                                  ? refinePhase === 'backup'
                                    ? '备份中…'
                                    : '优化中…'
                                  : '优化'}
                              </button>
                              <button
                                type="button"
                                className="ui-control ui-control--secondary map-route-preview-btn"
                                disabled={!sceneReady || sceneBusy || scenePreviewBusyKey !== null || catalogLoading}
                                onClick={() => void handlePreviewScenePcd(s)}
                              >
                                {scenePreviewBusyKey === s.sceneKey
                                  ? '加载中…'
                                  : isPreviewing
                                    ? '取消查看'
                                    : '查看'}
                              </button>
                              <button
                                type="button"
                                className="ui-control ui-control--secondary map-route-preview-btn"
                                disabled={!hasMappingVideo}
                                title={mappingVideoEntryTitle(s)}
                                onClick={() => handlePlayMappingVideo(s)}
                              >
                                {isPlayingVideo ? '关闭视频' : '视频'}
                              </button>
                              <button
                                type="button"
                                className="ui-control ui-control--danger-soft map-route-delete-btn"
                                disabled={sceneDeleteBusy || catalogLoading || deletingAssetId !== null}
                                onClick={() => openSceneDeleteModal(s)}
                              >
                                删除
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
          </div>

          <div className="map-route-catalog">
            <div className="map-route-catalog-head">
              <h3>资源库 · 航线{previewPcdSceneKey ? `（${previewPcdSceneKey}）` : ''}</h3>
              <button
                type="button"
                className="ui-control ui-control--text map-route-refresh-btn"
                disabled={catalogLoading}
                onClick={() => void refreshCatalog()}
              >
                {catalogLoading ? '刷新中…' : '刷新列表'}
              </button>
            </div>
            {previewPcdSceneKey && (
              <p className="map-route-hint">已按当前点云场景筛选；先在「场景」中查看，再在此叠加航线。</p>
            )}
            <div className="map-route-table-wrap">
              <table className="map-route-table map-route-table--routes">
                <colgroup>
                  <col className="map-route-col-name" />
                  <col className="map-route-col-duration" />
                  <col className="map-route-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>预计完成时间</th>
                    <th className="map-route-table-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {catalogLoadError ? (
                    <tr>
                      <td colSpan={3}>
                        <UiEmptyState className="map-route-inline-empty" title="航线列表加载失败" description={catalogLoadError} />
                      </td>
                    </tr>
                  ) : visibleRouteCatalog.length === 0 ? (
                    <tr>
                      <td colSpan={3}>
                        <UiEmptyState
                          className="map-route-inline-empty"
                          title={previewPcdSceneKey ? '当前场景暂无航线' : '暂无航线'}
                          description={
                            previewPcdSceneKey
                              ? '可上传 .route.json，或切换场景后再试。'
                              : '请先查看场景点云，或上传航线文件。'
                          }
                        />
                      </td>
                    </tr>
                  ) : (
                    visibleRouteCatalog.map((a) => {
                      const isPreviewing = previewingRouteAssetId === a.id
                      return (
                      <tr key={a.id} className={isPreviewing ? 'is-selected' : undefined}>
                        <td>
                          <span className="map-route-asset-name">{displayRouteName(a.name)}</span>
                          {isPreviewing && (
                            <UiStatusBadge tone="running" className="map-route-row-badge">
                              叠加中
                            </UiStatusBadge>
                          )}
                        </td>
                        <td className="map-route-mono">{formatRouteDuration(a.totalDuration)}</td>
                        <td className="map-route-table-actions">
                          <div className="map-route-table-actions-inner">
                            <button
                              type="button"
                              className="ui-control ui-control--secondary map-route-preview-btn"
                              disabled={
                                !sceneReady ||
                                routeCatalogPreviewBusyId !== null ||
                                catalogLoading ||
                                deletingAssetId !== null ||
                                exportingAssetId !== null
                              }
                              onClick={() => void handlePreviewCatalogRoute(a)}
                            >
                              {routeCatalogPreviewBusyId === a.id
                                ? '加载中…'
                                : isPreviewing
                                  ? '取消查看'
                                  : '查看'}
                            </button>
                            <button
                              type="button"
                              className="ui-control ui-control--secondary map-route-preview-btn"
                              disabled={deletingAssetId !== null || exportingAssetId !== null || catalogLoading}
                              onClick={() => void handleExportCatalogAsset(a)}
                            >
                              {exportingAssetId === a.id ? '导出中…' : '导出'}
                            </button>
                            <button
                              type="button"
                              className="ui-control ui-control--danger-soft map-route-delete-btn"
                              disabled={deletingAssetId !== null || exportingAssetId !== null || catalogLoading}
                              onClick={() => void handleDeleteCatalogAsset(a)}
                            >
                              {deletingAssetId === a.id ? '删除中…' : '删除'}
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
          </div>
          </ScrollRegion>
        </SidePanelPane>
      </SplitWorkbench>

      <UiModal
        open={Boolean(sceneDeleteTarget)}
        backdropClassName="map-route-modal-backdrop"
        panelClassName="map-route-delete-modal"
        role="dialog"
        ariaModal
        onBackdropClick={closeSceneDeleteModal}
      >
        {sceneDeleteTarget && (
          <>
            <h2 className="map-route-delete-modal-title">
              删除场景 · {displaySceneName(sceneDeleteTarget.displayName)}
            </h2>

            <div className="map-route-delete-options" role="radiogroup" aria-label="删除范围">
              <label
                className={`map-route-delete-option${sceneDeleteMode === 'preview' ? ' is-selected' : ''}${
                  !sceneDeleteTarget.preview.available ? ' is-disabled' : ''
                }`}
              >
                <input
                  type="radio"
                  name="scene-delete-mode"
                  value="preview"
                  checked={sceneDeleteMode === 'preview'}
                  disabled={!sceneDeleteTarget.preview.available || sceneDeleteBusy}
                  onChange={() => setSceneDeleteMode('preview')}
                />
                <span>
                  <strong>删除预览点云</strong>
                  <span className="map-route-delete-option-desc">
                    删除整个 preview/ 目录；保留根目录 visible.mp4、任务点云与航线等
                  </span>
                </span>
              </label>
              <label
                className={`map-route-delete-option${sceneDeleteMode === 'mission' ? ' is-selected' : ''}${
                  !sceneDeleteTarget.mission.available ? ' is-disabled' : ''
                }`}
              >
                <input
                  type="radio"
                  name="scene-delete-mode"
                  value="mission"
                  checked={sceneDeleteMode === 'mission'}
                  disabled={!sceneDeleteTarget.mission.available || sceneDeleteBusy}
                  onChange={() => setSceneDeleteMode('mission')}
                />
                <span>
                  <strong>删除任务点云</strong>
                  <span className="map-route-delete-option-desc">
                    清空 uav/ 任务点云；保留优化点云、预览点云、建图视频与航线等
                  </span>
                </span>
              </label>
              <label
                className={`map-route-delete-option${sceneDeleteMode === 'refined' ? ' is-selected' : ''}${
                  !sceneDeleteTarget.refined?.available ? ' is-disabled' : ''
                }`}
              >
                <input
                  type="radio"
                  name="scene-delete-mode"
                  value="refined"
                  checked={sceneDeleteMode === 'refined'}
                  disabled={!sceneDeleteTarget.refined?.available || sceneDeleteBusy}
                  onChange={() => setSceneDeleteMode('refined')}
                />
                <span>
                  <strong>删除优化点云</strong>
                  <span className="map-route-delete-option-desc">
                    删除 refined/ 优化点云；保留任务点云、预览点云、metadatas 与航线等
                  </span>
                </span>
              </label>
              <label
                className={`map-route-delete-option${sceneDeleteMode === 'metadatas' ? ' is-selected' : ''}${
                  !sceneDeleteTarget.metadatas?.available ? ' is-disabled' : ''
                }`}
              >
                <input
                  type="radio"
                  name="scene-delete-mode"
                  value="metadatas"
                  checked={sceneDeleteMode === 'metadatas'}
                  disabled={!sceneDeleteTarget.metadatas?.available || sceneDeleteBusy}
                  onChange={() => setSceneDeleteMode('metadatas')}
                />
                <span>
                  <strong>删除点云原始数据</strong>
                  <span className="map-route-delete-option-desc">
                    删除 metadatas/ 建图原始观测；保留点云、航线与建图视频
                  </span>
                </span>
              </label>
              <label
                className={`map-route-delete-option${sceneDeleteMode === 'inspect' ? ' is-selected' : ''}`}
              >
                <input
                  type="radio"
                  name="scene-delete-mode"
                  value="inspect"
                  checked={sceneDeleteMode === 'inspect'}
                  disabled={sceneDeleteBusy}
                  onChange={() => setSceneDeleteMode('inspect')}
                />
                <span>
                  <strong>仅删除巡检归档</strong>
                  <span className="map-route-delete-option-desc">
                    删除 inspect-result/ 全部内容，并清理对应任务索引；保留点云、航线与建图视频
                  </span>
                </span>
              </label>
              <label
                className={`map-route-delete-option map-route-delete-option--danger${
                  sceneDeleteMode === 'all' ? ' is-selected' : ''
                }`}
              >
                <input
                  type="radio"
                  name="scene-delete-mode"
                  value="all"
                  checked={sceneDeleteMode === 'all'}
                  disabled={sceneDeleteBusy}
                  onChange={() => setSceneDeleteMode('all')}
                />
                <span>
                  <strong>删除整个场景目录</strong>
                  <span className="map-route-delete-option-desc">
                    删除点云、航线、巡检归档、建图视频与场景元数据，并清理资源库航线记录与该场景的巡检任务历史
                  </span>
                </span>
              </label>
            </div>

            {sceneDeleteError && <p className="map-route-delete-modal-error">{sceneDeleteError}</p>}
            <div className="map-route-delete-modal-actions">
              <button
                type="button"
                className="ui-control ui-control--secondary map-route-delete-modal-btn"
                disabled={sceneDeleteBusy}
                onClick={closeSceneDeleteModal}
              >
                取消
              </button>
              <button
                type="button"
                className="ui-control ui-control--danger-soft map-route-delete-modal-btn map-route-delete-modal-btn--confirm"
                disabled={
                  sceneDeleteBusy ||
                  (sceneDeleteMode === 'preview' && !sceneDeleteTarget.preview.available) ||
                  (sceneDeleteMode === 'mission' && !sceneDeleteTarget.mission.available) ||
                  (sceneDeleteMode === 'refined' && !sceneDeleteTarget.refined?.available) ||
                  (sceneDeleteMode === 'metadatas' && !sceneDeleteTarget.metadatas?.available)
                }
                onClick={() => void handleConfirmSceneDelete()}
              >
                {sceneDeleteBusy ? '删除中…' : '确认删除'}
              </button>
            </div>
          </>
        )}
      </UiModal>
    </AppShell>
  )
}

export default MapRoutePage
