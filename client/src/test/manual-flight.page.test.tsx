import React from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ManualFlightPage from '../pages/ManualFlightPage'

const navigateMock = vi.fn()
const getUavDetailMock = vi.fn()
const getLatestVideoStreamUrlMock = vi.fn()
const commandReturnMock = vi.fn()
const commandLandMock = vi.fn()
const setVideoWsUrlMock = vi.fn()

let selectedUav: {
  serialNumber: string
  id: string
  ip: string
  port: string
  status: string
} | null = {
  serialNumber: 'UA-6F04-2407-000001-W',
  id: 'UAV-001',
  ip: '127.0.0.1',
  port: '8071',
  status: 'success',
}

let robotState: {
  ip: string
  battery: number
  loc_mode: string
  flight_mode: string
  mission_state: string
  in_record: boolean
  in_mapping: boolean
  timestamp: string
} | null = {
  ip: '127.0.0.1',
  battery: 80,
  loc_mode: 'GPS',
  flight_mode: 'manual',
  mission_state: 'no_mission',
  in_record: false,
  in_mapping: false,
  timestamp: new Date().toISOString(),
}

let streamStatus: string | null = null
let videoWsUrl: string | null = null

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useLocation: () => ({
    pathname: '/manual-flight',
    search: '?sn=UA-6F04-2407-000001-W&ip=127.0.0.1&port=8071',
    hash: '',
    state: selectedUav ? { uav: selectedUav } : null,
  }),
  useSearchParams: () => [
    new URLSearchParams(
      selectedUav ? `sn=${selectedUav.serialNumber}&ip=${selectedUav.ip}&port=${selectedUav.port}` : '',
    ),
    vi.fn(),
  ],
}))

vi.mock('../hooks/useSelectedUav', () => ({
  useSelectedUav: () => selectedUav,
}))

vi.mock('../ws/WsProvider', () => ({
  useWs: () => ({
    subscribe: () => () => {},
    subscribeAny: () => () => {},
    subscribeBinary: () => () => {},
    getUavStatus: () => 'success',
    getRobotUiSettings: () => null,
    mergeRobotUiSettings: vi.fn(),
    sendJson: vi.fn(() => true),
    getUavList: () => [],
    subscribePointcloud: vi.fn(),
    clearPointcloudSubscriptions: vi.fn(),
    status: 'open',
    lastError: null,
    reconnect: vi.fn(),
  }),
}))

vi.mock('../hooks/useUavTelemetry', () => ({
  useUavTelemetry: () => ({
    robotState,
    robotPosition: robotState
      ? {
          ip: '127.0.0.1',
          pos: [1.25, 2.5, 3.75],
          quat: [0, 0, 0, 1],
          vel: [0.1, 0.2, 0.3],
          timestamp: new Date().toISOString(),
        }
      : null,
    uavStatus: selectedUav ? 'success' : 'failed',
    setUavStatus: vi.fn(),
  }),
}))

vi.mock('../hooks/usePointcloudBinaryPairs', () => ({
  usePointcloudBinaryPairs: () => {},
}))

vi.mock('../hooks/useVideoStream', () => ({
  useVideoStream: () => ({
    videoWsUrl,
    setVideoWsUrl: setVideoWsUrlMock,
    applyCameraStreams: () => {},
    streamStatus,
    camera: 'visible',
    setCamera: () => {},
  }),
  videoStreamPlaceholder: (status: string | null, hasUrl: boolean) => ({
    show: !hasUrl && status !== 'ready',
    text: status === 'failed' ? '视频连接失败' : '等待视频流…',
  }),
}))

vi.mock('../api/uav', () => ({
  getUavDetail: (...args: unknown[]) => getUavDetailMock(...args),
  getLatestVideoStreamUrl: (...args: unknown[]) => getLatestVideoStreamUrlMock(...args),
  getLatestVideoStreams: async (...args: unknown[]) => {
    const url = await getLatestVideoStreamUrlMock(...args)
    return { visible: url, infrared: null }
  },
  commandLand: (...args: unknown[]) => commandLandMock(...args),
  commandReturn: (...args: unknown[]) => commandReturnMock(...args),
}))

