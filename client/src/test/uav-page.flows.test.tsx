import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UavPage from '../pages/UavPage'
import { clearSelectedUav } from '../storage/selectedUav'

type WsHandler = (msg: any) => void

const wsHandlers = new Map<string, Set<WsHandler>>()
const navigateMock = vi.fn()
const getUavDetailMock = vi.fn()
const renameUavMock = vi.fn()
const setLowBatteryModeMock = vi.fn()
const setLightIntensityMock = vi.fn()
const setRtkConfigMock = vi.fn()

const SAMPLE_UAV = {
  serialNumber: 'UA-6F04-2407-000001-W',
  id: 'UAV-001',
  ip: '127.0.0.1',
  port: '8071',
  status: 'connecting' as string | undefined,
}

let locationState: { uav?: typeof SAMPLE_UAV } | null = { uav: { ...SAMPLE_UAV } }
let searchParamsStr = 'ip=127.0.0.1&port=8071&sn=UA-6F04-2407-000001-W'
let cachedSearchParams = new URLSearchParams(searchParamsStr)

const wsMock = {
  status: 'open',
  lastError: null,
  reconnect: vi.fn(),
  sendJson: vi.fn(() => true),
  subscribe: (type: string, handler: WsHandler) => {
    const set = wsHandlers.get(type) ?? new Set<WsHandler>()
    set.add(handler)
    wsHandlers.set(type, set)
    return () => set.delete(handler)
  },
  subscribeAny: (handler: WsHandler) => {
    const set = wsHandlers.get('*') ?? new Set<WsHandler>()
    set.add(handler)
    wsHandlers.set('*', set)
    return () => set.delete(handler)
  },
  subscribeBinary: () => () => {},
  getUavStatus: vi.fn(() => null),
  getUavStatusBySerial: vi.fn(() => null),
  getRobotUiSettings: vi.fn(() => null),
  getRobotUiSettingsBySerial: vi.fn(() => null),
  mergeRobotUiSettings: vi.fn(),
  getUavList: vi.fn(() => []),
  subscribePointcloud: vi.fn(),
  clearPointcloudSubscriptions: vi.fn(),
}

vi.mock('react-router-dom', () => ({
  useLocation: () => ({
    pathname: '/uav',
    search: searchParamsStr ? `?${searchParamsStr}` : '',
    hash: '',
    state: locationState,
  }),
  useNavigate: () => navigateMock,
  useSearchParams: () => [cachedSearchParams, vi.fn()],
}))

vi.mock('../ws/WsProvider', () => ({
  useWs: () => wsMock,
}))

vi.mock('../api/uav', () => ({
  getUavDetail: (...args: unknown[]) => getUavDetailMock(...args),
  renameUav: (...args: unknown[]) => renameUavMock(...args),
  setLowBatteryMode: (...args: unknown[]) => setLowBatteryModeMock(...args),
  setLightIntensity: (...args: unknown[]) => setLightIntensityMock(...args),
  setRtkConfig: (...args: unknown[]) => setRtkConfigMock(...args),
}))

const getSceneSyncStatusMock = vi.fn()
const warmSceneSyncCacheMock = vi.fn()
const previewUavScenesMock = vi.fn()
const previewPushUavScenesMock = vi.fn()
const pushUavScenesMock = vi.fn()
const syncUavScenesMock = vi.fn()

vi.mock('../api/scenes', () => ({
  getSceneSyncStatus: (...args: unknown[]) => getSceneSyncStatusMock(...args),
  warmSceneSyncCache: (...args: unknown[]) => warmSceneSyncCacheMock(...args),
  previewUavScenes: (...args: unknown[]) => previewUavScenesMock(...args),
  previewPushUavScenes: (...args: unknown[]) => previewPushUavScenesMock(...args),
  pushUavScenes: (...args: unknown[]) => pushUavScenesMock(...args),
  syncUavScenes: (...args: unknown[]) => syncUavScenesMock(...args),
}))

function emitWs(type: string, payload: unknown) {
  const set = wsHandlers.get(type)
  if (!set) return
  for (const h of set) h({ type, data: payload })
}

function emitAny(type: string, payload: unknown) {
  const set = wsHandlers.get('*')
  if (!set) return
  for (const h of set) h({ type, data: payload })
}

