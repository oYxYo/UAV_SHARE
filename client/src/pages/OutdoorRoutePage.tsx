import React, { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import './CreateRoutePage.css'
import './OutdoorRoutePage.css'
import GpsRouteMap from '../amap/GpsRouteMap'
import { AppShell, MainCanvasPane, SidePanelPane, SplitWorkbench } from '../components/layout'
import {
  UiBatteryBadge,
  UiEmptyState,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiStatusBadge,
  UiTextAlert,
  type UiStatusTone,
} from '../components/ui'
import { pushGpsRouteFile } from '../api/inspect'
import { uploadGpsRouteFile } from '../api/libraryAssets'
import { readUsableRobotGps } from '../geo/robotGps'
import { isInsideChina } from '../geo/wgs84'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { useUavTelemetry } from '../hooks/useUavTelemetry'
import {
  buildGpsRouteDocument,
  validateGpsWaypointDrafts,
  type GpsWaypointDraft,
  type GpsWaypointField,
  type GpsWaypointType,
} from '../route/gpsRoute'
import { normalizeSceneKey } from '../route/parse'
import { uavHref } from '../storage/selectedUav'
import { useWs } from '../ws/WsProvider'
import { beginWsCommandAckWait } from '../ws/waitForCommandAck'

const GPS_ROUTE_ACK_WAIT_MS = 25_000

const sanitizeFileSegment = (name: string) => {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim()
  return cleaned || 'unnamed'
}

const formatTimestampForFilename = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

const emptyWaypoint = (id: number, height: string): GpsWaypointDraft => ({
  id,
  longitude: '',
  latitude: '',
  height,
  vel: '',
  type: 'ins',
  photo: false,
  yaw: '',
  gimbal: '',
  time: '3',
})

const OutdoorRoutePage = () => {
  const navigate = useNavigate()
  const uav = useSelectedUav()
  const ws = useWs()
  const { robotState, uavStatus } = useUavTelemetry(
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    ws,
    { enabled: !!uav },
  )
  const aircraft = readUsableRobotGps(robotState)

  const [modalOpen, setModalOpen] = useState(false)
  const [sceneNameInput, setSceneNameInput] = useState('')
  const [routeNameInput, setRouteNameInput] = useState('')
  const [heightInput, setHeightInput] = useState('30')
  const [sceneName, setSceneName] = useState<string | null>(null)
  const [routeName, setRouteName] = useState<string | null>(null)
  const [defaultHeight, setDefaultHeight] = useState('30')
  const [waypoints, setWaypoints] = useState<GpsWaypointDraft[]>([])
  const [fieldErrors, setFieldErrors] = useState<Record<number, Partial<Record<GpsWaypointField, string>>>>({})
  const [picking, setPicking] = useState(false)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveInfo, setSaveInfo] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [pendingPush, setPendingPush] = useState<{ routeFileName: string; sceneName: string } | null>(null)

  const mapPoints = useMemo(
    () =>
      waypoints
        .map((waypoint) => ({
          id: waypoint.id,
          longitude: Number(waypoint.longitude),
          latitude: Number(waypoint.latitude),
          photo: waypoint.photo,
        }))
        .filter((point) => Number.isFinite(point.longitude) && Number.isFinite(point.latitude)),
    [waypoints],
  )

  const createRoute = (event: React.FormEvent) => {
    event.preventDefault()
    const scene = sceneNameInput.trim()
    const route = routeNameInput.trim()
    const height = Number(heightInput)
    if (!scene || !route) {
      setFormError('请填写场景名称和航线名称')
      return
    }
    if (!normalizeSceneKey(scene)) {
      setFormError('场景名称无效')
      return
    }
    if (!Number.isFinite(height) || height < -500 || height > 9000) {
      setFormError('默认椭球高须在 -500～9000 米')
      return
    }
    setSceneName(scene)
    setRouteName(route)
    setDefaultHeight(String(height))
    setWaypoints([])
    setFieldErrors({})
    setPicking(false)
    setSaveError(null)
    setSaveInfo(null)
    setPendingPush(null)
    setFormError(null)
    setModalOpen(false)
  }

  const addWaypoint = (longitude?: number, latitude?: number) => {
    setWaypoints((prev) => {
      const next = emptyWaypoint(prev.length + 1, defaultHeight)
      if (longitude != null && latitude != null) {
        next.longitude = longitude.toFixed(6)
        next.latitude = latitude.toFixed(6)
      }
      return [...prev, next]
    })
  }

  const updateWaypoint = (id: number, patch: Partial<GpsWaypointDraft>) => {
    setWaypoints((prev) => prev.map((waypoint) => (waypoint.id === id ? { ...waypoint, ...patch } : waypoint)))
  }

  const removeWaypoint = (id: number) => {
    setWaypoints((prev) => prev.filter((waypoint) => waypoint.id !== id).map((waypoint, index) => ({ ...waypoint, id: index + 1 })))
    setSelectedId(null)
  }

  const pushSavedRoute = async (routeFileName: string, scene: string) => {
    if (!uav) return
    const ackWait = beginWsCommandAckWait(ws.subscribeAny, GPS_ROUTE_ACK_WAIT_MS)
    try {
      const { taskId } = await pushGpsRouteFile({
        ip: uav.ip,
        port: String(uav.port),
        route_name: routeFileName,
        scene_name: scene,
      })
      const ack = await ackWait.wait(
        (data) => data.cmdType === 'gps_route_file' && data.taskId === taskId,
      )
      if (!ack.ok) throw new Error(ack.reason || 'route_save_failed')
    } finally {
      ackWait.cancel()
    }
  }

  const saveRoute = async () => {
    if (!routeName || !sceneName) return
    setSaveError(null)
    setSaveInfo(null)
    const { fieldErrors: nextErrors, parsed } = validateGpsWaypointDrafts(waypoints)
    setFieldErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      setSaveError('航点存在无效数值，请先修正后再保存')
      return
    }
    if (parsed.length < 2) {
      setSaveError('至少需要 2 个航点')
      return
    }
    const savedAt = new Date()
    const document = buildGpsRouteDocument({
      sceneName,
      routeName,
      createdAt: savedAt.toISOString(),
      waypoints: parsed,
    })
    const fileName = `${sanitizeFileSegment(document.scene.sceneKey)}_${sanitizeFileSegment(routeName)}_${formatTimestampForFilename(savedAt)}.route.json`
    const file = new File([JSON.stringify(document, null, 2)], fileName, { type: 'application/json' })
    setSaving(true)
    try {
      const saved = await uploadGpsRouteFile(file)
      const storedName = saved.name || fileName
      if (!uav) {
        setSaveInfo(`已保存到资源库「${storedName}」`)
        return
      }
      try {
        await pushSavedRoute(storedName, document.scene.sceneKey)
        setPendingPush(null)
        setSaveInfo(`已保存到资源库，并已下发「${storedName}」`)
      } catch (error) {
        setPendingPush({ routeFileName: storedName, sceneName: document.scene.sceneKey })
        const code = error instanceof Error ? error.message : 'route_push_failed'
        setSaveError(`资源库已保存，但下发失败：${code}`)
      }
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const uavConnTone: UiStatusTone = uavStatus === 'success' ? 'success' : uavStatus === 'failed' ? 'offline' : 'running'
  const uavConnLabel = uavStatus === 'success' ? '已连接' : uavStatus === 'failed' ? '已断开' : '连接中'
  const errorList = Object.entries(fieldErrors).flatMap(([id, errs]) =>
    Object.entries(errs).map(([field, message]) => ({ id, field, message, key: `${id}-${field}` })),
  )

  if (!uav) {
    return (
      <AppShell className="ui-v2 create-route-page outdoor-route-page app-shell--centered app-shell--scrollable-sm">
        <UiPageHeader
          title="室外航线"
          description="在地图上绘制 WGS84 航点，保存后下发 GPS 航线文件。"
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
    <AppShell className="ui-v2 create-route-page outdoor-route-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        className="create-route-header"
        title="室外航线"
        description={[`${uav.id} · ${uav.ip}:${uav.port}`, sceneName, routeName].filter(Boolean).join(' · ')}
        actions={
          <>
            <UiStatusBadge tone={uavConnTone}>{uavConnLabel}</UiStatusBadge>
            <UiBatteryBadge battery={robotState?.battery} />
            <button
              type="button"
              className="ui-control ui-control--secondary"
              onClick={() => navigate(uavHref('/uav', uav), { state: { uav } })}
            >
              返回 UAV 页面
            </button>
          </>
        }
      />

      <SplitWorkbench className="create-route-page-main split-workbench--route-editor" keepRow>
        <MainCanvasPane className="create-route-left">
          <GpsRouteMap
            points={mapPoints}
            selectedId={selectedId}
            picking={picking}
            aircraft={aircraft}
            onSelect={setSelectedId}
            onPick={(longitude, latitude) => {
              if (!routeName) return
              if (!isInsideChina(longitude, latitude)) {
                setSaveError('选点超出允许的经纬度范围')
                return
              }
              setSaveError(null)
              addWaypoint(longitude, latitude)
            }}
            onDragEnd={(id, longitude, latitude) => {
              if (!isInsideChina(longitude, latitude)) {
                setSaveError('拖拽后的位置超出允许的经纬度范围')
                return
              }
              setSaveError(null)
              updateWaypoint(id, { longitude: longitude.toFixed(6), latitude: latitude.toFixed(6) })
            }}
          />
        </MainCanvasPane>

        <SidePanelPane className="create-route-right">
          <div className="create-route-editor-head">
            <div className="create-route-editor-head-row">
              <div>
                <h2 className="create-route-editor-title">{routeName ?? '未创建航线'}</h2>
                <p className="create-route-editor-sub">
                  {sceneName ? `场景 ${sceneName}` : '尚未填写场景'}
                  {routeName ? ` · 默认椭球高 ${defaultHeight} m · ${waypoints.length} 个航点` : ''}
                </p>
              </div>
              <div className="create-route-editor-actions">
                <button
                  type="button"
                  className="ui-control ui-control--primary"
                  disabled={!routeName || waypoints.length < 2 || saving}
                  onClick={() => void saveRoute()}
                >
                  {saving ? '保存中…' : '保存并下发'}
                </button>
                <button type="button" className="ui-control ui-control--secondary" onClick={() => setModalOpen(true)}>
                  新建航线
                </button>
              </div>
            </div>
            <UiTextAlert open={!!saveError} className="create-route-alert create-route-alert--danger">{saveError}</UiTextAlert>
            <UiTextAlert open={!!saveInfo} className="create-route-alert">{saveInfo}</UiTextAlert>
            {pendingPush && (
              <button
                type="button"
                className="ui-control ui-control--primary"
                disabled={saving}
                onClick={() => {
                  setSaving(true)
                  void pushSavedRoute(pendingPush.routeFileName, pendingPush.sceneName)
                    .then(() => {
                      setPendingPush(null)
                      setSaveError(null)
                      setSaveInfo(`已重新下发「${pendingPush.routeFileName}」`)
                    })
                    .catch((error) => setSaveError(error instanceof Error ? error.message : '下发失败'))
                    .finally(() => setSaving(false))
                }}
              >
                重新下发
              </button>
            )}
          </div>

          {!routeName ? (
            <UiEmptyState
              className="create-route-empty"
              title="尚未开始编辑"
              description="点击「新建航线」，填写场景名称、航线名称和默认椭球高。"
            />
          ) : (
            <UiPanel
              className="create-route-waypoints-panel"
              title="航点编辑"
              actions={
                <div className="create-route-waypoint-ops">
                  <button type="button" className="ui-control ui-control--secondary" disabled={picking} onClick={() => addWaypoint()}>
                    添加航点
                  </button>
                  <button
                    type="button"
                    className={`ui-control ui-control--secondary ${picking ? 'is-active' : ''}`}
                    aria-pressed={picking}
                    onClick={() => setPicking((value) => !value)}
                  >
                    {picking ? '退出选点' : '地图选点'}
                  </button>
                  <button
                    type="button"
                    className="ui-control ui-control--danger-soft"
                    disabled={waypoints.length === 0 || picking}
                    onClick={() => {
                      setWaypoints([])
                      setSelectedId(null)
                    }}
                  >
                    清空
                  </button>
                </div>
              }
            >
              {errorList.length > 0 && (
                <ul className="create-route-field-errors">
                  {errorList.map((item) => (
                    <li key={item.key}>
                      航点 {item.id} {item.field}：{item.message}
                    </li>
                  ))}
                </ul>
              )}
              <div className="waypoint-table-wrap">
                <table className="waypoint-table">
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>经度</th>
                      <th>纬度</th>
                      <th>椭球高</th>
                      <th>速度</th>
                      <th>Type</th>
                      <th>Photo</th>
                      <th>YAW</th>
                      <th>Gimbal</th>
                      <th>Time(s)</th>
                      <th><span className="visually-hidden">操作</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {waypoints.length === 0 ? (
                      <tr>
                        <td colSpan={11} className="empty">
                          还没有航点：可点击「添加航点」，或「地图选点」后在地图上双击。
                        </td>
                      </tr>
                    ) : (
                      waypoints.map((waypoint) => (
                        <tr
                          key={waypoint.id}
                          className={waypoint.id === selectedId ? 'is-editing' : undefined}
                          onMouseDown={() => setSelectedId(waypoint.id)}
                        >
                          <td className="mono">{waypoint.id}</td>
                          <td><input aria-label={`航点${waypoint.id} 经度`} value={waypoint.longitude} disabled={picking} onChange={(event) => updateWaypoint(waypoint.id, { longitude: event.target.value })} /></td>
                          <td><input aria-label={`航点${waypoint.id} 纬度`} value={waypoint.latitude} disabled={picking} onChange={(event) => updateWaypoint(waypoint.id, { latitude: event.target.value })} /></td>
                          <td><input aria-label={`航点${waypoint.id} 椭球高`} value={waypoint.height} disabled={picking} onChange={(event) => updateWaypoint(waypoint.id, { height: event.target.value })} /></td>
                          <td><input aria-label={`航点${waypoint.id} 速度`} value={waypoint.vel} disabled={picking} placeholder="0.1-6" onChange={(event) => updateWaypoint(waypoint.id, { vel: event.target.value })} /></td>
                          <td>
                            <select aria-label={`航点${waypoint.id} 类型`} value={waypoint.type} disabled={picking} onChange={(event) => updateWaypoint(waypoint.id, { type: event.target.value as GpsWaypointType })}>
                              <option value="ins">ins</option>
                              <option value="cro">cro</option>
                            </select>
                          </td>
                          <td className="center">
                            <input aria-label={`航点${waypoint.id} 拍照`} type="checkbox" checked={waypoint.photo} disabled={picking} onChange={(event) => updateWaypoint(waypoint.id, { photo: event.target.checked })} />
                          </td>
                          <td><input aria-label={`航点${waypoint.id} YAW`} value={waypoint.photo ? waypoint.yaw : ''} disabled={picking || !waypoint.photo} placeholder={waypoint.photo ? '-180~180' : '0'} onChange={(event) => updateWaypoint(waypoint.id, { yaw: event.target.value })} /></td>
                          <td><input aria-label={`航点${waypoint.id} Gimbal`} value={waypoint.photo ? waypoint.gimbal : ''} disabled={picking || !waypoint.photo} placeholder={waypoint.photo ? '-90~90' : '0'} onChange={(event) => updateWaypoint(waypoint.id, { gimbal: event.target.value })} /></td>
                          <td><input aria-label={`航点${waypoint.id} 停留时间`} value={waypoint.time} disabled={picking} onChange={(event) => updateWaypoint(waypoint.id, { time: event.target.value })} /></td>
                          <td>
                            <button type="button" className="ui-control ui-control--text" aria-label={`删除航点${waypoint.id}`} onClick={() => removeWaypoint(waypoint.id)}>
                              删除
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </UiPanel>
          )}
        </SidePanelPane>
      </SplitWorkbench>

      <UiModal
        open={modalOpen}
        backdropClassName="create-route-modal-backdrop"
        panelClassName="create-route-modal"
        ariaModal
        aria-labelledby="outdoor-route-modal-title"
      >
        <form onSubmit={createRoute} className="create-route-modal-form">
          <h2 id="outdoor-route-modal-title">新建室外航线</h2>
          <p>填写场景名称、航线名称，以及新航点使用的默认椭球高。</p>
          <label className="field">
            <div className="label">场景名称</div>
            <input value={sceneNameInput} onChange={(event) => setSceneNameInput(event.target.value)} placeholder="例如：园区东门" />
          </label>
          <label className="field">
            <div className="label">航线名称</div>
            <input value={routeNameInput} onChange={(event) => setRouteNameInput(event.target.value)} placeholder="例如：loop_01" />
          </label>
          <label className="field">
            <div className="label">默认椭球高（米）</div>
            <input value={heightInput} inputMode="decimal" onChange={(event) => setHeightInput(event.target.value)} />
          </label>
          <UiTextAlert open={!!formError} className="create-route-alert create-route-alert--danger">{formError}</UiTextAlert>
          <div className="create-route-modal-actions">
            <button type="button" className="ui-control ui-control--secondary" onClick={() => setModalOpen(false)}>
              取消
            </button>
            <button type="submit" className="ui-control ui-control--primary">
              确认
            </button>
          </div>
        </form>
      </UiModal>
    </AppShell>
  )
}

export default OutdoorRoutePage
