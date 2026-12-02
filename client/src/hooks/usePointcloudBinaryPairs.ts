import { useEffect, useRef } from 'react'
import { matchesUavSerial } from '../uav/matchUav'

type WsApi = ReturnType<typeof import('../ws/WsProvider').useWs>

export type PointcloudBinaryMetadata = {
  serialNumber?: string
  ip?: string
  port?: string
  taskId?: string
  [k: string]: unknown
}

type Options = {
  enabled?: boolean
  /** 是否由 hook 统一管理 ws.subscribePointcloud / clearPointcloudSubscriptions */
  managePointcloudSubscription?: boolean
  /**
   * 当 ws 连接打开时，下发订阅参数中的 taskId。
   * 传 null/undefined 时订阅 `*`（该 UAV 下任意任务），与服务端 shouldForward 一致。
   */
  taskId?: string | null
  /** metadata 过滤器（返回 true 才入队） */
  acceptMeta?: (meta: PointcloudBinaryMetadata) => boolean
  /** 处理每一对 (meta, buffer) */
  onPair: (meta: PointcloudBinaryMetadata, buffer: ArrayBuffer) => void
}

export function usePointcloudBinaryPairs(
  ws: WsApi,
  args: { serialNumber: string; ip?: string; port?: string } | undefined,
  options: Options,
) {
  const enabled = options.enabled ?? true
  const managePointcloudSubscription = options.managePointcloudSubscription ?? true
  const taskId = options.taskId ?? null

  const serialNumber = args?.serialNumber
  const ip = args?.ip
  const port = args?.port

  const pendingMetaRef = useRef<PointcloudBinaryMetadata[]>([])
  const acceptMetaRef = useRef(options.acceptMeta)
  const onPairRef = useRef(options.onPair)
  const wsRef = useRef(ws)
  acceptMetaRef.current = options.acceptMeta
  onPairRef.current = options.onPair
  wsRef.current = ws

  useEffect(() => {
    if (!enabled || !serialNumber) return

    const api = wsRef.current
    // 无具体任务时订 `*`，避免历史 `__none__` 键与服务端 `SN::` / `SN::*` 匹配不上
    const subscribeTaskId = taskId && taskId !== '__none__' ? taskId : '*'

    if (api.status === 'open' && managePointcloudSubscription) {
      api.clearPointcloudSubscriptions()
      api.subscribePointcloud({
        serialNumber,
        ip,
        port: port != null ? String(port) : undefined,
        taskId: subscribeTaskId,
      })
    }

    const offMeta = api.subscribe('pointcloud_chunk_binary_metadata', (msg) => {
      const meta = msg.data as PointcloudBinaryMetadata
      if (!meta) return
      if (!matchesUavSerial(meta, serialNumber)) return
      const accept = acceptMetaRef.current
      if (accept && !accept(meta)) return
      pendingMetaRef.current.push(meta)
    })

    const offBinary = api.subscribeBinary((buffer) => {
      const q = pendingMetaRef.current
      if (!q.length) return
      const meta = q.shift()
      if (!meta) return
      onPairRef.current(meta, buffer)
    })

    return () => {
      pendingMetaRef.current = []
      offMeta()
      offBinary()
      if (managePointcloudSubscription) api.clearPointcloudSubscriptions()
    }
    // 故意不依赖整个 ws 对象：status 变化时 api 引用会变，用 wsRef + ws.status 即可在 open 时重订
  }, [enabled, serialNumber, ip, port, managePointcloudSubscription, taskId, ws.status])
}
