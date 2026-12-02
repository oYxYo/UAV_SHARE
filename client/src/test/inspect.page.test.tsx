import React from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import InspectPage, {
  inspectCanvasPreviewKind,
  inspectCanvasPreviewLabel,
  inspectTaskStatusLabel,
  inspectTaskStatusTone,
  inspectUavConnectionLabel,
  inspectUavConnectionTone,
} from '../pages/InspectPage'
import type { RestoredInspectTask } from '../storage/inspectTasksPersist'

const navigateMock = vi.fn()
const createInspectTaskMock = vi.fn()
const listInspectTasksMock = vi.fn()
const pushRouteFileMock = vi.fn()
const pushTrajectoryFileMock = vi.fn()
const commandReturnMock = vi.fn()
const commandLandMock = vi.fn()
const getTaskVideoStreamUrlMock = vi.fn()
const getUavDetailMock = vi.fn()
const listScenesMock = vi.fn()
const fetchScenePcdFileMock = vi.fn()
const listLibraryAssetsMock = vi.fn()
const fetchLibraryAssetBlobMock = vi.fn()
const loadInspectSnapshotMock = vi.fn()
const loadInspectTaskPcdFileMock = vi.fn()
const saveInspectSnapshotMock = vi.fn()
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
  battery: 10,
  loc_mode: 'GPS',
  flight_mode: 'ready',
  mission_state: 'no_mission',
  in_record: false,
  in_mapping: false,
  timestamp: new Date().toISOString(),
}

let ackMode: 'success' | 'timeout' | 'route_fail' | 'traj_fail' = 'success'
let ackWaitCount = 0
const wsHandlers = new Set<(msg: { type?: string; data?: unknown }) => void>()

function emitWs(msg: { type?: string; data?: unknown }) {
  for (const handler of [...wsHandlers]) handler(msg)
}

function makeTask(overrides: Partial<RestoredInspectTask> = {}): RestoredInspectTask {
  return {
    id: 'local-queued',
    inspectTaskId: '',
    title: 'warehouse-route',
    status: 'queued',
    createdAt: Date.parse('2026-09-04T10:00:00Z'),
    pcdFile: new File([new Uint8Array([1, 2, 3])], 'warehouse.pcd'),
    pcdLastModified: 1,
    waypoints: [{ x: 0, y: 0, z: 1 }],
    sceneName: 'warehouse',
    routeFileName: 'warehouse_r1.route.json',
    execTimeForUav: '2026/9/4 18:00',
    ...overrides,
  }
}

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useLocation: () => ({ pathname: '/inspect', search: '', hash: '', state: null }),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
}))

vi.mock('../hooks/useSelectedUav', () => ({
  useSelectedUav: () => selectedUav,
}))

vi.mock('../ws/WsProvider', () => {
  const api = {
    subscribe: () => () => {},
    subscribeAny: (handler: (msg: { type?: string; data?: unknown }) => void) => {
      wsHandlers.add(handler)
      return () => {
        wsHandlers.delete(handler)
      }
    },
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
  }
  return { useWs: () => api }
})

vi.mock('../hooks/useUavTelemetry', () => ({
  useUavTelemetry: () => ({
    robotState,
    robotPosition: {
      ip: '127.0.0.1',
      pos: [1, 2, 3],
      quat: [0, 0, 0, 1],
      vel: [0.1, 0.2, 0.3],
      timestamp: new Date().toISOString(),
    },
    uavStatus: selectedUav ? 'success' : 'offline',
    setUavStatus: vi.fn(),
  }),
}))

vi.mock('../hooks/usePointcloudBinaryPairs', () => ({
  usePointcloudBinaryPairs: () => {},
}))

vi.mock('../hooks/useVideoStream', () => ({
  useVideoStream: () => ({
    videoWsUrl: null,
    setVideoWsUrl: setVideoWsUrlMock,
    applyCameraStreams: () => {},
    streamStatus: null,
    camera: 'visible',
    setCamera: () => {},
  }),
  videoStreamPlaceholder: (_streamStatus: string | null, hasUrl: boolean) => ({
    show: !hasUrl,
    text: '等待视频流…',
  }),
}))

