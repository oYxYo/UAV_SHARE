import React, { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { createSceneOrbitControls, detachOrbitControlsPointerGuards } from '../three/orbitControlsSetup'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useNavigate } from 'react-router-dom'
import './ManualFlightPage.css'
import { useWs } from '../ws/WsProvider'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { uavHref } from '../storage/selectedUav'
import { useUavTelemetry } from '../hooks/useUavTelemetry'
import { useClearErrorOnUavReconnect } from '../hooks/useClearErrorOnUavReconnect'
import { usePointcloudBinaryPairs } from '../hooks/usePointcloudBinaryPairs'
import { usePcdBinaryDecoder } from '../hooks/usePcdBinaryDecoder'
import { useVideoStream, videoStreamPlaceholder } from '../hooks/useVideoStream'
import { commandLand, commandReturn, getLatestVideoStreams, getUavDetail } from '../api/uav'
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
import {
  UiEmptyState,
  UiInlineNotice,
  UiPageHeader,
  UiPanel,
  UiBatteryBadge,
  UiStatusBadge,
  UiToolbarButton,
  UiVideoPlaceholder,
  type UiStatusTone,
} from '../components/ui'
import {
  AppShell,
  MainCanvasPane,
  ScrollRegion,
  SidePanelPane,
  SplitWorkbench,
} from '../components/layout'
import { clearGroupChildren } from '../three/dispose'
import {
  createDroneMarker,
  preloadDroneMarkerModel,
  setDroneMarkerPosition,
  type DroneMarkerHandle,
} from '../three/droneMarker'
import { protocolPosToThree, protocolVecToThree } from '../three/protocolCoordinates'
import { getUavTaskDisabledReason } from '../utils/uavTaskAvailability'

type CameraControlMode = 'manual' | 'follow'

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
  }
  const label = labelByCode[norm] || '操作失败'
  return `${label}（${code}）`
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