vi.mock('../pointcloud/pcdDecoder', () => ({
  INCREMENTAL_PCD_DECODE_ARGS: { outliers: 'sample' },
  createPcdBinaryDecoder: () => ({
    decodeDownsampledGeometry: vi.fn(async () => ({
      getAttribute: () => undefined,
      dispose: vi.fn(),
    })),
    decodePoints: vi.fn(async () => ({})),
    dispose: vi.fn(),
  }),
}))

vi.mock('../pointcloud/voxelMap', () => ({
  mergeGeometryIntoVoxelMap: () => ({ hasColor: true, added: 1, updated: 0 }),
}))

vi.mock('../pointcloud/voxelAggregate', () => ({
  createVoxelAggregateRenderer: () => ({
    setHasColor: vi.fn(),
    scheduleRebuild: vi.fn(),
    clear: vi.fn(),
    rebuildNow: vi.fn(),
  }),
}))

vi.mock('../three/dispose', () => ({
  disposeObject3D: vi.fn(),
  clearGroupChildren: vi.fn(),
}))

vi.mock('../three/droneMarker', () => ({
  createDroneMarker: () => ({
    root: {},
    dispose: vi.fn(),
  }),
  preloadDroneMarkerModel: vi.fn(),
  setDroneMarkerPosition: vi.fn(),
}))

vi.mock('three', () => {
  class Group {
    add() {}
    remove() {}
  }
  class Scene {
    background: unknown
    add() {}
  }
  class Color {
    constructor() {}
  }
  class PerspectiveCamera {
    position = {
      set: () => {},
      lerp: () => {},
      clone: () => ({ add: () => ({ add: () => ({}) }) }),
    }
    aspect = 1
    constructor() {}
    lookAt() {}
    updateProjectionMatrix() {}
  }
  class WebGLRenderer {
    domElement = document.createElement('canvas')
    setSize() {}
    setPixelRatio() {}
    render() {}
    dispose() {}
    getContext() {
      return { getExtension: () => null }
    }
  }
  class GridHelper {
    constructor() {}
  }
  class AxesHelper {
    constructor() {}
  }
  class BufferGeometry {
    setAttribute() {}
    dispose() {}
  }
  class BufferAttribute {
    constructor() {}
  }
  class PointsMaterial {
    constructor() {}
    dispose() {}
  }
  class Points {
    constructor() {}
  }
  class Vector3 {
    x = 0
    y = 0
    z = 0
    constructor(x = 0, y = 0, z = 0) {
      this.x = x
      this.y = y
      this.z = z
    }
    set(x = 0, y = 0, z = 0) {
      this.x = x
      this.y = y
      this.z = z
      return this
    }
    clone() {
      return new Vector3(this.x, this.y, this.z)
    }
    add() {
      return this
    }
    multiplyScalar() {
      return this
    }
    normalize() {
      return this
    }
    applyQuaternion() {
      return this
    }
    lerp() {
      return this
    }
    copy() {
      return this
    }
  }
  class Matrix4 {
    set() {
      return this
    }
    makeRotationFromQuaternion() {
      return this
    }
    multiplyMatrices() {
      return this
    }
    multiply() {
      return this
    }
  }
  class Quaternion {
    constructor() {}
    normalize() {
      return this
    }
    setFromRotationMatrix() {
      return this
    }
  }
  const MOUSE = {
    LEFT: 0,
    MIDDLE: 1,
    RIGHT: 2,
    ROTATE: 0,
    DOLLY: 1,
    PAN: 2,
  }
  return {
    Group,
    Scene,
    Color,
    PerspectiveCamera,
    WebGLRenderer,
    GridHelper,
    AxesHelper,
    BufferGeometry,
    BufferAttribute,
    PointsMaterial,
    Points,
    Vector3,
    Matrix4,
    Quaternion,
    MOUSE,
  }
})

