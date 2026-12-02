import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Homepage, {
  homepageServiceStatusLabel,
  homepageServiceStatusTone,
  homepageUavStatusLabel,
  homepageUavStatusTone,
} from '../pages/Homepage'

const getBleStatusMock = vi.fn()
const getBleWifiSuggestMock = vi.fn()
const scanBleDevicesMock = vi.fn()
const provisionBleDeviceMock = vi.fn()
const navigateMock = vi.fn()
const reconnectMock = vi.fn()
const sendJsonMock = vi.fn(() => true)

let fleetUavs: Array<{ serialNumber: string; id: string; ip: string; port: string; status: string }> = []
let onStatusCb:
  | ((d: {
      serialNumber: string
      id?: string
      ip: string
      port: string
      status: 'success' | 'failed' | 'connecting'
      reason?: string | null
    }) => void)
  | undefined
let wsStatus: 'open' | 'connecting' | 'closed' | 'error' = 'open'
const wsHandlers = new Map<string, Set<(msg: { type?: string; data?: unknown }) => void>>()

function emitWs(type: string, data: unknown) {
  for (const handler of wsHandlers.get(type) ?? []) {
    handler({ type, data })
  }
}

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
}))

vi.mock('../ws/WsProvider', () => ({
  getWsUrl: () => 'ws://test.example/ws',
  useWs: () => ({
    get status() {
      return wsStatus
    },
    reconnect: reconnectMock,
    sendJson: sendJsonMock,
    subscribe: (type: string, handler: (msg: { type?: string; data?: unknown }) => void) => {
      let set = wsHandlers.get(type)
      if (!set) {
        set = new Set()
        wsHandlers.set(type, set)
      }
      set.add(handler)
      return () => set!.delete(handler)
    },
  }),
}))

vi.mock('../hooks/useUavFleetTelemetry', () => ({
  useUavFleetTelemetry: (
    _ws: unknown,
    options?: {
      onStatus?: (d: {
        serialNumber: string
        ip: string
        port: string
        status: 'success' | 'failed' | 'connecting'
        reason?: string | null
      }) => void
    },
  ) => {
    onStatusCb = options?.onStatus
    return { uavs: fleetUavs }
  },
}))

vi.mock('../api/bleProvision', () => ({
  getBleStatus: (...args: unknown[]) => getBleStatusMock(...args),
  getBleWifiSuggest: (...args: unknown[]) => getBleWifiSuggestMock(...args),
  scanBleDevices: (...args: unknown[]) => scanBleDevicesMock(...args),
  provisionBleDevice: (...args: unknown[]) => provisionBleDeviceMock(...args),
}))

vi.mock('../api/libraryAssets', () => ({
  getApiBase: () => 'http://test.example/api',
}))

const SAMPLE_UAV = {
  serialNumber: 'UA-6F04-2407-000001-W',
  id: 'UAV-01',
  ip: '10.6.0.8',
  port: '8071',
  status: 'success',
}

async function fillAddForm(overrides?: Partial<{ id: string; sn: string; ip: string; port: string }>) {
  await userEvent.type(screen.getByLabelText('显示名称'), overrides?.id ?? 'UAV-01')
  await userEvent.type(screen.getByLabelText('机身序列号'), overrides?.sn ?? 'UA-6F04-2407-000001-W')
  await userEvent.type(screen.getByLabelText('IP 或主机名'), overrides?.ip ?? '10.6.0.8')
  await userEvent.type(screen.getByLabelText('端口'), overrides?.port ?? '8071')
}

