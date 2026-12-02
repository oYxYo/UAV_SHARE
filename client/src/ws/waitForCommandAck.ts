export type CommandAckData = {
  cmdType?: string
  taskId?: string | null
  ok?: boolean
  reason?: string | null
  serialNumber?: string
  ip?: string
  port?: string
}

export type CommandAckMatch = (data: CommandAckData) => boolean

type WsLikeMessage = { type?: string; data?: unknown }

const ACK_BUFFER_LIMIT = 64

export type WsCommandAckWaiter = {
  wait: (match: CommandAckMatch) => Promise<{ ok: boolean; reason: string | null }>
  cancel: () => void
}

function ackResult(data: CommandAckData): { ok: boolean; reason: string | null } {
  return { ok: data.ok === true, reason: typeof data.reason === 'string' ? data.reason : null }
}

/**
 * 在发 HTTP / 下发指令之前订阅 command_ack，避免 ACK 先于等待到达而被漏掉。
 * 超时从订阅时起算。
 */
export function beginWsCommandAckWait(
  subscribeAny: (handler: (msg: WsLikeMessage) => void) => () => void,
  timeoutMs: number,
): WsCommandAckWaiter {
  let settled = false
  let matchFn: CommandAckMatch | null = null
  let resolveWait: ((value: { ok: boolean; reason: string | null }) => void) | null = null
  let rejectWait: ((err: Error) => void) | null = null
  const buffered: CommandAckData[] = []

  const settle = (result: { ok: boolean; reason: string | null } | Error) => {
    if (settled) return
    settled = true
    window.clearTimeout(timer)
    off()
    if (result instanceof Error) rejectWait?.(result)
    else resolveWait?.(result)
  }

  const off = subscribeAny((msg) => {
    if (settled) return
    if (msg.type !== 'command_ack' || !msg.data || typeof msg.data !== 'object') return
    const data = msg.data as CommandAckData
    if (matchFn) {
      if (!matchFn(data)) return
      settle(ackResult(data))
      return
    }
    buffered.push(data)
    if (buffered.length > ACK_BUFFER_LIMIT) buffered.shift()
  })

  const timer = window.setTimeout(() => {
    settle(new Error('ack_timeout'))
  }, timeoutMs)

  return {
    wait(match) {
      return new Promise((resolve, reject) => {
        if (settled) {
          reject(new Error('ack_timeout'))
          return
        }
        matchFn = match
        resolveWait = resolve
        rejectWait = reject
        const hit = buffered.find(match)
        if (hit) settle(ackResult(hit))
      })
    },
    cancel() {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      off()
      rejectWait?.(new Error('ack_timeout'))
    },
  }
}

/**
 * Wait for a browser-WS `command_ack` that matches `match`, or reject with `ack_timeout`.
 * 若 ACK 可能在调用本函数之前到达，请改用 `beginWsCommandAckWait` 并在发请求前订阅。
 */
export function waitForWsCommandAck(
  subscribeAny: (handler: (msg: WsLikeMessage) => void) => () => void,
  match: CommandAckMatch,
  timeoutMs: number,
): Promise<{ ok: boolean; reason: string | null }> {
  const waiter = beginWsCommandAckWait(subscribeAny, timeoutMs)
  return waiter.wait(match).finally(() => waiter.cancel())
}