vi.mock('../hooks/usePcdBinaryDecoder', () => ({
  usePcdBinaryDecoder: () => ({
    current: {
      decodePoints: vi.fn(async () => ({
        geometry: { deleteAttribute: () => {}, dispose: () => {} },
        material: {},
      })),
      decodeDownsampledGeometry: vi.fn(async () => ({ dispose: () => {} })),
      dispose: vi.fn(),
    },
  }),
}))

vi.mock('../api/uav', () => ({
  getUavDetail: (...args: unknown[]) => getUavDetailMock(...args),
  getTaskVideoStreamUrl: (...args: unknown[]) => getTaskVideoStreamUrlMock(...args),
  commandLand: (...args: unknown[]) => commandLandMock(...args),
  commandReturn: (...args: unknown[]) => commandReturnMock(...args),
}))

vi.mock('../api/inspect', () => ({
  createInspectTask: (...args: unknown[]) => createInspectTaskMock(...args),
  listInspectTasks: (...args: unknown[]) => listInspectTasksMock(...args),
  pushRouteFile: (...args: unknown[]) => pushRouteFileMock(...args),
}))

vi.mock('../api/trajectory', () => ({
  pushTrajectoryFile: (...args: unknown[]) => pushTrajectoryFileMock(...args),
  fetchLibraryTrajectoryByRouteName: vi.fn(async () => null),
}))

vi.mock('../api/scenes', () => ({
  listScenes: (...args: unknown[]) => listScenesMock(...args),
  fetchScenePcdFile: (...args: unknown[]) => fetchScenePcdFileMock(...args),
}))

vi.mock('../api/libraryAssets', () => ({
  listLibraryAssets: (...args: unknown[]) => listLibraryAssetsMock(...args),
  fetchLibraryAssetBlob: (...args: unknown[]) => fetchLibraryAssetBlobMock(...args),
}))

vi.mock('../storage/inspectTasksPersist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../storage/inspectTasksPersist')>()
  return {
    ...actual,
    loadInspectSnapshot: (...args: unknown[]) => loadInspectSnapshotMock(...args),
    loadInspectTaskPcdFile: (...args: unknown[]) => loadInspectTaskPcdFileMock(...args),
    saveInspectSnapshot: (...args: unknown[]) => saveInspectSnapshotMock(...args),
  }
})

vi.mock('../ws/waitForCommandAck', () => ({
  beginWsCommandAckWait: () => ({
    wait: async () => {
      ackWaitCount += 1
      if (ackMode === 'timeout') throw new Error('ack_timeout')
      if (ackMode === 'route_fail' && ackWaitCount === 1) throw new Error('ack_timeout')
      if (ackMode === 'traj_fail' && ackWaitCount === 2) throw new Error('ack_timeout')
      return { ok: true, reason: null }
    },
    cancel: vi.fn(),
  }),
}))

vi.mock('../three/orbitControlsSetup', () => ({
  createSceneOrbitControls: () => ({
    enabled: true,
    enableRotate: true,
    enableZoom: true,
    enablePan: true,
    target: { set: () => {}, copy: () => {} },
    update: () => {},
    dispose: () => {},
  }),
  detachOrbitControlsPointerGuards: () => {},
}))

vi.mock('../three/cameraFit', () => ({
  fitCameraToSceneContent: vi.fn(),
}))

vi.mock('../three/routeOverlay', () => ({
  buildRouteOverlay: vi.fn(),
}))

vi.mock('../three/inspectFlightTrail', () => ({
  createInspectFlightTrail: () => ({
    appendProtocolPos: vi.fn(),
    reset: vi.fn(),
    dispose: vi.fn(),
  }),
}))

vi.mock('../three/dispose', () => ({
  disposeObject3D: vi.fn(),
  clearGroupChildren: vi.fn(),
}))

vi.mock('../three/droneMarker', () => ({
  createDroneMarker: () => ({ root: {}, dispose: vi.fn() }),
  preloadDroneMarkerModel: vi.fn(),
  setDroneMarkerPosition: vi.fn(),
}))