describe('homepage status mapping', () => {
  it('maps known UAV statuses and never treats unknown as healthy', () => {
    expect(homepageUavStatusLabel('success')).toBe('已连接')
    expect(homepageUavStatusTone('success')).toBe('success')
    expect(homepageUavStatusLabel('failed')).toBe('连接失败')
    expect(homepageUavStatusTone('failed')).toBe('danger')
    expect(homepageUavStatusLabel('等待中')).toBe('连接中')
    expect(homepageUavStatusTone('等待中')).toBe('running')
    expect(homepageUavStatusLabel('mystery')).toBe('未知（mystery）')
    expect(homepageUavStatusTone('mystery')).toBe('neutral')
    expect(homepageUavStatusLabel('')).toBe('未知')
    expect(homepageUavStatusTone('')).toBe('neutral')
  })

  it('keeps backend service status independent of UAV cards', () => {
    expect(homepageServiceStatusLabel('open')).toBe('服务已连接')
    expect(homepageServiceStatusTone('open')).toBe('success')
    expect(homepageServiceStatusLabel('connecting')).toBe('正在连接后端服务')
    expect(homepageServiceStatusTone('connecting')).toBe('running')
    expect(homepageServiceStatusLabel('error')).toBe('后端服务未连接')
    expect(homepageServiceStatusTone('closed')).toBe('danger')
  })
})

