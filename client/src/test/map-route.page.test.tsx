import React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MapRoutePage, { formatRouteDuration, refineDoneText } from '../pages/MapRoutePage'

const navigateMock = vi.fn()
const listScenesMock = vi.fn()
const listLibraryAssetsMock = vi.fn()
const startSceneRefineMock = vi.fn()
const getSceneRefineMock = vi.fn()

let selectedUav: {
  serialNumber: string
  id: string
  ip: string
  port: string
  status: string
} | null = null

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useLocation: () => ({ pathname: '/map-route', search: '', hash: '', state: null }),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
}))

vi.mock('../hooks/useSelectedUav', () => ({
  useSelectedUav: () => selectedUav,
}))

vi.mock('../ws/WsProvider', () => ({
  useWs: () => ({
    subscribe: () => () => {},
    subscribeAny: () => () => {},
    getUavStatus: () => 'offline',
    status: 'closed',
    lastError: null,
    reconnect: vi.fn(),
  }),
}))

vi.mock('../hooks/useUavTelemetry', () => ({
  useUavTelemetry: () => ({
    robotState: null,
    robotPosition: null,
    uavStatus: 'offline',
    setUavStatus: vi.fn(),
  }),
}))

vi.mock('../hooks/usePcdBinaryDecoder', () => ({
  usePcdBinaryDecoder: () => ({ decode: vi.fn() }),
}))

vi.mock('../api/scenes', () => ({
  listScenes: (...args: unknown[]) => listScenesMock(...args),
  fetchScenePcdFile: vi.fn(),
  getSceneMappingVideoUrl: () => '',
  uploadPreviewScenePcd: vi.fn(),
  deleteScene: vi.fn(),
  getCurrentSceneRefine: vi.fn().mockResolvedValue(null),
  getSceneRefine: (...args: unknown[]) => getSceneRefineMock(...args),
  startSceneRefine: (...args: unknown[]) => startSceneRefineMock(...args),
}))

vi.mock('../api/libraryAssets', () => ({
  listLibraryAssets: (...args: unknown[]) => listLibraryAssetsMock(...args),
  fetchLibraryAssetBlob: vi.fn(),
  fetchLibraryAssetTrajectory: vi.fn(),
  fetchLibraryTrajectoryByRouteName: vi.fn(),
  deleteLibraryAsset: vi.fn(),
}))

vi.mock('../api/uav', () => ({
  getUavDetail: vi.fn().mockResolvedValue({ status: 'success' }),
}))

describe('refineDoneText', () => {
  it('describes a completed backup, an unchanged drone copy, and a failed copy', () => {
    expect(refineDoneText('park.pcd', { reachable: true, action: 'updated' })).toBe(
      '「park」优化完成，结果已写入 refined。已将优化点云、校验文件和 vynor 备份到无人机。',
    )
    expect(refineDoneText('park.pcd', { reachable: true, action: 'skipped' })).toBe(
      '「park」优化完成，结果已写入 refined。无人机上已是同一份优化点云。',
    )
    expect(refineDoneText('park.pcd', { reachable: true, action: null, error: 'backup_failed' })).toBe(
      '「park」优化完成，结果已写入 refined。备份到无人机失败。',
    )
  })
})

describe('formatRouteDuration', () => {
  it('formats seconds from trajectory totalDuration', () => {
    expect(formatRouteDuration(null)).toBe('—')
    expect(formatRouteDuration(8.42)).toBe('8.4 秒')
    expect(formatRouteDuration(60)).toBe('1 分')
    expect(formatRouteDuration(83)).toBe('1 分 23 秒')
    expect(formatRouteDuration(3661)).toBe('1 时 1 分')
  })
})

describe('MapRoutePage design-system empty UAV', () => {
  beforeEach(() => {
    selectedUav = null
    listScenesMock.mockReset()
    listLibraryAssetsMock.mockReset()
    listScenesMock.mockResolvedValue([])
    listLibraryAssetsMock.mockResolvedValue([])
  })

  it('shows empty state and header back without floating overlay', async () => {
    const user = userEvent.setup()
    const { container } = render(<MapRoutePage />)

    expect(screen.getByRole('heading', { name: '地图与航线' })).toBeInTheDocument()
    expect(screen.getByText('未选择无人机')).toBeInTheDocument()
    expect(container.querySelector('.ui-v2')).toBeTruthy()
    expect(container.querySelector('.map-route-floating-back')).toBeNull()

    await user.click(screen.getByRole('button', { name: '返回首页' }))
    expect(navigateMock).toHaveBeenCalledWith('/')
  })
})

