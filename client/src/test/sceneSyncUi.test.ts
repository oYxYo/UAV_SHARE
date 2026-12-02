import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildSceneSyncResultSections,
  formatRouteEgress,
  groupSyncChangesByScene,
  remainingSceneSyncBusyMs,
  splitSceneSyncRows,
  scheduleAfterMinBusy,
  sceneSyncHasChanges,
} from '../scene/sceneSyncUi'
import type { SceneSyncChangeItem, SceneSyncResult } from '../api/scenes'

describe('sceneSyncUi', () => {
  it('formats the route egress for the share-folder panel', () => {
    expect(formatRouteEgress({ kind: 'ethernet', interfaceAlias: '以太网' })).toBe('出口：以太网')
    expect(formatRouteEgress({ kind: 'ethernet', interfaceAlias: '以太网 2' })).toBe('出口：以太网（以太网 2）')
    expect(formatRouteEgress({ kind: 'wifi', interfaceAlias: 'WLAN' })).toBe('出口：Wi-Fi（WLAN）')
    expect(formatRouteEgress({ kind: 'none', interfaceAlias: null })).toBe('出口：无到该 IP 的路由')
    expect(formatRouteEgress(null)).toBeNull()
  })

  it('builds result sections from sync payload', () => {
    const result: SceneSyncResult = {
      syncSessionId: 's1',
      added: ['cube-2'],
      updated: ['cube-1'],
      skipped: ['b3-copy'],
      errors: [{ sceneKey: 'bad', error: 'pcd_not_found' }],
      inspectResults: { tasks: 2, copied: 5, skipped: 3, failed: 0 },
    }
    const sections = buildSceneSyncResultSections(result)
    expect(sections.some((s) => s.title.startsWith('新增场景'))).toBe(true)
    expect(sections.some((s) => s.title.startsWith('失败'))).toBe(true)
    expect(sections.find((s) => s.title === '巡检归档')?.items[0]).toBe('共 2 个巡检任务')
    expect(sceneSyncHasChanges(result)).toBe(true)
  })

  it('groups preview changes by scene', () => {
    const changes: SceneSyncChangeItem[] = [
      {
        id: 'cube::pcd',
        sceneKey: 'cube',
        kind: 'pcd',
        action: 'updated',
        label: 'cube.pcd',
      },
      {
        id: 'cube::route::r.json',
        sceneKey: 'cube',
        kind: 'route',
        action: 'added',
        label: 'route/r.json',
        relPath: 'r.json',
      },
      {
        id: 'cube::mappingVideo',
        sceneKey: 'cube',
        kind: 'mappingVideo',
        action: 'added',
        label: 'visible.mp4',
      },
      {
        id: 'box::pcd',
        sceneKey: 'box',
        kind: 'pcd',
        action: 'added',
        label: 'box.pcd',
      },
    ]
    const groups = groupSyncChangesByScene(changes)
    expect(groups).toHaveLength(2)
    expect(groups.find((g) => g.sceneKey === 'cube')?.items).toHaveLength(3)
  })

  it('folds inspect files into one task folder and leaves other files loose', () => {
    const rows = splitSceneSyncRows([
      {
        id: 'cube::pcd',
        sceneKey: 'cube',
        kind: 'pcd',
        action: 'added',
        label: 'cube.pcd',
      },
      {
        id: 'cube::inspect::a',
        sceneKey: 'cube',
        kind: 'inspect',
        action: 'added',
        label: 'inspect-result/TASK_A/任务详情.json',
        relPath: 'TASK_A/任务详情.json',
      },
      {
        id: 'cube::inspect::b',
        sceneKey: 'cube',
        kind: 'inspect',
        action: 'added',
        label: 'inspect-result/TASK_A/点云.pcd',
        relPath: 'TASK_A/点云.pcd',
      },
    ])
    expect(rows.map((row) => row.type)).toEqual(['file', 'inspectTask'])
    const folder = rows[1]
    expect(folder.type).toBe('inspectTask')
    if (folder.type !== 'inspectTask') return
    expect(folder.label).toBe('inspect-result/TASK_A')
    expect(folder.items.map((entry) => entry.label)).toEqual(['任务详情.json', '点云.pcd'])
  })

  it('computes remaining min-busy time', () => {
    expect(remainingSceneSyncBusyMs(1000, 400, 1000)).toBe(400)
    expect(remainingSceneSyncBusyMs(1000, 400, 1200)).toBe(200)
    expect(remainingSceneSyncBusyMs(1000, 400, 1400)).toBe(0)
    expect(remainingSceneSyncBusyMs(1000, 400, 1800)).toBe(0)
  })

  describe('scheduleAfterMinBusy', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('defers reveal until min busy elapsed', () => {
      vi.useFakeTimers()
      const reveal = vi.fn()
      scheduleAfterMinBusy(Date.now(), reveal, 400)
      expect(reveal).not.toHaveBeenCalled()
      vi.advanceTimersByTime(399)
      expect(reveal).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(reveal).toHaveBeenCalledTimes(1)
    })

    it('still defers a macrotask when min busy already elapsed', () => {
      vi.useFakeTimers()
      const reveal = vi.fn()
      scheduleAfterMinBusy(Date.now() - 1000, reveal, 400)
      expect(reveal).not.toHaveBeenCalled()
      vi.advanceTimersByTime(0)
      expect(reveal).toHaveBeenCalledTimes(1)
    })
  })
})
