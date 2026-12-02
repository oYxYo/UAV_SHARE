import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import './InspectPage.css'
import GpsRouteMap from '../amap/GpsRouteMap'
import { LibrarySourcePicker } from '../components/LibrarySourcePicker'
import { AppShell, MainCanvasPane, ScrollRegion, SidePanelPane, SplitWorkbench } from '../components/layout'
import {
  UiBatteryBadge,
  UiEmptyState,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiStatusBadge,
  UiTextAlert,
  UiToolbarButton,
  UiVideoPlaceholder,
  type UiStatusTone,
} from '../components/ui'
import { createInspectTask, listInspectTasks, pushGpsRouteFile } from '../api/inspect'
import { listLibraryAssets } from '../api/libraryAssets'
import { commandLand, commandReturn, getTaskVideoStreamUrl } from '../api/uav'
import { readUsableRobotGps } from '../geo/robotGps'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { useUavTelemetry } from '../hooks/useUavTelemetry'
import { useVideoStream, videoStreamPlaceholder } from '../hooks/useVideoStream'
import { parseGpsRouteText } from '../route/gpsRoute'
import { loadInspectSnapshot, saveInspectSnapshot, type RestoredInspectTask } from '../storage/inspectTasksPersist'
import { uavHref } from '../storage/selectedUav'
import {
  isInFlightTaskStatus,
  isTerminalTaskStatus,
  parseTaskStatus,
  taskStatusFromResultProcess,
  type InspectTaskLocalStatus,
} from '../types/taskStatus'
import { getUavTaskDisabledReason } from '../utils/uavTaskAvailability'
import { matchesUavSerial } from '../uav/matchUav'
import { useWs } from '../ws/WsProvider'
import { beginWsCommandAckWait } from '../ws/waitForCommandAck'

type OutdoorTask = RestoredInspectTask & { kind?: 'indoor' | 'outdoor' }

const ACK_WAIT_MS = 25_000

const statusLabel = (status: InspectTaskLocalStatus) => {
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

const statusTone = (status: InspectTaskLocalStatus): UiStatusTone => {
  if (status === 'succeeded') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'queued' || status === 'cancelled') return 'neutral'
  if (status === 'ending') return 'warning'
  return 'running'
}

const formatExecTime = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const toDateInputValue = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const newTaskId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `inspect-${Date.now()}`