describe('Homepage overview, add, and remove', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    fleetUavs = []
    onStatusCb = undefined
    wsStatus = 'open'
    wsHandlers.clear()
    sendJsonMock.mockReturnValue(true)
    getBleStatusMock.mockResolvedValue({
      enabled: false,
      running: false,
      ready: false,
      lastError: null,
      devices: [],
    })
    getBleWifiSuggestMock.mockResolvedValue({
      hostSsid: null,
      defaultSsid: null,
      hasDefaultPassword: false,
    })
    scanBleDevicesMock.mockResolvedValue({ devices: [] })
    provisionBleDeviceMock.mockResolvedValue({ address: 'AA:BB' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows connecting empty state without calling it generic empty data', async () => {
    wsStatus = 'connecting'
    render(<Homepage />)
    expect(await screen.findByText('正在连接服务')).toBeInTheDocument()
    expect(screen.getByText('正在连接后端服务')).toBeInTheDocument()
    expect(screen.queryByText('暂无数据')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '添加无人机' })).toBeInTheDocument()
  })

  it('shows service failure empty state with retry while hiding long endpoints behind diagnostics', async () => {
    wsStatus = 'error'
    render(<Homepage />)
    expect(await screen.findByText('服务连接失败')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '重试连接' }).length).toBeGreaterThan(0)
    expect(screen.queryByText('http://test.example/api')).not.toBeInTheDocument()
    expect(screen.getByText(/http:\/\/test\.example\/api/, { hidden: true })).toBeInTheDocument()
    expect(screen.getByText(/ws:\/\/test\.example\/ws/, { hidden: true })).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: '重试连接' })[0])
    expect(reconnectMock).toHaveBeenCalled()
  })

  it('keeps cached devices visible when the service is down and does not rewrite their status', async () => {
    wsStatus = 'closed'
    fleetUavs = [SAMPLE_UAV]
    render(<Homepage />)
    expect(await screen.findByText('UAV-01')).toBeInTheDocument()
    expect(screen.getByText('设备列表来自缓存，状态暂未更新。')).toBeInTheDocument()
    expect(screen.getByText('已连接')).toBeInTheDocument()
    expect(screen.queryByText('暂无已登记的无人机')).not.toBeInTheDocument()
  })

  it('shows a dedicated empty state when the service is up but no UAVs are registered', async () => {
    render(<Homepage />)
    expect(await screen.findByText('暂无已登记的无人机')).toBeInTheDocument()
    expect(screen.queryByText('暂无数据')).not.toBeInTheDocument()
  })

  it('keeps card identity stable across status updates and opens detail with uavHref state', async () => {
    fleetUavs = [
      SAMPLE_UAV,
      { serialNumber: 'UA-6F04-2407-000002-Y', id: 'UAV-02', ip: '10.6.0.9', port: '8071', status: '等待中' },
    ]
    const { rerender } = render(<Homepage />)
    const keys = Array.from(document.querySelectorAll('[data-uav-key]')).map((el) => el.getAttribute('data-uav-key'))
    expect(keys).toEqual(['UA-6F04-2407-000001-W', 'UA-6F04-2407-000002-Y'])

    fleetUavs = [
      { ...SAMPLE_UAV, status: 'failed' },
      { serialNumber: 'UA-6F04-2407-000002-Y', id: 'UAV-02', ip: '10.6.0.9', port: '8071', status: 'success' },
    ]
    rerender(<Homepage />)
    expect(Array.from(document.querySelectorAll('[data-uav-key]')).map((el) => el.getAttribute('data-uav-key'))).toEqual(
      keys,
    )
    expect(screen.getByText('连接失败')).toBeInTheDocument()

    await userEvent.click(screen.getByText('UAV-01'))
    expect(navigateMock).toHaveBeenCalledWith(
      '/uav?ip=10.6.0.8&port=8071&sn=UA-6F04-2407-000001-W',
      { state: { uav: expect.objectContaining({ id: 'UAV-01', serialNumber: 'UA-6F04-2407-000001-W' }) } },
    )
  })

  it('does not navigate into detail when delete is clicked or activated with the keyboard', async () => {
    fleetUavs = [SAMPLE_UAV]
    render(<Homepage />)
    const card = await screen.findByRole('button', { name: '打开 UAV-01 详情' })
    const deleteBtn = within(card).getByRole('button', { name: '删除 UAV-01' })
    await userEvent.click(deleteBtn)
    expect(navigateMock).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: '删除无人机' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    deleteBtn.focus()
    await userEvent.keyboard('{Enter}')
    expect(navigateMock).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: '删除无人机' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    deleteBtn.focus()
    await userEvent.keyboard(' ')
    expect(navigateMock).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: '删除无人机' })).toBeInTheDocument()
  })

  it('keeps inspection archive reachable without selecting a UAV', async () => {
    render(<Homepage />)
    await userEvent.click(await screen.findByRole('button', { name: '巡检归档' }))
    expect(navigateMock).toHaveBeenCalledWith('/inspection-data')
    await userEvent.click(screen.getByRole('button', { name: '使用指引' }))
    expect(navigateMock).toHaveBeenCalledWith('/guide')
  })

  it('validates add fields next to inputs with aria-invalid', async () => {
    render(<Homepage />)
    await userEvent.click(screen.getAllByRole('button', { name: '添加无人机' })[0])
    await userEvent.click(screen.getByRole('button', { name: '确认' }))
    expect(screen.getByText('请输入显示名称')).toBeInTheDocument()
    expect(screen.getByText('请输入有效序列号 PP-MMMM-YYMM-NNNNNN-C')).toBeInTheDocument()
    expect(screen.getByText('请输入 IP 或主机名')).toBeInTheDocument()
    expect(screen.getByText('请输入端口号')).toBeInTheDocument()
    expect(screen.getByLabelText('显示名称')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('机身序列号')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('IP 或主机名')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('端口')).toHaveAttribute('aria-invalid', 'true')
    expect(sendJsonMock).not.toHaveBeenCalled()
  })

  it('rejects invalid IP and out-of-range ports', async () => {
    render(<Homepage />)
    await userEvent.click(screen.getAllByRole('button', { name: '添加无人机' })[0])
    await fillAddForm({ ip: '999.1.1.1', port: '70000' })
    await userEvent.click(screen.getByRole('button', { name: '确认' }))
    expect(screen.getByText('IP/主机名格式不正确')).toBeInTheDocument()
    expect(screen.getByText('端口号应为 1–65535')).toBeInTheDocument()
    expect(sendJsonMock).not.toHaveBeenCalled()
  })

  it('waits for a matching uav_status success before closing the add modal', async () => {
    render(<Homepage />)
    await userEvent.click(screen.getAllByRole('button', { name: '添加无人机' })[0])
    await fillAddForm()
    await userEvent.click(screen.getByRole('button', { name: '确认' }))
    expect(sendJsonMock).toHaveBeenCalledWith({
      type: 'add_uav',
      data: {
        id: 'UAV-01',
        serialNumber: 'UA-6F04-2407-000001-W',
        ip: '10.6.0.8',
        port: '8071',
        secureMode: undefined,
      },
    })
    expect(screen.getByText('连接中...')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '连接中…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()

    act(() => {
      onStatusCb?.({
        serialNumber: 'UA-6F04-2407-000099-A',
        ip: '10.9.9.9',
        port: '9000',
        status: 'success',
      })
    })
    expect(screen.getByRole('heading', { name: '添加无人机' })).toBeInTheDocument()
    expect(screen.getByLabelText('显示名称')).toHaveValue('UAV-01')

    act(() => {
      onStatusCb?.({
        serialNumber: 'UA-6F04-2407-000001-W',
        ip: '10.6.0.8',
        port: '8071',
        status: 'success',
      })
    })
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '添加无人机' })).not.toBeInTheDocument()
    })
  })

  it('keeps the form and shows the reason when a matching add fails', async () => {
    render(<Homepage />)
    await userEvent.click(screen.getAllByRole('button', { name: '添加无人机' })[0])
    await fillAddForm()
    await userEvent.click(screen.getByRole('button', { name: '确认' }))
    act(() => {
      onStatusCb?.({
        serialNumber: 'UA-6F04-2407-000001-W',
        ip: '10.6.0.8',
        port: '8071',
        status: 'failed',
        reason: 'cert_mismatch',
      })
    })
    expect(screen.getByRole('heading', { name: '添加无人机' })).toBeInTheDocument()
    expect(screen.getByText('证书身份与登记 SN 不一致')).toBeInTheDocument()
    expect(screen.getByLabelText('显示名称')).toHaveValue('UAV-01')
  })

  it('times out after 15s without closing the add modal', async () => {
    render(<Homepage />)
    await userEvent.click(screen.getAllByRole('button', { name: '添加无人机' })[0])
    await fillAddForm()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.click(screen.getByRole('button', { name: '确认' }))
    act(() => {
      vi.advanceTimersByTime(15000)
    })
    expect(screen.getByText('连接超时，请检查SN / IP / 端口或后端服务状态后重试')).toBeInTheDocument()
    expect(screen.getByLabelText('显示名称')).toHaveValue('UAV-01')
    vi.useRealTimers()
  })

  it('keeps the form when add_uav cannot be sent', async () => {
    sendJsonMock.mockReturnValue(false)
    render(<Homepage />)
    await userEvent.click(screen.getAllByRole('button', { name: '添加无人机' })[0])
    await fillAddForm()
    await userEvent.click(screen.getByRole('button', { name: '确认' }))
    expect(screen.getByText('发送失败（WS异常），请重试连接')).toBeInTheDocument()
    expect(screen.getByLabelText('显示名称')).toHaveValue('UAV-01')
  })

  it('defaults remove to list-only and requires a second confirm before purging data', async () => {
    fleetUavs = [SAMPLE_UAV]
    render(<Homepage />)
    await userEvent.click(within(await screen.findByRole('button', { name: '打开 UAV-01 详情' })).getByRole('button', { name: '删除 UAV-01' }))
    const purge = screen.getByRole('checkbox', { name: /同时清除本机业务数据/ })
    expect(purge).not.toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: '确认移出列表' }))
    expect(sendJsonMock).toHaveBeenCalledWith({
      type: 'remove_uav',
      data: {
        id: 'UAV-01',
        serialNumber: 'UA-6F04-2407-000001-W',
        ip: '10.6.0.8',
        port: '8071',
        purgeBusinessData: false,
      },
    })
    expect(screen.getByRole('heading', { name: '删除无人机' })).toBeInTheDocument()
  })

  it('does not send remove when cancel or back is used', async () => {
    fleetUavs = [SAMPLE_UAV]
    render(<Homepage />)
    await userEvent.click(within(await screen.findByRole('button', { name: '打开 UAV-01 详情' })).getByRole('button', { name: '删除 UAV-01' }))
    await userEvent.click(screen.getByRole('checkbox', { name: /同时清除本机业务数据/ }))
    await userEvent.click(screen.getByRole('button', { name: '下一步' }))
    expect(sendJsonMock).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: '确认清除业务数据' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(sendJsonMock).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(sendJsonMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: '删除无人机' })).not.toBeInTheDocument()
  })

  it('sends purgeBusinessData only after the second confirm', async () => {
    fleetUavs = [SAMPLE_UAV]
    render(<Homepage />)
    await userEvent.click(within(await screen.findByRole('button', { name: '打开 UAV-01 详情' })).getByRole('button', { name: '删除 UAV-01' }))
    await userEvent.click(screen.getByRole('checkbox', { name: /同时清除本机业务数据/ }))
    await userEvent.click(screen.getByRole('button', { name: '下一步' }))
    await userEvent.click(screen.getByRole('button', { name: '确认清除并移出' }))
    expect(sendJsonMock).toHaveBeenCalledWith({
      type: 'remove_uav',
      data: expect.objectContaining({ purgeBusinessData: true, ip: '10.6.0.8', port: '8071' }),
    })
  })

  it('disables remove when the service is down or the UAV is busy, including non-active in-flight statuses', async () => {
    fleetUavs = [SAMPLE_UAV]
    const view = render(<Homepage />)
    const card = await screen.findByRole('button', { name: '打开 UAV-01 详情' })
    expect(within(card).getByRole('button', { name: '删除 UAV-01' })).toBeEnabled()

    act(() => {
      emitWs('inspect_task_status', { serialNumber: SAMPLE_UAV.serialNumber, status: 'sent' })
    })
    expect(within(card).getByRole('button', { name: '删除 UAV-01' })).toBeDisabled()
    expect(screen.getByText('任务执行中，暂不可删除')).toBeInTheDocument()

    act(() => {
      emitWs('inspect_task_status', { serialNumber: SAMPLE_UAV.serialNumber, status: 'succeeded' })
    })
    expect(within(card).getByRole('button', { name: '删除 UAV-01' })).toBeEnabled()

    wsStatus = 'closed'
    view.rerender(<Homepage />)
    expect(within(screen.getByRole('button', { name: '打开 UAV-01 详情' })).getByRole('button', { name: '删除 UAV-01' })).toBeDisabled()
  })

  it('only closes the remove dialog for a matching ACK and surfaces matching errors', async () => {
    fleetUavs = [SAMPLE_UAV]
    render(<Homepage />)
    await userEvent.click(within(await screen.findByRole('button', { name: '打开 UAV-01 详情' })).getByRole('button', { name: '删除 UAV-01' }))
    await userEvent.click(screen.getByRole('button', { name: '确认移出列表' }))

    act(() => {
      emitWs('uav_remove_ack', { ip: '1.1.1.1', port: '1' })
    })
    expect(screen.getByRole('heading', { name: '删除无人机' })).toBeInTheDocument()

    act(() => {
      emitWs('uav_remove_error', { ip: '1.1.1.1', port: '1', reason: 'uav_busy' })
    })
    expect(screen.queryByText('该无人机有任务正在执行，请结束后再删除')).not.toBeInTheDocument()

    act(() => {
      emitWs('uav_remove_error', { ip: '10.6.0.8', port: '8071', reason: 'uav_busy' })
    })
    expect(screen.getByText('该无人机有任务正在执行，请结束后再删除')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '删除无人机' })).toBeInTheDocument()

    act(() => {
      emitWs('uav_remove_ack', { ip: '10.6.0.8', port: '8071' })
    })
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '删除无人机' })).not.toBeInTheDocument()
    })
  })

  it('wraps long names, serials, and addresses in the card copy', async () => {
    fleetUavs = [{
      serialNumber: 'UA-6F04-2407-000001-W',
      id: 'VeryLongDisplayName-Warehouse-North-Aisle-12-Camera-Array',
      ip: 'super-long-hostname.internal.example.invalid',
      port: '8071',
      status: 'success',
    }]
    render(<Homepage />)
    expect(await screen.findByText('VeryLongDisplayName-Warehouse-North-Aisle-12-Camera-Array')).toBeInTheDocument()
    expect(screen.getByText('UA-6F04-2407-000001-W')).toBeInTheDocument()
    expect(screen.getByText('super-long-hostname.internal.example.invalid:8071')).toBeInTheDocument()
  })
})
