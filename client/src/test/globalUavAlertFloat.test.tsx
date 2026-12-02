import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GlobalUavAlertFloat from '../components/GlobalUavAlertFloat'
import { UAV_ALERT_CLIENT_SWEEP_MS, UAV_ALERT_TTL_MS } from '../uav/uavAlertTiming'

type WsHandler = (msg: { type?: string; data?: unknown }) => void

const {
  typeHandlers,
  anyHandlers,
  commandReturnMock,
  commandLandMock,
} = vi.hoisted(() => ({
  typeHandlers: new Map<string, Set<WsHandler>>(),
  anyHandlers: new Set<WsHandler>(),
  commandReturnMock: vi.fn(),
  commandLandMock: vi.fn(),
}))

vi.mock('../ws/WsProvider', () => ({
  useWs: () => ({
    subscribe: (type: string, handler: WsHandler) => {
      const set = typeHandlers.get(type) ?? new Set<WsHandler>()
      set.add(handler)
      typeHandlers.set(type, set)
      return () => set.delete(handler)
    },
    subscribeAny: (handler: WsHandler) => {
      anyHandlers.add(handler)
      return () => anyHandlers.delete(handler)
    },
    subscribeBinary: () => () => {},
    sendJson: vi.fn(() => true),
    getUavStatus: vi.fn(() => 'success'),
    getUavList: vi.fn(() => []),
    subscribePointcloud: vi.fn(),
    clearPointcloudSubscriptions: vi.fn(),
    status: 'open',
    lastError: null,
    reconnect: vi.fn(),
  }),
}))

vi.mock('../api/uav', () => ({
  commandReturn: (...args: unknown[]) => commandReturnMock(...args),
  commandLand: (...args: unknown[]) => commandLandMock(...args),
}))

function emitWs(type: string, data: unknown) {
  const msg = { type, data }
  const set = typeHandlers.get(type)
  if (set) {
    for (const h of set) h(msg)
  }
  for (const h of anyHandlers) h(msg)
}

function emitAlert(overrides?: Record<string, unknown>) {
  emitWs('uav_alert', {
    serialNumber: 'UA-6F04-2407-000001-W',
    ip: '10.6.209.8',
    port: '8071',
    level: 'warning',
    code: 'low_battery_return_recommended',
    message: '低电量，建议返航',
    active: true,
    timestamp: new Date().toISOString(),
    ...overrides,
  })
}

function emitAck(overrides?: Record<string, unknown>) {
  emitWs('command_ack', {
    cmdType: 'cmd_return',
    taskId: 'TASK_RETURN_1',
    ok: true,
    serialNumber: 'UA-6F04-2407-000001-W',
    ip: '10.6.209.8',
    port: '8071',
    ...overrides,
  })
}

