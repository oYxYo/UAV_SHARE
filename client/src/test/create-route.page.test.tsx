import React from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import CreateRoutePage, { deriveRoutePipelineStatus } from '../pages/CreateRoutePage'

const navigateMock = vi.fn()

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useLocation: () => ({ pathname: '/create-route', search: '', hash: '', state: null }),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
}))

vi.mock('../hooks/useSelectedUav', () => ({
  useSelectedUav: () => null,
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

describe('deriveRoutePipelineStatus', () => {
  const base = {
    routeName: 'r1' as string | null,
    saving: false,
    routePushBusy: false,
    pendingRoutePush: null as null | { routeFileName: string; sceneName: string },
    trajectoryPreview: null as any,
    saveError: null as string | null,
    saveInfo: null as string | null,
  }

  it('maps create / edit / optimize / collision / confirm / sync phases explicitly', () => {
    expect(deriveRoutePipelineStatus({ ...base, routeName: null }).phase).toBe('awaiting_create')
    expect(deriveRoutePipelineStatus({ ...base }).phase).toBe('editing')
    expect(deriveRoutePipelineStatus({ ...base, saving: true }).tone).toBe('running')
    expect(
      deriveRoutePipelineStatus({
        ...base,
        trajectoryPreview: { collisionFree: false } as any,
      }).phase,
    ).toBe('collision_risk')
    expect(
      deriveRoutePipelineStatus({
        ...base,
        trajectoryPreview: { collisionFree: true, trajectoryAccepted: false } as any,
      }).label,
    ).toContain('待确认')
    expect(
      deriveRoutePipelineStatus({
        ...base,
        trajectoryPreview: { collisionFree: true, trajectoryAccepted: true } as any,
        saveInfo: '已保存到资源库，并已将航线及轨迹同步到无人机',
      }).phase,
    ).toBe('saved_ok')
    expect(
      deriveRoutePipelineStatus({
        ...base,
        pendingRoutePush: { routeFileName: 'a.route.json', sceneName: 's' },
      }).phase,
    ).toBe('saved_push_failed')
    expect(
      deriveRoutePipelineStatus({
        ...base,
        routePushBusy: true,
        pendingRoutePush: { routeFileName: 'a.route.json', sceneName: 's' },
      }).phase,
    ).toBe('retrying')
  })

  it('does not treat collision-free preview as auto-saved', () => {
    const status = deriveRoutePipelineStatus({
      ...base,
      trajectoryPreview: { collisionFree: true, trajectoryAccepted: false } as any,
    })
    expect(status.phase).toBe('awaiting_confirm')
    expect(status.phase).not.toBe('saved_ok')
  })
})

describe('CreateRoutePage design-system empty UAV', () => {
  it('shows empty state and header back without floating overlay', async () => {
    const user = userEvent.setup()
    const { container } = render(<CreateRoutePage />)

    expect(screen.getByRole('heading', { name: '创建航线' })).toBeInTheDocument()
    expect(screen.getByText('未选择无人机')).toBeInTheDocument()
    expect(container.querySelector('.ui-v2')).toBeTruthy()
    expect(container.querySelector('.route-floating-back')).toBeNull()

    await user.click(screen.getByRole('button', { name: '返回首页' }))
    expect(navigateMock).toHaveBeenCalledWith('/')
  })
})