describe('MapRoutePage route catalog duration', () => {
  beforeEach(() => {
    selectedUav = {
      serialNumber: 'UA-6F04-2407-000001-W',
      id: 'UAV-001',
      ip: '127.0.0.1',
      port: '8071',
      status: 'success',
    }
    listScenesMock.mockReset()
    listLibraryAssetsMock.mockReset()
    listScenesMock.mockResolvedValue([])
    listLibraryAssetsMock.mockResolvedValue([
      {
        id: 'r1',
        kind: 'route',
        name: 'warehouse_line.route.json',
        size: 2048,
        createdAt: Date.now(),
        sceneKey: 'warehouse',
        totalDuration: 8.42,
      },
    ])
  })

  it('opens mapping playback when only the infrared recording exists', async () => {
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'hall',
        displayName: '大厅.pcd',
        mission: { available: false },
        preview: { available: true, pcdSize: 10 },
        mappingVideo: { available: false },
        mappingInfraredVideo: { available: true, size: 2048 },
      },
      {
        sceneKey: 'empty-scene',
        displayName: '空场景.pcd',
        mission: { available: false },
        preview: { available: false },
        mappingVideo: { available: false },
        mappingInfraredVideo: { available: false },
      },
    ])

    render(<MapRoutePage />)

    expect(await screen.findByText('大厅')).toBeInTheDocument()
    const rows = screen.getAllByRole('row')
    const infraredRow = rows.find((row) => within(row).queryByText('大厅'))
    const emptyRow = rows.find((row) => within(row).queryByText('空场景'))
    expect(infraredRow).toBeTruthy()
    expect(emptyRow).toBeTruthy()

    const infraredEntry = within(infraredRow as HTMLElement).getByRole('button', { name: '视频' })
    expect(infraredEntry).toBeEnabled()
    expect(infraredEntry).toHaveAttribute('title', '回放建图录制（红外）')

    const emptyEntry = within(emptyRow as HTMLElement).getByRole('button', { name: '视频' })
    expect(emptyEntry).toBeDisabled()
    expect(emptyEntry).toHaveAttribute('title', '暂无建图录制')

    const missionRow = within(infraredRow as HTMLElement)
    expect(missionRow.getByRole('button', { name: '优化' })).toBeDisabled()
    expect(missionRow.getByRole('button', { name: '优化' })).toHaveAttribute('title', '需先同步 metadatas')
  })

  it('enables optimize only when metadatas exist', async () => {
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'yard',
        displayName: 'yard.pcd',
        mission: { available: true, pcdSize: 32 },
        preview: { available: false },
        metadatas: { available: false },
        mappingVideo: { available: false },
        mappingInfraredVideo: { available: false },
      },
      {
        sceneKey: 'park',
        displayName: 'park.pcd',
        mission: { available: false },
        preview: { available: true, pcdSize: 16 },
        metadatas: { available: true },
        mappingVideo: { available: false },
        mappingInfraredVideo: { available: false },
      },
    ])

    render(<MapRoutePage />)
    const missionRow = (await screen.findByText('yard')).closest('tr')
    const metadatasRow = (await screen.findByText('park')).closest('tr')
    expect(missionRow).toBeTruthy()
    expect(metadatasRow).toBeTruthy()
    const blocked = within(missionRow as HTMLElement).getByRole('button', { name: '优化' })
    expect(blocked).toBeDisabled()
    expect(blocked).toHaveAttribute('title', '需先同步 metadatas')
    const optimize = within(metadatasRow as HTMLElement).getByRole('button', { name: '优化' })
    expect(optimize).toBeEnabled()
    expect(optimize).toHaveAttribute(
      'title',
      '使用 metadatas 优化并写入 refined，完成后若网络文件夹可达则备份到无人机',
    )
  })

  it('backs up the optimized cloud when the drone share is reachable after refine', async () => {
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'park',
        displayName: 'park.pcd',
        mission: { available: false },
        preview: { available: false },
        metadatas: { available: true },
        mappingVideo: { available: false },
        mappingInfraredVideo: { available: false },
      },
    ])
    startSceneRefineMock.mockResolvedValue({
      jobId: 'job-1',
      sceneKey: 'park',
      status: 'running',
      phase: null,
      backup: null,
    })
    getSceneRefineMock.mockResolvedValue({
      jobId: 'job-1',
      sceneKey: 'park',
      status: 'succeeded',
      phase: null,
      backup: { reachable: true, action: 'added', error: null },
    })

    const user = userEvent.setup()
    render(<MapRoutePage />)
    const optimize = await screen.findByRole('button', { name: '优化' })
    await user.click(optimize)

    expect(startSceneRefineMock).toHaveBeenCalledWith('park', '127.0.0.1')
    expect(
      await screen.findByText('「park」优化完成，结果已写入 refined。已将优化点云、校验文件和 vynor 备份到无人机。'),
    ).toBeInTheDocument()
  })

  it('reports that the optimized cloud stayed local when the share is unreachable', async () => {
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'park',
        displayName: 'park.pcd',
        mission: { available: false },
        preview: { available: false },
        metadatas: { available: true },
      },
    ])
    startSceneRefineMock.mockResolvedValue({
      jobId: 'job-2',
      sceneKey: 'park',
      status: 'running',
    })
    getSceneRefineMock.mockResolvedValue({
      jobId: 'job-2',
      sceneKey: 'park',
      status: 'succeeded',
      backup: { reachable: false, action: null, error: 'network_unreachable' },
    })

    const user = userEvent.setup()
    render(<MapRoutePage />)
    await user.click(await screen.findByRole('button', { name: '优化' }))

    expect(
      await screen.findByText('「park」优化完成，结果已写入 refined。网络文件夹不可达，未备份到无人机。'),
    ).toBeInTheDocument()
  })

  it('shows a refined role badge beside the mission label', async () => {
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'yard',
        displayName: 'yard.pcd',
        mission: { available: true, pcdSize: 32 },
        preview: { available: false },
        refined: { available: true, pcdSize: 40 },
        mappingVideo: { available: false },
        mappingInfraredVideo: { available: false },
      },
    ])

    render(<MapRoutePage />)
    const row = (await screen.findByText('yard')).closest('tr')
    expect(row).toBeTruthy()
    expect(within(row as HTMLElement).getByLabelText('任务场景')).toHaveTextContent('任务')
    expect(within(row as HTMLElement).getByLabelText('优化场景')).toHaveTextContent('优化')
    expect(within(row as HTMLElement).queryByLabelText('预览场景')).toBeNull()
    expect(within(row as HTMLElement).getByText('32 B')).toBeInTheDocument()
  })

  it('shows the refined point cloud size when that is the only cloud', async () => {
    listScenesMock.mockResolvedValue([
      {
        sceneKey: 'park',
        displayName: 'park.pcd',
        mission: { available: false },
        preview: { available: false },
        refined: { available: true, pcdSize: 2048 },
      },
    ])

    render(<MapRoutePage />)
    const row = (await screen.findByText('park')).closest('tr')
    expect(row).toBeTruthy()
    expect(within(row as HTMLElement).getByLabelText('优化场景')).toHaveTextContent('优化')
    expect(within(row as HTMLElement).queryByLabelText('任务场景')).toBeNull()
    expect(within(row as HTMLElement).getByText('2 KB')).toBeInTheDocument()
  })

  it('shows estimated completion time instead of file size', async () => {
    const { container } = render(<MapRoutePage />)
    expect(await screen.findByRole('columnheader', { name: '预计完成时间' })).toBeInTheDocument()
    const routesTable = container.querySelector('.map-route-table--routes')
    expect(routesTable).toBeTruthy()
    expect(within(routesTable as HTMLElement).queryByRole('columnheader', { name: '大小' })).toBeNull()
    expect(await screen.findByText('8.4 秒')).toBeInTheDocument()
    expect(within(routesTable as HTMLElement).queryByText(/2(\.0)?\s*KB/i)).toBeNull()
  })
})
