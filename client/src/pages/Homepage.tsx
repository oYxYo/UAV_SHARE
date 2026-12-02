import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import './Homepage.css'
import { AppShell, AppShellBody, ScrollRegion } from '../components/layout'
import {
  UiEmptyState,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiStatusBadge,
  UiTextAlert,
  UiToolbar,
  UiToolbarButton,
  type UiStatusTone,
} from '../components/ui'
import { useWs, getWsUrl } from '../ws/WsProvider'
import { getApiBase } from '../api/libraryAssets'
import {
  getBleStatus,
  getBleWifiSuggest,
  provisionBleDevice,
  scanBleDevices,
  type BleDevice,
} from '../api/bleProvision'
import { useUavFleetTelemetry, type UavCard } from '../hooks/useUavFleetTelemetry'
import { uavHref } from '../storage/selectedUav'
import { normalizeSerialNumber } from '../uav/serialNumber'
import { isBusyTaskStatus } from '../types/taskStatus'

type FieldErrors = Partial<Record<'id' | 'ip' | 'port' | 'serialNumber', string>>

const BLE_LAST_SSID_KEY = 'uav.ble.lastWifiSsid'

const readLastBleSsid = () => {
  try {
    return String(localStorage.getItem(BLE_LAST_SSID_KEY) || '').trim()
  } catch {
    return ''
  }
}

const writeLastBleSsid = (ssid: string) => {
  try {
    const value = String(ssid || '').trim()
    if (value) localStorage.setItem(BLE_LAST_SSID_KEY, value)
  } catch {
    // ignore storage failures
  }
}

const uavKeyOf = (uav: Pick<UavCard, 'serialNumber' | 'ip' | 'port'>) =>
  uav.serialNumber || `${uav.ip}:${uav.port}`

const bleErrorText = (reason: string) => {
  const messages: Record<string, string> = {
    sidecar_not_ready: '蓝牙服务尚未就绪',
    sidecar_not_found: '未找到蓝牙配网程序',
    scan_timeout: '蓝牙扫描超时，请重试',
    provision_timeout: '蓝牙连接或配网超时，请重试',
    missing_ssid: '服务端未配置 Wi-Fi 名称',
    wrong_password: 'Wi-Fi 密码错误',
    ssid_not_found: '无人机未找到目标 Wi-Fi',
    wifi_connect_failed: '无人机连接 Wi-Fi 失败',
    ws_not_ready: '无人机服务尚未就绪',
    register_failed: '配网成功，但无人机登记失败',
  }
  return messages[reason] || '蓝牙连接失败，请重试'
}

const uavConnectFailText = (reason?: string | null) => {
  const messages: Record<string, string> = {
    tls_handshake_failed: 'TLS 握手失败，请检查证书 / CA / 端口',
    tls_client_cert_required: 'UAV 要求客户端证书，请检查 Server mTLS 配置',
    cert_mismatch: '证书身份与登记 SN 不一致',
    cert_expired: '证书已过期，请续签后重连',
    cert_revoked: '证书或 SN 已被吊销',
    cert_not_trusted: '证书链或用途校验失败',
    serial_mismatch: 'device_info SN 与登记不一致',
    serial_verify_timeout: '等待 device_info 超时',
    secure_mode_unsupported: '当前 Server 不支持请求的 secureMode',
  }
  if (reason && messages[reason]) return messages[reason]
  if (reason) return `连接失败：${reason}`
  return '连接失败，请检查 SN / IP / 端口或后端服务状态后重试'
}

/** Map fleet card status to a readable label. Unknown values stay unknown. */
export function homepageUavStatusLabel(status: string): string {
  if (status === 'success') return '已连接'
  if (status === 'failed') return '连接失败'
  if (status === '等待中' || status === 'connecting') return '连接中'
  return status?.trim() ? `未知（${status}）` : '未知'
}

/** Map fleet card status to a design-system tone. Unknown is never success. */
export function homepageUavStatusTone(status: string): UiStatusTone {
  if (status === 'success') return 'success'
  if (status === 'failed') return 'danger'
  if (status === '等待中' || status === 'connecting') return 'running'
  return 'neutral'
}

export function homepageServiceStatusLabel(status: string): string {
  if (status === 'open') return '服务已连接'
  if (status === 'connecting') return '正在连接后端服务'
  return '后端服务未连接'
}

export function homepageServiceStatusTone(status: string): UiStatusTone {
  if (status === 'open') return 'success'
  if (status === 'connecting') return 'running'
  return 'danger'
}