describe('GlobalUavAlertFloat', () => {
  beforeEach(() => {
    typeHandlers.clear()
    anyHandlers.clear()
    commandReturnMock.mockReset()
    commandLandMock.mockReset()
    commandReturnMock.mockResolvedValue({ taskId: 'TASK_RETURN_1' })
    commandLandMock.mockResolvedValue({ taskId: 'TASK_LAND_1' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not render when there is no alert', () => {
    const { container } = render(<GlobalUavAlertFloat />)
    expect(container).toBeEmptyDOMElement()
  })

  it('updates the same key in place and keeps different UAVs with the same code', async () => {
    render(<GlobalUavAlertFloat />)
    emitAlert()
    expect(await screen.findByText('低电量，建议返航')).toBeInTheDocument()
    emitAlert({ message: '低电量，请尽快返航' })
    expect(await screen.findByText('低电量，请尽快返航')).toBeInTheDocument()
    expect(screen.queryByText('低电量，建议返航')).toBeNull()

    emitAlert({
      serialNumber: 'UA-OTHER-0002',
      ip: '10.6.209.9',
      port: '8072',
      message: '另一台也低电量',
    })
    expect(await screen.findByText('另一台也低电量')).toBeInTheDocument()
    expect(screen.getByText('低电量，请尽快返航')).toBeInTheDocument()
  })

  it('removes an alert when active is false', async () => {
    render(<GlobalUavAlertFloat />)
    emitAlert()
    expect(await screen.findByText('低电量，建议返航')).toBeInTheDocument()
    emitAlert({ active: false })
    await waitFor(() => {
      expect(screen.queryByText('低电量，建议返航')).toBeNull()
    })
  })

  it('removes stale alerts after the shared TTL', async () => {
    vi.useFakeTimers({ now: new Date('2026-09-07T02:00:00.000Z') })
    render(<GlobalUavAlertFloat />)
    act(() => {
      emitAlert({ timestamp: '2026-09-07T02:00:00.000Z' })
    })
    expect(screen.getByText('低电量，建议返航')).toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UAV_ALERT_TTL_MS + UAV_ALERT_CLIENT_SWEEP_MS)
    })
    expect(screen.queryByText('低电量，建议返航')).toBeNull()
  })

  it('sorts urgent alerts first and can collapse without dismissing them', async () => {
    const user = userEvent.setup()
    render(<GlobalUavAlertFloat />)
    const now = Date.now()
    emitAlert({
      timestamp: new Date(now).toISOString(),
      message: '较新的告警',
    })
    emitAlert({
      level: 'error',
      code: 'obstacle_detected',
      message: '检测到障碍物',
      timestamp: new Date(now - 1000).toISOString(),
    })
    const items = await screen.findAllByText(/告警|紧急/)
    expect(screen.getByText('检测到障碍物')).toBeInTheDocument()
    const list = document.getElementById('global-uav-alert-list')
    expect(list?.textContent).toMatch(/检测到障碍物[\s\S]*较新的告警/)
    expect(items.length).toBeGreaterThan(0)

    const collapse = screen.getByRole('button', { name: '收起告警窗口' })
    expect(collapse).toHaveAttribute('aria-expanded', 'true')
    await user.click(collapse)
    expect(screen.queryByText('检测到障碍物')).toBeNull()
    expect(screen.getByRole('button', { name: '展开告警窗口，当前 2 条' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('无人机告警')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '展开告警窗口，当前 2 条' }))
    expect(await screen.findByText('检测到障碍物')).toBeInTheDocument()
    expect(commandReturnMock).not.toHaveBeenCalled()
    expect(commandLandMock).not.toHaveBeenCalled()
  })

  it('disables return/land when the alert has no command endpoint', async () => {
    render(<GlobalUavAlertFloat />)
    emitAlert({ ip: '10.6.209.8', port: '' })
    const ret = await screen.findByRole('button', { name: '返航' })
    const land = screen.getByRole('button', { name: '降落' })
    expect(ret).toBeDisabled()
    expect(land).toBeDisabled()
    expect(ret).toHaveAttribute('title', '无法定位无人机端点')
  })

  it('shares in-flight lock across alerts of the same UAV and keeps other UAVs independent', async () => {
    const user = userEvent.setup()
    let resolveReturn: (value: { taskId: string }) => void = () => {}
    commandReturnMock.mockImplementation(
      () =>
        new Promise<{ taskId: string }>((resolve) => {
          resolveReturn = resolve
        }),
    )
    render(<GlobalUavAlertFloat />)
    emitAlert({ code: 'low_battery_return_recommended', message: '低电量 A' })
    emitAlert({ code: 'obstacle_detected', message: '障碍 A', level: 'error' })
    emitAlert({
      serialNumber: 'UA-OTHER-0002',
      ip: '10.6.209.9',
      port: '8072',
      code: 'low_battery_return_recommended',
      message: '低电量 B',
    })

    const firstReturn = await screen.findAllByRole('button', { name: '返航' })
    await user.click(firstReturn[0])
    const busyButtons = await screen.findAllByRole('button', { name: '返航指令处理中…' })
    expect(busyButtons).toHaveLength(2)
    expect(busyButtons.every((btn) => (btn as HTMLButtonElement).disabled)).toBe(true)
    const busyItem = screen.getByText('障碍 A').closest('.global-uav-alert-item')
    expect(busyItem).toBeTruthy()
    expect(within(busyItem as HTMLElement).getByRole('button', { name: '降落' })).toBeDisabled()

    const otherItem = screen.getByText('低电量 B').closest('.global-uav-alert-item') as HTMLElement
    expect(within(otherItem).getByRole('button', { name: '返航' })).toBeEnabled()
    expect(within(otherItem).getByRole('button', { name: '降落' })).toBeEnabled()

    resolveReturn({ taskId: 'TASK_RETURN_1' })
    emitAck()
    await waitFor(() => {
      expect(screen.queryAllByRole('button', { name: '返航指令处理中…' })).toHaveLength(0)
    })
  })

  it('sends commands to the alert UAV, not a different page-selected device', async () => {
    const user = userEvent.setup()
    render(<GlobalUavAlertFloat />)
    emitAlert({
      serialNumber: 'UA-PAGE-SELECTED',
      ip: '10.0.0.1',
      port: '9000',
      message: '页面设备告警',
      code: 'other',
    })
    emitAlert()
    const target = (await screen.findByText('低电量，建议返航')).closest('.global-uav-alert-item') as HTMLElement
    await user.click(within(target).getByRole('button', { name: '返航' }))
    expect(commandReturnMock).toHaveBeenCalledWith({ ip: '10.6.209.8', port: '8071' })
    expect(commandReturnMock).not.toHaveBeenCalledWith({ ip: '10.0.0.1', port: '9000' })
    emitAck()
    expect(await screen.findByRole('status')).toHaveTextContent('返航指令已确认')
  })

  it('does not miss an ACK that arrives before the HTTP response', async () => {
    const user = userEvent.setup()
    let resolveReturn: (value: { taskId: string }) => void = () => {}
    commandReturnMock.mockImplementation(
      () =>
        new Promise<{ taskId: string }>((resolve) => {
          resolveReturn = resolve
        }),
    )
    render(<GlobalUavAlertFloat />)
    emitAlert()
    await user.click(await screen.findByRole('button', { name: '返航' }))
    emitAck()
    resolveReturn({ taskId: 'TASK_RETURN_1' })
    expect(await screen.findByRole('status')).toHaveTextContent('返航指令已确认')
  })

  it('ignores ACK for a different command, task, or device', async () => {
    const user = userEvent.setup()
    render(<GlobalUavAlertFloat />)
    emitAlert()
    await user.click(await screen.findByRole('button', { name: '返航' }))
    emitAck({ cmdType: 'cmd_land', taskId: 'TASK_LAND_1' })
    emitAck({ taskId: 'TASK_OTHER' })
    emitAck({ serialNumber: 'UA-OTHER-0002', ip: '10.6.209.9', port: '8072' })
    expect(screen.getByRole('button', { name: '返航指令处理中…' })).toBeDisabled()
    emitAck()
    expect(await screen.findByRole('status')).toHaveTextContent('返航指令已确认')
  })

  it('shows reject, timeout, request failure, and success copy', async () => {
    const user = userEvent.setup()
    render(<GlobalUavAlertFloat />)
    emitAlert({ code: 'obstacle_detected', message: '巡检过程中检测到障碍物' })

    await user.click(await screen.findByRole('button', { name: '降落' }))
    expect(commandLandMock).toHaveBeenCalledWith({ ip: '10.6.209.8', port: '8071' })
    emitAck({
      cmdType: 'cmd_land',
      taskId: 'TASK_LAND_1',
      ok: false,
      reason: 'busy',
    })
    expect(await screen.findByText('降落失败：busy')).toBeInTheDocument()

    commandReturnMock.mockRejectedValueOnce(new Error('send_failed'))
    await user.click(screen.getByRole('button', { name: '返航' }))
    expect(await screen.findByText('返航失败：指令下发失败')).toBeInTheDocument()
  })

  it('times out waiting for ACK after 25s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    render(<GlobalUavAlertFloat />)
    act(() => {
      emitAlert()
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '返航' }))
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000)
    })
    expect(screen.getByText('返航失败：等待无人机确认超时')).toBeInTheDocument()
  })

  it('clears a success notice after the existing timer and on unmount', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const { unmount } = render(<GlobalUavAlertFloat />)
    act(() => {
      emitAlert()
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '返航' }))
      await Promise.resolve()
    })
    await act(async () => {
      emitAck()
      await Promise.resolve()
    })
    expect(screen.getByRole('status')).toHaveTextContent('返航指令已确认')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(screen.queryByRole('status')).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '返航' }))
      await Promise.resolve()
    })
    await act(async () => {
      emitAck()
      await Promise.resolve()
    })
    expect(screen.getByRole('status')).toHaveTextContent('返航指令已确认')
    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
  })

  it('does not send a command when alerts refresh or the panel is toggled', async () => {
    const user = userEvent.setup()
    render(<GlobalUavAlertFloat />)
    emitAlert()
    await user.click(await screen.findByRole('button', { name: '收起告警窗口' }))
    emitAlert({ message: '低电量，建议返航（刷新）' })
    await user.click(screen.getByRole('button', { name: '展开告警窗口，当前 1 条' }))
    expect(commandReturnMock).not.toHaveBeenCalled()
    expect(commandLandMock).not.toHaveBeenCalled()
    expect(document.querySelector('.ui-v2.global-uav-alert-float')).toBeTruthy()
  })
})
