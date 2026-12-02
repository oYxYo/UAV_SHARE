import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ScanMapPage from '../pages/ScanMapPage'

const navigateMock = vi.fn()
const getUavDetailMock = vi.fn()
const getLatestVideoStreamUrlMock = vi.fn()
const startMappingMock = vi.fn()
const getMappingHistoryMock = vi.fn()
const getMappingSnapshotMock = vi.fn()
const endMappingMock = vi.fn()
const checkMappingMapNameMock = vi.fn()
const setVideoWsUrlMock = vi.fn()

vi.mock('react-router-dom', () => ({
  useLocation: () => ({
    pathname: '/scan-map',
    search: '?sn=UA-6F04-2407-000001-W&ip=127.0.0.1&port=8071',
    hash: '',
    state: {
      uav: {
        serialNumber: 'UA-6F04-2407-000001-W',
        id: 'UAV-001',
        ip: '127.0.0.1',
        port: '8071',
        status: 'success',
      },
    },
  }),
  useNavigate: () => navigateMock,
  useSearchParams: () => [
    new URLSearchParams('sn=UA-6F04-2407-000001-W&ip=127.0.0.1&port=8071'),
    vi.fn(),
  ],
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
    robotState: {
      ip: '127.0.0.1',
      battery: 80,
      loc_mode: 'GPS',
      flight_mode: 'manual',
      mission_state: 'no_mission',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    },
    robotPosition: {
      ip: '127.0.0.1',
      pos: [0, 0, 0],
      quat: [0, 0, 0, 1],
      vel: [0, 0, 0],
      timestamp: new Date().toISOString(),
    },
    uavStatus: 'success',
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
  videoStreamPlaceholder: (streamStatus: string | null, hasUrl: boolean) => ({
    show: !hasUrl && streamStatus !== 'ready',
    text: '等待视频流…',
  }),
}))

vi.mock('../api/uav', () => ({
  getUavDetail: (...args: unknown[]) => getUavDetailMock(...args),
  getLatestVideoStreamUrl: (...args: unknown[]) => getLatestVideoStreamUrlMock(...args),
  getLatestVideoStreams: async (...args: unknown[]) => {
    const url = await getLatestVideoStreamUrlMock(...args)
    return { visible: url, infrared: null }
  },
  commandLand: vi.fn(),
  commandReturn: vi.fn(),
}))

vi.mock('../api/mapping', () => ({
  startMapping: (...args: unknown[]) => startMappingMock(...args),
  endMapping: (...args: unknown[]) => endMappingMock(...args),
  checkMappingMapName: (...args: unknown[]) => checkMappingMapNameMock(...args),
  getMappingHistory: (...args: unknown[]) => getMappingHistoryMock(...args),
  getMappingSnapshot: (...args: unknown[]) => getMappingSnapshotMock(...args),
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
    position = { set: () => {} }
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
    copy() {
      return this
    }
    applyQuaternion() {
      return this
    }
    normalize() {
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

describe('ScanMapPage cross-page mapping flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    getUavDetailMock.mockResolvedValue({ id: 'UAV-001', status: 'success' })
    getLatestVideoStreamUrlMock.mockResolvedValue(null)
    getMappingHistoryMock.mockResolvedValue({ mappingTaskId: 'TASK_MAPPING_X1' })
    getMappingSnapshotMock.mockResolvedValue({ arrayBuffer: new ArrayBuffer(0), chunkCount: 0 })
    startMappingMock.mockResolvedValue({ mappingTaskId: 'TASK_MAPPING_X1' })
    checkMappingMapNameMock.mockResolvedValue({ sceneKey: 'map-alpha', exists: false })
    ;(globalThis as any).requestAnimationFrame = vi.fn(() => 1)
    ;(globalThis as any).cancelAnimationFrame = vi.fn()
  })

  it('persists mappingTaskId after start mapping', async () => {
    const user = userEvent.setup()
    render(<ScanMapPage />)

    await waitFor(() => expect(getMappingHistoryMock).toHaveBeenCalled())
    await user.click(screen.getByRole('button', { name: '开始建图' }))
    const nameInput = await screen.findByPlaceholderText('例如：机场东侧仓库')
    await user.clear(nameInput)
    await user.paste('Map-Alpha')
    const confirmButton = screen.getByRole('button', { name: '确认' })
    await waitFor(() => expect(confirmButton).toBeEnabled())
    await user.click(confirmButton)

    await waitFor(() => {
      expect(startMappingMock).toHaveBeenCalledWith({ ip: '127.0.0.1', port: '8071' }, 'Map-Alpha', false)
      expect(localStorage.getItem('lastMappingTaskId:127.0.0.1:8071')).toBe('TASK_MAPPING_X1')
    })
  })

  it('backfills history when returning page with ongoing mappingTaskId', async () => {
    localStorage.setItem('lastMappingTaskId:127.0.0.1:8071', 'TASK_MAPPING_RETURN')
    getMappingHistoryMock.mockResolvedValue({ mappingTaskId: 'TASK_MAPPING_RETURN' })
    getMappingSnapshotMock.mockResolvedValue({ arrayBuffer: new ArrayBuffer(8), chunkCount: 2 })

    render(<ScanMapPage />)

    await waitFor(() => {
      expect(getMappingHistoryMock).toHaveBeenCalled()
      expect(getMappingSnapshotMock).toHaveBeenCalledWith(
        'TASK_MAPPING_RETURN',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )
      expect(localStorage.getItem('lastMappingTaskId:127.0.0.1:8071')).toBe('TASK_MAPPING_RETURN')
    })
  })
})