const ManualFlightPage = () => {
  const navigate = useNavigate()
  const uav = useSelectedUav()
  const ws = useWs()

  const containerRef = useRef<HTMLDivElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const infraredVideoRef = useRef<HTMLVideoElement | null>(null)
  const realtimeGroupRef = useRef<THREE.Group | null>(null)
  const sceneHeightRangeRef = useRef(createSceneHeightRangeState())
  const voxelMapRef = useRef<Map<string, VoxelValue>>(new Map())
  const aggregateHasColorRef = useRef(false)
  const liveGroupRef = useRef<THREE.Group | null>(null)
  const droneMarkerRef = useRef<DroneMarkerHandle | null>(null)
  const pcdDecoderRef = usePcdBinaryDecoder()
  const VOXEL_SIZE = 0.1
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
      },
    })
  }
  const rafIdRef = useRef<number>(0)
  const controlsRef = useRef<OrbitControls | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const followTargetRef = useRef<THREE.Vector3 | null>(null)

  const [sceneReady, setSceneReady] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionPending, setActionPending] = useState<'return' | 'land' | null>(null)
  const [realtimeChunkCount, setRealtimeChunkCount] = useState(0)
  const [realtimePointCount, setRealtimePointCount] = useState(0)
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
    const controls = controlsRef.current
    if (!controls) return
    const followActive = cameraControlMode === 'follow'
    controls.enabled = viewFocus === 'map' && !followActive
  }, [viewFocus, sceneReady, cameraControlMode])

  useEffect(() => {
    if (cameraControlMode !== 'follow') {
      followTargetRef.current = null
    }
  }, [cameraControlMode])

  useEffect(() => {
    if (cameraControlMode !== 'follow') return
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
  }, [robotPosition, cameraControlMode, viewFocus])

  /** 绘制无人机实时机位（与航点坐标约定一致：three 为 x, z, y） */
  useEffect(() => {
    const live = liveGroupRef.current
    if (!live || !sceneReady) return

    if (!robotPosition) {
      droneMarkerRef.current?.dispose()
      droneMarkerRef.current = null
      clearGroupChildren(live)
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
  }, [robotPosition, sceneReady])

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
    voxelMapRef.current.clear()
    resetSceneHeightRange(sceneHeightRangeRef.current)
    aggregateRendererRef.current?.setHasColor(false)
    aggregateRendererRef.current?.clear()
    setRealtimeChunkCount(0)
    setRealtimePointCount(0)
  }

  const uavIdentity = uav ? `${uav.serialNumber}:${uav.ip}:${uav.port}` : ''
  useEffect(() => {
    clearRealtimeLayer()
  }, [uavIdentity])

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
      if (w <= 0 || h <= 0) return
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
        // ignore
      }
      detachOrbitControlsPointerGuards(renderer.domElement)
      controlsRef.current = null
      cameraRef.current = null
      followTargetRef.current = null

      // 清理实时点云，避免切页后累积
      try {
        clearRealtimeLayer()
      } catch {
        // ignore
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
      taskId: '*',
      onPair: (_meta, buffer) => {
        if (!realtimeGroupRef.current) return
        const dec = pcdDecoderRef.current
        if (!dec) return
        void dec
          .decodeDownsampledGeometry(buffer, INCREMENTAL_PCD_DECODE_ARGS)
          .then((geom) => {
            try {
              if (!realtimeGroupRef.current) return
              mergeGeomToVoxelMap(geom)
              setRealtimeChunkCount((c) => c + 1)
            } finally {
              geom.dispose?.()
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

  // 视频流播放由 useVideoStream 统一管理

  useEffect(() => {
    if (!uav) return

    let cancelled = false

    getUavDetail({ ip: uav.ip, port: String(uav.port) })
      .then((d) => {
        if (!cancelled && d.status) setUavStatus(d.status)
      })
      .catch(() => {
        // ignore fetch error, keep default/WS-updated status
      })

    getLatestVideoStreams({ ip: uav.ip, port: String(uav.port) })
      .then((latest) => {
        if (!cancelled && latest) applyCameraStreams(latest)
      })
      .catch(() => {
        // ignore
      })

    return () => {
      cancelled = true
    }
  }, [uav, setUavStatus, applyCameraStreams])

  const taskDisabledReason = getUavTaskDisabledReason(robotState, 'mapping')
  const flightBusy = !!actionPending
  const flightControlsDisabled = flightBusy || !!taskDisabledReason

  const headerMissionText = robotState ? robotState.mission_state : '--'
  const headerPositionText = robotPosition
    ? `${robotPosition.pos[0].toFixed(2)}, ${robotPosition.pos[1].toFixed(2)}, ${robotPosition.pos[2].toFixed(2)}`
    : '--'
  const headerLocModeText = robotState ? robotState.loc_mode : '--'
  const headerFlightStatusText = robotState?.flight_mode ?? '--'
  const headerVelocityText = robotPosition
    ? `${robotPosition.vel[0].toFixed(2)}, ${robotPosition.vel[1].toFixed(2)}, ${robotPosition.vel[2].toFixed(2)}`
    : '--'

  const videoPlaceholder = videoStreamPlaceholder(streamStatus, !!videoWsUrl)

  const handleReturn = () => {
    if (!uav) return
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
  }

  const handleLand = () => {
    if (!uav) return
    if (actionPending) return
    if (taskDisabledReason) {
      setActionError(taskDisabledReason)
      return
    }
    setActionError(null)
    setActionPending('land')
    commandLand({ ip: uav.ip, port: String(uav.port) })
      .catch((err) => {
        console.error('发送降落指令失败', err)
        setActionError(`降落失败：${toApiErrorMessage(err)}`)
      })
      .finally(() => setActionPending(null))
  }

  if (!uav) {
    return (
      <AppShell className="ui-v2 manual-flight-page app-shell--centered app-shell--scrollable-sm">
        <UiPageHeader
          title="手动飞行"
          description="实时监看点云与视频，并可提交返航／降落指令。本页不提供网页摇杆驾驶。"
          actions={
            <button
              type="button"
              className="ui-control ui-control--secondary manual-flight-back-btn"
              onClick={() => navigate('/')}
            >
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
    <AppShell className="ui-v2 manual-flight-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        className="manual-flight-page-header"
        title="手动飞行"
        description={`${uav.id} · ${uav.ip}:${uav.port} · 实时监看与返航／降落；观察视角切换不会改变飞行模式`}
        actions={
          <>
            <UiStatusBadge tone={uavConnectionTone(uavStatus)} title="无人机连接状态">
              {uavConnectionLabel(uavStatus)}
            </UiStatusBadge>
            <UiBatteryBadge battery={robotState?.battery} />
            <button
              type="button"
              className="ui-control ui-control--secondary manual-flight-back-btn"
              onClick={() => navigate(uavHref('/uav', uav), { state: { uav } })}
            >
              返回 UAV 页面
            </button>
          </>
        }
      />

      <section className="manual-flight-telemetry" aria-label="无人机遥测">
        <ul className="manual-flight-telemetry-strip">
          <li className="manual-flight-telemetry-cell">
            <span className="manual-flight-telemetry-label">任务状态</span>
            <span className="manual-flight-telemetry-value" title={headerMissionText}>
              {formatTelemetryText(headerMissionText)}
            </span>
          </li>
          <li className="manual-flight-telemetry-cell">
            <span className="manual-flight-telemetry-label">飞行状态</span>
            <span className="manual-flight-telemetry-value" title={headerFlightStatusText}>
              {formatTelemetryText(headerFlightStatusText)}
            </span>
          </li>
          <li className="manual-flight-telemetry-cell">
            <span className="manual-flight-telemetry-label">定位模式</span>
            <span className="manual-flight-telemetry-value" title={headerLocModeText}>
              {formatTelemetryText(headerLocModeText)}
            </span>
          </li>
          <li className="manual-flight-telemetry-cell manual-flight-telemetry-cell--wide">
            <span className="manual-flight-telemetry-label">位置</span>
            <span className="manual-flight-telemetry-value manual-flight-mono" title={headerPositionText}>
              {headerPositionText}
            </span>
          </li>
          <li className="manual-flight-telemetry-cell manual-flight-telemetry-cell--wide">
            <span className="manual-flight-telemetry-label">速度</span>
            <span className="manual-flight-telemetry-value manual-flight-mono" title={headerVelocityText}>
              {headerVelocityText}
            </span>
          </li>
        </ul>
      </section>

      <SplitWorkbench className="manual-flight-workbench split-workbench--canvas-inspector" keepRow>
        <MainCanvasPane
          className={`manual-flight-main manual-flight-main--inverted-canvas ${
            viewFocus === 'video' ? 'is-video-focused' : 'is-map-focused'
          }`}
        >
          <div
            className={`manual-flight-view-layer manual-flight-map-layer ${
              viewFocus === 'map' ? 'is-primary' : 'is-pip'
            }`}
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
            aria-label={viewFocus === 'video' ? '展开点云' : undefined}
          >
            <div ref={containerRef} className="manual-flight-canvas" />
            {viewFocus === 'video' && <span className="manual-flight-view-pip-hint">点击展开点云</span>}
          </div>

          <UiVideoPlaceholder
            wrapperClassName={`manual-flight-video-wrapper manual-flight-view-layer ${
              viewFocus === 'video' ? 'is-primary' : 'is-pip'
            }`}
            videoRef={videoRef}
            infraredVideoRef={infraredVideoRef}
            camera={camera}
            onCameraChange={setCamera}
            videoClassName="manual-flight-video-canvas"
            showPlaceholder={videoPlaceholder.show}
            placeholderClassName="manual-flight-video-placeholder"
            placeholderText={videoPlaceholder.text}
            onWrapperClick={viewFocus === 'map' ? () => setViewFocus('video') : undefined}
            wrapperAriaLabel={viewFocus === 'map' ? '展开视频' : undefined}
          />

          <div className="manual-flight-canvas-chrome">
            <UiInlineNotice
              open={!!actionError}
              rootClassName="manual-flight-notice"
              message={actionError}
              dismissClassName="ui-control ui-control--text manual-flight-notice-dismiss"
              onDismiss={() => setActionError(null)}
            />
          </div>
        </MainCanvasPane>

        <SidePanelPane className="manual-flight-side">
          <ScrollRegion className="manual-flight-side-scroll">
            <UiPanel className="manual-flight-ops-panel" title="画面工具">
              <div className="manual-flight-ops-group" role="group" aria-label="视角控制">
                <p className="manual-flight-ops-group-label">视角控制</p>
                <p className="manual-flight-ops-hint">仅调整观察视角，不改变无人机飞行模式。</p>
                <UiToolbarButton
                  className="ui-control ui-control--secondary manual-flight-op-btn"
                  onClick={() => setCameraControlMode((m) => (m === 'manual' ? 'follow' : 'manual'))}
                >
                  {cameraControlMode === 'manual' ? '切换为跟随视角' : '切换为自由观察'}
                </UiToolbarButton>
                <UiToolbarButton
                  className="ui-control ui-control--secondary manual-flight-op-btn"
                  disabled
                  title="暂未接入"
                  aria-disabled="true"
                >
                  录制视频（暂未接入）
                </UiToolbarButton>
              </div>

              <div className="manual-flight-stats" aria-label="接收与渲染统计">
                <p className="manual-flight-ops-group-label">接收／渲染统计</p>
                <dl className="manual-flight-stats-list">
                  <div className="manual-flight-stats-row">
                    <dt>实时点云</dt>
                    <dd className="manual-flight-mono">{realtimeChunkCount} 块</dd>
                  </div>
                  <div className="manual-flight-stats-row">
                    <dt>聚合点数</dt>
                    <dd className="manual-flight-mono">{realtimePointCount.toLocaleString()} 点</dd>
                  </div>
                </dl>
                <p className="manual-flight-ops-hint">以上为接收与渲染计数，不是任务进度或飞行质量评分。</p>
              </div>
            </UiPanel>

            <UiPanel className="manual-flight-ops-panel" title="飞行操作">
              <div className="manual-flight-ops-group manual-flight-ops-group--flight" role="group" aria-label="飞行安全操作">
                <p className="manual-flight-ops-group-label">飞行安全</p>
                <p className="manual-flight-ops-hint">向设备提交指令；成功仅表示接口已受理，不代表动作已完成。</p>
                <UiToolbarButton
                  className="ui-control ui-control--secondary manual-flight-op-btn"
                  onClick={handleReturn}
                  disabled={flightControlsDisabled}
                  title={
                    actionPending
                      ? '指令提交中，请稍候'
                      : taskDisabledReason ?? undefined
                  }
                >
                  {actionPending === 'return' ? '正在提交返航指令…' : '返航'}
                </UiToolbarButton>
                <UiToolbarButton
                  className="ui-control ui-control--danger-soft manual-flight-op-btn manual-flight-op-btn--land"
                  onClick={handleLand}
                  disabled={flightControlsDisabled}
                  title={
                    actionPending
                      ? '指令提交中，请稍候'
                      : taskDisabledReason ?? undefined
                  }
                >
                  {actionPending === 'land' ? '正在提交降落指令…' : '降落'}
                </UiToolbarButton>
                {taskDisabledReason && (
                  <p className="manual-flight-ops-disabled-reason" role="status">
                    {taskDisabledReason}
                  </p>
                )}
                {actionPending && (
                  <p className="manual-flight-ops-pending-reason" role="status">
                    {actionPending === 'return'
                      ? '正在提交返航指令，请稍候…'
                      : '正在提交降落指令，请稍候…'}
                  </p>
                )}
              </div>
            </UiPanel>
          </ScrollRegion>
        </SidePanelPane>
      </SplitWorkbench>
    </AppShell>
  )
}

export default ManualFlightPage
