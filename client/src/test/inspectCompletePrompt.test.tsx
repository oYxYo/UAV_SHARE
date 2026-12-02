import React from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import GlobalInspectCompleteModal from '../components/GlobalInspectCompleteModal'
import {
  inspectCompleteFailureShouldSkipPrompt,
  inspectCompleteTitle,
  isInspectCompletePromptSuppressed,
  resolveInspectionDeepLink,
} from '../inspect/inspectCompletePrompt'

type WsHandler = (msg: { type?: string; data?: unknown }) => void

const { anyHandlers } = vi.hoisted(() => ({
  anyHandlers: new Set<WsHandler>(),
}))

vi.mock('../ws/WsProvider', () => ({
  useWs: () => ({
    subscribe: () => () => {},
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

function emitWs(type: string, data: unknown) {
  const msg = { type, data }
  for (const handler of [...anyHandlers]) handler(msg)
}

function LocationProbe() {
  const location = useLocation()
  return (
    <div data-testid="location">
      {location.pathname}
      {location.state ? JSON.stringify(location.state) : ''}
    </div>
  )
}

function renderOn(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="*" element={<LocationProbe />} />
      </Routes>
      <GlobalInspectCompleteModal />
    </MemoryRouter>,
  )
}

describe('inspect complete prompt helpers', () => {
  it('suppresses the dialog on mapping and free-flight pages only', () => {
    expect(isInspectCompletePromptSuppressed('/scan-map')).toBe(true)
    expect(isInspectCompletePromptSuppressed('/manual-flight')).toBe(true)
    expect(isInspectCompletePromptSuppressed('/inspect')).toBe(false)
    expect(isInspectCompletePromptSuppressed('/uav')).toBe(false)
    expect(inspectCompleteFailureShouldSkipPrompt({ code: 'route_not_found' })).toBe(true)
    expect(inspectCompleteTitle('succeeded')).toBe('巡检任务已完成')
  })

  it('resolves inspection-data deep links to the matching task card', () => {
    expect(
      resolveInspectionDeepLink({
        inspectTaskId: 'TASK_INSPECT_1',
        hasUav: true,
        uavTasks: [{ key: 'uav:TASK_INSPECT_1', inspectTaskId: 'TASK_INSPECT_1' }],
        archiveTasks: [],
      }),
    ).toEqual({ sourceTab: 'uav', taskKey: 'uav:TASK_INSPECT_1' })
  })
})

describe('GlobalInspectCompleteModal', () => {
  beforeEach(() => {
    anyHandlers.clear()
  })

  it('asks to open results after inspect succeeds', async () => {
    const user = userEvent.setup()
    renderOn('/inspect?ip=10.6.233.7&port=8071&sn=UA-6F04-2407-000001-W')
    emitWs('inspect_task_status', {
      inspectTaskId: 'TASK_INSPECT_DONE',
      status: 'succeeded',
      scene_name: 'warehouse',
      ip: '10.6.233.7',
      port: '8071',
      serialNumber: 'UA-6F04-2407-000001-W',
    })
    expect(await screen.findByRole('heading', { name: '巡检任务已完成' })).toBeInTheDocument()
    expect(screen.getByText(/是否前往对应的巡检结果页面/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '查看结果' }))
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('/inspection-data'))
    expect(screen.getByTestId('location').textContent).toContain('TASK_INSPECT_DONE')
  })

  it('stays on the current page when the user declines', async () => {
    const user = userEvent.setup()
    renderOn('/inspect')
    emitWs('inspect_task_status', {
      inspectTaskId: 'TASK_INSPECT_STAY',
      status: 'succeeded',
      scene_name: 'warehouse',
    })
    await user.click(await screen.findByRole('button', { name: '留在此页' }))
    expect(screen.queryByRole('heading', { name: '巡检任务已完成' })).toBeNull()
    expect(screen.getByTestId('location').textContent).toContain('/inspect')
  })

  it('does not show the dialog on mapping or free-flight pages', () => {
    renderOn('/scan-map')
    emitWs('inspect_task_status', {
      inspectTaskId: 'TASK_INSPECT_MAP',
      status: 'succeeded',
      scene_name: 'warehouse',
    })
    expect(screen.queryByRole('heading', { name: '巡检任务已完成' })).toBeNull()
  })

  it('does not show the dialog on the free-flight page', () => {
    renderOn('/manual-flight')
    emitWs('inspect_result', {
      taskId: 'TASK_INSPECT_FLY',
      process: 'success',
    })
    expect(screen.queryByRole('heading', { name: '巡检任务已完成' })).toBeNull()
  })
})
