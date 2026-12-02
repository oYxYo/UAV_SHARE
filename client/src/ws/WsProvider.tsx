import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

export type WsStatus = 'connecting' | 'open' | 'closed' | 'error'

export type WsJsonMessage = {
  type?: string
  ok?: boolean
  error?: string
  data?: unknown
  [k: string]: unknown
}

type Handler<T = any> = (msg: T) => void

type UavStatus = { ip: string; port: string; status: 'success' | 'failed' | 'connecting' }

export type UavMeta = { serialNumber?: string; id: string; ip: string; port: string; status?: string }

/** 每台 UAV 最近一次在 robot_state 中见到的低电量 / 灯光设置（并持久化到 localStorage） */
export type RobotUiSettings = {
  low_battery_mode?: 'return' | 'land'
  light_intensity?: number
}

const ROBOT_UI_SETTINGS_KEY = 'uav_robot_ui_settings_v1'

function loadRobotUiSettingsMap(): Map<string, RobotUiSettings> {
  const map = new Map<string, RobotUiSettings>()
  try {
    const raw = localStorage.getItem(ROBOT_UI_SETTINGS_KEY)
    if (!raw) return map
    const o = JSON.parse(raw) as Record<string, RobotUiSettings>
    if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o)) {
        if (v && typeof v === 'object') map.set(k, v)
      }
    }
  } catch {
    // ignore
  }
  return map
}

function persistRobotUiSettingsMap(map: Map<string, RobotUiSettings>) {
  const o: Record<string, RobotUiSettings> = {}
  for (const [k, v] of map) o[k] = v
  try {
    localStorage.setItem(ROBOT_UI_SETTINGS_KEY, JSON.stringify(o))
  } catch {
    // ignore
  }
}

type WsApi = {
  status: WsStatus
  lastError: string | null
  reconnect: () => void
  sendJson: (payload: unknown) => boolean
  subscribe: (type: string, handler: Handler<WsJsonMessage>) => () => void
  subscribeAny: (handler: Handler<WsJsonMessage>) => () => void
  subscribeBinary: (handler: (buf: ArrayBuffer) => void) => () => void
  getUavStatus: (ip: string, port: string) => UavStatus['status'] | null
  getUavStatusBySerial: (serialNumber: string) => UavStatus['status'] | null
  getRobotUiSettings: (ip: string, port: string) => RobotUiSettings | null
  getRobotUiSettingsBySerial: (serialNumber: string) => RobotUiSettings | null
  mergeRobotUiSettings: (ip: string, port: string, partial: RobotUiSettings) => void
  mergeRobotUiSettingsBySerial: (serialNumber: string, partial: RobotUiSettings) => void
  getUavList: () => UavMeta[]
  subscribePointcloud: (args: {
    serialNumber?: string
    ip?: string
    port?: string
    taskId?: string
  }) => void
  clearPointcloudSubscriptions: () => void
}

const WsContext = createContext<WsApi | null>(null)

function computeDefaultWsUrl() {
  if (typeof window === 'undefined' || !window.location) return 'ws://localhost:3001'
  // Dev note:
  // - Vite dev server runs on 5173, while backend WS is on 3001.
  // - In production/package, the client is served by the backend so host is already correct.
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const port = window.location.port
  if (port && port !== '3001') {
    return 'ws://localhost:3001'
  }
  return `${proto}//${window.location.host}`
}

export const getWsUrl = () => {
  const raw = (import.meta as any).env?.VITE_WS_URL
  const base = raw ? String(raw) : computeDefaultWsUrl()
  const tokenRaw = (import.meta as any).env?.VITE_AUTH_TOKEN
  const token = tokenRaw ? String(tokenRaw).trim() : ''
  if (!token) return base
  try {
    const url = new URL(base)
    if (!url.searchParams.get('token')) url.searchParams.set('token', token)
    return url.toString()
  } catch {
    const join = base.includes('?') ? '&' : '?'
    return `${base}${join}token=${encodeURIComponent(token)}`
  }
}