vi.mock('../pointcloud/decimate', () => ({
  decimatePointGeometry: (geometry: unknown) => geometry,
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

vi.mock('../pointcloud/heightColors', () => ({
  colorGeometryWithSceneHeight: () => ({ range: { min: 0, max: 1 }, expanded: false }),
  createSceneHeightRangeState: () => ({ min: 0, max: 1 }),
  recolorVoxelMapByHeight: vi.fn(),
  resetSceneHeightRange: vi.fn(),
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
    position = { set: () => {}, lerp: () => {}, clone: () => this.position }
    aspect = 1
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
  class GridHelper {}
  class AxesHelper {}
  class Vector3 {
    x = 0
    y = 0
    z = 0
    constructor(x = 0, y = 0, z = 0) {
      this.x = x
      this.y = y
      this.z = z
    }
    set() {
      return this
    }
    copy() {
      return this
    }
    clone() {
      return new Vector3(this.x, this.y, this.z)
    }
    add() {
      return this
    }
    applyQuaternion() {
      return this
    }
    normalize() {
      return this
    }
    multiplyScalar() {
      return this
    }
    lerp() {
      return this
    }
  }
  class Quaternion {
    normalize() {
      return this
    }
    setFromRotationMatrix() {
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
  return {
    Group,
    Scene,
    Color,
    PerspectiveCamera,
    WebGLRenderer,
    GridHelper,
    AxesHelper,
    Vector3,
    Quaternion,
    Matrix4,
    BufferGeometry: class {
      deleteAttribute() {}
      dispose() {}
    },
    BufferAttribute: class {},
    PointsMaterial: class {},
    Points: class {},
  }
})

describe('InspectPage status and preview helpers', () => {
  it('maps inspect statuses with distinct labels and does not treat sent/acknowledged as success', () => {
    expect(inspectTaskStatusLabel('sent')).toBe('等待 UAV 确认')
    expect(inspectTaskStatusLabel('acknowledged')).toBe('UAV 已确认')
    expect(inspectTaskStatusTone('sent')).toBe('running')
    expect(inspectTaskStatusTone('acknowledged')).toBe('running')
    expect(inspectTaskStatusTone('active')).toBe('running')
    expect(inspectTaskStatusTone('ending')).toBe('warning')
    expect(inspectTaskStatusTone('succeeded')).toBe('success')
    expect(inspectTaskStatusTone('failed')).toBe('danger')
    expect(inspectTaskStatusTone('cancelled')).toBe('warning')
    expect(inspectTaskStatusTone('queued')).toBe('neutral')
  })

  it('distinguishes draft, snapshot, and live-follow preview kinds in text', () => {
    expect(inspectCanvasPreviewKind({ bindingType: 'draft', followingRunningTask: false, hasDraft: true, hasPickedPcd: true })).toBe(
      'draft_ready',
    )
    expect(inspectCanvasPreviewKind({ bindingType: 'task', followingRunningTask: false, hasDraft: false, hasPickedPcd: false })).toBe(
      'task_snapshot',
    )
    expect(inspectCanvasPreviewKind({ bindingType: 'task', followingRunningTask: true, hasDraft: false, hasPickedPcd: false })).toBe(
      'task_live',
    )
    expect(inspectCanvasPreviewLabel('task_snapshot', 'alpha')).toContain('任务快照')
    expect(inspectCanvasPreviewLabel('task_live', 'alpha')).toContain('正在跟随执行任务')
  })

  it('maps UAV connection without inventing battery warning tones', () => {
    expect(inspectUavConnectionTone('success')).toBe('success')
    expect(inspectUavConnectionTone('failed')).toBe('offline')
    expect(inspectUavConnectionLabel('failed')).toBe('已断开')
  })
})

describe('InspectPage empty UAV', () => {
  beforeEach(() => {
    selectedUav = null
    robotState = null
  })

  it('shows empty state and header back without a floating overlay', async () => {
    const user = userEvent.setup()
    const { container } = render(<InspectPage />)

    expect(screen.getByRole('heading', { name: '巡检任务' })).toBeInTheDocument()
    expect(screen.getByText('未选择无人机')).toBeInTheDocument()
    expect(container.querySelector('.ui-v2')).toBeTruthy()
    expect(container.querySelector('.inspect-floating-back')).toBeNull()

    await user.click(screen.getByRole('button', { name: '返回首页' }))
    expect(navigateMock).toHaveBeenCalledWith('/')
  })
})

describe('InspectPage workbench', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    wsHandlers.clear()
    ackMode = 'success'
    ackWaitCount = 0
    selectedUav = {
      serialNumber: 'UA-6F04-2407-000001-W',
      id: 'UAV-001',
      ip: '127.0.0.1',
      port: '8071',
      status: 'success',
    }
    robotState = {
      ip: '127.0.0.1',
      battery: 10,
      loc_mode: 'GPS',
      flight_mode: 'ready',
      mission_state: 'no_mission',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    }
    loadInspectSnapshotMock.mockResolvedValue(null)
    loadInspectTaskPcdFileMock.mockResolvedValue(null)
    saveInspectSnapshotMock.mockResolvedValue(undefined)
    listInspectTasksMock.mockResolvedValue([])
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    getTaskVideoStreamUrlMock.mockResolvedValue(null)
    createInspectTaskMock.mockResolvedValue({ taskId: 'TASK_INSPECT_NEW1' })
    pushRouteFileMock.mockResolvedValue({ taskId: 'TASK_ROUTE_1' })
    pushTrajectoryFileMock.mockResolvedValue({ taskId: 'TASK_TRAJ_1' })
    commandReturnMock.mockResolvedValue({ taskId: 'TASK_RETURN_1' })
    commandLandMock.mockResolvedValue({ taskId: 'TASK_LAND_1' })
    listScenesMock.mockResolvedValue([])
    listLibraryAssetsMock.mockResolvedValue([])
    fetchScenePcdFileMock.mockReset()
    fetchLibraryAssetBlobMock.mockReset()
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
    const readAsText = (blob: Blob) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(reader.error)
        reader.readAsText(blob)
      })
    File.prototype.text = function text() {
      return readAsText(this)
    }
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    ;(globalThis as { requestAnimationFrame: typeof requestAnimationFrame }).requestAnimationFrame = vi.fn(() => 1)
    ;(globalThis as { cancelAnimationFrame: typeof cancelAnimationFrame }).cancelAnimationFrame = vi.fn()
  })

  it('labels telemetry as live UAV data and does not add a battery alarm threshold', async () => {
    render(<InspectPage />)
    const telemetry = await screen.findByLabelText('当前 UAV 实时信息')
    expect(screen.queryByText('当前 UAV 实时信息，不属于任务快照')).toBeNull()
    expect(screen.queryByText('位置、定位与速度')).toBeNull()
    expect(within(telemetry).getByText('定位模式')).toBeInTheDocument()
    expect(within(telemetry).getByText('位置')).toBeInTheDocument()
    expect(within(telemetry).getByText('速度')).toBeInTheDocument()
    expect(within(telemetry).queryByText('通信状态')).toBeNull()
    expect(within(telemetry).queryByText('电量')).toBeNull()
    expect(screen.getByText('电量 10.0%')).toBeInTheDocument()
    expect(within(telemetry).queryByText('警告')).toBeNull()
    expect(telemetry.querySelector('.ui-status-badge--warning')).toBeNull()
  })

  it('shows empty scene and route hints when libraries are empty', async () => {
    render(<InspectPage />)
    expect(await screen.findByText('暂无任务场景，请先在 UAV 页面同步')).toBeInTheDocument()
    expect(screen.getByText('请先选择点云场景，再选择航线文件。加入队列不会开始执行。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '加入队列' })).toBeDisabled()
    expect(screen.queryByText('无执行中任务')).toBeNull()
    expect(screen.queryByText('当前没有执行中的任务')).toBeNull()
    expect(screen.queryByText('本机已结束')).toBeNull()
  })

  it('shows scene load failure without covering the executing panel', async () => {
    const user = userEvent.setup()
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'warehouse',
        displayName: 'warehouse.pcd',
        mission: { available: true },
        preview: { available: false },
      },
    ])
    fetchScenePcdFileMock.mockRejectedValue(new Error('场景加载失败'))
    render(<InspectPage />)
    const sceneSelect = await screen.findByLabelText('点云场景')
    await waitFor(() => expect(sceneSelect).not.toBeDisabled())
    await user.selectOptions(sceneSelect, 'warehouse')
    expect(await screen.findByText('场景加载失败')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '当前执行任务' })).toBeInTheDocument()
  })

  it('shows route parse failure after a scene is chosen', async () => {
    const user = userEvent.setup()
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'warehouse',
        displayName: 'warehouse.pcd',
        mission: { available: true },
        preview: { available: false },
      },
    ])
    fetchScenePcdFileMock.mockResolvedValue(new File([new Uint8Array([1])], 'warehouse.pcd'))
    listLibraryAssetsMock.mockResolvedValue([
      { id: 'r1', kind: 'route', name: 'warehouse_r1.route.json', size: 12, createdAt: Date.now(), sceneKey: 'warehouse' },
    ])
    fetchLibraryAssetBlobMock.mockResolvedValue(new Blob(['not-json'], { type: 'application/json' }))
    render(<InspectPage />)
    const sceneSelect = await screen.findByLabelText('点云场景')
    await waitFor(() => expect(sceneSelect).not.toBeDisabled())
    await user.selectOptions(sceneSelect, 'warehouse')
    const routeSelect = await screen.findByLabelText('航线文件')
    await waitFor(() => expect(routeSelect).not.toBeDisabled())
    await user.selectOptions(routeSelect, 'r1')
    expect(await screen.findByText(/航线文件不是合法 JSON|点云\/航线处理失败|航线文件格式无效/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '加入队列' })).toBeDisabled()
  })

  it('queues a draft snapshot independently and does not start the task', async () => {
    const user = userEvent.setup()
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'warehouse',
        displayName: 'warehouse.pcd',
        mission: { available: true },
        preview: { available: false },
      },
    ])
    fetchScenePcdFileMock.mockResolvedValue(new File([new Uint8Array([1])], 'warehouse.pcd'))
    listLibraryAssetsMock.mockResolvedValue([
      { id: 'r1', kind: 'route', name: 'warehouse_r1.route.json', size: 12, createdAt: Date.now(), sceneKey: 'warehouse' },
    ])
    fetchLibraryAssetBlobMock.mockResolvedValue(
      new Blob([new TextEncoder().encode(JSON.stringify({ scene: { sceneKey: 'warehouse' }, waypoints: [{ x: 1, y: 2, z: 3 }] }))], {
        type: 'application/json',
      }),
    )
    render(<InspectPage />)
    const sceneSelect = await screen.findByLabelText('点云场景')
    await waitFor(() => expect(sceneSelect).not.toBeDisabled())
    await user.selectOptions(sceneSelect, 'warehouse')
    const routeSelect = await screen.findByLabelText('航线文件')
    await waitFor(() => expect(routeSelect).not.toBeDisabled())
    await user.selectOptions(routeSelect, 'r1')
    expect(await screen.findByText('已选：warehouse_r1.route.json')).toBeInTheDocument()
    const queueBtn = await screen.findByRole('button', { name: '加入队列' })
    await waitFor(() => expect(queueBtn).toBeEnabled(), { timeout: 4000 })
    await user.click(queueBtn)
    expect(await screen.findByText('warehouse_r1')).toBeInTheDocument()
    expect(createInspectTaskMock).not.toHaveBeenCalled()
    expect(commandReturnMock).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '开始执行' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '加入队列' })).toBeDisabled()
  })

  it('asks for takeoff confirmation before sending cmd_inspect', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'q-1', title: 'queued-one' })],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    const start = await screen.findByRole('button', { name: '开始执行' })
    await user.click(start)
    expect(createInspectTaskMock).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: '确认起飞' })).toBeInTheDocument()
    expect(
      screen.getByText(
        '请人工确认当前无人机位于【warehouse】，与航线所属场景一致，并确认无人机放置在航线起点处。点击起飞即视为已确认。',
      ),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('heading', { name: '确认起飞' })).toBeNull()
    expect(createInspectTaskMock).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '开始执行' }))
    await user.click(await screen.findByRole('button', { name: '起飞' }))
    await waitFor(() => expect(createInspectTaskMock).toHaveBeenCalled())
  })

  it('disables start when inspect is unavailable, while return/land still use mapping availability', async () => {
    robotState = { ...robotState!, flight_mode: 'manual' }
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [
        makeTask({ id: 'run-1', inspectTaskId: 'TASK_INSPECT_RUN', status: 'active', title: 'running-one' }),
        makeTask({ id: 'q-1', title: 'queued-one' }),
      ],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findByText('queued-one')).toBeInTheDocument()
    const start = screen.getByRole('button', { name: '开始执行' })
    expect(start).toBeDisabled()
    expect(start).toHaveAttribute('title', expect.stringContaining('无法下发巡检任务'))
    expect(screen.getByRole('button', { name: '返航' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '降落' })).toBeEnabled()
  })

  it('blocks a second start while a task is executing or submitting', async () => {
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [
        makeTask({ id: 'run-1', inspectTaskId: 'TASK_INSPECT_RUN', status: 'active', title: 'running-one' }),
        makeTask({ id: 'q-1', title: 'queued-one' }),
      ],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findByText('queued-one')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '开始执行' })).toBeDisabled()
    expect(createInspectTaskMock).not.toHaveBeenCalled()
  })

  it('renders sent / acknowledged / active / ending / terminal with distinct copy and action limits', async () => {
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [
        makeTask({ id: 's1', inspectTaskId: 'TASK_INSPECT_S', status: 'sent', title: 'sent-task' }),
        makeTask({ id: 'q1', title: 'queued-task' }),
        makeTask({ id: 'f1', inspectTaskId: 'TASK_INSPECT_F', status: 'failed', title: 'failed-task' }),
      ],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findAllByText('等待 UAV 确认')).not.toHaveLength(0)
    expect(screen.getByText('待执行')).toBeInTheDocument()
    expect(screen.queryByText('failed-task')).toBeNull()
    expect(screen.queryByText('失败')).toBeNull()
    expect(screen.getByRole('button', { name: '开始执行' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '返航' })).toBeEnabled()
  })

  it('shows UAV-confirmed copy for acknowledged without treating it as success', async () => {
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'a1', inspectTaskId: 'TASK_INSPECT_A', status: 'acknowledged', title: 'ack-task' })],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findAllByText('UAV 已确认')).not.toHaveLength(0)
    expect(screen.queryByText('已完成')).toBeNull()
    expect(screen.getByRole('button', { name: '返航' })).toBeEnabled()
  })

  it('disables return and land while the executing task is ending', async () => {
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'e1', inspectTaskId: 'TASK_INSPECT_E', status: 'ending', title: 'ending-task' })],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findAllByText('正在结束')).not.toHaveLength(0)
    expect(screen.getByRole('button', { name: '返航' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '降落' })).toBeDisabled()
  })

  it('shows planned vs actual path legend while following an executing inspect', async () => {
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'run-1', inspectTaskId: 'TASK_INSPECT_RUN', status: 'active', title: 'running-one' })],
      canvasBinding: { type: 'task', taskId: 'run-1' },
    })
    render(<InspectPage />)
    expect(await screen.findByText('既定航线')).toBeInTheDocument()
    expect(screen.getByText('实际飞行')).toBeInTheDocument()
  })

  it('does not leak live video when previewing a queued snapshot', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [
        makeTask({ id: 'run-1', inspectTaskId: 'TASK_INSPECT_RUN', status: 'active', title: 'running-one' }),
        makeTask({ id: 'q-1', title: 'queued-one' }),
      ],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findByText('running-one')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('展开视频视图')).toBeInTheDocument())
    const chrome = document.querySelector('[data-following-running="true"]')
    expect(chrome).toBeTruthy()
    const queuedCard = screen.getByText('queued-one').closest('li') as HTMLElement
    await user.click(within(queuedCard).getByRole('button', { name: '预览' }))
    await waitFor(() => expect(document.querySelector('[data-following-running="false"]')).toBeTruthy())
    expect(screen.queryByLabelText('展开视频视图')).toBeNull()
    expect(document.querySelector('[data-preview-kind="task_snapshot"]')).toBeTruthy()
    expect(screen.queryByText('任务快照 · queued-one')).toBeNull()
    expect(screen.queryByText('无实时图层')).toBeNull()
  })

  it('refresh preview does not cancel a running task', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'run-1', inspectTaskId: 'TASK_INSPECT_RUN', status: 'active', title: 'running-one' })],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findByText('running-one')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '刷新预览' }))
    await waitFor(() => expect(document.querySelector('[data-preview-kind="draft_empty"]')).toBeTruthy())
    expect(screen.getByText('尚未选择预览对象')).toBeInTheDocument()
    expect(screen.getByText('running-one')).toBeInTheDocument()
    expect(screen.getAllByText('执行中').length).toBeGreaterThan(0)
    expect(createInspectTaskMock).not.toHaveBeenCalled()
    expect(commandReturnMock).not.toHaveBeenCalled()
    expect(commandLandMock).not.toHaveBeenCalled()
  })

  it('keeps an early failure when createInspectTask later succeeds', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'q-1', title: 'queued-one' })],
      canvasBinding: { type: 'draft' },
    })
    let resolveCreate: ((value: { taskId: string }) => void) | null = null
    createInspectTaskMock.mockImplementation(
      () =>
        new Promise<{ taskId: string }>((resolve) => {
          resolveCreate = resolve
        }),
    )
    render(<InspectPage />)
    const start = await screen.findByRole('button', { name: '开始执行' })
    await user.click(start)
    await user.click(await screen.findByRole('button', { name: '起飞' }))
    expect(await screen.findByText('下发中…')).toBeInTheDocument()
    await waitFor(() => expect(createInspectTaskMock).toHaveBeenCalled())
    emitWs({
      type: 'command_ack',
      data: {
        serialNumber: 'UA-6F04-2407-000001-W',
        ip: '127.0.0.1',
        port: '8071',
        cmdType: 'cmd_inspect',
        taskId: 'TASK_INSPECT_EARLY',
        ok: false,
        reason: 'early fail',
      },
    })
    resolveCreate?.({ taskId: 'TASK_INSPECT_EARLY' })
    await waitFor(() => {
      expect(screen.queryByText('等待 UAV 确认')).toBeNull()
      expect(screen.queryByText('下发中…')).toBeNull()
    })
    expect(screen.queryByText('queued-one')).toBeNull()
    expect(screen.queryByText('失败')).toBeNull()
  })

  it('resends route then trajectory then inspect, and stops after a route ACK failure', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'q-1', title: 'queued-one', inspectTaskId: '' })],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    await screen.findByText('queued-one')
    emitWs({
      type: 'inspect_task_status',
      data: {
        serialNumber: 'UA-6F04-2407-000001-W',
        ip: '127.0.0.1',
        port: '8071',
        inspectTaskId: 'TASK_INSPECT_MISSING',
        status: 'failed',
        scene_name: 'warehouse',
        route_name: 'warehouse_r1.route.json',
        failure: { code: 'route_not_found', message: 'route_not_found' },
      },
    })
    expect(await screen.findByRole('heading', { name: '未找到航线文件' })).toBeInTheDocument()

    ackMode = 'route_fail'
    createInspectTaskMock.mockClear()
    await user.click(screen.getByRole('button', { name: '重新发送' }))
    await waitFor(() => expect(pushRouteFileMock).toHaveBeenCalled())
    expect(pushTrajectoryFileMock).not.toHaveBeenCalled()
    expect(createInspectTaskMock).not.toHaveBeenCalled()
  })

  it('does not create an inspect task if trajectory ACK fails', async () => {
    const user = userEvent.setup()
    render(<InspectPage />)
    emitWs({
      type: 'inspect_task_status',
      data: {
        serialNumber: 'UA-6F04-2407-000001-W',
        ip: '127.0.0.1',
        port: '8071',
        inspectTaskId: 'TASK_INSPECT_MISSING',
        status: 'failed',
        scene_name: 'warehouse',
        route_name: 'warehouse_r1.route.json',
        failure: { code: 'route_not_found', message: 'route_not_found' },
      },
    })
    expect(await screen.findByRole('heading', { name: '未找到航线文件' })).toBeInTheDocument()
    ackMode = 'traj_fail'
    ackWaitCount = 0
    createInspectTaskMock.mockClear()
    await user.click(screen.getByRole('button', { name: '重新发送' }))
    await waitFor(() => expect(pushTrajectoryFileMock).toHaveBeenCalled())
    expect(createInspectTaskMock).not.toHaveBeenCalled()
  })

  it('completes resend in route → trajectory → inspect order when ACKs succeed', async () => {
    const user = userEvent.setup()
    const order: string[] = []
    pushRouteFileMock.mockImplementation(async () => {
      order.push('route')
      return { taskId: 'TASK_ROUTE_1' }
    })
    pushTrajectoryFileMock.mockImplementation(async () => {
      order.push('trajectory')
      return { taskId: 'TASK_TRAJ_1' }
    })
    createInspectTaskMock.mockImplementation(async () => {
      order.push('inspect')
      return { taskId: 'TASK_INSPECT_RESEND' }
    })
    render(<InspectPage />)
    emitWs({
      type: 'inspect_task_status',
      data: {
        serialNumber: 'UA-6F04-2407-000001-W',
        ip: '127.0.0.1',
        port: '8071',
        inspectTaskId: 'TASK_INSPECT_MISSING',
        status: 'failed',
        scene_name: 'warehouse',
        route_name: 'warehouse_r1.route.json',
        failure: { code: 'route_not_found', message: 'route_not_found' },
      },
    })
    await user.click(await screen.findByRole('button', { name: '重新发送' }))
    await waitFor(() => expect(order).toEqual(['route', 'trajectory', 'inspect']))
  })

  it('does not mark a task complete after return or land ACK', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'run-1', inspectTaskId: 'TASK_INSPECT_RUN', status: 'active', title: 'running-one' })],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findAllByText('执行中')).not.toHaveLength(0)
    await user.click(screen.getByRole('button', { name: '返航' }))
    await waitFor(() => expect(commandReturnMock).toHaveBeenCalled())
    expect(screen.getAllByText('执行中').length).toBeGreaterThan(0)
    expect(screen.queryByText('已完成')).toBeNull()
    await user.click(screen.getByRole('button', { name: '降落' }))
    await waitFor(() => expect(commandLandMock).toHaveBeenCalled())
    expect(screen.getAllByText('执行中').length).toBeGreaterThan(0)
    expect(screen.queryByText('已完成')).toBeNull()
  })

  it('removes a queued task locally without flight or archive APIs', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'q-1', title: 'queued-one' })],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    expect(await screen.findByText('queued-one')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '从列表移除' }))
    expect(screen.queryByText('queued-one')).toBeNull()
    expect(commandReturnMock).not.toHaveBeenCalled()
    expect(commandLandMock).not.toHaveBeenCalled()
    expect(createInspectTaskMock).not.toHaveBeenCalled()
  })

  it('restores local tasks and lazily loads PCD on preview', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'q-1', title: 'queued-one', pcdFile: null, pcdLastModified: 9 })],
      canvasBinding: { type: 'draft' },
    })
    loadInspectTaskPcdFileMock.mockResolvedValue(new File([new Uint8Array([9])], 'warehouse.pcd'))
    render(<InspectPage />)
    expect(await screen.findByText('queued-one')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '预览' }))
    await waitFor(() =>
      expect(loadInspectTaskPcdFileMock).toHaveBeenCalledWith(
        expect.objectContaining({ ip: '127.0.0.1' }),
        'q-1',
        'warehouse',
        9,
      ),
    )
  })

  it('keeps PiP keyboard switching available while following a running task', async () => {
    const user = userEvent.setup()
    loadInspectSnapshotMock.mockResolvedValue({
      tasks: [makeTask({ id: 'run-1', inspectTaskId: 'TASK_INSPECT_RUN', status: 'active', title: 'running-one' })],
      canvasBinding: { type: 'draft' },
    })
    render(<InspectPage />)
    const videoPip = await screen.findByLabelText('展开视频视图')
    await user.click(videoPip)
    const mapPip = await screen.findByLabelText('展开点云视图')
    mapPip.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByLabelText('展开视频视图')).toBeInTheDocument()
  })

  it('keeps the server history panel hidden', async () => {
    render(<InspectPage />)
    expect(screen.queryByText('服务端任务历史（审计/多端同步）')).toBeNull()
  })
})