vi.mock('three/examples/jsm/controls/OrbitControls.js', () => ({
  OrbitControls: class {
    enableDamping = true
    dampingFactor = 0.05
    enablePan = true
    enableZoom = true
    enableRotate = true
    mouseButtons = {}
    constructor() {}
    update() {}
    dispose() {}
  },
}))

vi.mock('../three/orbitControlsSetup', () => ({
  createSceneOrbitControls: () => ({
    enabled: true,
    target: { set: () => {}, copy: () => {} },
    update: () => {},
    dispose: () => {},
  }),
  detachOrbitControlsPointerGuards: vi.fn(),
}))

describe('ManualFlightPage design-system migration', () => {
  beforeEach(() => {
    navigateMock.mockReset()
    getUavDetailMock.mockReset()
    getLatestVideoStreamUrlMock.mockReset()
    commandReturnMock.mockReset()
    commandLandMock.mockReset()
    setVideoWsUrlMock.mockReset()

    selectedUav = {
      serialNumber: 'UA-6F04-2407-000001-W',
      id: 'UAV-001',
      ip: '127.0.0.1',
      port: '8071',
      status: 'success',
    }
    robotState = {
      ip: '127.0.0.1',
      battery: 80,
      loc_mode: 'GPS',
      flight_mode: 'manual',
      mission_state: 'no_mission',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    }
    streamStatus = null
    videoWsUrl = null

    getUavDetailMock.mockResolvedValue({ status: 'success' })
    getLatestVideoStreamUrlMock.mockResolvedValue(null)
    commandReturnMock.mockResolvedValue({ ok: true })
    commandLandMock.mockResolvedValue({ ok: true })
    ;(globalThis as any).requestAnimationFrame = vi.fn(() => 1)
    ;(globalThis as any).cancelAnimationFrame = vi.fn()
  })

  it('shows empty state and home return when no UAV is selected', () => {
    selectedUav = null
    render(<ManualFlightPage />)

    expect(screen.getByRole('heading', { name: '手动飞行' })).toBeInTheDocument()
    expect(screen.getByText('未选择无人机')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回首页' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '返航' })).not.toBeInTheDocument()
  })

  it('renders ui-v2 shell with UAV summary, separate video status, and header back', () => {
    render(<ManualFlightPage />)

    const root = document.querySelector('.manual-flight-page')
    expect(root).toHaveClass('ui-v2')
    expect(screen.getByRole('heading', { name: '手动飞行' })).toBeInTheDocument()
    expect(screen.getByText(/UAV-001 · 127\.0\.0\.1:8071/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回 UAV 页面' })).toBeInTheDocument()
    expect(document.querySelector('.scan-floating-back')).toBeNull()

    const telemetry = screen.getByLabelText('无人机遥测')
    expect(within(telemetry).queryByText('通信状态')).toBeNull()
    expect(within(telemetry).queryByText('电量')).toBeNull()
    expect(within(telemetry).queryByText('视频')).toBeNull()
    expect(within(telemetry).getByText('定位模式')).toBeInTheDocument()
    expect(within(telemetry).getByText('位置')).toBeInTheDocument()
    expect(within(telemetry).getByText('速度')).toBeInTheDocument()
    expect(screen.getByText('已连接')).toBeInTheDocument()
    expect(screen.getByText('电量 80.0%')).toBeInTheDocument()
  })

  it('shows position and velocity telemetry inline without expandable details', () => {
    render(<ManualFlightPage />)

    expect(document.querySelector('.manual-flight-telemetry-details')).toBeNull()
    expect(screen.queryByText('位置 · 定位 · 速度')).toBeNull()
    expect(screen.getByText('1.25, 2.50, 3.75')).toBeInTheDocument()
    expect(screen.getByText('0.10, 0.20, 0.30')).toBeInTheDocument()
  })

  it('switches PiP with mouse and keyboard without calling flight APIs', async () => {
    const user = userEvent.setup()
    render(<ManualFlightPage />)

    expect(screen.getByLabelText('展开视频')).toBeInTheDocument()
    await user.click(screen.getByLabelText('展开视频'))
    expect(screen.getByLabelText('展开点云')).toBeInTheDocument()

    const expandMap = screen.getByLabelText('展开点云')
    expandMap.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByLabelText('展开视频')).toBeInTheDocument()

    expect(commandReturnMock).not.toHaveBeenCalled()
    expect(commandLandMock).not.toHaveBeenCalled()
  })

  it('toggles view camera mode without calling device control APIs', async () => {
    const user = userEvent.setup()
    render(<ManualFlightPage />)

    const toggle = screen.getByRole('button', { name: '切换为跟随视角' })
    await user.click(toggle)
    expect(screen.getByRole('button', { name: '切换为自由观察' })).toBeInTheDocument()
    expect(commandReturnMock).not.toHaveBeenCalled()
    expect(commandLandMock).not.toHaveBeenCalled()
  })

  it('disables record button as not wired', () => {
    render(<ManualFlightPage />)
    const record = screen.getByRole('button', { name: /录制视频/ })
    expect(record).toBeDisabled()
    expect(record).toHaveAttribute('title', '暂未接入')
  })

  it('shows receive/render stats as secondary, not task progress', () => {
    render(<ManualFlightPage />)
    expect(screen.getByLabelText('接收与渲染统计')).toBeInTheDocument()
    expect(screen.getByText(/不是任务进度或飞行质量评分/)).toBeInTheDocument()
    expect(screen.getByText('0 块')).toBeInTheDocument()
  })

  it('submits return via API only and shows submit-phase copy, not action-complete', async () => {
    const user = userEvent.setup()
    let resolveReturn: (v: unknown) => void = () => {}
    commandReturnMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveReturn = resolve
        }),
    )

    render(<ManualFlightPage />)
    await user.click(screen.getByRole('button', { name: '返航' }))

    expect(commandReturnMock).toHaveBeenCalledWith({ ip: '127.0.0.1', port: '8071' })
    expect(screen.getByRole('button', { name: '正在提交返航指令…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '降落' })).toBeDisabled()
    expect(screen.getByText(/正在提交返航指令，请稍候/)).toBeInTheDocument()
    expect(screen.queryByText(/已确认|已降落|任务完成|正在实际返航/)).toBeNull()

    resolveReturn({ ok: true })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '返航' })).toBeEnabled()
    })
    expect(screen.queryByText(/已确认|已降落|任务完成/)).toBeNull()
  })

  it('restores buttons and shows error when land submit fails', async () => {
    const user = userEvent.setup()
    commandLandMock.mockRejectedValue(new Error('send_failed'))

    render(<ManualFlightPage />)
    await user.click(screen.getByRole('button', { name: '降落' }))

    await waitFor(() => {
      expect(screen.getByText(/降落失败/)).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: '返航' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '降落' })).toBeEnabled()
  })

  it('shows visible disabled reason for unready UAV and blocks flight APIs', async () => {
    const user = userEvent.setup()
    robotState = {
      ...robotState!,
      flight_mode: 'unready',
    }
    render(<ManualFlightPage />)

    expect(screen.getByText(/flight_mode=unready/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返航' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '降落' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: '返航' }))
    expect(commandReturnMock).not.toHaveBeenCalled()
  })

  it('does not leak scan-* or floating-back chrome classes', () => {
    render(<ManualFlightPage />)
    expect(document.querySelector('.scan-page')).toBeNull()
    expect(document.querySelector('.uav-page-header')).toBeNull()
    expect(document.querySelector('.scan-action-rail')).toBeNull()
    expect(document.querySelector('.scan-floating-back')).toBeNull()
    expect(document.querySelector('.manual-flight-page')).not.toBeNull()
  })
})
