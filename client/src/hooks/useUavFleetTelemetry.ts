import { useEffect, useMemo, useRef, useState } from 'react'

type WsApi = ReturnType<typeof import('../ws/WsProvider').useWs>

export type UavCardStatus = 'success' | 'failed' | '等待中'

export type UavCard = { serialNumber: string; id: string; ip: string; port: string; status: UavCardStatus }

type UavListRow = { serialNumber?: unknown; id?: unknown; ip?: unknown; port?: unknown; status?: unknown }
type UavStatusRow = {
  serialNumber?: unknown
  id?: unknown
  ip?: unknown
  port?: unknown
  status?: unknown
  reason?: unknown
  secureMode?: unknown
}

export function useUavFleetTelemetry(
  ws: WsApi,
  options?: {
    /** 收到 uav_status 时回调（例如用于“添加无人机”弹窗状态） */
    onStatus?: (d: {
      serialNumber: string
      id: string
      ip: string
      port: string
      status: 'success' | 'failed' | 'connecting'
      reason?: string | null
      secureMode?: string | null
    }) => void
  },
) {
  const [uavs, setUavs] = useState<UavCard[]>([])
  const onStatusRef = useRef(options?.onStatus)
  onStatusRef.current = options?.onStatus

  useEffect(() => {
    // Provider 单例 WS 下，uav_list 只在初次连接时推送；回到首页时用缓存先渲染
    const cached = ws.getUavList()
    if (cached.length) {
      setUavs(
        cached.map((u) => ({
          serialNumber: typeof (u as UavListRow).serialNumber === 'string' ? String((u as UavListRow).serialNumber) : '',
          id: u.id,
          ip: u.ip,
          port: String(u.port),
          status: (u.status as UavCardStatus) || '等待中',
        })),
      )
    }

    const offList = ws.subscribe('uav_list', (msg) => {
      const data = (msg as any).data as unknown
      if (!Array.isArray(data)) return
      const rows = data as UavListRow[]
      setUavs(
        rows.map((u) => ({
          serialNumber: typeof u.serialNumber === 'string' ? u.serialNumber : '',
          id: typeof u.id === 'string' ? u.id : '',
          ip: typeof u.ip === 'string' ? u.ip : '',
          port: u.port != null ? String(u.port) : '',
          status: (u.status as UavCardStatus) || '等待中',
        })),
      )
    })

    const offStatus = ws.subscribe('uav_status', (msg) => {
      const d = msg.data as UavStatusRow
      if (!d) return
      const serialNumber = typeof d.serialNumber === 'string' ? d.serialNumber : ''
      const id = typeof d.id === 'string' ? d.id : ''
      const ip = typeof d.ip === 'string' ? d.ip : ''
      const port = d.port != null ? String(d.port) : ''
      const status =
        d.status === 'success' || d.status === 'failed' || d.status === 'connecting' ? d.status : null
      const reason = typeof d.reason === 'string' ? d.reason : null
      const secureMode = typeof d.secureMode === 'string' ? d.secureMode : null
      if (!ip || !port || !status) return

      onStatusRef.current?.({ serialNumber, id, ip, port, status, reason, secureMode })

      setUavs((prev) => {
        const match = (u: UavCard) =>
          (serialNumber && u.serialNumber === serialNumber) || (u.ip === ip && u.port === port)
        const exists = prev.find(match)
        const nextStatus: UavCardStatus = status === 'connecting' ? '等待中' : status
        if (exists) {
          return prev.map((u) =>
            match(u)
              ? {
                  ...u,
                  serialNumber: serialNumber || u.serialNumber,
                  id: id || u.id,
                  ip,
                  port,
                  status: nextStatus,
                }
              : u,
          )
        }
        return [
          ...prev,
          { serialNumber, id, ip, port, status: nextStatus },
        ]
      })
    })

    return () => {
      offList()
      offStatus()
    }
  }, [ws])

  const keyed = useMemo(
    () =>
      new Map(
        uavs.map((u) => [u.serialNumber || `${u.ip}:${u.port}`, u] as const),
      ),
    [uavs],
  )

  return { uavs, keyed }
}

