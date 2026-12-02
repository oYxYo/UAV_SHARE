import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AimOutlined,
  ApiOutlined,
  ControlOutlined,
  EnvironmentOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  HomeOutlined,
  GlobalOutlined,
  NodeIndexOutlined,
  RadarChartOutlined,
} from '@ant-design/icons'
import './UavPage.css'
import { useWs } from '../ws/WsProvider'
import { getUavDetail, renameUav, setLightIntensity as apiSetLightIntensity, setLowBatteryMode as apiSetLowBatteryMode, setRtkConfig as apiSetRtkConfig } from '../api/uav'
import { getSceneSyncStatus, previewPushUavScenes, previewUavScenes, pushUavScenes, syncUavScenes, warmSceneSyncCache, type SceneSyncChangeItem, type SceneSyncPreview, type SceneSyncResult, type SceneSyncStatus } from '../api/scenes'
import {
  buildSceneSyncResultSections,
  formatSceneSyncError,
  formatSyncChangeAction,
  formatSyncChangeKind,
  formatSyncElapsed,
  formatSyncFileSize,
  groupSyncChangesByScene,
  scheduleAfterMinBusy,
  splitSceneSyncRows,
  formatRouteEgress,
} from '../scene/sceneSyncUi'
import {
  UiEmptyState,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiBatteryBadge,
  UiSegmentedControl,
  UiStatusBadge,
  UiTextAlert,
  type UiStatusTone,
} from '../components/ui'
import { AppShell, AppShellBody } from '../components/layout'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { useUavTelemetry } from '../hooks/useUavTelemetry'
import { uavHref } from '../storage/selectedUav'
import { matchesUavSerial } from '../uav/matchUav'
import { getRtkConfigBlockedReason, rtkConfigErrorMessage, validateRtkConfigForm } from '../uav/rtkConfig'
import { beginWsCommandAckWait } from '../ws/waitForCommandAck'

export type UavInfo = {
  /** 机身序列号（认机主键 / uavKey） */
  serialNumber: string
  id: string
  ip: string
  port: string
  status?: string
}

type LightLevelKey = '0' | '1' | '2' | '3' | '4' | '5'

const RTK_CONFIG_ACK_WAIT_MS = 25_000

const LIGHT_LEVEL_OPTIONS: Array<{ value: LightLevelKey; label: string }> = [
  { value: '0', label: '0' },
  { value: '1', label: '1' },
  { value: '2', label: '2' },
  { value: '3', label: '3' },
  { value: '4', label: '4' },
  { value: '5', label: '5' },
]

function connectionTone(status: string | null | undefined): UiStatusTone {
  if (status === 'success') return 'success'
  if (status === 'failed') return 'offline'
  return 'running'
}

function connectionLabel(
  status: string | null | undefined,
  reason: string | null | undefined,
): string {
  if (status === 'success') return '已连接'
  if (status === 'failed') return reason ? `已断开（${reason}）` : '已断开'
  return '连接中'
}

/** Display-only polish for enum-like telemetry strings (keeps raw value in title). */
function formatTelemetryText(value: string) {
  if (!value || value === '--') return value
  return value.replace(/_/g, ' ')
}

function syncResultHasPartialFailure(result: SceneSyncResult | null): boolean {
  if (!result) return false
  if (result.errors.length > 0) return true
  return (result.inspectResults?.failed ?? 0) > 0
}