function resetLocationWithUav(overrides?: Partial<typeof SAMPLE_UAV>) {
  const uav = { ...SAMPLE_UAV, ...overrides }
  locationState = { uav }
  searchParamsStr = `ip=${uav.ip}&port=${uav.port}&sn=${uav.serialNumber}`
  cachedSearchParams = new URLSearchParams(searchParamsStr)
}

describe('UavPage key flows', () => {
  beforeEach(() => {
    wsHandlers.clear()
    navigateMock.mockReset()
    getUavDetailMock.mockReset()
    renameUavMock.mockReset()
    setLowBatteryModeMock.mockReset()
    setLightIntensityMock.mockReset()
    setRtkConfigMock.mockReset()
    wsMock.getUavStatus.mockReset()
    wsMock.getUavStatus.mockReturnValue(null)
    wsMock.getUavStatusBySerial.mockReset()
    wsMock.getUavStatusBySerial.mockReturnValue(null)
    wsMock.getRobotUiSettings.mockReset()
    wsMock.getRobotUiSettings.mockReturnValue(null)
    wsMock.getRobotUiSettingsBySerial.mockReset()
    wsMock.getRobotUiSettingsBySerial.mockReturnValue(null)
    wsMock.mergeRobotUiSettings.mockReset()
    getSceneSyncStatusMock.mockReset()
    warmSceneSyncCacheMock.mockReset()
    warmSceneSyncCacheMock.mockResolvedValue({ pull: 'fresh', push: 'fresh' })
    previewUavScenesMock.mockReset()
    previewPushUavScenesMock.mockReset()
    pushUavScenesMock.mockReset()
    syncUavScenesMock.mockReset()
    clearSelectedUav()
    resetLocationWithUav()
    getSceneSyncStatusMock.mockResolvedValue({
      reachable: true,
      dataRoot: '\\\\127.0.0.1\\uav_data',
      sceneRoot: '\\\\127.0.0.1\\uav_data\\scenes',
      error: null,
      egress: { kind: 'wifi', interfaceAlias: 'WLAN' },
    })
  })

  it('shows empty state when no UAV is selected', async () => {
    locationState = null
    searchParamsStr = ''
    cachedSearchParams = new URLSearchParams()
    render(<UavPage />)
    expect(screen.getByText('未选择无人机')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '返回首页' }).length).toBeGreaterThan(0)
  })

  it('shows connected status after detail refresh', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    render(<UavPage />)
    await waitFor(() => {
      expect(screen.getAllByText('已连接').length).toBeGreaterThan(0)
    })
  })

  it('shows disconnect reason and missing telemetry placeholders', async () => {
    resetLocationWithUav({ status: 'failed' })
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'failed' })
    render(<UavPage />)

    await waitFor(() => {
      expect(wsHandlers.get('uav_status')?.size || wsHandlers.get('robot_state')?.size).toBeGreaterThan(0)
    })

    emitWs('uav_status', {
      serialNumber: SAMPLE_UAV.serialNumber,
      ip: '127.0.0.1',
      port: '8071',
      status: 'failed',
      reason: 'timeout',
    })

    await waitFor(() => {
      expect(screen.getAllByText(/已断开/).length).toBeGreaterThan(0)
      expect(screen.getByTitle('已断开（timeout）')).toBeInTheDocument()
    })

    expect(screen.getAllByText('--').length).toBeGreaterThan(0)
  })

  it('labels mission_state and flight_mode distinctly', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    render(<UavPage />)

    await waitFor(() => {
      expect(wsHandlers.get('robot_state')?.size).toBeGreaterThan(0)
    })
    emitWs('robot_state', {
      serialNumber: SAMPLE_UAV.serialNumber,
      ip: '127.0.0.1',
      port: '8071',
      mission_state: 'inspecting',
      battery: 92,
      loc_mode: 'GPS',
      flight_mode: 'manual',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    })

    await waitFor(() => {
      expect(screen.getByText('工作状态')).toBeInTheDocument()
      expect(screen.getByText('飞行状态')).toBeInTheDocument()
      expect(screen.getByText('inspecting')).toBeInTheDocument()
      expect(screen.getByText('manual')).toBeInTheDocument()
    })

    expect(screen.queryByText('mission_state')).toBeNull()
    expect(screen.queryByText('flight_mode')).toBeNull()
  })

  it('renders long device name and serial without crashing', async () => {
    const longName = 'UAV-' + '超长名称'.repeat(12)
    resetLocationWithUav({ id: longName })
    getUavDetailMock.mockResolvedValue({ id: longName, status: 'success' })
    render(<UavPage />)
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: longName })).toBeInTheDocument()
    })
    expect(screen.getByText(SAMPLE_UAV.serialNumber)).toBeInTheDocument()
  })

  it('keeps work entry routes and UAV identity in navigate state', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    render(<UavPage />)

    await userEvent.click(screen.getByRole('button', { name: '巡检任务' }))
    expect(navigateMock).toHaveBeenCalledWith(
      expect.stringContaining('/inspect'),
      expect.objectContaining({ state: { uav: expect.objectContaining({ serialNumber: SAMPLE_UAV.serialNumber }) } }),
    )

    navigateMock.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '创建航线' }))
    expect(navigateMock.mock.calls[0][0]).toContain('/create-route')

    navigateMock.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '扫描地图' }))
    expect(navigateMock.mock.calls[0][0]).toContain('/scan-map')

    navigateMock.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '地图与航线' }))
    expect(navigateMock.mock.calls[0][0]).toContain('/map-route')

    navigateMock.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '巡检归档' }))
    expect(navigateMock.mock.calls[0][0]).toContain('/inspection-data')

    navigateMock.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '手动飞行' }))
    expect(navigateMock.mock.calls[0][0]).toContain('/manual-flight')

    navigateMock.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '飞行日志' }))
    expect(navigateMock.mock.calls[0][0]).toContain('/flight-log')
  })

  it('disables placeholder entries without firing actions', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    render(<UavPage />)

    const pair = screen.getByRole('button', { name: /遥控器配对/ })
    const home = screen.getByRole('button', { name: /返回机场/ })
    expect(pair).toBeDisabled()
    expect(home).toBeDisabled()
    await userEvent.click(pair)
    await userEvent.click(home)
    expect(logSpy).not.toHaveBeenCalled()
    expect(navigateMock).not.toHaveBeenCalled()
    logSpy.mockRestore()
  })

  it('renames device name with trim, empty skip, failure retry', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    renameUavMock.mockResolvedValue(undefined)
    render(<UavPage />)

    await waitFor(() => {
      expect(screen.getAllByText('已连接').length).toBeGreaterThan(0)
    })

    await userEvent.click(screen.getByRole('button', { name: '编辑' }))
    const input = screen.getByRole('textbox', { name: '设备名称' })
    await userEvent.clear(input)
    await userEvent.click(screen.getByRole('button', { name: /确认|保存中/ }))
    expect(renameUavMock).not.toHaveBeenCalled()

    await userEvent.type(input, 'UAV-NEW')
    await userEvent.click(screen.getByRole('button', { name: /确认|保存中/ }))
    await waitFor(() => {
      expect(renameUavMock).toHaveBeenCalledWith({ ip: '127.0.0.1', port: '8071' }, 'UAV-NEW')
    })
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'UAV-NEW' })).toBeInTheDocument()
    })

    renameUavMock.mockRejectedValueOnce(new Error('boom'))
    await userEvent.click(screen.getByRole('button', { name: '编辑' }))
    const input2 = screen.getByRole('textbox', { name: '设备名称' })
    await userEvent.clear(input2)
    await userEvent.type(input2, 'UAV-RETRY')
    await userEvent.click(screen.getByRole('button', { name: /确认|保存中/ }))
    await waitFor(() => {
      expect(screen.getByText(/重命名失败/)).toBeInTheDocument()
    })
    renameUavMock.mockResolvedValueOnce(undefined)
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(renameUavMock).toHaveBeenLastCalledWith({ ip: '127.0.0.1', port: '8071' }, 'UAV-RETRY')
    })
  })

  it('submits low-battery mode and rolls back without an inline error', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    setLowBatteryModeMock.mockRejectedValueOnce(new Error('fail'))
    render(<UavPage />)

    await userEvent.click(screen.getByRole('button', { name: '降落' }))
    await waitFor(() => {
      expect(setLowBatteryModeMock).toHaveBeenCalledWith({ ip: '127.0.0.1', port: '8071' }, 'land')
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '返航' })).toHaveAttribute('aria-pressed', 'true')
    })
    expect(screen.queryByText(/设置失败，已回滚/)).not.toBeInTheDocument()
  })

  it('submits light level 0 and rolls back without an inline error', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    wsMock.getRobotUiSettingsBySerial.mockReturnValue({ light_intensity: 3, low_battery_mode: 'return' })
    render(<UavPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '3' })).toHaveAttribute('aria-pressed', 'true')
    })

    setLightIntensityMock.mockRejectedValueOnce(new Error('fail'))
    await userEvent.click(screen.getByRole('button', { name: '0' }))
    await waitFor(() => {
      expect(setLightIntensityMock).toHaveBeenCalledWith({ ip: '127.0.0.1', port: '8071' }, 0)
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '3' })).toHaveAttribute('aria-pressed', 'true')
    })
    expect(screen.queryByText(/设置失败，已回滚/)).not.toBeInTheDocument()
  })

  it('does not auto-submit settings on mount, telemetry backfill, or reconnect', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    wsMock.getRobotUiSettingsBySerial.mockReturnValue({ light_intensity: 2, low_battery_mode: 'land' })
    render(<UavPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '降落' })).toHaveAttribute('aria-pressed', 'true')
    })
    expect(setLowBatteryModeMock).not.toHaveBeenCalled()
    expect(setLightIntensityMock).not.toHaveBeenCalled()

    emitWs('robot_state', {
      serialNumber: SAMPLE_UAV.serialNumber,
      ip: '127.0.0.1',
      port: '8071',
      mission_state: 'idle',
      battery: 80,
      loc_mode: 'GPS',
      flight_mode: 'manual',
      low_battery_mode: 'return',
      light_intensity: 4,
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '返航' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('button', { name: '4' })).toHaveAttribute('aria-pressed', 'true')
    })
    expect(setLowBatteryModeMock).not.toHaveBeenCalled()
    expect(setLightIntensityMock).not.toHaveBeenCalled()
    expect(setRtkConfigMock).not.toHaveBeenCalled()
  })

  it('saves RTK config only while disarmed and idle, then waits for ack', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    render(<UavPage />)

    expect(screen.getByRole('button', { name: '保存 RTK 配置' })).toBeDisabled()

    await waitFor(() => {
      expect(wsHandlers.get('robot_state')?.size).toBeGreaterThan(0)
    })
    emitWs('robot_state', {
      serialNumber: SAMPLE_UAV.serialNumber,
      ip: '127.0.0.1',
      port: '8071',
      mission_state: 'inspecting',
      battery: 90,
      loc_mode: 'GPS',
      flight_mode: 'manual',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    })
    expect(await screen.findByText(/有任务时不能保存/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存 RTK 配置' })).toBeDisabled()

    emitWs('robot_state', {
      serialNumber: SAMPLE_UAV.serialNumber,
      ip: '127.0.0.1',
      port: '8071',
      mission_state: 'no_mission',
      battery: 90,
      loc_mode: 'GPS',
      flight_mode: 'unready',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    })
    const save = await screen.findByRole('button', { name: '保存 RTK 配置' })
    await waitFor(() => expect(save).toBeEnabled())

    await userEvent.type(screen.getByLabelText('RTK 服务地址'), '120.253.239.161')
    await userEvent.type(screen.getByLabelText('RTK 服务端口'), '8002')
    await userEvent.type(screen.getByLabelText('RTK 挂载点'), 'RTCM33_GRCEJ')
    await userEvent.type(screen.getByLabelText('RTK 账号'), 'example-account')
    await userEvent.type(screen.getByLabelText('RTK 密码'), 'example-password')

    setRtkConfigMock.mockResolvedValueOnce({ taskId: 'TASK_RTK_CONFIG_TEST01' })
    await userEvent.click(save)
    await waitFor(() => {
      expect(setRtkConfigMock).toHaveBeenCalledWith(
        { ip: '127.0.0.1', port: '8071' },
        {
          host: '120.253.239.161',
          servicePort: 8002,
          mountpoint: 'RTCM33_GRCEJ',
          username: 'example-account',
          password: 'example-password',
          tls: false,
        },
      )
    })
    emitAny('command_ack', {
      cmdType: 'rtk_config',
      taskId: 'TASK_RTK_CONFIG_TEST01',
      ok: true,
      reason: null,
      serialNumber: SAMPLE_UAV.serialNumber,
    })
    expect(await screen.findByText(/已保存/)).toBeInTheDocument()
    expect(screen.getByLabelText('RTK 密码')).toHaveValue('')
  })

  it('keeps UAV connection and share-folder reachability independent', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    getSceneSyncStatusMock.mockResolvedValue({
      reachable: false,
      dataRoot: null,
      sceneRoot: null,
      error: 'network_unreachable',
      egress: { kind: 'ethernet', interfaceAlias: '以太网' },
    })
    render(<UavPage />)

    await waitFor(() => {
      expect(screen.getAllByText('已连接').length).toBeGreaterThan(0)
    })
    await waitFor(() => {
      expect(screen.getByText('网络文件夹不可达')).toBeInTheDocument()
      expect(screen.getByText('出口：以太网')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: '同步场景' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '备份到无人机' })).toBeDisabled()
  })

  it('previews pull then confirms with file-level selectedItems', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    previewUavScenesMock.mockResolvedValue({
      changes: [
        {
          id: 'cube::route::r.json',
          sceneKey: 'cube',
          kind: 'route',
          action: 'added',
          label: 'route/r.json',
          relPath: 'r.json',
        },
        {
          id: 'cube::pcd',
          sceneKey: 'cube',
          kind: 'pcd',
          action: 'updated',
          label: 'cube.pcd',
        },
        {
          id: 'cube::inspect::detail',
          sceneKey: 'cube',
          kind: 'inspect',
          action: 'added',
          label: 'inspect-result/TASK_INSPECT_DEMO/任务详情.json',
          relPath: 'TASK_INSPECT_DEMO/任务详情.json',
        },
      ],
      skipped: [],
      errors: [],
    })
    syncUavScenesMock.mockResolvedValue({
      syncSessionId: 's1',
      added: [],
      updated: ['cube'],
      skipped: [],
      errors: [],
    })

    render(<UavPage />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '同步场景' })).toBeEnabled()
    })
    await userEvent.click(screen.getByRole('button', { name: '同步场景' }))
    await waitFor(
      () => {
        expect(screen.getByRole('button', { name: /同步所选/ })).toBeInTheDocument()
      },
      { timeout: 2000 },
    )
    expect(screen.getByText(/标记为「覆盖」/)).toBeInTheDocument()
    expect(screen.queryByText('route/r.json')).not.toBeInTheDocument()
    expect(screen.queryByText('cube.pcd')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /cube/ }))
    expect(screen.getByText('route/r.json')).toBeInTheDocument()
    expect(screen.getByText('cube.pcd')).toBeInTheDocument()
    expect(screen.queryByText('任务详情.json')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /TASK_INSPECT_DEMO/ }))
    expect(screen.getByText('任务详情.json')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /TASK_INSPECT_DEMO/ }))
    expect(screen.queryByText('任务详情.json')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /cube/ }))
    expect(screen.queryByText('route/r.json')).not.toBeInTheDocument()

    // deselect all then confirm disabled
    await userEvent.click(screen.getByLabelText('全选'))
    expect(screen.getByRole('button', { name: /同步所选（0）/ })).toBeDisabled()

    await userEvent.click(screen.getByLabelText('全选'))
    await userEvent.click(screen.getByRole('button', { name: /同步所选/ }))
    await waitFor(() => {
      expect(syncUavScenesMock).toHaveBeenCalledWith(
        expect.objectContaining({
          selectedItems: expect.arrayContaining([
            expect.objectContaining({ sceneKey: 'cube', kind: 'route', relPath: 'r.json' }),
            expect.objectContaining({ sceneKey: 'cube', kind: 'pcd' }),
          ]),
        }),
      )
    })
  })

  it('push backup submits sceneKeys only and cancel preview does not sync', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    previewPushUavScenesMock.mockResolvedValue({
      changes: [
        {
          id: 'box::pcd',
          sceneKey: 'box',
          kind: 'pcd',
          action: 'added',
          label: 'box.pcd',
        },
      ],
      skipped: [],
      errors: [],
    })

    render(<UavPage />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '备份到无人机' })).toBeEnabled()
    })
    await userEvent.click(screen.getByRole('button', { name: '备份到无人机' }))
    await waitFor(
      () => {
        expect(screen.getByRole('button', { name: /备份所选/ })).toBeInTheDocument()
      },
      { timeout: 2000 },
    )
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(pushUavScenesMock).not.toHaveBeenCalled()
    expect(syncUavScenesMock).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: '备份到无人机' }))
    await waitFor(
      () => {
        expect(screen.getByRole('button', { name: /备份所选/ })).toBeInTheDocument()
      },
      { timeout: 2000 },
    )
    pushUavScenesMock.mockResolvedValue({
      syncSessionId: 'p1',
      added: ['box'],
      updated: [],
      skipped: [],
      errors: [],
    })
    await userEvent.click(screen.getByRole('button', { name: /备份所选/ }))
    await waitFor(() => {
      expect(pushUavScenesMock).toHaveBeenCalledWith({
        ip: '127.0.0.1',
        sceneKeys: ['box'],
      })
    })
  })

  it('shows compare errors without pretending everything is up to date', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    previewUavScenesMock.mockResolvedValue({
      changes: [],
      skipped: [],
      errors: [{ sceneKey: 'bad', error: 'read_failed' }],
    })
    render(<UavPage />)
    await userEvent.click(screen.getByRole('button', { name: '同步场景' }))
    await waitFor(
      () => {
        expect(screen.getByText(/未能列出可同步文件/)).toBeInTheDocument()
      },
      { timeout: 2000 },
    )
    expect(screen.queryByText(/所有场景均已是最新/)).not.toBeInTheDocument()
    expect(screen.getByText(/对比失败/)).toBeInTheDocument()
  })

  it('shows sync complete after a fast one-route sync', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    previewUavScenesMock.mockResolvedValue({
      changes: [
        {
          id: 'cube::route::r.json',
          sceneKey: 'cube',
          kind: 'route',
          action: 'added',
          label: 'route/r.json',
          relPath: 'r.json',
        },
      ],
      skipped: [],
      errors: [],
    })
    syncUavScenesMock.mockResolvedValue({
      syncSessionId: 's1',
      added: [],
      updated: ['cube'],
      skipped: [],
      errors: [],
    })

    render(<UavPage />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '同步场景' })).toBeEnabled()
    })
    await userEvent.click(screen.getByRole('button', { name: '同步场景' }))
    await waitFor(
      () => {
        expect(screen.getByRole('button', { name: /同步所选/ })).toBeInTheDocument()
      },
      { timeout: 2000 },
    )

    await userEvent.click(screen.getByRole('button', { name: /同步所选/ }))
    expect(screen.getByText('正在同步场景')).toBeInTheDocument()
    expect(screen.queryByText('同步完成')).not.toBeInTheDocument()

    await waitFor(
      () => {
        expect(screen.getByText('同步完成')).toBeInTheDocument()
      },
      { timeout: 2000 },
    )
    expect(screen.queryByText('正在同步场景')).not.toBeInTheDocument()
  })

  it('does not claim full success when result has errors or archive failures', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    previewUavScenesMock.mockResolvedValue({
      changes: [
        {
          id: 'cube::pcd',
          sceneKey: 'cube',
          kind: 'pcd',
          action: 'added',
          label: 'cube.pcd',
        },
      ],
      skipped: [],
      errors: [],
    })
    syncUavScenesMock.mockResolvedValue({
      syncSessionId: 's2',
      added: ['cube'],
      updated: [],
      skipped: [],
      errors: [{ sceneKey: 'bad', error: 'sync_failed' }],
      inspectResults: { tasks: 1, copied: 0, skipped: 0, failed: 2 },
    })

    render(<UavPage />)
    await userEvent.click(screen.getByRole('button', { name: '同步场景' }))
    await waitFor(() => screen.getByRole('button', { name: /同步所选/ }), { timeout: 2000 })
    await userEvent.click(screen.getByRole('button', { name: /同步所选/ }))
    await waitFor(
      () => {
        expect(screen.getByText('处理结束，存在失败项')).toBeInTheDocument()
      },
      { timeout: 2000 },
    )
    expect(screen.queryByText('同步完成')).not.toBeInTheDocument()
    expect(screen.getByText(/归档失败 2 个文件/)).toBeInTheDocument()
  })

  it('retries failed compare from preview, not direct file write replay', async () => {
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    previewUavScenesMock.mockRejectedValueOnce(new Error('对比失败：网络异常'))
    render(<UavPage />)
    await userEvent.click(screen.getByRole('button', { name: '同步场景' }))
    await waitFor(
      () => {
        expect(screen.getByText('同步失败')).toBeInTheDocument()
        expect(screen.getByText(/对比失败：网络异常/)).toBeInTheDocument()
      },
      { timeout: 2000 },
    )

    previewUavScenesMock.mockResolvedValueOnce({
      changes: [],
      skipped: [],
      errors: [],
    })
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(
      () => {
        expect(previewUavScenesMock).toHaveBeenCalledTimes(2)
      },
      { timeout: 2000 },
    )
    expect(syncUavScenesMock).not.toHaveBeenCalled()
  })
})