const OutdoorInspectPage = () => {
  const navigate = useNavigate()
  const location = useLocation()
  const focusTaskId = (location.state as { focusTaskId?: string } | null)?.focusTaskId
  const uav = useSelectedUav()
  const ws = useWs()
  const { robotState, robotPosition, uavStatus } = useUavTelemetry(
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    ws,
    { enabled: !!uav },
  )
  const aircraft = readUsableRobotGps(robotState)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const infraredVideoRef = useRef<HTMLVideoElement | null>(null)
  const [tasks, setTasks] = useState<OutdoorTask[]>([])
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks
  const [hydrated, setHydrated] = useState(false)
  const [sceneKey, setSceneKey] = useState('')
  const [sceneOptions, setSceneOptions] = useState<string[]>([])
  const [pickedRoute, setPickedRoute] = useState<File | null>(null)
  const [draft, setDraft] = useState<{ sceneKey: string; sceneName: string; routeFileName: string; points: { id: number; x: number; y: number; z: number; photo?: boolean }[] } | null>(null)
  const [draftError, setDraftError] = useState<string | null>(null)
  const [execDate, setExecDate] = useState(() => toDateInputValue(new Date()))
  const [execHour, setExecHour] = useState('08')
  const [execMinute, setExecMinute] = useState('00')
  const [bindingId, setBindingId] = useState<string | null>(null)
  const [viewFocus, setViewFocus] = useState<'map' | 'video'>('map')
  const [commandError, setCommandError] = useState<string | null>(null)
  const [sendingId, setSendingId] = useState<string | null>(null)
  const sendingIdRef = useRef<string | null>(null)
  sendingIdRef.current = sendingId
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [resend, setResend] = useState<{ routeFileName: string; sceneName: string; execTime: string } | null>(null)
  const [flightPending, setFlightPending] = useState<'return' | 'land' | null>(null)
  const promptedRef = useRef(new Set<string>())

  const running = tasks.find((task) => isInFlightTaskStatus(task.status))
  const following = Boolean(running && bindingId === running.id)
  const { videoWsUrl, setVideoWsUrl, streamStatus, camera, setCamera } = useVideoStream(
    ws,
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    videoRef,
    { enabled: !!uav && following, restoreLatestOnEnable: true, infraredVideoRef },
  )

  useEffect(() => {
    if (!uav) return
    void listLibraryAssets()
      .then((assets) => {
        const keys = Array.from(
          new Set(assets.filter((asset) => asset.routeType === 'gps' && asset.sceneKey).map((asset) => String(asset.sceneKey))),
        )
        setSceneOptions(keys)
        setSceneKey((current) => current || keys[0] || '')
      })
      .catch(() => setSceneOptions([]))
  }, [uav])

  useEffect(() => {
    if (!uav) {
      setHydrated(false)
      return
    }
    let cancelled = false
    setHydrated(false)
    void loadInspectSnapshot(uav, { loadPcd: false }).then((snap) => {
      if (cancelled) return
      const next = (snap?.tasks || []) as OutdoorTask[]
      setTasks(next)
      const focus = focusTaskId ? next.find((task) => task.id === focusTaskId) : null
      const live = next.find((task) => isInFlightTaskStatus(task.status))
      setBindingId(focus?.id || live?.id || null)
      setHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [uav, focusTaskId])

  useEffect(() => {
    if (!uav || !hydrated) return
    const timer = window.setTimeout(() => {
      void saveInspectSnapshot(uav, tasks).catch(() => {})
    }, 450)
    return () => window.clearTimeout(timer)
  }, [uav, hydrated, tasks])

  useEffect(() => {
    if (!pickedRoute || !sceneKey) {
      setDraft(null)
      return
    }
    let cancelled = false
    void pickedRoute.text().then((text) => {
      if (cancelled) return
      try {
        const doc = parseGpsRouteText(text)
        if (doc.scene.sceneKey !== sceneKey) throw new Error('航线与所选场景不一致')
        setDraft({
          sceneKey: doc.scene.sceneKey,
          sceneName: doc.scene.sceneName || doc.scene.sceneKey,
          routeFileName: pickedRoute.name,
          points: doc.waypoints.map((waypoint) => ({
            id: waypoint.id,
            x: Number(waypoint.x),
            y: Number(waypoint.y),
            z: Number(waypoint.z),
            photo: Boolean(waypoint.photo),
          })),
        })
        setDraftError(null)
      } catch (error) {
        setDraft(null)
        setDraftError(error instanceof Error ? error.message : '航线无效')
      }
    })
    return () => {
      cancelled = true
    }
  }, [pickedRoute, sceneKey])

  useEffect(() => {
    if (!uav) return
    const handle = (msg: { type?: string; data?: unknown }) => {
      if (!msg.data || typeof msg.data !== 'object') return
      const data = msg.data as {
        serialNumber?: string
        ip?: string
        port?: string
        cmdType?: string
        taskId?: string
        inspectTaskId?: string
        ok?: boolean
        reason?: string | null
        status?: unknown
        process?: unknown
        scene_name?: string
        route_name?: string
        failure?: { code?: string | null; message?: string | null } | null
      }
      const sameUav =
        matchesUavSerial(data, uav.serialNumber) ||
        (data.ip === uav.ip && String(data.port ?? '') === String(uav.port))
      if (!sameUav && data.ip !== uav.ip) return
      if (msg.type === 'command_ack' && data.cmdType === 'cmd_inspect' && data.ok === false && data.taskId) {
        const wireId = data.taskId
        setTasks((prev) => prev.map((task) => (task.inspectTaskId === wireId || sendingIdRef.current === task.id ? { ...task, inspectTaskId: wireId, status: 'failed' } : task)))
        if (data.reason === 'route_not_found') {
          const local = tasksRef.current.find((task) => task.inspectTaskId === wireId || task.id === sendingIdRef.current)
          if (local?.kind !== 'indoor' && local?.routeFileName && !promptedRef.current.has(wireId)) {
            promptedRef.current.add(wireId)
            setResend({ routeFileName: local.routeFileName, sceneName: local.sceneName, execTime: local.execTimeForUav })
          }
        } else if (data.reason === 'trajectory_not_found') {
          setCommandError('室外航线不使用轨迹文件，任务失败')
        } else if (data.reason) {
          setCommandError(data.reason)
        }
      }
      if (msg.type === 'inspect_result') {
        const wireId = data.taskId
        const resultStatus = taskStatusFromResultProcess(data.process)
        if (wireId && resultStatus) {
          setTasks((prev) => prev.map((task) => (task.inspectTaskId === wireId ? { ...task, status: resultStatus } : task)))
        }
      }
      if (msg.type === 'inspect_task_status') {
        const wireId = data.inspectTaskId || data.taskId
        const status = parseTaskStatus(data.status)
        if (!wireId || !status) return
        setTasks((prev) => prev.map((task) => (task.inspectTaskId === wireId ? { ...task, status } : task)))
        if (status === 'failed') {
          const code = data.failure?.code || data.failure?.message || ''
          if (code === 'route_not_found') {
            const local = tasksRef.current.find((task) => task.inspectTaskId === wireId)
            if (local?.kind !== 'indoor' && local?.routeFileName && !promptedRef.current.has(wireId)) {
              promptedRef.current.add(wireId)
              setResend({ routeFileName: data.route_name || local.routeFileName, sceneName: data.scene_name || local.sceneName, execTime: local.execTimeForUav })
            }
          } else if (code === 'trajectory_not_found') {
            setCommandError('室外航线不使用轨迹文件，任务失败')
          } else {
            setCommandError(data.failure?.message || data.failure?.code || '巡检任务失败')
          }
        }
      }
    }
    return ws.subscribeAny((msg) => handle(msg))
  }, [uav, ws])

  useEffect(() => {
    if (!uav || !following || !running?.inspectTaskId) return
    const ac = new AbortController()
    void getTaskVideoStreamUrl({ ip: uav.ip, port: String(uav.port) }, running.inspectTaskId, { signal: ac.signal })
      .then((url) => {
        if (!ac.signal.aborted && url) setVideoWsUrl(url)
      })
      .catch(() => {})
    return () => ac.abort()
  }, [uav, following, running?.inspectTaskId, setVideoWsUrl])

  useEffect(() => {
    if (!uav || !hydrated) return
    const live = tasks.filter((task) => isInFlightTaskStatus(task.status) && task.inspectTaskId)
    if (live.length === 0) return
    const ac = new AbortController()
    void listInspectTasks({ ip: uav.ip, port: String(uav.port) }, { signal: ac.signal })
      .then((rows) => {
        setTasks((prev) =>
          prev.map((task) => {
            const row = rows.find((item) => item.inspectTaskId === task.inspectTaskId)
            if (!row || !isInFlightTaskStatus(task.status)) return task
            const resultStatus = taskStatusFromResultProcess(row.resultProcess)
            if (resultStatus) return { ...task, status: resultStatus }
            const serverStatus = parseTaskStatus(row.status)
            if (serverStatus && isTerminalTaskStatus(serverStatus)) return { ...task, status: serverStatus }
            return task
          }),
        )
      })
      .catch(() => {})
    return () => ac.abort()
  }, [uav, hydrated])

  const enqueue = () => {
    if (!draft) return
    const when = new Date(`${execDate}T${execHour.padStart(2, '0')}:${execMinute.padStart(2, '0')}:00`)
    const execTime = Number.isFinite(when.getTime()) ? formatExecTime(when) : formatExecTime(new Date())
    const id = newTaskId()
    setTasks((prev) => [
      ...prev,
      {
        id,
        inspectTaskId: '',
        title: draft.routeFileName.replace(/\.route\.json$/i, ''),
        status: 'queued',
        createdAt: Date.now(),
        kind: 'outdoor',
        pcdFile: null,
        pcdLastModified: 0,
        waypoints: draft.points,
        sceneName: draft.sceneName,
        routeFileName: draft.routeFileName,
        execTimeForUav: execTime,
      },
    ])
    setBindingId(id)
    setPickedRoute(null)
    setDraft(null)
  }

  const startTask = async (taskId: string) => {
    if (!uav) return
    const task = tasks.find((item) => item.id === taskId && item.kind !== 'indoor')
    if (!task || task.status !== 'queued') return
    setCommandError(null)
    setSendingId(taskId)
    setVideoWsUrl(null)
    try {
      const { taskId: wireId } = await createInspectTask({
        ip: uav.ip,
        port: String(uav.port),
        scene_name: task.sceneName,
        route_name: task.routeFileName,
        exec_time: task.execTimeForUav,
      })
      setTasks((prev) => prev.map((item) => (item.id === taskId ? { ...item, inspectTaskId: wireId, status: 'sent' } : item)))
      setBindingId(taskId)
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : '巡检下发失败')
      setTasks((prev) => prev.map((item) => (item.id === taskId ? { ...item, status: 'failed' } : item)))
    } finally {
      setSendingId(null)
    }
  }

  const resendRoute = async () => {
    if (!uav || !resend) return
    setSendingId('resend')
    const ackWait = beginWsCommandAckWait(ws.subscribeAny, ACK_WAIT_MS)
    try {
      const { taskId } = await pushGpsRouteFile({
        ip: uav.ip,
        port: String(uav.port),
        route_name: resend.routeFileName,
        scene_name: resend.sceneName,
      })
      const ack = await ackWait.wait((data) => data.cmdType === 'gps_route_file' && data.taskId === taskId)
      if (!ack.ok) throw new Error(ack.reason || 'route_save_failed')
      await createInspectTask({
        ip: uav.ip,
        port: String(uav.port),
        scene_name: resend.sceneName,
        route_name: resend.routeFileName,
        exec_time: resend.execTime,
      })
      setResend(null)
      setCommandError(null)
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : '补发失败')
    } finally {
      ackWait.cancel()
      setSendingId(null)
    }
  }

  const sendFlight = async (kind: 'return' | 'land') => {
    if (!uav || !running) return
    setFlightPending(kind)
    const ackWait = beginWsCommandAckWait(ws.subscribeAny, ACK_WAIT_MS)
    try {
      const command = kind === 'return' ? commandReturn : commandLand
      const { taskId } = await command({ ip: uav.ip, port: String(uav.port) })
      const ack = await ackWait.wait(
        (data) => data.cmdType === (kind === 'return' ? 'cmd_return' : 'cmd_land') && data.taskId === taskId,
      )
      if (!ack.ok) throw new Error(ack.reason || '无人机拒绝该操作')
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : '飞行指令失败')
    } finally {
      ackWait.cancel()
      setFlightPending(null)
    }
  }

  const bound = tasks.find((task) => task.id === bindingId)
  const mapPoints = useMemo(() => {
    const source = bound?.kind === 'outdoor' ? bound.waypoints : draft?.points
    return (source || [])
      .map((point) => ({
        id: Number(point.id),
        longitude: Number(point.x),
        latitude: Number(point.y),
        photo: Boolean((point as { photo?: boolean }).photo),
      }))
      .filter((point) => Number.isFinite(point.longitude) && Number.isFinite(point.latitude))
  }, [bound, draft])

  const inspectDisabled = getUavTaskDisabledReason(robotState, 'inspect')
  const controlDisabled = getUavTaskDisabledReason(robotState, 'mapping')
  const startDisabled = Boolean(running || sendingId || inspectDisabled)
  const connTone: UiStatusTone = uavStatus === 'success' ? 'success' : uavStatus === 'failed' ? 'offline' : 'running'

  const removeTask = (taskId: string) => {
    setTasks((prev) => prev.filter((task) => task.id !== taskId))
    if (bindingId === taskId) setBindingId(null)
  }

  const refreshScenes = useCallback(() => {
    void listLibraryAssets()
      .then((assets) => {
        setSceneOptions(
          Array.from(new Set(assets.filter((asset) => asset.routeType === 'gps' && asset.sceneKey).map((asset) => String(asset.sceneKey)))),
        )
      })
      .catch(() => {})
  }, [])

  if (!uav) {
    return (
      <AppShell className="ui-v2 inspect-page app-shell--centered app-shell--scrollable-sm">
        <UiPageHeader
          title="室外巡检"
          description="选择 GPS 航线加入队列，确认后下发巡检。"
          actions={
            <button type="button" className="ui-control ui-control--secondary" onClick={() => navigate('/')}>
              返回首页
            </button>
          }
        />
        <UiEmptyState centered title="未选择无人机" description="请从首页或 UAV 页面进入本页。" />
      </AppShell>
    )
  }

  return (
    <AppShell className="ui-v2 inspect-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        title="室外巡检"
        description={`${uav.id} · ${uav.ip}:${uav.port}`}
        actions={
          <>
            <UiStatusBadge tone={connTone}>{uavStatus === 'success' ? '已连接' : uavStatus === 'failed' ? '已断开' : '连接中'}</UiStatusBadge>
            <UiBatteryBadge battery={robotState?.battery} />
            <button type="button" className="ui-control ui-control--secondary" onClick={() => navigate(uavHref('/uav', uav), { state: { uav } })}>
              返回 UAV 页面
            </button>
          </>
        }
      />
      <section className="inspect-telemetry" aria-label="当前 UAV 实时信息">
        <ul className="inspect-telemetry-strip">
          <li className="inspect-telemetry-cell"><span className="inspect-telemetry-label">工作状态</span><span className="inspect-telemetry-value">{robotState?.mission_state || '--'}</span></li>
          <li className="inspect-telemetry-cell"><span className="inspect-telemetry-label">飞行状态</span><span className="inspect-telemetry-value">{robotState?.flight_mode || '--'}</span></li>
          <li className="inspect-telemetry-cell"><span className="inspect-telemetry-label">GPS</span><span className="inspect-telemetry-value">{aircraft ? aircraft.status : robotState?.gps?.status || '--'}</span></li>
          <li className="inspect-telemetry-cell inspect-telemetry-cell--wide"><span className="inspect-telemetry-label">位置</span><span className="inspect-telemetry-value inspect-mono">{aircraft ? `${aircraft.longitude.toFixed(6)}, ${aircraft.latitude.toFixed(6)}, ${aircraft.heightEllipsoidM.toFixed(2)}` : '--'}</span></li>
          <li className="inspect-telemetry-cell inspect-telemetry-cell--wide"><span className="inspect-telemetry-label">速度</span><span className="inspect-telemetry-value inspect-mono">{robotPosition ? robotPosition.vel.map((value) => value.toFixed(2)).join(', ') : '--'}</span></li>
        </ul>
      </section>
      <SplitWorkbench className="inspect-main-workbench split-workbench--canvas-inspector" keepRow>
        <MainCanvasPane className={`inspect-left ${following ? (viewFocus === 'video' ? 'is-video-focused' : 'is-map-focused') : ''}`}>
          <div className={`inspect-view-layer inspect-map-layer ${following && viewFocus === 'video' ? 'is-pip' : 'is-primary'}`} onClick={following && viewFocus === 'video' ? () => setViewFocus('map') : undefined}>
            <GpsRouteMap points={mapPoints} aircraft={aircraft} onDragEnd={undefined} showSearch={false} />
          </div>
          {following && (
            <UiVideoPlaceholder
              wrapperClassName={`inspect-video-wrapper inspect-view-layer ${viewFocus === 'video' ? 'is-primary' : 'is-pip'}`}
              videoRef={videoRef}
              infraredVideoRef={infraredVideoRef}
              camera={camera}
              onCameraChange={setCamera}
              videoClassName="inspect-video"
              showPlaceholder={videoStreamPlaceholder(streamStatus, !!videoWsUrl).show}
              placeholderClassName="inspect-video-placeholder"
              placeholderText={videoStreamPlaceholder(streamStatus, !!videoWsUrl).text}
              onWrapperClick={viewFocus === 'map' ? () => setViewFocus('video') : undefined}
              wrapperAriaLabel={viewFocus === 'map' ? '展开视频' : undefined}
            />
          )}
        </MainCanvasPane>
        <SidePanelPane>
          <ScrollRegion>
            <UiTextAlert open={!!commandError} className="inspect-config-error">{commandError}</UiTextAlert>
            {resend && (
              <div className="create-route-push-retry">
                <span>飞机上没有航线「{resend.routeFileName}」</span>
                <button type="button" className="ui-control ui-control--primary" disabled={sendingId !== null} onClick={() => void resendRoute()}>
                  补发航线并重新下发
                </button>
              </div>
            )}
            <UiPanel title="当前执行任务">
              {!running ? <p className="inspect-hint">从待执行队列启动任务后，状态与安全操作会出现在这里。</p> : (
                <p className="inspect-hint">{running.title} · {statusLabel(running.status)}</p>
              )}
              <div className="inspect-ops-group">
                <UiToolbarButton className="ui-control ui-control--secondary" disabled={!running || flightPending !== null || !!controlDisabled || running?.status === 'ending'} onClick={() => void sendFlight('return')}>
                  {flightPending === 'return' ? '返航中…' : '返航'}
                </UiToolbarButton>
                <UiToolbarButton className="ui-control ui-control--danger-soft" disabled={!running || flightPending !== null || !!controlDisabled || running?.status === 'ending'} onClick={() => void sendFlight('land')}>
                  {flightPending === 'land' ? '降落中…' : '降落'}
                </UiToolbarButton>
              </div>
            </UiPanel>
            <UiPanel title="新任务配置">
              <div className="inspect-field">
                <span className="inspect-label">室外场景</span>
                <div className="source-picker-row">
                  <select
                    className="source-picker-select"
                    aria-label="室外场景"
                    value={sceneKey}
                    onChange={(event) => { setSceneKey(event.target.value); setPickedRoute(null); setDraft(null) }}
                  >
                    <option value="">{sceneOptions.length === 0 ? '没有 GPS 航线' : '选择场景'}</option>
                    {sceneOptions.map((key) => <option key={key} value={key}>{key}</option>)}
                  </select>
                  <button
                    type="button"
                    className="ui-control ui-control--secondary source-picker-refresh"
                    aria-label="刷新场景"
                    onClick={refreshScenes}
                  >
                    刷新
                  </button>
                </div>
              </div>
              <LibrarySourcePicker
                layout="inspect"
                label="GPS 航线"
                libraryOnly
                showUploadButton={false}
                routeTypeFilter="gps"
                routeSceneKey={sceneKey || null}
                disabled={!sceneKey}
                value={pickedRoute}
                onChange={setPickedRoute}
              />
              <UiTextAlert open={!!draftError} className="inspect-config-error">{draftError}</UiTextAlert>
              <label className="inspect-field">
                <span className="inspect-label">计划执行时间</span>
                <div className="inspect-exec-datetime-row">
                  <input type="date" className="inspect-datetime-input inspect-date-input" aria-label="执行日期" value={execDate} onChange={(event) => setExecDate(event.target.value)} />
                  <div className="inspect-24h-time" role="group" aria-label="执行时刻">
                    <input className="inspect-datetime-input inspect-hour-input" aria-label="时" value={execHour} onChange={(event) => setExecHour(event.target.value.replace(/[^\d]/g, '').slice(0, 2))} />
                    <span className="inspect-24h-sep" aria-hidden>:</span>
                    <input className="inspect-datetime-input inspect-minute-input" aria-label="分" value={execMinute} onChange={(event) => setExecMinute(event.target.value.replace(/[^\d]/g, '').slice(0, 2))} />
                  </div>
                </div>
              </label>
              <UiToolbarButton className="ui-control ui-control--secondary" disabled={!draft} onClick={enqueue}>加入队列</UiToolbarButton>
            </UiPanel>
            <UiPanel title="待执行队列" meta={String(tasks.filter((task) => task.status === 'queued').length)}>
              <ul className="inspect-task-list">
                {tasks.filter((task) => task.status === 'queued' || isInFlightTaskStatus(task.status) || isTerminalTaskStatus(task.status)).map((task) => (
                  <li key={task.id} className="inspect-task-row">
                    <div className="inspect-task-row-main">
                      <span className="inspect-task-title">{task.title}</span>
                      <UiStatusBadge tone={task.kind === 'outdoor' ? 'running' : 'neutral'}>{task.kind === 'outdoor' ? '室外' : '室内'}</UiStatusBadge>
                      <UiStatusBadge tone={statusTone(task.status)}>{statusLabel(task.status)}</UiStatusBadge>
                    </div>
                    <p className="inspect-hint">{task.sceneName} · {task.routeFileName} · {task.execTimeForUav}</p>
                    <div className="inspect-task-actions">
                      {task.kind === 'indoor' ? (
                        <UiToolbarButton className="ui-control ui-control--text" onClick={() => navigate(uavHref('/inspect', uav), { state: { uav, focusTaskId: task.id } })}>
                          室内巡检页
                        </UiToolbarButton>
                      ) : task.status === 'queued' ? (
                        <UiToolbarButton className="ui-control ui-control--primary" disabled={startDisabled} title={inspectDisabled || undefined} onClick={() => setConfirmId(task.id)}>
                          {sendingId === task.id ? '下发中…' : '开始执行'}
                        </UiToolbarButton>
                      ) : null}
                      {(task.status === 'queued' || isTerminalTaskStatus(task.status)) && (
                        <UiToolbarButton className="ui-control ui-control--danger-soft" onClick={() => removeTask(task.id)}>从列表移除</UiToolbarButton>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </UiPanel>
          </ScrollRegion>
        </SidePanelPane>
      </SplitWorkbench>
      <UiModal
        open={!!confirmId}
        backdropClassName="inspect-modal-backdrop"
        panelClassName="inspect-modal"
        ariaModal
        aria-labelledby="outdoor-inspect-confirm-title"
        onBackdropClick={() => setConfirmId(null)}
      >
        <h3 id="outdoor-inspect-confirm-title">确认起飞</h3>
        <p>请确认无人机在首航点附近。软件不测量距离，点击起飞即视为已确认。</p>
        <div className="inspect-modal-actions">
          <button type="button" className="ui-control ui-control--secondary" onClick={() => setConfirmId(null)}>取消</button>
          <button type="button" className="ui-control ui-control--primary" onClick={() => { const id = confirmId; setConfirmId(null); if (id) void startTask(id) }}>起飞</button>
        </div>
      </UiModal>
    </AppShell>
  )
}

export default OutdoorInspectPage
