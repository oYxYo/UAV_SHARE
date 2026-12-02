import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { commandLand, commandReturn } from '../api/uav'
import { matchesUavSerial } from '../uav/matchUav'
import { UAV_ALERT_CLIENT_SWEEP_MS, UAV_ALERT_TTL_MS } from '../uav/uavAlertTiming'
import { beginWsCommandAckWait } from '../ws/waitForCommandAck'
import { useWs } from '../ws/WsProvider'
import { UiStatusBadge } from './ui'
import './GlobalUavAlertFloat.css'

type UavAlertWire = {
  serialNumber?: string
  ip: string
  port?: string
  level: 'warning' | 'error'
  code: string
  message: string
  active: boolean
  timestamp: string
}

type AlertRow = UavAlertWire & { key: string; portText: string; snText: string }
type FlightCmdKind = 'return' | 'land'
type ActionNotice = { tone: 'error' | 'ok'; text: string }

const FLIGHT_CMD_ACK_WAIT_MS = 25_000
const SUCCESS_NOTICE_MS = 5_000

function alertUavKey(a: Pick<AlertRow, 'serialNumber' | 'ip' | 'portText'>): string {
  return a.serialNumber || `${a.ip}:${a.portText}`
}

function canCommandUav(a: AlertRow): boolean {
  return Boolean(a.ip && a.portText && a.portText !== '—')
}

function alertIdentity(a: AlertRow): string {
  return a.snText !== '—' ? a.snText : `${a.ip}:${a.portText}`
}

function flightCmdBusyLabel(kind: FlightCmdKind): string {
  return kind === 'return' ? '返航指令处理中…' : '降落指令处理中…'
}

function flightCmdSuccessMessage(kind: FlightCmdKind): string {
  return kind === 'return' ? '返航指令已确认' : '降落指令已确认'
}

function flightCmdErrorMessage(kind: FlightCmdKind, err: unknown): string {
  const raw = err instanceof Error ? err.message : ''
  const code = String(raw || 'unknown').trim()
  const map: Record<string, string> = {
    ack_timeout: '等待无人机确认超时',
    'uav not connected': '无人机未连接',
    uav_not_connected: '无人机未连接',
    send_failed: '指令下发失败',
    invalid_request: '请求参数不合法',
    return_failed: '返航指令下发失败',
    land_failed: '降落指令下发失败',
    invalid_return_taskId: '返航任务 ID 无效',
    invalid_land_taskId: '降落任务 ID 无效',
  }
  const label = map[code] || code
  return kind === 'return' ? `返航失败：${label}` : `降落失败：${label}`
}

