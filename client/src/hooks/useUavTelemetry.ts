import { useEffect, useRef, useState } from 'react'
import type { RobotPositionWire, RobotStateWire } from '../types/robot'
import type { WsJsonMessage } from '../ws/WsProvider'
import { matchesUavSerial } from '../uav/matchUav'

type WsApi = ReturnType<typeof import('../ws/WsProvider').useWs>

export type UavKey = { serialNumber: string; ip?: string; port?: string }

export type UavTelemetry = {
  robotState: RobotStateWire | null
  robotPosition: RobotPositionWire | null
  uavStatus: 'connecting' | 'success' | 'failed'
  uavStatusReason: string | null
  setUavStatus: React.Dispatch<React.SetStateAction<'connecting' | 'success' | 'failed'>>
}

type Options = {
  enabled?: boolean
  /** @deprecated 认机已改为 serialNumber；保留参数以免旧调用方报错 */
  matchPortWhenPresent?: boolean
}

export function useUavTelemetry(uav: UavKey | undefined, ws: WsApi, options?: Options): UavTelemetry {
  const enabled = options?.enabled ?? true
  const connectingTimerRef = useRef<number | null>(null)
  const serialNumber = uav?.serialNumber
  const uavIp = uav?.ip
  const uavPort = uav?.port

  const [robotState, setRobotState] = useState<RobotStateWire | null>(null)
  const [robotPosition, setRobotPosition] = useState<RobotPositionWire | null>(null)
  const [uavStatus, setUavStatus] = useState<'connecting' | 'success' | 'failed'>('connecting')
  const [uavStatusReason, setUavStatusReason] = useState<string | null>(null)

  // WS（浏览器 <-> 后端）断开时，不再有 uav_status 推送；
  // 此时若仍保留上一次的 "success" 会导致指示灯一直为绿。
  useEffect(() => {
    if (!enabled) {
      return () => {
        if (connectingTimerRef.current != null) {
          window.clearTimeout(connectingTimerRef.current)
          connectingTimerRef.current = null
        }
      }
    }
    if (connectingTimerRef.current != null) {
      window.clearTimeout(connectingTimerRef.current)
      connectingTimerRef.current = null
    }
    if (ws.status === 'connecting') {
      // 防抖：短暂重连时不立刻切黄灯，避免页面状态闪烁
      connectingTimerRef.current = window.setTimeout(() => {
        setUavStatus('connecting')
        connectingTimerRef.current = null
      }, 450)
      return () => {
        if (connectingTimerRef.current != null) {
          window.clearTimeout(connectingTimerRef.current)
          connectingTimerRef.current = null
        }
      }
    }
    if (ws.status === 'closed' || ws.status === 'error') {
      setUavStatus('failed')
    }
    // ws.status === 'open' 时保持由 uav_status / 缓存驱动

    return () => {
      if (connectingTimerRef.current != null) {
        window.clearTimeout(connectingTimerRef.current)
        connectingTimerRef.current = null
      }
    }
  }, [enabled, ws.status])

  useEffect(() => {
    if (!enabled || !serialNumber) return

    const offRobotState = ws.subscribe('robot_state', (msg: WsJsonMessage) => {
      if (!msg.data) return
      const data = msg.data as RobotStateWire
      if (!matchesUavSerial(data, serialNumber)) return
      setRobotState(data)
    })

    const offRobotPos = ws.subscribe('robot_position', (msg: WsJsonMessage) => {
      if (!msg.data) return
      const data = msg.data as RobotPositionWire
      if (!matchesUavSerial(data, serialNumber)) return
      setRobotPosition(data)
    })

    const offUavStatus = ws.subscribe('uav_status', (msg: WsJsonMessage) => {
      const data = msg.data as any
      if (!data) return
      const bySn = matchesUavSerial(data, serialNumber)
      const byEp =
        !bySn &&
        uavIp &&
        uavPort &&
        data.ip === uavIp &&
        String(data.port) === String(uavPort)
      if (!bySn && !byEp) return
      if (data.status === 'success' || data.status === 'failed' || data.status === 'connecting') {
        setUavStatus(data.status)
        setUavStatusReason(typeof data.reason === 'string' ? data.reason : null)
      }
    })

    const cached =
      ws.getUavStatusBySerial(serialNumber) ??
      (uavIp && uavPort ? ws.getUavStatus(uavIp, String(uavPort)) : null)
    if (cached) setUavStatus(cached)

    return () => {
      offRobotState()
      offRobotPos()
      offUavStatus()
    }
  }, [enabled, serialNumber, uavIp, uavPort, ws])

  return { robotState, robotPosition, uavStatus, uavStatusReason, setUavStatus }
}
