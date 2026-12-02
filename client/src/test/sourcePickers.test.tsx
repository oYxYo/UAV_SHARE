import React, { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { LibrarySourcePicker } from '../components/LibrarySourcePicker'
import { MissionScenePicker } from '../components/MissionScenePicker'
import { SceneRoleBadge, SceneRoleBadgeGroup } from '../components/SceneRoleBadge'
import { sceneRolesFromSummary } from '../scene/sceneRoleUi'

const listScenesMock = vi.fn()
const fetchScenePcdFileMock = vi.fn()
const listLibraryAssetsMock = vi.fn()
const fetchLibraryAssetBlobMock = vi.fn()
const previewRouteTrajectoryMock = vi.fn()
const commitRouteTrajectoryMock = vi.fn()

vi.mock('../api/scenes', () => ({
  listScenes: (...args: unknown[]) => listScenesMock(...args),
  fetchScenePcdFile: (...args: unknown[]) => fetchScenePcdFileMock(...args),
}))

vi.mock('../api/libraryAssets', () => ({
  listLibraryAssets: (...args: unknown[]) => listLibraryAssetsMock(...args),
  fetchLibraryAssetBlob: (...args: unknown[]) => fetchLibraryAssetBlobMock(...args),
}))

vi.mock('../api/trajectory', () => ({
  previewRouteTrajectory: (...args: unknown[]) => previewRouteTrajectoryMock(...args),
  commitRouteTrajectory: (...args: unknown[]) => commitRouteTrajectoryMock(...args),
}))

const missionScene = {
  sceneKey: 'warehouse',
  displayName: 'warehouse.pcd',
  mission: { available: true, pcdSize: 1024, syncedAt: '2026-09-01T00:00:00.000Z' },
  preview: { available: true },
}

function makePreview(overrides?: Record<string, unknown>) {
  return {
    jobId: 'job-1',
    status: 'ok',
    process: null,
    collisionFree: true,
    trajectoryAccepted: false,
    stem: 'route',
    sceneKey: 'warehouse',
    routeName: 'r1',
    mapBound: null,
    summary: { collisionIntervalCount: 0 },
    collisionIntervals: [],
    ...overrides,
  }
}

describe('MissionScenePicker', () => {
  beforeEach(() => {
    listScenesMock.mockReset()
    fetchScenePcdFileMock.mockReset()
    listScenesMock.mockResolvedValue([missionScene])
    fetchScenePcdFileMock.mockResolvedValue(new File([new Uint8Array([1])], 'warehouse.pcd'))
  })

  it('queries mission scenes only and notifies File then scene metadata', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onSceneSelect = vi.fn()
    render(
      <MissionScenePicker label="点云场景" value={null} onChange={onChange} onSceneSelect={onSceneSelect} layout="modal" />,
    )
    await waitFor(() => expect(listScenesMock).toHaveBeenCalledWith('mission'))
    await user.selectOptions(await screen.findByLabelText('点云场景'), 'warehouse')
    await waitFor(() => expect(fetchScenePcdFileMock).toHaveBeenCalledWith(missionScene, 'mission'))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0]).toBeInstanceOf(File)
    expect(onSceneSelect).toHaveBeenCalledWith(missionScene)
  })

  it('lists refined scenes for route planning and skips preview-only scenes', async () => {
    const user = userEvent.setup()
    const refinedScene = {
      sceneKey: 'park',
      displayName: 'park.pcd',
      mission: { available: true, pcdSize: 100, syncedAt: '2026-09-01T00:00:00.000Z' },
      preview: { available: false },
      refined: { available: true, pcdSize: 4096 },
    }
    const missionOnly = {
      sceneKey: 'yard',
      displayName: 'yard.pcd',
      mission: { available: true, pcdSize: 2048, syncedAt: '2026-08-01T00:00:00.000Z' },
      preview: { available: false },
      refined: { available: false },
    }
    const previewOnly = {
      sceneKey: 'hall',
      displayName: 'hall.pcd',
      mission: { available: false },
      preview: { available: true, pcdSize: 512 },
      refined: { available: false },
    }
    listScenesMock.mockResolvedValue([refinedScene, missionOnly, previewOnly])
    render(
      <MissionScenePicker label="点云场景（.pcd）" sceneUse="route" value={null} onChange={vi.fn()} layout="modal" />,
    )
    await waitFor(() => expect(listScenesMock).toHaveBeenCalledWith('route'))
    const select = await screen.findByLabelText('点云场景（.pcd）')
    expect(select).toHaveTextContent('park.pcd (4 KB) · 优化')
    expect(select).toHaveTextContent('yard.pcd')
    expect(select).not.toHaveTextContent('hall.pcd')
    await user.selectOptions(select, 'park')
    await waitFor(() => expect(fetchScenePcdFileMock).toHaveBeenCalledWith(refinedScene, 'mission'))
  })

  it('shows list errors and keeps disabled controls from changing', async () => {
    listScenesMock.mockRejectedValueOnce(new Error('列表加载失败'))
    const onChange = vi.fn()
    render(<MissionScenePicker label="点云场景" value={null} onChange={onChange} disabled />)
    expect(await screen.findByText('列表加载失败')).toBeInTheDocument()
    expect(screen.getByLabelText('点云场景')).toBeDisabled()
    expect(screen.getByRole('button', { name: '刷新' })).toBeDisabled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('clears the selected scene when value becomes null', async () => {
    const user = userEvent.setup()
    const onSceneSelect = vi.fn()
    function Harness() {
      const [file, setFile] = useState<File | null>(null)
      return (
        <div>
          <MissionScenePicker label="点云场景" value={file} onChange={setFile} onSceneSelect={onSceneSelect} />
          <button type="button" onClick={() => setFile(null)}>
            清空
          </button>
        </div>
      )
    }
    render(<Harness />)
    await user.selectOptions(await screen.findByLabelText('点云场景'), 'warehouse')
    await waitFor(() => expect(onSceneSelect).toHaveBeenCalledWith(missionScene))
    onSceneSelect.mockClear()
    await user.click(screen.getByRole('button', { name: '清空' }))
    await waitFor(() => expect(onSceneSelect).toHaveBeenCalledWith(null))
    expect(screen.getByLabelText('点云场景')).toHaveValue('')
  })
})

