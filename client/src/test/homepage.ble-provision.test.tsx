import React from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Homepage from '../pages/Homepage'

const getBleStatusMock = vi.fn()
const getBleWifiSuggestMock = vi.fn()
const scanBleDevicesMock = vi.fn()
const provisionBleDeviceMock = vi.fn()
const sendJsonMock = vi.fn(() => true)
let fleetUavs: Array<{ serialNumber: string; id: string; ip: string; port: string; status: string }> = []

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}))

vi.mock('../ws/WsProvider', () => ({
  getWsUrl: () => 'ws://localhost:3001',
  useWs: () => ({
    status: 'open',
    reconnect: vi.fn(),
    sendJson: sendJsonMock,
    subscribe: vi.fn(() => () => {}),
  }),
}))

vi.mock('../hooks/useUavFleetTelemetry', () => ({
  useUavFleetTelemetry: () => ({ uavs: fleetUavs }),
}))

vi.mock('../api/bleProvision', () => ({
  getBleStatus: (...args: unknown[]) => getBleStatusMock(...args),
  getBleWifiSuggest: (...args: unknown[]) => getBleWifiSuggestMock(...args),
  scanBleDevices: (...args: unknown[]) => scanBleDevicesMock(...args),
  provisionBleDevice: (...args: unknown[]) => provisionBleDeviceMock(...args),
}))

