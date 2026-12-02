import { afterEach, describe, expect, it, vi } from 'vitest'
import { beginWsCommandAckWait } from '../ws/waitForCommandAck'

function createSubscribeHub() {
  const handlers = new Set<(msg: { type?: string; data?: unknown }) => void>()
  return {
    subscribeAny: (handler: (msg: { type?: string; data?: unknown }) => void) => {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    emit(msg: { type?: string; data?: unknown }) {
      for (const handler of [...handlers]) handler(msg)
    },
    handlerCount() {
      return handlers.size
    },
  }
}

const routeAck = (taskId: string) => ({
  type: 'command_ack' as const,
  data: {
    cmdType: 'route_file',
    taskId,
    ok: true,
    reason: null,
    serialNumber: 'UA-1',
    ip: '10.0.0.1',
    port: '8071',
  },
})

describe('beginWsCommandAckWait', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('resolves when ACK arrives before wait() (HTTP race)', async () => {
    const hub = createSubscribeHub()
    const waiter = beginWsCommandAckWait(hub.subscribeAny, 25_000)
    hub.emit(routeAck('TASK_ROUTE_A'))
    const ack = await waiter.wait((data) => data.cmdType === 'route_file' && data.taskId === 'TASK_ROUTE_A')
    expect(ack).toEqual({ ok: true, reason: null })
    expect(hub.handlerCount()).toBe(0)
  })

  it('resolves when ACK arrives after wait()', async () => {
    const hub = createSubscribeHub()
    const waiter = beginWsCommandAckWait(hub.subscribeAny, 25_000)
    const pending = waiter.wait((data) => data.taskId === 'TASK_ROUTE_B')
    hub.emit(routeAck('TASK_ROUTE_B'))
    await expect(pending).resolves.toEqual({ ok: true, reason: null })
  })

  it('ignores unmatched ACKs until the target taskId arrives', async () => {
    const hub = createSubscribeHub()
    const waiter = beginWsCommandAckWait(hub.subscribeAny, 25_000)
    hub.emit(routeAck('TASK_ROUTE_OTHER'))
    const pending = waiter.wait((data) => data.taskId === 'TASK_ROUTE_C')
    hub.emit(routeAck('TASK_ROUTE_C'))
    await expect(pending).resolves.toEqual({ ok: true, reason: null })
  })

  it('rejects with ack_timeout', async () => {
    vi.useFakeTimers()
    const hub = createSubscribeHub()
    const waiter = beginWsCommandAckWait(hub.subscribeAny, 1000)
    const pending = waiter.wait((data) => data.taskId === 'TASK_ROUTE_D')
    const assertion = expect(pending).rejects.toThrow('ack_timeout')
    await vi.advanceTimersByTimeAsync(1000)
    await assertion
    expect(hub.handlerCount()).toBe(0)
  })

  it('cancel unsubscribes without waiting', () => {
    const hub = createSubscribeHub()
    const waiter = beginWsCommandAckWait(hub.subscribeAny, 25_000)
    expect(hub.handlerCount()).toBe(1)
    waiter.cancel()
    expect(hub.handlerCount()).toBe(0)
  })
})