describe('LibrarySourcePicker', () => {
  beforeEach(() => {
    listLibraryAssetsMock.mockReset()
    fetchLibraryAssetBlobMock.mockReset()
    previewRouteTrajectoryMock.mockReset()
    commitRouteTrajectoryMock.mockReset()
    listLibraryAssetsMock.mockResolvedValue([
      { id: 'r1', kind: 'route', name: 'warehouse_r1.route.json', size: 12, createdAt: Date.now(), sceneKey: 'warehouse' },
    ])
    fetchLibraryAssetBlobMock.mockResolvedValue(new Blob(['{"waypoints":[]}'], { type: 'application/json' }))
    previewRouteTrajectoryMock.mockResolvedValue(makePreview())
    commitRouteTrajectoryMock.mockResolvedValue(makePreview({ trajectoryAccepted: true }))
    vi.stubGlobal('confirm', vi.fn(() => true))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('hides local source and upload when restricted, and filters by sceneKey', async () => {
    const onChange = vi.fn()
    render(
      <LibrarySourcePicker
        label="航线文件"
        value={null}
        onChange={onChange}
        libraryOnly
        showUploadButton={false}
        routeSceneKey="warehouse"
      />,
    )
    await waitFor(() => expect(listLibraryAssetsMock).toHaveBeenCalledWith({ sceneKey: 'warehouse' }))
    expect(screen.queryByRole('button', { name: '本机' })).toBeNull()
    expect(screen.queryByRole('button', { name: '上传到资源库…' })).toBeNull()
    expect(screen.getByLabelText('航线文件')).toBeInTheDocument()
  })

  it('selects a library file and reports errors', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    listLibraryAssetsMock.mockRejectedValueOnce(new Error('列表加载失败'))
    const { rerender } = render(<LibrarySourcePicker label="航线文件" value={null} onChange={onChange} libraryOnly />)
    expect(await screen.findByText('列表加载失败')).toBeInTheDocument()

    listLibraryAssetsMock.mockResolvedValue([
      { id: 'r1', kind: 'route', name: 'warehouse_r1.route.json', size: 12, createdAt: Date.now(), sceneKey: 'warehouse' },
    ])
    rerender(<LibrarySourcePicker label="航线文件" value={null} onChange={onChange} libraryOnly />)
    await user.click(screen.getByRole('button', { name: '刷新' }))
    await user.selectOptions(await screen.findByLabelText('航线文件'), 'r1')
    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(onChange.mock.calls[0][0]).toBeInstanceOf(File)
    expect(onChange.mock.calls[0][0].name).toBe('warehouse_r1.route.json')
  })

  it('keeps local selection from calling save APIs', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const { container } = render(
      <LibrarySourcePicker label="航线文件" value={null} onChange={onChange} showUploadButton={false} />,
    )
    const local = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['{"waypoints":[]}'], 'local.route.json', { type: 'application/json' })
    await user.upload(local, file)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(previewRouteTrajectoryMock).not.toHaveBeenCalled()
    expect(commitRouteTrajectoryMock).not.toHaveBeenCalled()
  })

  it('blocks save when collision is detected and does not prompt', async () => {
    const user = userEvent.setup()
    previewRouteTrajectoryMock.mockResolvedValue(
      makePreview({ collisionFree: false, collisionIntervals: [{}, {}], summary: { collisionIntervalCount: 2 } }),
    )
    const { container } = render(<LibrarySourcePicker label="航线文件" value={null} onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '资源库' }))
    const inputs = container.querySelectorAll('input[type="file"]')
    const uploadInput = inputs[inputs.length - 1] as HTMLInputElement
    const file = new File(['{"waypoints":[]}'], 'risk.route.json', { type: 'application/json' })
    await user.upload(uploadInput, file)
    expect(await screen.findByText('检测到 2 处碰撞风险，请在画航线页修改航点')).toBeInTheDocument()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(commitRouteTrajectoryMock).not.toHaveBeenCalled()
  })

  it('does not commit when the user cancels confirmation', async () => {
    const user = userEvent.setup()
    vi.mocked(window.confirm).mockReturnValue(false)
    const { container } = render(<LibrarySourcePicker label="航线文件" value={null} onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '资源库' }))
    const inputs = container.querySelectorAll('input[type="file"]')
    const uploadInput = inputs[inputs.length - 1] as HTMLInputElement
    await user.upload(uploadInput, new File(['{}'], 'ok.route.json', { type: 'application/json' }))
    await waitFor(() => expect(previewRouteTrajectoryMock).toHaveBeenCalled())
    expect(window.confirm).toHaveBeenCalled()
    expect(commitRouteTrajectoryMock).not.toHaveBeenCalled()
    expect(screen.queryByText(/%/)).toBeNull()
  })

  it('saves only after confirm and shows stage text instead of a fake percent', async () => {
    const user = userEvent.setup()
    let resolvePreview: (value: unknown) => void = () => {}
    previewRouteTrajectoryMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve
        }),
    )
    const { container } = render(<LibrarySourcePicker label="航线文件" value={null} onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '资源库' }))
    const inputs = container.querySelectorAll('input[type="file"]')
    const uploadInput = inputs[inputs.length - 1] as HTMLInputElement
    const uploadPromise = user.upload(uploadInput, new File(['{}'], 'ok.route.json', { type: 'application/json' }))
    expect(await screen.findByText('正在检查碰撞风险…')).toBeInTheDocument()
    expect(screen.queryByText(/上传中：\d+%/)).toBeNull()
    resolvePreview(makePreview())
    await uploadPromise
    await waitFor(() => expect(commitRouteTrajectoryMock).toHaveBeenCalledWith('job-1'))
    expect(listLibraryAssetsMock.mock.calls.length).toBeGreaterThan(1)
  })
})