const UavPage = () => {
  const navigate = useNavigate()
  const uav = useSelectedUav()
  const ws = useWs()

  const { robotState, robotPosition, uavStatus, uavStatusReason, setUavStatus } = useUavTelemetry(
    uav ? { serialNumber: uav.serialNumber, ip: uav.ip, port: String(uav.port) } : undefined,
    ws,
    { matchPortWhenPresent: true },
  )
  const [uavName, setUavName] = useState('')
  const [isEditingId, setIsEditingId] = useState(false)
  const [editingName, setEditingName] = useState(uav?.id ?? '')
  const [lowBatteryMode, setLowBatteryMode] = useState<'return' | 'land'>(() => {
    if (!uav) return 'return'
    const s =
      (uav.serialNumber && ws.getRobotUiSettingsBySerial(uav.serialNumber)) ||
      ws.getRobotUiSettings(uav.ip, String(uav.port))
    if (s?.low_battery_mode === 'return' || s?.low_battery_mode === 'land') return s.low_battery_mode
    return 'return'
  })
  const [lightLevel, setLightLevel] = useState<number>(() => {
    if (!uav) return 0
    const s =
      (uav.serialNumber && ws.getRobotUiSettingsBySerial(uav.serialNumber)) ||
      ws.getRobotUiSettings(uav.ip, String(uav.port))
    if (typeof s?.light_intensity === 'number' && Number.isInteger(s.light_intensity)) {
      return Math.max(0, Math.min(5, s.light_intensity))
    }
    return 0
  })
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)
  const [lowBatteryBusy, setLowBatteryBusy] = useState(false)
  const [lightBusy, setLightBusy] = useState(false)
  const [rtkHost, setRtkHost] = useState('')
  const [rtkPort, setRtkPort] = useState('')
  const [rtkMountpoint, setRtkMountpoint] = useState('')
  const [rtkUsername, setRtkUsername] = useState('')
  const [rtkPassword, setRtkPassword] = useState('')
  const [rtkTls, setRtkTls] = useState(false)
  const [rtkBusy, setRtkBusy] = useState(false)
  const [rtkError, setRtkError] = useState<string | null>(null)
  const [rtkNotice, setRtkNotice] = useState<string | null>(null)
  const [syncStatus, setSyncStatus] = useState<SceneSyncStatus | null>(null)
  const [syncCacheNote, setSyncCacheNote] = useState('')
  const [syncStatusLoading, setSyncStatusLoading] = useState(false)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncPreviewBusy, setSyncPreviewBusy] = useState(false)
  const [syncPreviewOpen, setSyncPreviewOpen] = useState(false)
  const [syncPreview, setSyncPreview] = useState<SceneSyncPreview | null>(null)
  const [syncMode, setSyncMode] = useState<'pull' | 'push'>('pull')
  const [selectedSyncIds, setSelectedSyncIds] = useState<Set<string>>(() => new Set())
  const [expandedSyncScenes, setExpandedSyncScenes] = useState<Set<string>>(() => new Set())
  const [expandedSyncTasks, setExpandedSyncTasks] = useState<Set<string>>(() => new Set())
  const [syncResultOpen, setSyncResultOpen] = useState(false)
  const [syncResult, setSyncResult] = useState<SceneSyncResult | null>(null)
  const [syncFailureMessage, setSyncFailureMessage] = useState<string | null>(null)
  const [syncElapsedSec, setSyncElapsedSec] = useState(0)
  const syncStartedAtRef = React.useRef<number | null>(null)
  const busyRevealTimerRef = React.useRef<number | null>(null)

  const lastSyncedLowBatteryRef = React.useRef<'return' | 'land' | null>(null)
  const lastSyncedLightRef = React.useRef<number | null>(null)
  const pendingLowBatteryRef = React.useRef<'return' | 'land' | null>(null)
  const pendingLightRef = React.useRef<number | null>(null)

  // 从首页卡片进入时，优先复用已知连接状态，避免短时间显示“连接中”
  useEffect(() => {
    const st = uav?.status
    if (st === 'success' || st === 'failed' || st === 'connecting') {
      setUavStatus(st)
    }
  }, [uav?.ip, uav?.port, uav?.status, setUavStatus])

  // robot_state 内的 UI 设置（低电量/灯光）同步到本地选择器（避免重复订阅）
  useEffect(() => {
    if (!uav) return
    if (!robotState) return
    if (robotState.low_battery_mode === 'return' || robotState.low_battery_mode === 'land') {
      lastSyncedLowBatteryRef.current = robotState.low_battery_mode
      if (!lowBatteryBusy && pendingLowBatteryRef.current == null) {
        setLowBatteryMode(robotState.low_battery_mode)
      }
    }
    if (typeof robotState.light_intensity === 'number' && Number.isInteger(robotState.light_intensity)) {
      const lvl = Math.max(0, Math.min(5, robotState.light_intensity))
      lastSyncedLightRef.current = lvl
      if (!lightBusy && pendingLightRef.current == null) {
        setLightLevel(lvl)
      }
    }
  }, [uav, robotState, lowBatteryBusy, lightBusy])

  // 切换 UAV 或从 localStorage / 全局缓存恢复低电量与灯光（无需等首包 robot_state）
  useEffect(() => {
    if (!uav) return
    const s =
      (uav.serialNumber && ws.getRobotUiSettingsBySerial(uav.serialNumber)) ||
      ws.getRobotUiSettings(uav.ip, String(uav.port))
    if (!s) return
    if (!lowBatteryBusy && pendingLowBatteryRef.current == null) {
      if (s.low_battery_mode === 'return' || s.low_battery_mode === 'land') {
        setLowBatteryMode(s.low_battery_mode)
      }
    }
    if (!lightBusy && pendingLightRef.current == null) {
      if (typeof s.light_intensity === 'number' && Number.isInteger(s.light_intensity)) {
        setLightLevel(Math.max(0, Math.min(5, s.light_intensity)))
      }
    }
  }, [uav, ws, lowBatteryBusy, lightBusy])

  // 刷新或直接进入时，从 server 获取最新的 UAV 名称
  useEffect(() => {
    if (!uav) return
    getUavDetail({ ip: uav.ip, port: String(uav.port) })
      .then((d) => {
        if (typeof d.id === 'string') setUavName(d.id)
        else setUavName(uav.id)
        if (d.status) setUavStatus(d.status)
      })
      .catch(() => {
        setUavName(uav.id)
        // 兜底：详情请求失败时优先使用 WS 缓存/卡片状态，避免一直悬在“连接中”
        const cached = ws.getUavStatus(uav.ip, String(uav.port))
        if (cached) {
          setUavStatus(cached)
          return
        }
        if (uav.status === 'success' || uav.status === 'failed' || uav.status === 'connecting') {
          setUavStatus(uav.status)
        }
      })
  }, [uav, ws, setUavStatus])

  useEffect(() => {
    setRtkHost('')
    setRtkPort('')
    setRtkMountpoint('')
    setRtkUsername('')
    setRtkPassword('')
    setRtkTls(false)
    setRtkError(null)
    setRtkNotice(null)
  }, [uav?.serialNumber])

  const refreshSyncStatus = React.useCallback(() => {
    if (!uav) return
    setSyncStatusLoading(true)
    getSceneSyncStatus(uav.ip)
      .then(setSyncStatus)
      .catch(() => setSyncStatus(null))
      .finally(() => setSyncStatusLoading(false))
  }, [uav])

  useEffect(() => {
    refreshSyncStatus()
  }, [refreshSyncStatus])

  useEffect(() => {
    if (!uav?.ip || !syncStatus?.reachable) {
      setSyncCacheNote('')
      return
    }
    let stopped = false
    let current: AbortController | null = null
    const run = () => {
      current?.abort()
      const controller = new AbortController()
      current = controller
      setSyncCacheNote((prev) => (prev === '场景清单已核对' ? prev : '正在后台核对场景…'))
      warmSceneSyncCache(uav.ip, { signal: controller.signal })
        .then(() => {
          if (!stopped && !controller.signal.aborted) setSyncCacheNote('场景清单已核对')
        })
        .catch(() => {
          if (stopped || controller.signal.aborted) return
          setSyncCacheNote('')
        })
    }
    run()
    const timerId = window.setInterval(run, 90_000)
    return () => {
      stopped = true
      current?.abort()
      window.clearInterval(timerId)
    }
  }, [uav?.ip, syncStatus?.reachable])

  const clearBusyRevealTimer = React.useCallback(() => {
    if (busyRevealTimerRef.current == null) return
    window.clearTimeout(busyRevealTimerRef.current)
    busyRevealTimerRef.current = null
  }, [])

  useEffect(() => () => clearBusyRevealTimer(), [clearBusyRevealTimer])

  const revealAfterMinBusy = React.useCallback(
    (startedAt: number, reveal: () => void) => {
      clearBusyRevealTimer()
      busyRevealTimerRef.current = scheduleAfterMinBusy(startedAt, () => {
        busyRevealTimerRef.current = null
        reveal()
      })
    },
    [clearBusyRevealTimer],
  )

  useEffect(() => {
    if (!syncBusy && !syncPreviewBusy) {
      syncStartedAtRef.current = null
      return
    }
    syncStartedAtRef.current = Date.now()
    setSyncElapsedSec(0)
    const timerId = window.setInterval(() => {
      if (syncStartedAtRef.current != null) {
        setSyncElapsedSec(Math.floor((Date.now() - syncStartedAtRef.current) / 1000))
      }
    }, 1000)
    return () => window.clearInterval(timerId)
  }, [syncBusy, syncPreviewBusy])

  const syncSceneRootText =
    syncStatus?.sceneRoot ?? (uav ? `\\\\${uav.ip}\\uav_data\\scenes` : '')
  const syncEgressText = formatRouteEgress(syncStatus?.egress)

  const syncResultSections = React.useMemo(
    () => (syncResult ? buildSceneSyncResultSections(syncResult) : []),
    [syncResult],
  )

  const syncPreviewGroups = React.useMemo(
    () => (syncPreview ? groupSyncChangesByScene(syncPreview.changes) : []),
    [syncPreview],
  )

  useEffect(() => {
    setExpandedSyncScenes(new Set())
    setExpandedSyncTasks(new Set())
  }, [syncPreview])

  const selectedSyncCount = selectedSyncIds.size
  const previewHasOverwrite = Boolean(
    syncPreview?.changes.some((item) => item.action === 'updated'),
  )

  const closeSyncResultModal = () => {
    setSyncResultOpen(false)
    setSyncFailureMessage(null)
  }

  const closeSyncPreviewModal = () => {
    setSyncPreviewOpen(false)
    setSyncPreview(null)
    setSelectedSyncIds(new Set())
  }

  const toggleSyncItem = (id: string) => {
    setSelectedSyncIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllSyncItems = (checked: boolean) => {
    if (!syncPreview) return
    setSelectedSyncIds(checked ? new Set(syncPreview.changes.map((c) => c.id)) : new Set())
  }

  const toggleSyncSceneExpanded = (sceneKey: string) => {
    setExpandedSyncScenes((prev) => {
      const next = new Set(prev)
      if (next.has(sceneKey)) next.delete(sceneKey)
      else next.add(sceneKey)
      return next
    })
  }

  const toggleSyncTaskExpanded = (folderKey: string) => {
    setExpandedSyncTasks((prev) => {
      const next = new Set(prev)
      if (next.has(folderKey)) next.delete(folderKey)
      else next.add(folderKey)
      return next
    })
  }

  const runPreview = (mode: 'pull' | 'push') => {
    if (!uav || syncBusy || syncPreviewBusy) return
    setSyncMode(mode)
    setSyncPreviewBusy(true)
    setSyncPreviewOpen(false)
    setSyncResultOpen(false)
    setSyncResult(null)
    setSyncFailureMessage(null)
    setSyncPreview(null)
    const startedAt = Date.now()
    let failed = false
    let cacheHit = false
    const request = mode === 'pull' ? previewUavScenes({ ip: uav.ip }) : previewPushUavScenes({ ip: uav.ip })
    request
      .then((preview) => {
        cacheHit = Boolean(preview.cacheHit)
        if (cacheHit) setSyncCacheNote('场景清单已核对')
        setSyncPreview(preview)
        setSelectedSyncIds(new Set(preview.changes.map((c) => c.id)))
        refreshSyncStatus()
      })
      .catch((err) => {
        failed = true
        setSyncPreview(null)
        setSyncFailureMessage(err instanceof Error ? err.message : mode === 'pull' ? '对比失败' : '备份对比失败')
      })
      .finally(() => {
        const reveal = () => {
          setSyncPreviewBusy(false)
          if (failed) setSyncResultOpen(true)
          else setSyncPreviewOpen(true)
        }
        if (cacheHit) reveal()
        else revealAfterMinBusy(startedAt, reveal)
      })
  }

  const handlePreviewScenes = () => runPreview('pull')
  const handlePreviewPushScenes = () => runPreview('push')

  const handleConfirmSyncScenes = () => {
    if (!uav || syncBusy || !syncPreview) return
    const selectedChanges = syncPreview.changes.filter((item) => selectedSyncIds.has(item.id))
    if (selectedChanges.length === 0) return

    setSyncPreviewOpen(false)
    setSyncBusy(true)
    setSyncResultOpen(false)
    setSyncResult(null)
    setSyncFailureMessage(null)
    const startedAt = Date.now()

    const request =
      syncMode === 'pull'
        ? syncUavScenes({
            ip: uav.ip,
            port: String(uav.port),
            uavId: uavName || uav.id,
            selectedItems: selectedChanges.map((item) => ({
              sceneKey: item.sceneKey,
              kind: item.kind,
              relPath: item.relPath,
            })),
          })
        : pushUavScenes({
            ip: uav.ip,
            sceneKeys: selectedChanges.map((item) => item.sceneKey),
          })

    request
      .then((result) => {
        setSyncResult(result)
        setSyncFailureMessage(null)
        refreshSyncStatus()
      })
      .catch((err) => {
        setSyncResult(null)
        setSyncFailureMessage(
          err instanceof Error ? err.message : syncMode === 'pull' ? '同步失败' : '备份失败',
        )
      })
      .finally(() => {
        setSyncPreview(null)
        setSelectedSyncIds(new Set())
        revealAfterMinBusy(startedAt, () => {
          setSyncBusy(false)
          setSyncResultOpen(true)
        })
      })
  }

  const syncBusyTitle = syncMode === 'pull' ? '正在同步场景' : '正在备份到无人机'
  const syncBusyLead =
    syncMode === 'pull'
      ? '正在按所选文件从无人机网络文件夹备份至本机，请稍候。'
      : '正在将本机优化点云写入无人机网络文件夹，请稍候。'
  const syncPreviewTitle = syncMode === 'pull' ? '选择要同步的文件' : '选择要备份的点云'
  const syncPreviewLead =
    syncMode === 'pull'
      ? `对比完成，共 ${syncPreview?.changes.length ?? 0} 个文件需要新增或覆盖。请勾选后确认同步。`
      : `对比完成，共 ${syncPreview?.changes.length ?? 0} 个优化点云可备份到无人机。目标路径：scenes/<场景>/<场景>.pcd`
  const syncConfirmLabel = syncMode === 'pull' ? '同步所选' : '备份所选'
  const syncResultPartial = syncResultHasPartialFailure(syncResult)
  const syncResultTitle = syncFailureMessage
    ? syncMode === 'pull'
      ? '同步失败'
      : '备份失败'
    : syncResultPartial
      ? '处理结束，存在失败项'
      : syncMode === 'pull'
        ? '同步完成'
        : '备份完成'
  const syncEmptyLead =
    syncMode === 'pull' ? '所有场景均已是最新，无需同步。' : '没有需要备份的优化点云。'
  const syncResultEmptyLead =
    syncMode === 'pull' ? '所有场景均已是最新，无需同步。' : '没有需要备份的优化点云。'

  const syncFolderStatusText = (() => {
    if (syncStatusLoading) return '检测中…'
    if (!syncStatus) return '未检测'
    if (syncStatus.reachable) return '可达'
    if (syncStatus.error === 'scene_folder_missing') return '已连 uav_data，缺少 scenes 目录'
    return '网络文件夹不可达'
  })()

  const syncFolderTone: UiStatusTone = (() => {
    if (syncStatusLoading || !syncStatus) return 'neutral'
    if (syncStatus.reachable) return 'success'
    if (syncStatus.error === 'scene_folder_missing') return 'warning'
    return 'offline'
  })()

  const backHomeButton = (
    <button
      type="button"
      className="ui-control ui-control--secondary uav-back-btn"
      onClick={() => navigate('/')}
    >
      返回首页
    </button>
  )

  if (!uav) {
    return (
      <AppShell className="ui-v2 uav-page app-shell--centered app-shell--scrollable-sm">
        <UiPageHeader
          title="设备详情"
          description="单台 UAV 的设备概览与工作入口"
          actions={backHomeButton}
        />
        <UiEmptyState
          centered
          title="未选择无人机"
          description="请从首页选择一张 UAV 卡片进入本页，不要在未选择设备时操作。"
          action={backHomeButton}
        />
      </AppShell>
    )
  }

  const handleModify = () => {
    if (!uav) return
    navigate(uavHref('/flight-log', uav), { state: { uav } })
  }

  const handleManualFlight = () => {
    if (!uav) return
    navigate(uavHref('/manual-flight', uav), { state: { uav } })
  }

  const handleScanMap = () => {
    if (!uav) return
    navigate(uavHref('/scan-map', uav), { state: { uav } })
  }

  const handleCreateRoute = () => {
    if (!uav) return
    navigate(uavHref('/create-route', uav), { state: { uav } })
  }

  const handleOutdoorRoute = () => {
    if (!uav) return
    navigate(uavHref('/outdoor-route', uav), { state: { uav } })
  }

  const handleOutdoorInspect = () => {
    if (!uav) return
    navigate(uavHref('/outdoor-inspect', uav), { state: { uav } })
  }

  const handleRunMission = () => {
    if (!uav) return
    navigate(uavHref('/inspect', uav), { state: { uav } })
  }

  const handleViewMaps = () => {
    if (!uav) return
    navigate(uavHref('/map-route', uav), { state: { uav } })
  }

  const handleViewData = () => {
    if (!uav) return
    navigate(uavHref('/inspection-data', uav), { state: { uav } })
  }

  const handleEditId = () => {
    if (!uav) return
    setEditingName(uavName || uav.id)
    setIsEditingId(true)
  }

  const handleConfirmId = () => {
    if (!uav) return
    const trimmed = editingName.trim()
    if (!trimmed) return

    setRenameBusy(true)
    setRenameError(null)
    renameUav({ ip: uav.ip, port: String(uav.port) }, trimmed)
      .then(() => {
        setUavName(trimmed)
        setIsEditingId(false)
      })
      .catch((err) => {
        console.error('重命名失败', err)
        setRenameError('重命名失败，请检查服务端连接后重试')
        setIsEditingId(true)
      })
      .finally(() => {
        setRenameBusy(false)
      })
  }

  const handleLowBatteryModeChange = (mode: 'return' | 'land') => {
    if (!uav) return
    if (mode === lowBatteryMode) return

    const prev = lowBatteryMode
    pendingLowBatteryRef.current = mode
    setLowBatteryBusy(true)
    setLowBatteryMode(mode)

    apiSetLowBatteryMode({ ip: uav.ip, port: String(uav.port) }, mode)
      .then(() => {
        lastSyncedLowBatteryRef.current = mode
        ws.mergeRobotUiSettings(uav.ip, String(uav.port), { low_battery_mode: mode })
      })
      .catch((err) => {
        console.error('设置低电量行为失败', err)
        pendingLowBatteryRef.current = null
        setLowBatteryMode(prev)
      })
      .finally(() => {
        pendingLowBatteryRef.current = null
        setLowBatteryBusy(false)
      })
  }

  const handleLightLevelChange = (level: number) => {
    if (!uav) return
    if (level === lightLevel) return

    const prev = lightLevel
    pendingLightRef.current = level
    setLightBusy(true)
    setLightLevel(level)

    apiSetLightIntensity({ ip: uav.ip, port: String(uav.port) }, level)
      .then(() => {
        lastSyncedLightRef.current = level
        ws.mergeRobotUiSettings(uav.ip, String(uav.port), { light_intensity: level })
      })
      .catch((err) => {
        console.error('更新灯光亮度失败', err)
        pendingLightRef.current = null
        setLightLevel(prev)
      })
      .finally(() => {
        pendingLightRef.current = null
        setLightBusy(false)
      })
  }

  const rtkBlockedReason = getRtkConfigBlockedReason(robotState)

  const handleRtkSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!uav || rtkBusy) return
    if (rtkBlockedReason) {
      setRtkNotice(null)
      setRtkError(rtkBlockedReason)
      return
    }
    const parsed = validateRtkConfigForm({
      host: rtkHost,
      servicePort: rtkPort,
      mountpoint: rtkMountpoint,
      username: rtkUsername,
      password: rtkPassword,
      tls: rtkTls,
    })
    if (!parsed.ok) {
      setRtkNotice(null)
      setRtkError(parsed.error)
      return
    }

    setRtkBusy(true)
    setRtkError(null)
    setRtkNotice(null)
    const ackWait = beginWsCommandAckWait(ws.subscribeAny, RTK_CONFIG_ACK_WAIT_MS)
    apiSetRtkConfig({ ip: uav.ip, port: String(uav.port) }, parsed.value)
      .then(async ({ taskId }) => {
        const ack = await ackWait.wait(
          (data) =>
            data.cmdType === 'rtk_config' &&
            data.taskId === taskId &&
            matchesUavSerial(data, uav.serialNumber),
        )
        if (!ack.ok) throw new Error(ack.reason || 'set_rtk_config_failed')
        setRtkPassword('')
        setRtkNotice('已保存。下次启动或重启 RTK 客户端后生效，不表示已经联网或获得固定解。')
      })
      .catch((err) => {
        const code = err instanceof Error ? err.message : 'set_rtk_config_failed'
        setRtkError(rtkConfigErrorMessage(code))
      })
      .finally(() => {
        ackWait.cancel()
        setRtkBusy(false)
      })
  }

  const displayName = uavName || uav.id
  const statusText = connectionLabel(uavStatus, uavStatusReason)
  const statusTone = connectionTone(uavStatus)
  const headerDescription = (
    <span className="uav-header-identity">
      {uav.serialNumber ? (
        <span className="uav-header-identity__item">
          <span className="uav-header-identity__label">序列号</span>
          <span className="uav-header-identity__value">{uav.serialNumber}</span>
        </span>
      ) : null}
      <span className="uav-header-identity__item">
        <span className="uav-header-identity__label">IP</span>
        <span className="uav-header-identity__value">{uav.ip}</span>
      </span>
      <span className="uav-header-identity__item">
        <span className="uav-header-identity__label">端口</span>
        <span className="uav-header-identity__value">{uav.port}</span>
      </span>
    </span>
  )
  const missionText = robotState ? robotState.mission_state : '--'
  const flightStatusText = robotState?.flight_mode ?? '--'
  const locModeText = robotState ? robotState.loc_mode : '--'
  const positionText = robotPosition
    ? `${robotPosition.pos[0].toFixed(2)}, ${robotPosition.pos[1].toFixed(2)}, ${robotPosition.pos[2].toFixed(2)}`
    : '--'
  const velocityText = robotPosition
    ? `${robotPosition.vel[0].toFixed(2)}, ${robotPosition.vel[1].toFixed(2)}, ${robotPosition.vel[2].toFixed(2)}`
    : '--'

  type WorkEntry = {
    label: string
    desc: string
    icon: React.ReactNode
    onClick?: () => void
    featured?: boolean
    disabled?: boolean
    disabledHint?: string
  }

  const workEntries: WorkEntry[] = [
    {
      label: '巡检任务',
      onClick: handleRunMission,
      desc: '进入巡检任务页，配置队列后再下发',
      featured: true,
      icon: <AimOutlined />,
    },
    { label: '创建航线', onClick: handleCreateRoute, desc: '进入航线规划页', icon: <NodeIndexOutlined /> },
    { label: '室外航线', onClick: handleOutdoorRoute, desc: '在地图上绘制 GPS 航线', icon: <GlobalOutlined /> },
    { label: '室外巡检', onClick: handleOutdoorInspect, desc: '使用 GPS 航线执行巡检', icon: <AimOutlined /> },
    { label: '扫描地图', onClick: handleScanMap, desc: '进入实时建图页', icon: <RadarChartOutlined /> },
    { label: '地图与航线', onClick: handleViewMaps, desc: '进入地图与航线浏览页', icon: <EnvironmentOutlined /> },
    { label: '巡检归档', onClick: handleViewData, desc: '进入巡检归档页查看结果', icon: <FolderOpenOutlined /> },
    { label: '手动飞行', onClick: handleManualFlight, desc: '进入手动飞行监看页', icon: <ControlOutlined /> },
    { label: '飞行日志', onClick: handleModify, desc: '进入飞行日志页', icon: <FileTextOutlined /> },
    {
      label: '遥控器配对',
      desc: '暂未接入',
      disabled: true,
      disabledHint: '暂未接入',
      icon: <ApiOutlined />,
    },
    {
      label: '返回机场',
      desc: '暂未接入',
      disabled: true,
      disabledHint: '暂未接入，不会下发返航命令',
      icon: <HomeOutlined />,
    },
  ]

  const lightLevelKey = String(lightLevel) as LightLevelKey

  const renderSyncSelectItem = (item: SceneSyncChangeItem, label: string) => {
    const sizeText = formatSyncFileSize(item.size)
    return (
      <label className="uav-sync-select-item">
        <input
          type="checkbox"
          checked={selectedSyncIds.has(item.id)}
          onChange={() => toggleSyncItem(item.id)}
        />
        <span className="uav-sync-select-item-main">
          <span className="uav-sync-select-item-label">{label}</span>
          <span className="uav-sync-select-item-meta">
            {formatSyncChangeKind(item.kind)} · {formatSyncChangeAction(item.action)}
            {sizeText ? ` · ${sizeText}` : ''}
          </span>
        </span>
      </label>
    )
  }

  return (
    <AppShell className="ui-v2 uav-page app-shell--centered app-shell--scrollable-sm app-shell--scrollable-short">
      <UiPageHeader
        className="uav-page-header"
        title={displayName}
        description={headerDescription}
        actions={
          <>
            <UiStatusBadge tone={statusTone} title={statusText}>
              {statusText}
            </UiStatusBadge>
            <UiBatteryBadge battery={robotState?.battery} />
            {backHomeButton}
          </>
        }
      />

      <AppShellBody>
        <div className="uav-page-body">
          <section className="uav-status-section" aria-label="当前 UAV 实时信息">
            <ul className="uav-telemetry-strip">
              <li className="uav-telemetry-cell">
                <span className="uav-telemetry-label">工作状态</span>
                <span className="uav-telemetry-value" title={missionText}>
                  {formatTelemetryText(missionText)}
                </span>
              </li>
              <li className="uav-telemetry-cell">
                <span className="uav-telemetry-label">飞行状态</span>
                <span className="uav-telemetry-value" title={flightStatusText}>
                  {formatTelemetryText(flightStatusText)}
                </span>
              </li>
              <li className="uav-telemetry-cell">
                <span className="uav-telemetry-label">定位模式</span>
                <span className="uav-telemetry-value" title={locModeText}>
                  {formatTelemetryText(locModeText)}
                </span>
              </li>
              <li className="uav-telemetry-cell uav-telemetry-cell--wide">
                <span className="uav-telemetry-label">位置</span>
                <span className="uav-telemetry-value uav-mono" title={positionText}>
                  {positionText}
                </span>
              </li>
              <li className="uav-telemetry-cell uav-telemetry-cell--wide">
                <span className="uav-telemetry-label">速度</span>
                <span className="uav-telemetry-value uav-mono" title={velocityText}>
                  {velocityText}
                </span>
              </li>
            </ul>
          </section>

          <UiPanel className="uav-work-panel" title="工作入口">
            <div className="uav-work-grid">
              {workEntries.map((entry) => (
                <button
                  key={entry.label}
                  type="button"
                  className={`uav-work-entry${entry.featured ? ' is-featured' : ''}${entry.disabled ? ' is-disabled' : ''}`}
                  onClick={entry.onClick}
                  disabled={entry.disabled}
                  title={entry.disabledHint}
                  aria-label={
                    entry.disabled && entry.disabledHint
                      ? `${entry.label}（${entry.disabledHint}）`
                      : entry.label
                  }
                >
                  <span className="uav-work-entry__copy">
                    <span className="uav-work-entry__label">{entry.label}</span>
                    <span className="uav-work-entry__desc">{entry.desc}</span>
                  </span>
                  <span className="uav-work-entry__icon" aria-hidden="true">
                    {entry.icon}
                  </span>
                  {entry.disabled && (
                    <span className="uav-work-entry__badge">暂未接入</span>
                  )}
                </button>
              ))}
            </div>
          </UiPanel>

          <div className="uav-page-lower">
          <UiPanel className="uav-settings-panel">
            <div className="uav-settings-body">
              <div className="uav-setting-field">
                <div className="uav-setting-copy">
                  <span className="uav-setting-label" id="uav-device-name-label">
                    设备名称
                  </span>
                </div>
                {isEditingId ? (
                  <div className="uav-setting-controls">
                    <input
                      className="uav-name-input"
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      aria-labelledby="uav-device-name-label"
                      aria-label="设备名称"
                    />
                    <button
                      type="button"
                      className="ui-control ui-control--secondary"
                      onClick={handleConfirmId}
                      disabled={renameBusy}
                    >
                      {renameBusy ? '保存中…' : '确认'}
                    </button>
                  </div>
                ) : (
                  <div className="uav-setting-controls">
                    <span className="uav-setting-value uav-setting-value--wrap">{displayName}</span>
                    <button
                      type="button"
                      className="ui-control ui-control--text"
                      onClick={handleEditId}
                    >
                      编辑
                    </button>
                  </div>
                )}
              </div>
              <UiTextAlert open={Boolean(renameError)} className="uav-inline-error">
                <span>{renameError}</span>
                <button
                  type="button"
                  className="ui-control ui-control--text uav-inline-retry"
                  onClick={handleConfirmId}
                  disabled={renameBusy}
                >
                  重试
                </button>
              </UiTextAlert>

              <div className="uav-settings-pair">
                <div className="uav-setting-field uav-setting-field--stack">
                  <div className="uav-setting-copy">
                    <span className="uav-setting-label">低电量行为</span>
                    <span className="uav-setting-hint">仅预设，不会立即返航或降落</span>
                  </div>
                  <UiSegmentedControl
                    aria-label="低电量行为"
                    className="uav-setting-segmented"
                    value={lowBatteryMode}
                    onChange={handleLowBatteryModeChange}
                    options={[
                      { value: 'return', label: '返航', disabled: lowBatteryBusy },
                      { value: 'land', label: '降落', disabled: lowBatteryBusy },
                    ]}
                  />
                </div>

                <div className="uav-setting-field uav-setting-field--stack">
                  <div className="uav-setting-copy">
                    <span className="uav-setting-label">灯光亮度</span>
                    <span className="uav-setting-hint">0–5 档，改后立即提交</span>
                  </div>
                  <UiSegmentedControl
                    aria-label="灯光亮度"
                    className="uav-setting-segmented"
                    value={lightLevelKey}
                    onChange={(value) => handleLightLevelChange(Number(value))}
                    options={LIGHT_LEVEL_OPTIONS.map((opt) => ({
                      ...opt,
                      disabled: lightBusy,
                    }))}
                  />
                </div>
              </div>

              <form className="uav-rtk-form" onSubmit={handleRtkSubmit}>
                <div className="uav-setting-copy">
                  <span className="uav-setting-label">RTK 配置</span>
                </div>
                <div className="uav-rtk-grid">
                  <label className="uav-rtk-field uav-rtk-field--wide">
                    <span>服务地址</span>
                    <input
                      className="uav-rtk-input"
                      value={rtkHost}
                      onChange={(e) => setRtkHost(e.target.value)}
                      aria-label="RTK 服务地址"
                      placeholder="IP 或域名，不含协议和端口"
                      autoComplete="off"
                      disabled={rtkBusy || Boolean(rtkBlockedReason)}
                    />
                  </label>
                  <label className="uav-rtk-field">
                    <span>服务端口</span>
                    <input
                      className="uav-rtk-input"
                      value={rtkPort}
                      onChange={(e) => setRtkPort(e.target.value)}
                      aria-label="RTK 服务端口"
                      inputMode="numeric"
                      placeholder="1–65535"
                      autoComplete="off"
                      disabled={rtkBusy || Boolean(rtkBlockedReason)}
                    />
                  </label>
                  <label className="uav-rtk-field">
                    <span>挂载点</span>
                    <input
                      className="uav-rtk-input"
                      value={rtkMountpoint}
                      onChange={(e) => setRtkMountpoint(e.target.value)}
                      aria-label="RTK 挂载点"
                      placeholder="按服务商提供的挂载点填写"
                      autoComplete="off"
                      disabled={rtkBusy || Boolean(rtkBlockedReason)}
                    />
                  </label>
                  <label className="uav-rtk-field">
                    <span>账号</span>
                    <input
                      className="uav-rtk-input"
                      value={rtkUsername}
                      onChange={(e) => setRtkUsername(e.target.value)}
                      aria-label="RTK 账号"
                      autoComplete="off"
                      disabled={rtkBusy || Boolean(rtkBlockedReason)}
                    />
                  </label>
                  <label className="uav-rtk-field">
                    <span>密码</span>
                    <input
                      className="uav-rtk-input"
                      type="password"
                      value={rtkPassword}
                      onChange={(e) => setRtkPassword(e.target.value)}
                      aria-label="RTK 密码"
                      autoComplete="new-password"
                      disabled={rtkBusy || Boolean(rtkBlockedReason)}
                    />
                  </label>
                </div>
                <label className="uav-rtk-tls">
                  <input
                    type="checkbox"
                    checked={rtkTls}
                    onChange={(e) => setRtkTls(e.target.checked)}
                    aria-label="启用 TLS"
                    disabled={rtkBusy || Boolean(rtkBlockedReason)}
                  />
                  <span>启用 TLS（不勾选则下发 false）</span>
                </label>
                {rtkBlockedReason ? <p className="uav-setting-hint">{rtkBlockedReason}</p> : null}
                <div className="uav-rtk-actions">
                  <button
                    type="submit"
                    className="ui-control ui-control--secondary"
                    disabled={rtkBusy || Boolean(rtkBlockedReason)}
                  >
                    {rtkBusy ? '保存中…' : '保存 RTK 配置'}
                  </button>
                </div>
                <UiTextAlert open={Boolean(rtkError)} className="uav-inline-error">
                  <span>{rtkError}</span>
                </UiTextAlert>
                {rtkNotice ? <p className="uav-rtk-note">{rtkNotice}</p> : null}
              </form>

            </div>
          </UiPanel>

          <UiPanel className="uav-sync-panel" title="场景同步">
            <div className="uav-sync-body">
              <div className="uav-sync-folder" aria-label="网络文件夹状态">
                <div className="uav-sync-folder__head">
                  <div className="uav-setting-copy">
                    <span className="uav-setting-label">网络文件夹</span>
                  </div>
                  <UiStatusBadge tone={syncFolderTone}>{syncFolderStatusText}</UiStatusBadge>
                </div>
                {syncSceneRootText && (
                  <p className="uav-sync-path" title={syncSceneRootText}>
                    {syncSceneRootText}
                  </p>
                )}
                {(syncStatusLoading || syncEgressText) && (
                  <p className="uav-sync-egress">
                    {syncStatusLoading ? '出口检测中…' : syncEgressText}
                  </p>
                )}
                {syncCacheNote ? <p className="uav-sync-cache-note">{syncCacheNote}</p> : null}
                <button
                  type="button"
                  className="ui-control ui-control--secondary uav-sync-check-btn"
                  onClick={refreshSyncStatus}
                  disabled={syncStatusLoading}
                >
                  {syncStatusLoading ? '检测中…' : '检测连接'}
                </button>
              </div>

              <div className="uav-sync-ops" role="group" aria-label="同步方向">
                <div className="uav-sync-op">
                  <div className="uav-sync-op__copy">
                    <span className="uav-sync-op__title">同步场景</span>
                    <span className="uav-sync-op__flow">无人机共享目录 → 本机资源库</span>
                  </div>
                  <button
                    type="button"
                    className="ui-control ui-control--primary uav-sync-op__btn"
                    onClick={handlePreviewScenes}
                    disabled={syncBusy || syncPreviewBusy || !syncStatus?.reachable}
                  >
                    {syncPreviewBusy && syncMode === 'pull'
                      ? '对比中…'
                      : syncBusy && syncMode === 'pull'
                        ? '同步中…'
                        : '同步场景'}
                  </button>
                </div>

                <div className="uav-sync-op">
                  <div className="uav-sync-op__copy">
                    <span className="uav-sync-op__title">备份到无人机</span>
                    <span className="uav-sync-op__flow">本机优化点云 → 无人机共享目录</span>
                  </div>
                  <button
                    type="button"
                    className="ui-control ui-control--secondary uav-sync-op__btn"
                    onClick={handlePreviewPushScenes}
                    disabled={syncBusy || syncPreviewBusy || !syncStatus?.reachable}
                  >
                    {syncPreviewBusy && syncMode === 'push'
                      ? '对比中…'
                      : syncBusy && syncMode === 'push'
                        ? '备份中…'
                        : '备份到无人机'}
                  </button>
                </div>
              </div>
            </div>
          </UiPanel>
          </div>
        </div>
      </AppShellBody>

      <UiModal
        open={syncPreviewBusy}
        backdropClassName="ui-v2 uav-sync-modal-backdrop"
        panelClassName="uav-sync-modal"
        ariaModal
        aria-label={syncMode === 'pull' ? '正在对比场景' : '正在对比可备份点云'}
      >
        <h2 className="uav-sync-modal-title">
          {syncMode === 'pull' ? '正在对比场景' : '正在对比可备份点云'}
        </h2>
        <div className="uav-sync-modal-spinner" aria-hidden="true" />
        <p className="uav-sync-modal-lead">
          {syncMode === 'pull'
            ? '正在对比无人机与本机场景文件，请稍候。'
            : '正在对比本机 uav/ 点云与无人机共享目录，请稍候。'}
        </p>
        {syncSceneRootText && <p className="uav-sync-modal-path">{syncSceneRootText}</p>}
        <p className="uav-sync-modal-elapsed">已等待{formatSyncElapsed(syncElapsedSec)}</p>
      </UiModal>

      <UiModal
        open={syncBusy}
        backdropClassName="ui-v2 uav-sync-modal-backdrop"
        panelClassName="uav-sync-modal"
        ariaModal
        aria-label={syncBusyTitle}
      >
        <h2 className="uav-sync-modal-title">{syncBusyTitle}</h2>
        <div className="uav-sync-modal-spinner" aria-hidden="true" />
        <p className="uav-sync-modal-lead">{syncBusyLead}</p>
        {syncMode === 'pull' ? (
          <ul className="uav-sync-modal-steps">
            <li>任务场景点云（uav/）</li>
            <li>航线文件（route/）</li>
            <li>建图视频（visible.mp4 / infrared.mp4）</li>
            <li>巡检归档（inspect-result/）</li>
          </ul>
        ) : (
          <ul className="uav-sync-modal-steps">
            <li>本机 scene/&lt;场景&gt;/uav/&lt;场景&gt;.pcd</li>
            <li>写入共享目录 scenes/&lt;场景&gt;/&lt;场景&gt;.pcd</li>
            <li>无场景目录时自动新建</li>
          </ul>
        )}
        {syncSceneRootText && <p className="uav-sync-modal-path">{syncSceneRootText}</p>}
        <p className="uav-sync-modal-elapsed">已等待{formatSyncElapsed(syncElapsedSec)}</p>
        <p className="uav-sync-modal-note">完成前请勿关闭页面。</p>
      </UiModal>

      <UiModal
        open={syncPreviewOpen && !syncPreviewBusy && !syncBusy}
        backdropClassName="ui-v2 uav-sync-modal-backdrop"
        panelClassName="uav-sync-modal uav-sync-modal--select"
        onBackdropClick={closeSyncPreviewModal}
        ariaModal
        aria-label={syncPreviewTitle}
      >
        <h2 className="uav-sync-modal-title">{syncPreviewTitle}</h2>
        {syncPreview && syncPreview.changes.length === 0 ? (
          <p className="uav-sync-modal-lead">
            {syncPreview.errors.length > 0
              ? syncMode === 'pull'
                ? '未能列出可同步文件，请查看错误信息。'
                : '未能列出可备份点云，请查看错误信息。'
              : syncEmptyLead}
          </p>
        ) : (
          <>
            <p className="uav-sync-modal-lead">{syncPreviewLead}</p>
            {previewHasOverwrite && (
              <p className="uav-sync-overwrite-notice" role="note">
                标记为「覆盖」的项会用源文件替换目标侧已有文件；不会删除其它未列出的文件。
              </p>
            )}
            <div className="uav-sync-select-toolbar">
              <label className="uav-sync-select-all">
                <input
                  type="checkbox"
                  checked={
                    Boolean(syncPreview?.changes.length) &&
                    selectedSyncCount === (syncPreview?.changes.length ?? 0)
                  }
                  onChange={(e) => toggleAllSyncItems(e.target.checked)}
                />
                全选
              </label>
              <span className="uav-sync-select-count">已选{selectedSyncCount}</span>
            </div>
            <div className="uav-sync-select-list">
              {syncPreviewGroups.map((group) => {
                const expanded = expandedSyncScenes.has(group.sceneKey)
                const selectedInGroup = group.items.filter((item) => selectedSyncIds.has(item.id)).length
                const panelId = `uav-sync-scene-${encodeURIComponent(group.sceneKey)}`
                return (
                  <section
                    key={group.sceneKey}
                    className={`uav-sync-select-group${expanded ? ' is-open' : ''}`}
                  >
                    <h3 className="uav-sync-select-scene-heading">
                      <button
                        type="button"
                        className="uav-sync-select-scene"
                        aria-expanded={expanded}
                        aria-controls={expanded ? panelId : undefined}
                        onClick={() => toggleSyncSceneExpanded(group.sceneKey)}
                      >
                        <span className="uav-sync-select-scene-chevron" aria-hidden="true" />
                        <span className="uav-sync-select-scene-name">{group.sceneKey}</span>
                        <span className="uav-sync-select-scene-meta">
                          已选{selectedInGroup}/{group.items.length}
                        </span>
                      </button>
                    </h3>
                    {expanded ? (
                      <ul id={panelId} className="uav-sync-select-items">
                        {splitSceneSyncRows(group.items).map((row) => {
                          if (row.type === 'file') {
                            return (
                              <li key={row.item.id}>{renderSyncSelectItem(row.item, row.label)}</li>
                            )
                          }
                          const folderKey = `${group.sceneKey}/${row.taskId}`
                          const taskOpen = expandedSyncTasks.has(folderKey)
                          const selectedInTask = row.items.filter((entry) =>
                            selectedSyncIds.has(entry.item.id),
                          ).length
                          const taskPanelId = `uav-sync-task-${encodeURIComponent(folderKey)}`
                          return (
                            <li
                              key={folderKey}
                              className={`uav-sync-select-task${taskOpen ? ' is-open' : ''}`}
                            >
                              <button
                                type="button"
                                className="uav-sync-select-scene"
                                aria-expanded={taskOpen}
                                aria-controls={taskOpen ? taskPanelId : undefined}
                                onClick={() => toggleSyncTaskExpanded(folderKey)}
                              >
                                <span className="uav-sync-select-scene-chevron" aria-hidden="true" />
                                <span className="uav-sync-select-scene-name">{row.label}</span>
                                <span className="uav-sync-select-scene-meta">
                                  已选{selectedInTask}/{row.items.length}
                                </span>
                              </button>
                              {taskOpen ? (
                                <ul id={taskPanelId} className="uav-sync-select-items">
                                  {row.items.map((entry) => (
                                    <li key={entry.item.id}>
                                      {renderSyncSelectItem(entry.item, entry.label)}
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                            </li>
                          )
                        })}
                      </ul>
                    ) : null}
                  </section>
                )
              })}
            </div>
          </>
        )}
        {syncPreview && syncPreview.errors.length > 0 && (
          <div className="uav-sync-result-section is-error">
            <h3 className="uav-sync-result-section-title">对比失败（{syncPreview.errors.length}）</h3>
            <ul className="uav-sync-result-list">
              {syncPreview.errors.map((e) => (
                <li key={`${e.sceneKey ?? ''}-${e.error}`}>
                  {(e.sceneKey?.trim() || '—') + '：' + formatSceneSyncError(e.error)}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="uav-sync-modal-actions">
          <button
            type="button"
            className="ui-control ui-control--secondary"
            onClick={closeSyncPreviewModal}
          >
            取消
          </button>
          <button
            type="button"
            className="ui-control ui-control--primary"
            onClick={handleConfirmSyncScenes}
            disabled={selectedSyncCount === 0 || syncBusy}
          >
            {syncConfirmLabel}（{selectedSyncCount}）
          </button>
        </div>
      </UiModal>

      <UiModal
        open={syncResultOpen && !syncBusy && !syncPreviewBusy}
        backdropClassName="ui-v2 uav-sync-modal-backdrop"
        panelClassName={`uav-sync-modal uav-sync-modal--result${syncResultPartial ? ' has-partial-failure' : ''}`}
        onBackdropClick={closeSyncResultModal}
        ariaModal
        aria-label={syncResultTitle}
      >
        <h2 className="uav-sync-modal-title">{syncResultTitle}</h2>
        {syncFailureMessage ? (
          <p className="uav-sync-modal-error">{syncFailureMessage}</p>
        ) : syncResultSections.length === 0 ? (
          <p className="uav-sync-modal-lead">{syncResultEmptyLead}</p>
        ) : (
          <div className="uav-sync-result-sections">
            {syncResultSections.map((section) => (
              <section
                key={section.title}
                className={`uav-sync-result-section${section.tone === 'error' ? ' is-error' : ''}`}
              >
                <h3 className="uav-sync-result-section-title">{section.title}</h3>
                <ul className="uav-sync-result-list">
                  {section.items.map((item) => (
                    <li key={`${section.title}-${item}`}>{item}</li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        {syncResult && !syncFailureMessage && (
          <p className="uav-sync-modal-elapsed uav-sync-modal-elapsed--result">
            耗时 {formatSyncElapsed(syncElapsedSec)}
          </p>
        )}
        <div className="uav-sync-modal-actions">
          {syncFailureMessage && (
            <button
              type="button"
              className="ui-control ui-control--secondary"
              onClick={() => {
                closeSyncResultModal()
                runPreview(syncMode)
              }}
              disabled={syncBusy || syncPreviewBusy || !syncStatus?.reachable}
            >
              重试
            </button>
          )}
          <button
            type="button"
            className="ui-control ui-control--primary"
            onClick={closeSyncResultModal}
          >
            关闭
          </button>
        </div>
      </UiModal>
    </AppShell>
  )
}

export default UavPage