export const WsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const socketRef = useRef<WebSocket | null>(null)
  const reconnectTimerRef = useRef<number | null>(null)
  const manualCloseRef = useRef(false)
  const backoffRef = useRef(500) // ms
  /** StrictMode cleanup→setup 时递增；延迟 close 只关闭「仍属于该代」的连接 */
  const connectGenerationRef = useRef(0)

  const handlersRef = useRef<Map<string, Set<Handler<WsJsonMessage>>>>(new Map())
  const anyHandlersRef = useRef<Set<Handler<WsJsonMessage>>>(new Set())
  const binaryHandlersRef = useRef<Set<(buf: ArrayBuffer) => void>>(new Set())
  const uavStatusCacheRef = useRef<Map<string, UavStatus['status']>>(new Map())
  const uavListRef = useRef<UavMeta[]>([])
  const robotUiSettingsRef = useRef<Map<string, RobotUiSettings> | null>(null)
  if (robotUiSettingsRef.current === null) {
    robotUiSettingsRef.current = loadRobotUiSettingsMap()
  }

  const [status, setStatus] = useState<WsStatus>('connecting')
  const [lastError, setLastError] = useState<string | null>(null)
  // used to re-render subscribers that read getUavStatus
  const [, bump] = useState(0)

  const clearReconnectTimer = () => {
    if (reconnectTimerRef.current != null) {
      window.clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
    }
  }

  const closeSocket = (socket?: WebSocket | null) => {
    const s = socket ?? socketRef.current
    if (!socket) socketRef.current = null
    else if (socketRef.current === socket) socketRef.current = null
    if (!s) return
    // CONNECTING 时 close 会打出浏览器噪音日志；仅在已打开/关闭中时主动 close
    const state = s.readyState
    try {
      s.onopen = null
      s.onclose = null
      s.onerror = null
      s.onmessage = null
      if (state === WebSocket.OPEN || state === WebSocket.CLOSING) {
        s.close()
      } else if (state === WebSocket.CONNECTING) {
        // 丢弃回调后让连接自然失败/完成，再由下一次 connect(force) 替换
        s.onopen = () => {
          try {
            s.close()
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const dispatchJson = (msg: WsJsonMessage) => {
    if (msg?.type === 'uav_list' && Array.isArray(msg.data)) {
      const list = (msg.data as any[])
        .map((u) => ({
          serialNumber: typeof u?.serialNumber === 'string' ? u.serialNumber : '',
          id: typeof u?.id === 'string' ? u.id : '',
          ip: typeof u?.ip === 'string' ? u.ip : '',
          port: u?.port != null ? String(u.port) : '',
          status: typeof u?.status === 'string' ? u.status : undefined,
        }))
        .filter((u) => u.ip && u.port)
      uavListRef.current = list
      for (const u of list) {
        const st = u.status
        if (st === 'success' || st === 'failed' || st === 'connecting') {
          const cacheKey = u.serialNumber || `${u.ip}:${u.port}`
          uavStatusCacheRef.current.set(cacheKey, st)
          uavStatusCacheRef.current.set(`${u.ip}:${u.port}`, st)
        }
      }
      bump((x) => x + 1)
    }

    if (msg?.type === 'uav_status' && msg.data) {
      const d = msg.data as any
      const serialNumber = typeof d.serialNumber === 'string' ? d.serialNumber : ''
      const ip = String(d.ip ?? '')
      const port = String(d.port ?? '')
      const st = d.status as UavStatus['status']
      if (ip && port && (st === 'success' || st === 'failed' || st === 'connecting')) {
        if (serialNumber) uavStatusCacheRef.current.set(serialNumber, st)
        uavStatusCacheRef.current.set(`${ip}:${port}`, st)
        // 尝试同步到 uavList（若存在相同 key）
        const next = uavListRef.current.map((u) => {
          const sameSn = serialNumber && (u as any).serialNumber === serialNumber
          const sameEp = `${u.ip}:${String(u.port)}` === `${ip}:${port}`
          return sameSn || sameEp
            ? { ...u, serialNumber: serialNumber || (u as any).serialNumber, status: st, ip, port }
            : u
        })
        uavListRef.current = next
        bump((x) => x + 1)
      }
    }

    if (msg?.type === 'robot_state' && msg.data && robotUiSettingsRef.current) {
      const d = msg.data as any
      const serialNumber = typeof d.serialNumber === 'string' ? d.serialNumber : ''
      const ip = typeof d.ip === 'string' ? d.ip : ''
      if (serialNumber || ip) {
        const portStr = d.port != null && String(d.port) !== '' ? String(d.port) : ''
        const keys = [
          serialNumber || null,
          portStr ? `${ip}:${portStr}` : ip || null,
        ].filter(Boolean) as string[]
        for (const key of keys) {
          const prev = robotUiSettingsRef.current.get(key) ?? {}
          const next: RobotUiSettings = { ...prev }
          if (d.low_battery_mode === 'return' || d.low_battery_mode === 'land') {
            next.low_battery_mode = d.low_battery_mode
          }
          if (typeof d.light_intensity === 'number' && Number.isInteger(d.light_intensity)) {
            next.light_intensity = Math.max(0, Math.min(5, d.light_intensity))
          }
          if (next.low_battery_mode || next.light_intensity !== undefined) {
            robotUiSettingsRef.current.set(key, next)
          }
        }
        persistRobotUiSettingsMap(robotUiSettingsRef.current)
      }
    }

    for (const h of anyHandlersRef.current) h(msg)
    const t = typeof msg?.type === 'string' ? msg.type : ''
    if (!t) return
    const set = handlersRef.current.get(t)
    if (!set) return
    for (const h of set) h(msg)
  }

  const connect = useCallback((opts?: { force?: boolean }) => {
    clearReconnectTimer()
    manualCloseRef.current = false
    setLastError(null)

    const existing = socketRef.current
    if (!opts?.force && existing) {
      if (existing.readyState === WebSocket.OPEN) {
        setStatus('open')
        return
      }
      if (existing.readyState === WebSocket.CONNECTING) {
        setStatus('connecting')
        return
      }
    }

    setStatus('connecting')
    closeSocket()

    const s = new WebSocket(getWsUrl())
    s.binaryType = 'arraybuffer'
    socketRef.current = s

    s.onopen = () => {
      if (socketRef.current !== s) return
      backoffRef.current = 500
      setStatus('open')
      setLastError(null)
    }

    s.onerror = () => {
      if (socketRef.current !== s) return
      setStatus('error')
      setLastError('WebSocket error')
    }

    s.onclose = () => {
      if (socketRef.current === s) socketRef.current = null
      setStatus('closed')
      if (manualCloseRef.current) return
      clearReconnectTimer()
      const delay = Math.min(30_000, backoffRef.current)
      backoffRef.current = Math.min(30_000, Math.round(backoffRef.current * 1.8 + 150))
      reconnectTimerRef.current = window.setTimeout(() => {
        connect({ force: true })
      }, delay)
    }

    s.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          dispatchJson(JSON.parse(event.data) as WsJsonMessage)
        } catch {
          // ignore
        }
        return
      }
      const emitBuf = (buf: ArrayBuffer) => {
        for (const h of binaryHandlersRef.current) h(buf)
      }
      if (event.data instanceof ArrayBuffer) {
        emitBuf(event.data)
      } else if (event.data instanceof Blob) {
        event.data.arrayBuffer().then(emitBuf).catch(() => {})
      }
    }
  }, [])

  useEffect(() => {
    const generation = ++connectGenerationRef.current
    manualCloseRef.current = false
    connect()
    return () => {
      manualCloseRef.current = true
      clearReconnectTimer()
      const socket = socketRef.current
      // StrictMode：cleanup 后会立刻再 setup 并 ++generation；微任务里发现代际已变则保留连接
      queueMicrotask(() => {
        if (connectGenerationRef.current !== generation) return
        if (socketRef.current === socket) closeSocket(socket)
      })
    }
  }, [connect])

  const reconnect = useCallback(() => {
    manualCloseRef.current = false
    backoffRef.current = 500
    connect({ force: true })
  }, [connect])

  const sendJson = useCallback((payload: unknown) => {
    const s = socketRef.current
    if (!s || s.readyState !== WebSocket.OPEN) return false
    try {
      s.send(JSON.stringify(payload))
      return true
    } catch {
      return false
    }
  }, [])

  const subscribe = useCallback((type: string, handler: Handler<WsJsonMessage>) => {
    const map = handlersRef.current
    const set = map.get(type) ?? new Set()
    set.add(handler)
    map.set(type, set)
    return () => {
      const s = map.get(type)
      if (!s) return
      s.delete(handler)
      if (s.size === 0) map.delete(type)
    }
  }, [])

  const subscribeAny = useCallback((handler: Handler<WsJsonMessage>) => {
    anyHandlersRef.current.add(handler)
    return () => anyHandlersRef.current.delete(handler)
  }, [])

  const subscribeBinary = useCallback((handler: (buf: ArrayBuffer) => void) => {
    binaryHandlersRef.current.add(handler)
    return () => binaryHandlersRef.current.delete(handler)
  }, [])

  const getUavStatus = useCallback((ip: string, port: string) => {
    return uavStatusCacheRef.current.get(`${ip}:${String(port)}`) ?? null
  }, [])

  const getUavStatusBySerial = useCallback((serialNumber: string) => {
    return uavStatusCacheRef.current.get(String(serialNumber)) ?? null
  }, [])

  const getRobotUiSettings = useCallback((ip: string, port: string) => {
    const map = robotUiSettingsRef.current
    if (!map) return null
    return map.get(`${ip}:${String(port)}`) ?? null
  }, [])

  const getRobotUiSettingsBySerial = useCallback((serialNumber: string) => {
    const map = robotUiSettingsRef.current
    if (!map) return null
    return map.get(String(serialNumber)) ?? null
  }, [])

  const mergeRobotUiSettings = useCallback((ip: string, port: string, partial: RobotUiSettings) => {
    const map = robotUiSettingsRef.current
    if (!map) return
    const key = `${ip}:${String(port)}`
    const prev = map.get(key) ?? {}
    map.set(key, { ...prev, ...partial })
    persistRobotUiSettingsMap(map)
  }, [])

  const mergeRobotUiSettingsBySerial = useCallback((serialNumber: string, partial: RobotUiSettings) => {
    const map = robotUiSettingsRef.current
    if (!map) return
    const key = String(serialNumber)
    const prev = map.get(key) ?? {}
    map.set(key, { ...prev, ...partial })
    persistRobotUiSettingsMap(map)
  }, [])

  const getUavList = useCallback(() => {
    return [...uavListRef.current]
  }, [])

  const clearPointcloudSubscriptions = useCallback(() => {
    sendJson({ type: 'clear_pointcloud_subscriptions' })
  }, [sendJson])

  const subscribePointcloud = useCallback(
    (args: { serialNumber?: string; ip?: string; port?: string; taskId?: string }) => {
      const raw = typeof args.taskId === 'string' && args.taskId ? args.taskId : '*'
      const taskId = raw === '__none__' ? '*' : raw
      sendJson({
        type: 'subscribe_pointcloud',
        data: {
          serialNumber: args.serialNumber,
          ip: args.ip,
          port: args.port,
          taskId,
        },
      })
    },
    [sendJson],
  )

  const api = useMemo<WsApi>(
    () => ({
      status,
      lastError,
      reconnect,
      sendJson,
      subscribe,
      subscribeAny,
      subscribeBinary,
      getUavStatus,
      getUavStatusBySerial,
      getRobotUiSettings,
      getRobotUiSettingsBySerial,
      mergeRobotUiSettings,
      mergeRobotUiSettingsBySerial,
      getUavList,
      subscribePointcloud,
      clearPointcloudSubscriptions,
    }),
    [
      status,
      lastError,
      reconnect,
      sendJson,
      subscribe,
      subscribeAny,
      subscribeBinary,
      getUavStatus,
      getUavStatusBySerial,
      getRobotUiSettings,
      getRobotUiSettingsBySerial,
      mergeRobotUiSettings,
      mergeRobotUiSettingsBySerial,
      getUavList,
      subscribePointcloud,
      clearPointcloudSubscriptions,
    ],
  )

  return <WsContext.Provider value={api}>{children}</WsContext.Provider>
}

export const useWs = () => {
  const ctx = useContext(WsContext)
  if (!ctx) throw new Error('useWs must be used within WsProvider')
  return ctx
}