describe('Homepage BLE provisioning', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    fleetUavs = []
    sendJsonMock.mockReturnValue(true)
    getBleStatusMock.mockResolvedValue({
      enabled: true,
      running: true,
      ready: false,
      lastError: null,
      devices: [
        { address: 'AA:BB', name: 'UAV-A1B2', rssi: -38 },
        { address: 'CC:DD', name: 'UAV-C3D4', rssi: -62 },
      ],
    })
    getBleWifiSuggestMock.mockResolvedValue({
      hostSsid: 'Office-WiFi',
      defaultSsid: 'Env-WiFi',
      hasDefaultPassword: true,
    })
    provisionBleDeviceMock.mockResolvedValue({ address: 'CC:DD' })
    scanBleDevicesMock.mockResolvedValue({ devices: [] })
  })

  it('asks for Wi-Fi credentials before provisioning and prefills host SSID', async () => {
    render(<Homepage />)

    expect(provisionBleDeviceMock).not.toHaveBeenCalled()
    const deviceName = await screen.findByText('UAV-C3D4')
    const deviceRow = deviceName.closest('.homepage-ble-device')
    expect(deviceRow).not.toBeNull()
    const connectButton = within(deviceRow as HTMLElement).getByRole('button', { name: '连接' })
    await userEvent.click(connectButton)

    expect(await screen.findByRole('heading', { name: '下发 Wi-Fi 凭据' })).toBeInTheDocument()
    expect(screen.getByText(/目标设备：UAV-C3D4/)).toBeInTheDocument()
    expect(screen.getByText(/蓝牙地址：CC:DD/)).toBeInTheDocument()
    expect(await screen.findByDisplayValue('Office-WiFi')).toBeInTheDocument()
    expect(screen.getByText('已预填本机当前 Wi-Fi')).toBeInTheDocument()

    await userEvent.type(screen.getByPlaceholderText('留空则使用服务端默认密码'), 'secret')
    await userEvent.click(screen.getByRole('button', { name: '确认连接' }))

    await waitFor(() => {
      expect(provisionBleDeviceMock).toHaveBeenCalledWith('CC:DD', {
        ssid: 'Office-WiFi',
        password: 'secret',
      })
    })
    expect(await screen.findByText('无人机已连接')).toBeInTheDocument()
    expect(within(deviceRow as HTMLElement).getByRole('button', { name: '已连接' })).toBeDisabled()
    expect(localStorage.getItem('uav.ble.lastWifiSsid')).toBe('Office-WiFi')
  })

  it('does not call provision until the user confirms credentials', async () => {
    render(<Homepage />)
    const deviceRow = (await screen.findByText('UAV-C3D4')).closest('.homepage-ble-device') as HTMLElement
    await userEvent.click(within(deviceRow).getByRole('button', { name: '连接' }))
    expect(await screen.findByRole('heading', { name: '下发 Wi-Fi 凭据' })).toBeInTheDocument()
    expect(provisionBleDeviceMock).not.toHaveBeenCalled()
  })

  it('omits password so the server can fall back to .env', async () => {
    getBleWifiSuggestMock.mockResolvedValue({
      hostSsid: null,
      defaultSsid: 'Env-WiFi',
      hasDefaultPassword: true,
    })
    render(<Homepage />)

    const deviceName = await screen.findByText('UAV-C3D4')
    const deviceRow = deviceName.closest('.homepage-ble-device')
    await userEvent.click(within(deviceRow as HTMLElement).getByRole('button', { name: '连接' }))
    expect(await screen.findByDisplayValue('Env-WiFi')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '确认连接' }))

    await waitFor(() => {
      expect(provisionBleDeviceMock).toHaveBeenCalledWith('CC:DD', { ssid: 'Env-WiFi' })
    })
  })

  it('prefills last-used SSID when host SSID is missing', async () => {
    localStorage.setItem('uav.ble.lastWifiSsid', 'Shop-Floor')
    getBleWifiSuggestMock.mockResolvedValue({
      hostSsid: null,
      defaultSsid: 'Env-WiFi',
      hasDefaultPassword: false,
    })
    render(<Homepage />)
    const deviceRow = (await screen.findByText('UAV-C3D4')).closest('.homepage-ble-device') as HTMLElement
    await userEvent.click(within(deviceRow).getByRole('button', { name: '连接' }))
    expect(await screen.findByDisplayValue('Shop-Floor')).toBeInTheDocument()
    expect(screen.getByText('已预填上次使用的 Wi-Fi')).toBeInTheDocument()
  })

  it('falls back to last SSID when Wi-Fi suggest fails', async () => {
    localStorage.setItem('uav.ble.lastWifiSsid', 'Fallback-SSID')
    getBleWifiSuggestMock.mockRejectedValue(new Error('suggest_failed'))
    render(<Homepage />)
    const deviceRow = (await screen.findByText('UAV-C3D4')).closest('.homepage-ble-device') as HTMLElement
    await userEvent.click(within(deviceRow).getByRole('button', { name: '连接' }))
    expect(await screen.findByDisplayValue('Fallback-SSID')).toBeInTheDocument()
    expect(screen.getByText('已预填上次使用的 Wi-Fi')).toBeInTheDocument()
  })

  it('marks a scanned device as connected when it is already in the UAV fleet', async () => {
    fleetUavs = [{
      serialNumber: 'UA-6F04-2407-000001-W',
      id: 'UAV-A1B2',
      ip: '10.6.0.8',
      port: '8071',
      status: 'success',
    }]
    render(<Homepage />)

    await screen.findAllByText('UAV-A1B2')
    const deviceRow = Array.from(document.querySelectorAll('.homepage-ble-device'))
      .find((row) => row.textContent?.includes('AA:BB'))
    expect(deviceRow).toBeDefined()
    expect(within(deviceRow as HTMLElement).getByRole('button', { name: '已连接' })).toBeDisabled()
    expect(within(deviceRow as HTMLElement).getAllByText('已连接')).toHaveLength(2)
  })

  it('keeps manual add available when BLE is disabled', async () => {
    getBleStatusMock.mockResolvedValue({
      enabled: false,
      running: false,
      ready: false,
      lastError: null,
      devices: [],
    })
    render(<Homepage />)
    expect((await screen.findAllByRole('button', { name: '添加无人机' })).length).toBeGreaterThan(0)
    expect(screen.queryByText('附近可配网设备')).not.toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: '添加无人机' })[0])
    expect(await screen.findByRole('heading', { name: '添加无人机' })).toBeInTheDocument()
    expect(screen.getByLabelText('显示名称')).toBeInTheDocument()
    expect(screen.getByLabelText('机身序列号')).toBeInTheDocument()
  })

  it('shows scan status when the nearby list is empty', async () => {
    getBleStatusMock.mockResolvedValue({
      enabled: true,
      running: true,
      ready: false,
      lastError: null,
      devices: [],
    })
    scanBleDevicesMock.mockResolvedValue({ devices: [] })
    render(<Homepage />)
    expect(await screen.findByText('附近可配网设备')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '扫描' }))
    await waitFor(() => {
      expect(scanBleDevicesMock).toHaveBeenCalled()
      expect(screen.getByRole('button', { name: '扫描' })).toBeEnabled()
    })
    expect(screen.queryByText('暂未发现可配网的无人机')).not.toBeInTheDocument()
    expect(screen.queryByText('与已登记列表分开；发现蓝牙不等于已可执行任务')).not.toBeInTheDocument()
    expect(screen.getByText('暂未发现可配网设备')).toBeInTheDocument()
  })

  it('shows scan errors even when no devices were found', async () => {
    getBleStatusMock.mockResolvedValue({
      enabled: true,
      running: true,
      ready: false,
      lastError: null,
      devices: [],
    })
    scanBleDevicesMock.mockRejectedValue(new Error('scan_timeout'))
    render(<Homepage />)
    await userEvent.click(await screen.findByRole('button', { name: '扫描' }))
    expect(await screen.findByText('蓝牙扫描超时，请重试')).toBeInTheDocument()
  })

  it('keeps provision errors visible in the credentials modal', async () => {
    provisionBleDeviceMock.mockRejectedValue(new Error('wrong_password'))
    render(<Homepage />)
    const deviceRow = (await screen.findByText('UAV-C3D4')).closest('.homepage-ble-device') as HTMLElement
    await userEvent.click(within(deviceRow).getByRole('button', { name: '连接' }))
    await screen.findByDisplayValue('Office-WiFi')
    await userEvent.click(screen.getByRole('button', { name: '确认连接' }))
    const dialog = (await screen.findByRole('heading', { name: '下发 Wi-Fi 凭据' })).closest('.homepage-wifi-modal') as HTMLElement
    expect(await within(dialog).findByText('Wi-Fi 密码错误')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '下发 Wi-Fi 凭据' })).toBeInTheDocument()
  })

  it('blocks repeat provision and closing the modal while connecting', async () => {
    let resolveProvision: (value: { address: string }) => void = () => {}
    provisionBleDeviceMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProvision = resolve
        }),
    )
    render(<Homepage />)
    const deviceRow = (await screen.findByText('UAV-C3D4')).closest('.homepage-ble-device') as HTMLElement
    await userEvent.click(within(deviceRow).getByRole('button', { name: '连接' }))
    await screen.findByDisplayValue('Office-WiFi')
    await userEvent.click(screen.getByRole('button', { name: '确认连接' }))

    expect(await screen.findByRole('button', { name: '配网中…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '重新扫描' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: '配网中…' }))
    expect(provisionBleDeviceMock).toHaveBeenCalledTimes(1)

    resolveProvision({ address: 'CC:DD' })
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '下发 Wi-Fi 凭据' })).not.toBeInTheDocument()
    })
  })

  it('shows unknown RSSI instead of inferring distance', async () => {
    getBleStatusMock.mockResolvedValue({
      enabled: true,
      running: true,
      ready: false,
      lastError: null,
      devices: [{ address: 'EE:FF', name: 'UAV-NONE', rssi: null }],
    })
    render(<Homepage />)
    expect(await screen.findByText('信号未知')).toBeInTheDocument()
    expect(screen.queryByText(/可飞|距离/)).not.toBeInTheDocument()
  })
})