const Homepage = () => {
  const navigate = useNavigate()
  const ws = useWs()
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [uavId, setUavId] = useState('')
  const [uavSerial, setUavSerial] = useState('')
  const [uavIp, setUavIp] = useState('')
  const [uavPort, setUavPort] = useState('')
  const [modalStatus, setModalStatus] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [busyUavKeys, setBusyUavKeys] = useState<Set<string>>(() => new Set())

  const [deleteTarget, setDeleteTarget] = useState<UavCard | null>(null)
  const [purgeBusinessData, setPurgeBusinessData] = useState(false)
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [bleEnabled, setBleEnabled] = useState(false)
  const [bleDevices, setBleDevices] = useState<BleDevice[]>([])
  const [bleScanBusy, setBleScanBusy] = useState(false)
  const [bleConnectingAddress, setBleConnectingAddress] = useState('')
  const [connectedBleAddresses, setConnectedBleAddresses] = useState<Set<string>>(() => new Set())
  const [bleStatus, setBleStatus] = useState<string | null>(null)
  const [bleError, setBleError] = useState<string | null>(null)
  const [wifiModalAddress, setWifiModalAddress] = useState('')
  const [wifiModalName, setWifiModalName] = useState('')
  const [wifiSsid, setWifiSsid] = useState('')
  const [wifiPassword, setWifiPassword] = useState('')
  const [wifiSsidSource, setWifiSsidSource] = useState<'host' | 'last' | 'default' | 'none'>('none')
  const [hasDefaultPassword, setHasDefaultPassword] = useState(false)
  const [wifiSuggestBusy, setWifiSuggestBusy] = useState(false)
  const [wifiFormError, setWifiFormError] = useState<string | null>(null)

  const pendingAddRef = useRef<{
    serialNumber: string
    ip: string
    port: string
    timeoutId: number | null
  } | null>(null)

  const mergeBleDevices = useCallback((devices: BleDevice[]) => {
    setBleDevices((current) => {
      const byAddress = new Map(current.map((device) => [device.address, device]))
      for (const device of devices) {
        if (!device.address) continue
        byAddress.set(device.address, { ...byAddress.get(device.address), ...device })
      }
      return Array.from(byAddress.values()).sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999))
    })
  }, [])

  const clearPendingAdd = () => {
    const pending = pendingAddRef.current
    if (pending?.timeoutId != null) {
      window.clearTimeout(pending.timeoutId)
    }
    pendingAddRef.current = null
    setConfirmBusy(false)
  }

  const { uavs } = useUavFleetTelemetry(ws, {
    onStatus: ({ serialNumber, ip, port, status, reason }) => {
      const pending = pendingAddRef.current
      if (!pending) return
      const snMatch = pending.serialNumber && serialNumber && pending.serialNumber === serialNumber
      const epMatch = pending.ip === String(ip) && String(pending.port) === String(port)
      if (!snMatch && !epMatch) return
      if (status === 'connecting') return
      if (status === 'success') {
        setModalStatus(null)
        setFieldErrors({})
        setUavId('')
        setUavSerial('')
        setUavIp('')
        setUavPort('')
        setIsModalOpen(false)
      } else {
        setModalStatus(uavConnectFailText(reason))
      }
      clearPendingAdd()
    },
  })

  const isValidIpOrHostname = (value: string) => {
    const v = value.trim()
    if (!v) return false
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) {
      const parts = v.split('.').map((n) => Number(n))
      return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    }
    if (v === 'localhost') return true
    if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(v)) return true
    return false
  }

  const validateAddUav = (id: string, serial: string, ip: string, port: string): FieldErrors => {
    const errors: FieldErrors = {}
    const tid = id.trim()
    const tip = ip.trim()
    const tport = port.trim()
    const sn = normalizeSerialNumber(serial)

    if (!tid) errors.id = '请输入显示名称'
    if (!sn) errors.serialNumber = '请输入有效序列号 PP-MMMM-YYMM-NNNNNN-C'
    if (!tip) errors.ip = '请输入 IP 或主机名'
    else if (!isValidIpOrHostname(tip)) errors.ip = 'IP/主机名格式不正确'

    if (!tport) errors.port = '请输入端口号'
    else if (!/^\d{1,5}$/.test(tport)) errors.port = '端口号应为 1–65535 的数字'
    else {
      const p = Number(tport)
      if (!Number.isInteger(p) || p < 1 || p > 65535) errors.port = '端口号应为 1–65535'
    }
    return errors
  }

  useEffect(() => {
    return () => {
      clearPendingAdd()
    }
  }, [])

  useEffect(() => {
    if (ws.status === 'closed' || ws.status === 'error') {
      clearPendingAdd()
    }
  }, [ws.status])

  const handleBleScan = useCallback(async () => {
    setBleScanBusy(true)
    setBleError(null)
    setBleStatus('正在扫描附近的无人机蓝牙…')
    try {
      const result = await scanBleDevices()
      mergeBleDevices(result.devices)
      setBleStatus(null)
    } catch (error) {
      setBleStatus(null)
      setBleError(bleErrorText(error instanceof Error ? error.message : 'scan_failed'))
    } finally {
      setBleScanBusy(false)
    }
  }, [mergeBleDevices])

  useEffect(() => {
    let cancelled = false
    void getBleStatus()
      .then((status) => {
        if (cancelled) return
        setBleEnabled(status.enabled)
        mergeBleDevices(status.devices)
        if (status.enabled && status.ready) void handleBleScan()
      })
      .catch(() => {
        // BLE is optional; keep manual UAV connection available when its status cannot be loaded.
      })
    return () => {
      cancelled = true
    }
  }, [handleBleScan, mergeBleDevices])

  useEffect(() => {
    const offBle = ws.subscribe('ble_provision_event', (msg) => {
      const event = msg.data as {
        type?: string
        address?: string
        name?: string
        rssi?: number | null
        phase?: string
        ok?: boolean
        reason?: string
      } | undefined
      if (!event) return
      if (event.type === 'device_found' && event.address) {
        setBleEnabled(true)
        mergeBleDevices([{
          address: event.address,
          name: event.name || '',
          rssi: event.rssi ?? null,
          lastSeenAt: new Date().toISOString(),
        }])
        return
      }
      if (event.address && event.address !== bleConnectingAddress) return
      if (event.type === 'wifi_status') {
        const phaseText: Record<string, string> = {
          connecting_wifi: '已连接蓝牙，正在连接 Wi-Fi…',
          got_ip: '无人机已接入 Wi-Fi，正在等待服务就绪…',
          ws_ready: '无人机服务已就绪，正在加入列表…',
        }
        setBleStatus(phaseText[event.phase || ''] || '正在配置无人机…')
      } else if (event.type === 'provision_result' && event.ok === true && event.address) {
        setConnectedBleAddresses((current) => new Set(current).add(event.address!))
        setBleStatus('无人机已连接')
      } else if (event.type === 'provision_result' && event.ok === false) {
        setBleError(bleErrorText(event.reason || 'ble_operation_failed'))
      }
    })
    return offBle
  }, [bleConnectingAddress, mergeBleDevices, ws])

  const closeWifiModal = () => {
    if (bleConnectingAddress) return
    setWifiModalAddress('')
    setWifiModalName('')
    setWifiFormError(null)
  }

  const openWifiModal = async (address: string, name?: string) => {
    if (!address || bleConnectingAddress) return
    setWifiModalAddress(address)
    setWifiModalName(name || '')
    setWifiPassword('')
    setWifiFormError(null)
    setWifiSuggestBusy(true)
    const lastSsid = readLastBleSsid()
    try {
      const suggest = await getBleWifiSuggest()
      setHasDefaultPassword(Boolean(suggest.hasDefaultPassword))
      if (suggest.hostSsid) {
        setWifiSsid(suggest.hostSsid)
        setWifiSsidSource('host')
      } else if (lastSsid) {
        setWifiSsid(lastSsid)
        setWifiSsidSource('last')
      } else if (suggest.defaultSsid) {
        setWifiSsid(suggest.defaultSsid)
        setWifiSsidSource('default')
      } else {
        setWifiSsid('')
        setWifiSsidSource('none')
      }
    } catch {
      if (lastSsid) {
        setWifiSsid(lastSsid)
        setWifiSsidSource('last')
      } else {
        setWifiSsid('')
        setWifiSsidSource('none')
      }
      setHasDefaultPassword(false)
    } finally {
      setWifiSuggestBusy(false)
    }
  }

  const handleBleConnect = async () => {
    const address = wifiModalAddress
    const ssid = wifiSsid.trim()
    if (!address || bleConnectingAddress) return
    if (!ssid) {
      setWifiFormError('请输入 Wi-Fi 名称')
      return
    }

    setBleConnectingAddress(address)
    setBleError(null)
    setWifiFormError(null)
    setBleStatus('正在连接无人机蓝牙…')
    try {
      const credentials: { ssid: string; password?: string } = { ssid }
      // Omit password so server can fall back to `.env`; send "" only when user clears intentionally via open-network later if needed.
      if (wifiPassword.length > 0) {
        credentials.password = wifiPassword
      }
      await provisionBleDevice(address, credentials)
      writeLastBleSsid(ssid)
      setConnectedBleAddresses((current) => new Set(current).add(address))
      setBleStatus('无人机已连接')
      setWifiModalAddress('')
      setWifiModalName('')
      setWifiPassword('')
    } catch (error) {
      setBleStatus(null)
      setBleError(bleErrorText(error instanceof Error ? error.message : 'ble_operation_failed'))
    } finally {
      setBleConnectingAddress('')
    }
  }

  useEffect(() => {
    const markBusy = (key: string, busy: boolean) => {
      setBusyUavKeys((prev) => {
        const next = new Set(prev)
        if (busy) next.add(key)
        else next.delete(key)
        return next
      })
    }

    const offMapping = ws.subscribe('mapping_task_status', (msg) => {
      const d = (msg as { data?: { key?: string; uavKey?: string; serialNumber?: string; ip?: string; port?: string; status?: string } }).data
      if (!d) return
      const key =
        (typeof d.serialNumber === 'string' && d.serialNumber) ||
        (typeof d.key === 'string' && d.key) ||
        (typeof d.uavKey === 'string' && d.uavKey) ||
        (d.ip && d.port ? `${d.ip}:${d.port}` : '')
      if (!key) return
      markBusy(key, isBusyTaskStatus(d.status))
    })

    const offInspect = ws.subscribe('inspect_task_status', (msg) => {
      const d = (msg as { data?: { key?: string; uavKey?: string; serialNumber?: string; ip?: string; port?: string; status?: string } }).data
      if (!d) return
      const key =
        (typeof d.serialNumber === 'string' && d.serialNumber) ||
        (typeof d.key === 'string' && d.key) ||
        (typeof d.uavKey === 'string' && d.uavKey) ||
        (d.ip && d.port ? `${d.ip}:${d.port}` : '')
      if (!key) return
      markBusy(key, isBusyTaskStatus(d.status))
    })

    const offRemoveErr = ws.subscribe('uav_remove_error', (msg) => {
      const d = (msg as { data?: { reason?: string; ip?: string; port?: string } }).data
      if (!d) return
      if (
        deleteTarget &&
        (d.ip !== deleteTarget.ip || String(d.port) !== String(deleteTarget.port))
      ) {
        return
      }
      setDeleteBusy(false)
      if (d.reason === 'uav_busy') {
        setDeleteError('该无人机有任务正在执行，请结束后再删除')
        if (d.ip && d.port) {
          setBusyUavKeys((prev) => new Set(prev).add(`${d.ip}:${d.port}`))
        }
        return
      }
      setDeleteError(d.reason === 'missing_fields' ? '参数不完整' : '删除失败，请稍后重试')
    })

    const offRemoveAck = ws.subscribe('uav_remove_ack', (msg) => {
      const d = (msg as { data?: { ip?: string; port?: string } }).data
      if (!d || !deleteTarget) return
      if (d.ip !== deleteTarget.ip || String(d.port) !== String(deleteTarget.port)) return
      setDeleteBusy(false)
      setDeleteTarget(null)
      setPurgeConfirmOpen(false)
      setPurgeBusinessData(false)
      setDeleteError(null)
      setBusyUavKeys((prev) => {
        const next = new Set(prev)
        next.delete(uavKeyOf(deleteTarget))
        return next
      })
    })

    return () => {
      offMapping()
      offInspect()
      offRemoveErr()
      offRemoveAck()
    }
  }, [ws, deleteTarget])

  const handleRetryWs = () => {
    clearPendingAdd()
    ws.reconnect()
  }

  const handleGuide = () => {
    navigate('/guide')
  }

  const openAddModal = () => {
    setModalStatus(null)
    setFieldErrors({})
    setConfirmBusy(false)
    setIsModalOpen(true)
  }

  const handleConfirmAddUav = () => {
    const errors = validateAddUav(uavId, uavSerial, uavIp, uavPort)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    if (ws.status !== 'open') {
      setModalStatus('WS未连接，请点击“重试连接”后再试')
      return
    }

    const ip = uavIp.trim()
    const port = uavPort.trim()
    const serialNumber = normalizeSerialNumber(uavSerial)!

    clearPendingAdd()
    setConfirmBusy(true)
    setModalStatus('连接中...')

    pendingAddRef.current = {
      serialNumber,
      ip,
      port,
      timeoutId: window.setTimeout(() => {
        pendingAddRef.current = null
        setConfirmBusy(false)
        setModalStatus('连接超时，请检查SN / IP / 端口或后端服务状态后重试')
      }, 15000),
    }

    const ok = ws.sendJson({
      type: 'add_uav',
      data: {
        id: uavId.trim(),
        serialNumber,
        ip,
        port,
        secureMode: (import.meta as any).env?.VITE_UAV_SECURE_MODE || undefined,
      },
    })
    if (!ok) {
      clearPendingAdd()
      setModalStatus('发送失败（WS异常），请重试连接')
    }
  }

  const beginDelete = (uav: UavCard) => {
    setDeleteTarget(uav)
    setPurgeBusinessData(false)
    setPurgeConfirmOpen(false)
    setDeleteError(null)
  }

  const closeDeleteModal = () => {
    if (deleteBusy) return
    setDeleteTarget(null)
    setPurgeConfirmOpen(false)
    setPurgeBusinessData(false)
    setDeleteError(null)
  }

  const sendRemoveUav = (purge: boolean) => {
    if (!deleteTarget) return
    if (ws.status !== 'open') {
      setDeleteError('WS未连接，请先重试连接')
      return
    }
    setDeleteBusy(true)
    setDeleteError(null)
    const ok = ws.sendJson({
      type: 'remove_uav',
      data: {
        id: deleteTarget.id,
        serialNumber: deleteTarget.serialNumber,
        ip: deleteTarget.ip,
        port: deleteTarget.port,
        purgeBusinessData: purge,
      },
    })
    if (!ok) {
      setDeleteBusy(false)
      setDeleteError('发送失败（WS异常），请重试连接')
    }
  }

  const handleDeletePrimaryConfirm = () => {
    if (!deleteTarget) return
    if (purgeBusinessData) {
      setPurgeConfirmOpen(true)
      return
    }
    sendRemoveUav(false)
  }

  const deleteTargetBusy = useMemo(() => {
    if (!deleteTarget) return false
    return busyUavKeys.has(uavKeyOf(deleteTarget))
  }, [busyUavKeys, deleteTarget])

  const wsDisconnected = ws.status === 'closed' || ws.status === 'error'
  const showBlePanel = bleEnabled || bleDevices.length > 0 || Boolean(bleStatus) || Boolean(bleError)
  const wifiModalOpen = Boolean(wifiModalAddress)
  const scanDisabled = bleScanBusy || Boolean(bleConnectingAddress)

  const renderUavEmpty = () => {
    if (ws.status === 'connecting') {
      return (
        <UiEmptyState
          centered
          className="homepage-empty"
          title="正在连接服务"
          description="正在连接后端服务，请稍候。连接成功后将显示已登记的无人机。"
        />
      )
    }
    if (wsDisconnected) {
      return (
        <UiEmptyState
          centered
          className="homepage-empty"
          title="服务连接失败"
          description="无法获取最新设备列表。请检查后端服务后重试连接。"
          action={
            <button type="button" className="ui-control ui-control--secondary" onClick={handleRetryWs}>
              重试连接
            </button>
          }
        />
      )
    }
    return (
      <UiEmptyState
        centered
        className="homepage-empty"
        title="暂无已登记的无人机"
        description="使用「添加无人机」手动登记并连接。显示名称与机身序列号需分别填写。"
        action={
          <button type="button" className="ui-control ui-control--primary" onClick={openAddModal}>
            添加无人机
          </button>
        }
      />
    )
  }

  return (
    <AppShell className="ui-v2 homepage homepage-page app-shell--scrollable-sm">
      <header className="homepage-topbar">
        <div className="homepage-brand">UAV 巡检系统</div>
        <nav className="homepage-nav" aria-label="站点导航">
          <button
            className="ui-control ui-control--text homepage-nav-link"
            type="button"
            onClick={() => navigate('/inspection-data')}
          >
            巡检归档
          </button>
          <button className="ui-control ui-control--text homepage-nav-link" type="button" onClick={handleGuide}>
            使用指引
          </button>
        </nav>
      </header>

      <AppShellBody>
        <ScrollRegion>
          <main className="homepage-main">
            <UiPageHeader
              className="homepage-page-header"
              title="设备总览"
              actions={
                <>
                  <div className="homepage-service" role="group" aria-label="后端服务连接">
                    <span className="homepage-service-status" tabIndex={0}>
                      <UiStatusBadge tone={homepageServiceStatusTone(ws.status)}>
                        {homepageServiceStatusLabel(ws.status)}
                      </UiStatusBadge>
                      <span className="homepage-service-diag" role="tooltip">
                        <span>API：{getApiBase() || '当前站点'}</span>
                        <span>WS：{getWsUrl()}</span>
                      </span>
                    </span>
                    {wsDisconnected && (
                      <button
                        type="button"
                        className="ui-control ui-control--secondary homepage-service-retry"
                        onClick={handleRetryWs}
                      >
                        重试连接
                      </button>
                    )}
                  </div>
                  <button type="button" className="ui-control ui-control--primary" onClick={openAddModal}>
                    添加无人机
                  </button>
                </>
              }
            />

            <UiTextAlert open={wsDisconnected && uavs.length > 0} className="homepage-service-note">
              设备列表来自缓存，状态暂未更新。
            </UiTextAlert>
            <UiTextAlert open={ws.status === 'connecting' && uavs.length > 0} className="homepage-service-note">
              正在连接后端服务，设备列表可能尚未更新。
            </UiTextAlert>

            <section className="homepage-uav-section" aria-labelledby="homepage-uav-title">
              <h2 id="homepage-uav-title" className="homepage-section-title">
              已登记无人机
              </h2>
              {uavs.length === 0 ? (
                renderUavEmpty()
              ) : (
                <div className="homepage-uav-cards">
                  {uavs.map((uav) => {
                    const key = uavKeyOf(uav)
                    const taskBusy = busyUavKeys.has(key)
                    const deleteDisabled = taskBusy || deleteBusy || ws.status !== 'open'
                    const deleteReason = taskBusy
                      ? '任务执行中，暂不可删除'
                      : ws.status !== 'open'
                        ? '服务未连接，暂不可删除'
                        : '从列表移除'
                    const openDetail = () => navigate(uavHref('/uav', uav), { state: { uav } })
                    return (
                      <div
                        key={key}
                        data-uav-key={key}
                        className="homepage-uav-card"
                        role="button"
                        tabIndex={0}
                        aria-label={`打开 ${uav.id || '无人机'} 详情`}
                        onClick={openDetail}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            openDetail()
                          }
                        }}
                      >
                        <div className="homepage-uav-card-header">
                          <span className="homepage-uav-card-id" title={uav.id || undefined}>
                            {uav.id || '未命名'}
                          </span>
                          <UiStatusBadge tone={homepageUavStatusTone(uav.status)}>
                            {homepageUavStatusLabel(uav.status)}
                          </UiStatusBadge>
                          <span
                            className="homepage-uav-card-delete-wrap"
                            onClick={(e) => {
                              e.stopPropagation()
                              e.preventDefault()
                            }}
                            onKeyDown={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="ui-control ui-control--danger-soft homepage-uav-card-delete"
                              disabled={deleteDisabled}
                              title={deleteReason}
                              aria-label={`删除 ${uav.id || '无人机'}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                e.preventDefault()
                                if (deleteDisabled) return
                                beginDelete(uav)
                              }}
                            >
                              删除
                            </button>
                          </span>
                        </div>
                        <dl className="homepage-uav-card-meta">
                          <div>
                            <dt>序列号</dt>
                            <dd title={uav.serialNumber || undefined}>{uav.serialNumber || '—'}</dd>
                          </div>
                          <div>
                            <dt>地址</dt>
                            <dd title={`${uav.ip}:${uav.port}`}>
                              {uav.ip}:{uav.port}
                            </dd>
                          </div>
                        </dl>
                        {taskBusy && (
                          <p className="homepage-uav-card-busy">任务执行中，暂不可删除</p>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {showBlePanel && (
              <UiPanel
                as="section"
                className="homepage-ble-panel"
                title="附近可配网设备"
                actions={
                  <button
                    type="button"
                    className="ui-control ui-control--secondary homepage-ble-refresh"
                    onClick={() => void handleBleScan()}
                    disabled={scanDisabled}
                  >
                    {bleScanBusy ? '扫描中…' : bleDevices.length > 0 ? '重新扫描' : '扫描'}
                  </button>
                }
              >
                <div className="homepage-ble-list" aria-label="可配网无人机蓝牙">
                  {bleDevices.length === 0 ? (
                    <UiEmptyState
                      className="homepage-ble-empty"
                      title={bleScanBusy ? '正在扫描附近设备' : '暂未发现可配网设备'}
                      description={
                        bleScanBusy
                          ? '扫描完成后将显示可配网无人机。'
                          : '可重新扫描，或使用「添加无人机」手动登记连接。'
                      }
                    />
                  ) : (
                    bleDevices.map((device) => {
                      const connecting = bleConnectingAddress === device.address
                      const connected =
                        connectedBleAddresses.has(device.address) ||
                        uavs.some((uav) => uav.id === device.name && uav.status === 'success')
                      const bleTone: UiStatusTone = connected ? 'success' : connecting ? 'running' : 'offline'
                      const bleLabel = connected ? '已连接' : connecting ? '连接中' : '未连接'
                      return (
                        <div className="homepage-ble-device" key={device.address}>
                          <span className="homepage-ble-device-info">
                            <strong title={device.name || undefined}>{device.name || '未命名 UAV'}</strong>
                            <span className="homepage-ble-device-address" title={device.address}>
                              {device.address}
                            </span>
                          </span>
                          <span className="homepage-ble-rssi">
                            {device.rssi == null ? '信号未知' : `${device.rssi} dBm`}
                          </span>
                          <UiStatusBadge tone={bleTone}>{bleLabel}</UiStatusBadge>
                          <button
                            type="button"
                            className="ui-control ui-control--primary homepage-ble-device-connect"
                            disabled={connected || Boolean(bleConnectingAddress)}
                            onClick={() => void openWifiModal(device.address, device.name)}
                          >
                            {connected ? '已连接' : connecting ? '连接中…' : '连接'}
                          </button>
                        </div>
                      )
                    })
                  )}
                </div>
                {bleStatus && <p className="homepage-ble-message">{bleStatus}</p>}
                {bleError && !wifiModalOpen && (
                  <p className="homepage-ble-message homepage-ble-message--error">{bleError}</p>
                )}
              </UiPanel>
            )}
          </main>
        </ScrollRegion>
      </AppShellBody>

      <UiModal
        open={wifiModalOpen}
        backdropClassName="ui-v2 homepage-modal-backdrop"
        panelClassName="homepage-modal homepage-wifi-modal"
        role="dialog"
        ariaModal
        aria-labelledby="homepage-wifi-title"
        onBackdropClick={closeWifiModal}
      >
        <div className="homepage-modal-head">
          <h2 id="homepage-wifi-title">下发 Wi-Fi 凭据</h2>
          <p className="homepage-modal-subtitle">
            目标设备：{wifiModalName || '未命名 UAV'}
            <span className="homepage-modal-identity">蓝牙地址：{wifiModalAddress}</span>
          </p>
        </div>
        <div className="homepage-modal-form">
          <div className="homepage-modal-field">
            <label className="homepage-modal-label" htmlFor="homepage-wifi-ssid">
              Wi-Fi 名称（SSID）
            </label>
            <input
              id="homepage-wifi-ssid"
              value={wifiSsid}
              onChange={(e) => {
                setWifiSsid(e.target.value)
                setWifiSsidSource('none')
                setWifiFormError(null)
              }}
              placeholder={wifiSuggestBusy ? '正在读取本机网络…' : '例如 Factory-WiFi'}
              disabled={Boolean(bleConnectingAddress)}
              autoFocus
            />
            {!wifiSuggestBusy && wifiSsidSource === 'host' && (
              <div className="homepage-modal-hint">已预填本机当前 Wi-Fi</div>
            )}
            {!wifiSuggestBusy && wifiSsidSource === 'last' && (
              <div className="homepage-modal-hint">已预填上次使用的 Wi-Fi</div>
            )}
            {!wifiSuggestBusy && wifiSsidSource === 'default' && (
              <div className="homepage-modal-hint">已预填服务端默认 Wi-Fi</div>
            )}
          </div>
          <div className="homepage-modal-field">
            <label className="homepage-modal-label" htmlFor="homepage-wifi-password">
              Wi-Fi 密码
            </label>
            <input
              id="homepage-wifi-password"
              type="password"
              value={wifiPassword}
              onChange={(e) => setWifiPassword(e.target.value)}
              placeholder={hasDefaultPassword ? '留空则使用服务端默认密码' : '留空则按服务端配置处理'}
              disabled={Boolean(bleConnectingAddress)}
              autoComplete="off"
            />
          </div>
          {wifiFormError && <div className="homepage-modal-error">{wifiFormError}</div>}
          {bleStatus && wifiModalOpen && <div className="homepage-modal-status">{bleStatus}</div>}
          {bleError && wifiModalOpen && (
            <div className="homepage-modal-status homepage-modal-status--error">{bleError}</div>
          )}
        </div>
        <UiToolbar className="homepage-modal-actions">
          <UiToolbarButton
            className="ui-control ui-control--secondary"
            onClick={closeWifiModal}
            disabled={Boolean(bleConnectingAddress)}
          >
            取消
          </UiToolbarButton>
          <UiToolbarButton
            type="button"
            className="ui-control ui-control--primary"
            onClick={() => void handleBleConnect()}
            disabled={Boolean(bleConnectingAddress) || wifiSuggestBusy}
          >
            {bleConnectingAddress ? '配网中…' : '确认连接'}
          </UiToolbarButton>
        </UiToolbar>
      </UiModal>

      <UiModal
        open={isModalOpen}
        backdropClassName="ui-v2 homepage-modal-backdrop"
        panelClassName="homepage-modal homepage-add-modal"
        role="dialog"
        ariaModal
        aria-labelledby="homepage-add-title"
      >
        <div className="homepage-modal-head">
          <h2 id="homepage-add-title">添加无人机</h2>
        </div>

        <div className="homepage-modal-form">
          <div className="homepage-modal-field">
            <label className="homepage-modal-label" htmlFor="homepage-add-id">
              名称
            </label>
            <input
              id="homepage-add-id"
              value={uavId}
              onChange={(e) => {
                setUavId(e.target.value)
                setFieldErrors((prev) => ({ ...prev, id: undefined }))
              }}
              placeholder="例如 UAV-01"
              aria-invalid={fieldErrors.id ? true : undefined}
              aria-describedby={fieldErrors.id ? 'homepage-add-error-id' : undefined}
            />
            {fieldErrors.id && (
              <div id="homepage-add-error-id" className="homepage-modal-error">
                {fieldErrors.id}
              </div>
            )}
          </div>

          <div className="homepage-modal-field">
            <label className="homepage-modal-label" htmlFor="homepage-add-sn">
              序列号
            </label>
            <input
              id="homepage-add-sn"
              value={uavSerial}
              onChange={(e) => {
                setUavSerial(e.target.value)
                setFieldErrors((prev) => ({ ...prev, serialNumber: undefined }))
              }}
              placeholder="例如 UA-6F04-2407-000001-W"
              aria-invalid={fieldErrors.serialNumber ? true : undefined}
              aria-describedby={fieldErrors.serialNumber ? 'homepage-add-error-sn' : undefined}
            />
            {fieldErrors.serialNumber && (
              <div id="homepage-add-error-sn" className="homepage-modal-error">
                {fieldErrors.serialNumber}
              </div>
            )}
          </div>

          <div className="homepage-modal-field">
            <label className="homepage-modal-label" htmlFor="homepage-add-ip">
              IP
            </label>
            <input
              id="homepage-add-ip"
              value={uavIp}
              onChange={(e) => {
                setUavIp(e.target.value)
                setFieldErrors((prev) => ({ ...prev, ip: undefined }))
              }}
              placeholder="例如 192.168.31.8"
              aria-invalid={fieldErrors.ip ? true : undefined}
              aria-describedby={fieldErrors.ip ? 'homepage-add-error-ip' : undefined}
            />
            {fieldErrors.ip && (
              <div id="homepage-add-error-ip" className="homepage-modal-error">
                {fieldErrors.ip}
              </div>
            )}
          </div>

          <div className="homepage-modal-field">
            <label className="homepage-modal-label" htmlFor="homepage-add-port">
              端口
            </label>
            <input
              id="homepage-add-port"
              value={uavPort}
              onChange={(e) => {
                setUavPort(e.target.value)
                setFieldErrors((prev) => ({ ...prev, port: undefined }))
              }}
              placeholder="例如 8071"
              aria-invalid={fieldErrors.port ? true : undefined}
              aria-describedby={fieldErrors.port ? 'homepage-add-error-port' : undefined}
            />
            {fieldErrors.port && (
              <div id="homepage-add-error-port" className="homepage-modal-error">
                {fieldErrors.port}
              </div>
            )}
          </div>
        </div>

        {modalStatus && <div className="homepage-modal-status">{modalStatus}</div>}

        <UiToolbar className="homepage-modal-actions">
          {wsDisconnected && (
            <UiToolbarButton type="button" className="ui-control ui-control--secondary" onClick={handleRetryWs} disabled={confirmBusy}>
              重试连接
            </UiToolbarButton>
          )}
          <UiToolbarButton
            className="ui-control ui-control--secondary"
            onClick={() => {
              clearPendingAdd()
              setIsModalOpen(false)
            }}
            disabled={confirmBusy}
          >
            取消
          </UiToolbarButton>
          <UiToolbarButton type="button" className="ui-control ui-control--primary" onClick={handleConfirmAddUav} disabled={confirmBusy}>
            {confirmBusy ? '连接中…' : '确认'}
          </UiToolbarButton>
        </UiToolbar>
      </UiModal>

      <UiModal
        open={Boolean(deleteTarget) && !purgeConfirmOpen}
        backdropClassName="ui-v2 homepage-modal-backdrop"
        panelClassName="homepage-modal homepage-delete-modal"
        role="dialog"
        ariaModal
        aria-labelledby="homepage-delete-title"
        onBackdropClick={closeDeleteModal}
      >
        {deleteTarget && (
          <>
            <div className="homepage-modal-head">
              <h2 id="homepage-delete-title">删除无人机</h2>
              <p className="homepage-modal-subtitle">
                将断开「{deleteTarget.id}」连接并从首页列表移除，不会删除场景目录。
              </p>
            </div>
            <div className="homepage-delete-options">
              <label className="homepage-delete-check">
                <input
                  type="checkbox"
                  checked={purgeBusinessData}
                  disabled={deleteBusy || deleteTargetBusy}
                  onChange={(e) => setPurgeBusinessData(e.target.checked)}
                />
                <span>
                  <span className="homepage-delete-check-title">同时清除本机业务数据</span>
                  <span className="homepage-delete-check-desc">
                    飞行日志、巡检任务索引、录像任务索引（不含场景文件夹）
                  </span>
                </span>
              </label>
            </div>
            {deleteTargetBusy && (
              <p className="homepage-modal-status homepage-modal-status--error">有任务正在执行，无法删除</p>
            )}
            {deleteError && <p className="homepage-modal-status homepage-modal-status--error">{deleteError}</p>}
            <UiToolbar className="homepage-modal-actions">
              <UiToolbarButton className="ui-control ui-control--secondary" onClick={closeDeleteModal} disabled={deleteBusy}>
                取消
              </UiToolbarButton>
              <UiToolbarButton
                type="button"
                className="ui-control homepage-modal-btn--danger"
                disabled={deleteBusy || deleteTargetBusy}
                onClick={handleDeletePrimaryConfirm}
              >
                {deleteBusy ? '删除中…' : purgeBusinessData ? '下一步' : '确认移出列表'}
              </UiToolbarButton>
            </UiToolbar>
          </>
        )}
      </UiModal>

      <UiModal
        open={Boolean(deleteTarget) && purgeConfirmOpen}
        backdropClassName="ui-v2 homepage-modal-backdrop"
        panelClassName="homepage-modal homepage-delete-modal"
        role="dialog"
        ariaModal
        aria-labelledby="homepage-purge-title"
        onBackdropClick={() => {
          if (!deleteBusy) setPurgeConfirmOpen(false)
        }}
      >
        {deleteTarget && (
          <>
            <div className="homepage-modal-head">
              <h2 id="homepage-purge-title">确认清除业务数据</h2>
              <p className="homepage-modal-subtitle">
                将永久删除「{deleteTarget.id}」在本机的飞行日志、巡检任务索引与录像任务索引，且不可恢复。场景点云不会删除。
              </p>
            </div>
            {deleteError && <p className="homepage-modal-status homepage-modal-status--error">{deleteError}</p>}
            <UiToolbar className="homepage-modal-actions">
              <UiToolbarButton
                className="ui-control ui-control--secondary"
                disabled={deleteBusy}
                autoFocus
                onClick={() => setPurgeConfirmOpen(false)}
              >
                返回
              </UiToolbarButton>
              <UiToolbarButton
                type="button"
                className="ui-control homepage-modal-btn--danger"
                disabled={deleteBusy || deleteTargetBusy}
                onClick={() => sendRemoveUav(true)}
              >
                {deleteBusy ? '删除中…' : '确认清除并移出'}
              </UiToolbarButton>
            </UiToolbar>
          </>
        )}
      </UiModal>
    </AppShell>
  )
}

export default Homepage