describe('SceneRoleBadge', () => {
  it('keeps mission, preview, and refined as category labels together', () => {
    render(
      <div>
        <SceneRoleBadge role="mission" />
        <SceneRoleBadge role="preview" fullLabel />
        <SceneRoleBadge role="refined" />
        <SceneRoleBadgeGroup roles={['mission', 'preview', 'refined']} />
      </div>,
    )
    const missions = screen.getAllByLabelText('任务场景')
    const previews = screen.getAllByLabelText('预览场景')
    const refined = screen.getAllByLabelText('优化场景')
    expect(missions).toHaveLength(2)
    expect(previews).toHaveLength(2)
    expect(refined).toHaveLength(2)
    expect(missions[0]).toHaveTextContent('任务')
    expect(previews[0]).toHaveTextContent('预览场景')
    expect(previews[1]).toHaveTextContent('预览')
    expect(refined[0]).toHaveTextContent('优化')
    expect(refined[0]).toHaveAttribute('title', '已完成点云优化，查看与航线规划优先使用这份点云')
    expect(document.querySelector('.ui-status-badge')).toBeNull()
  })

  it('adds the refined role only when an optimized point cloud exists', () => {
    expect(
      sceneRolesFromSummary({
        sceneKey: 'yard',
        displayName: 'yard.pcd',
        mission: { available: true },
        preview: { available: true },
        refined: { available: true },
      }),
    ).toEqual(['mission', 'refined', 'preview'])
    expect(
      sceneRolesFromSummary({
        sceneKey: 'yard',
        displayName: 'yard.pcd',
        mission: { available: true },
        preview: { available: false },
      }),
    ).toEqual(['mission'])
  })
})