function identityDomId(key: string): string {
  return `global-uav-alert-id-${key.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

const GlobalUavAlertFloat: React.FC = () => {
  const ws = useWs()
  const [alertsMap, setAlertsMap] = useState<Map<string, AlertRow>>(new Map())
  const [collapsed, setCollapsed] = useState(false)
  const [bottomOffset, setBottomOffset] = useState(16)
  const [pendingByUav, setPendingByUav] = useState<Map<string, FlightCmdKind>>(new Map())
  const [noticeByUav, setNoticeByUav] = useState<Map<string, ActionNotice>>(new Map())
  const panelRef = useRef<HTMLElement | null>(null)
  const lastSeenByKeyRef = useRef<Map<string, number>>(new Map())
  const inflightUavsRef = useRef<Set<string>>(new Set())
  const successTimersRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    const off = ws.subscribe('uav_alert', (msg) => {
      const d = msg.data as Partial<UavAlertWire> | undefined
      if (!d) return
      const serialNumber = typeof d.serialNumber === 'string' ? d.serialNumber.trim() : ''
      const ip = typeof d.ip === 'string' ? d.ip.trim() : ''
      const portText = d.port != null ? String(d.port).trim() : ''
      const level = d.level === 'warning' || d.level === 'error' ? d.level : null
      const code = typeof d.code === 'string' ? d.code.trim() : ''
      const message = typeof d.message === 'string' ? d.message.trim() : ''
      const active = d.active === true || d.active === false ? d.active : null
      const timestamp = typeof d.timestamp === 'string' ? d.timestamp : new Date().toISOString()
      if ((!serialNumber && !ip) || !level || !code || !message || active == null) return

      const key = `${serialNumber || `${ip}:${portText || '-'}`}::${code}`
      if (!active) {
        lastSeenByKeyRef.current.delete(key)
        setAlertsMap((prev) => {
          if (!prev.has(key)) return prev
          const next = new Map(prev)
          next.delete(key)
          return next
        })
        return
      }

      const seenAt = Date.parse(timestamp) || Date.now()
      lastSeenByKeyRef.current.set(key, seenAt)
      setAlertsMap((prev) => {
        const next = new Map(prev)
        next.set(key, {
          key,
          serialNumber: serialNumber || undefined,
          snText: serialNumber || '—',
          ip,
          port: portText || undefined,
          portText: portText || '—',
          level,
          code,
          message,
          active: true,
          timestamp,
        })
        return next
      })
    })
    return () => off()
  }, [ws])

  useEffect(() => {
    const sweep = () => {
      const now = Date.now()
      setAlertsMap((prev) => {
        if (prev.size === 0) return prev
        let changed = false
        const next = new Map(prev)
        for (const [key] of prev) {
          const lastSeen = lastSeenByKeyRef.current.get(key) ?? 0
          if (now - lastSeen > UAV_ALERT_TTL_MS) {
            next.delete(key)
            lastSeenByKeyRef.current.delete(key)
            changed = true
          }
        }
        return changed ? next : prev
      })
    }

    sweep()
    const id = window.setInterval(sweep, UAV_ALERT_CLIENT_SWEEP_MS)
    return () => window.clearInterval(id)
  }, [])

  const clearSuccessTimer = useCallback((uavKey: string) => {
    const timer = successTimersRef.current.get(uavKey)
    if (timer == null) return
    window.clearTimeout(timer)
    successTimersRef.current.delete(uavKey)
  }, [])

  useEffect(() => {
    const timers = successTimersRef.current
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer)
      timers.clear()
    }
  }, [])

  const sendFlightCmd = useCallback(
    async (alert: AlertRow, kind: FlightCmdKind) => {
      const uavKey = alertUavKey(alert)
      const setNotice = (notice: ActionNotice | null) => {
        setNoticeByUav((prev) => {
          if (!notice) {
            if (!prev.has(uavKey)) return prev
            const next = new Map(prev)
            next.delete(uavKey)
            return next
          }
          const next = new Map(prev)
          next.set(uavKey, notice)
          return next
        })
      }

      if (!canCommandUav(alert)) {
        clearSuccessTimer(uavKey)
        setNotice({
          tone: 'error',
          text: kind === 'return' ? '返航失败：无法定位无人机端点' : '降落失败：无法定位无人机端点',
        })
        return
      }
      if (inflightUavsRef.current.has(uavKey)) return

      inflightUavsRef.current.add(uavKey)
      clearSuccessTimer(uavKey)
      setPendingByUav((prev) => {
        const next = new Map(prev)
        next.set(uavKey, kind)
        return next
      })
      setNotice(null)

      const cmdType = kind === 'return' ? 'cmd_return' : 'cmd_land'
      const ackWait = beginWsCommandAckWait(ws.subscribeAny, FLIGHT_CMD_ACK_WAIT_MS)
      try {
        const { taskId } =
          kind === 'return'
            ? await commandReturn({ ip: alert.ip, port: alert.portText })
            : await commandLand({ ip: alert.ip, port: alert.portText })
        const ack = await ackWait.wait(
          (data) =>
            data.cmdType === cmdType &&
            data.taskId === taskId &&
            (matchesUavSerial(data, alert.serialNumber) ||
              (data.ip === alert.ip && String(data.port ?? '') === String(alert.portText))),
        )
        if (!ack.ok) {
          throw new Error(ack.reason || (kind === 'return' ? '无人机拒绝返航' : '无人机拒绝降落'))
        }
        setCollapsed(false)
        setNotice({ tone: 'ok', text: flightCmdSuccessMessage(kind) })
        const timer = window.setTimeout(() => {
          successTimersRef.current.delete(uavKey)
          setNoticeByUav((prev) => {
            const cur = prev.get(uavKey)
            if (!cur || cur.tone !== 'ok') return prev
            const next = new Map(prev)
            next.delete(uavKey)
            return next
          })
        }, SUCCESS_NOTICE_MS)
        successTimersRef.current.set(uavKey, timer)
      } catch (err) {
        console.error(kind === 'return' ? '发送返航指令失败' : '发送降落指令失败', err)
        clearSuccessTimer(uavKey)
        setCollapsed(false)
        setNotice({ tone: 'error', text: flightCmdErrorMessage(kind, err) })
      } finally {
        ackWait.cancel()
        inflightUavsRef.current.delete(uavKey)
        setPendingByUav((prev) => {
          if (!prev.has(uavKey)) return prev
          const next = new Map(prev)
          next.delete(uavKey)
          return next
        })
      }
    },
    [clearSuccessTimer, ws.subscribeAny],
  )

  const alerts = useMemo(() => {
    const rows = [...alertsMap.values()]
    rows.sort((a, b) => {
      if (a.level !== b.level) return a.level === 'error' ? -1 : 1
      const ta = Date.parse(a.timestamp) || 0
      const tb = Date.parse(b.timestamp) || 0
      return tb - ta
    })
    return rows
  }, [alertsMap])

  useLayoutEffect(() => {
    if (alerts.length === 0) return

    const panel = panelRef.current
    if (!panel) return

    let raf = 0
    let debounceTimer = 0

    const computeBottomOffset = () => {
      const panelRect = panel.getBoundingClientRect()
      if (panelRect.width <= 0 || panelRect.height <= 0) return

      const viewportW = window.innerWidth
      const viewportH = window.innerHeight
      const rightMargin = 16
      const baseBottom = 16
      const padding = 12

      const panelLeft = viewportW - rightMargin - panelRect.width
      const panelRight = viewportW - rightMargin
      let nextBottom = baseBottom

      const nodes = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      for (const node of nodes) {
        if (node === panel || panel.contains(node)) continue
        const style = window.getComputedStyle(node)
        if (style.position !== 'fixed') continue
        if (style.visibility === 'hidden' || style.display === 'none') continue

        const rect = node.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) continue
        if (rect.right < viewportW - 260 || rect.bottom < viewportH - 260) continue

        const candidateBottom = viewportH - rect.top + padding
        const panelBottomY = viewportH - nextBottom
        const panelTopY = panelBottomY - panelRect.height

        const overlapsX = panelLeft < rect.right && panelRight > rect.left
        const overlapsY = panelTopY < rect.bottom && panelBottomY > rect.top
        if (overlapsX && overlapsY) {
          nextBottom = Math.max(nextBottom, candidateBottom)
        }
      }

      const safeBottom = Math.max(baseBottom, Math.min(nextBottom, Math.max(baseBottom, viewportH - panelRect.height - 16)))
      setBottomOffset((prev) => (Math.abs(prev - safeBottom) > 0.5 ? safeBottom : prev))
    }

    const run = () => {
      window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(() => {
        if (raf) window.cancelAnimationFrame(raf)
        raf = window.requestAnimationFrame(computeBottomOffset)
      }, 50)
    }
    run()

    const observer = new MutationObserver(run)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
    })
    window.addEventListener('resize', run)
    window.addEventListener('scroll', run, true)
    return () => {
      window.clearTimeout(debounceTimer)
      if (raf) window.cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', run)
      window.removeEventListener('scroll', run, true)
    }
  }, [alerts.length, collapsed])

  if (alerts.length === 0) return null

  const hasUrgent = alerts.some((a) => a.level === 'error')
  const toggleLabel = collapsed ? `展开告警窗口，当前 ${alerts.length} 条` : '收起告警窗口'

  return (
    <aside
      ref={panelRef}
      className={`ui-v2 global-uav-alert-float${collapsed ? ' is-collapsed' : ''}${hasUrgent ? ' has-urgent' : ''}`}
      style={{ bottom: `${Math.round(bottomOffset)}px` }}
      role="region"
      aria-label="无人机告警"
    >
      <div className="global-uav-alert-live" aria-live="polite" aria-atomic="true">
        {`当前有 ${alerts.length} 条无人机告警`}
      </div>
      <header className="global-uav-alert-header">
        <div className="global-uav-alert-title-row">
          <UiStatusBadge tone={hasUrgent ? 'danger' : 'warning'}>{hasUrgent ? '紧急' : '告警'}</UiStatusBadge>
          <div className="global-uav-alert-title">无人机告警</div>
          <span className="global-uav-alert-count" aria-hidden="true">
            {alerts.length}
          </span>
        </div>
        <button
          type="button"
          className="ui-control ui-control--secondary global-uav-alert-toggle"
          onClick={() => setCollapsed((x) => !x)}
          aria-label={toggleLabel}
          aria-expanded={!collapsed}
          aria-controls="global-uav-alert-list"
        >
          {collapsed ? '展开' : '收起'}
        </button>
      </header>
      {!collapsed && (
        <div id="global-uav-alert-list" className="global-uav-alert-list">
          {alerts.map((a) => {
            const uavKey = alertUavKey(a)
            const pendingKind = pendingByUav.get(uavKey) ?? null
            const actionNotice = noticeByUav.get(uavKey) ?? null
            const commandDisabled = !canCommandUav(a) || pendingKind !== null
            const identity = alertIdentity(a)
            const describedBy = identityDomId(a.key)
            return (
              <div
                key={a.key}
                className={`global-uav-alert-item ${a.level === 'error' ? 'is-error' : 'is-warning'}`}
              >
                <div className="global-uav-alert-meta">
                  <UiStatusBadge tone={a.level === 'error' ? 'danger' : 'warning'}>
                    {a.level === 'error' ? '紧急' : '告警'}
                  </UiStatusBadge>
                  <span id={describedBy} className="global-uav-alert-uav">
                    {identity}
                  </span>
                </div>
                <div className="global-uav-alert-message">{a.message}</div>
                <div className="global-uav-alert-code">{a.code}</div>
                <div className="global-uav-alert-actions">
                  <button
                    type="button"
                    className="ui-control ui-control--secondary global-uav-alert-action"
                    disabled={commandDisabled}
                    title={!canCommandUav(a) ? '无法定位无人机端点' : `目标设备 ${identity}`}
                    aria-describedby={describedBy}
                    onClick={() => void sendFlightCmd(a, 'return')}
                  >
                    {pendingKind === 'return' ? flightCmdBusyLabel('return') : '返航'}
                  </button>
                  <button
                    type="button"
                    className="ui-control ui-control--danger-soft global-uav-alert-action"
                    disabled={commandDisabled}
                    title={!canCommandUav(a) ? '无法定位无人机端点' : `目标设备 ${identity}`}
                    aria-describedby={describedBy}
                    onClick={() => void sendFlightCmd(a, 'land')}
                  >
                    {pendingKind === 'land' ? flightCmdBusyLabel('land') : '降落'}
                  </button>
                </div>
                {actionNotice ? (
                  <div
                    className={`global-uav-alert-action-notice ${actionNotice.tone === 'ok' ? 'is-ok' : 'is-error'}`}
                    role="status"
                  >
                    {actionNotice.text}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </aside>
  )
}

export default GlobalUavAlertFloat
