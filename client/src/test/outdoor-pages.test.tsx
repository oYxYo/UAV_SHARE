import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import OutdoorRoutePage from '../pages/OutdoorRoutePage'
import OutdoorInspectPage from '../pages/OutdoorInspectPage'

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: '/outdoor-route', search: '', hash: '', state: null }),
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

vi.mock('../hooks/useVideoStream', () => ({
  useVideoStream: () => ({
    videoWsUrl: null,
    setVideoWsUrl: vi.fn(),
    streamStatus: 'failed',
    camera: 'visible',
    setCamera: vi.fn(),
  }),
  videoStreamPlaceholder: () => ({ show: true, text: '无视频' }),
}))

describe('outdoor pages without a selected UAV', () => {
  it('asks for a UAV before drawing a GPS route', () => {
    render(<OutdoorRoutePage />)
    expect(screen.getByRole('heading', { name: '室外航线' })).toBeInTheDocument()
    expect(screen.getByText('未选择无人机')).toBeInTheDocument()
  })

  it('asks for a UAV before an outdoor inspection', () => {
    render(<OutdoorInspectPage />)
    expect(screen.getByRole('heading', { name: '室外巡检' })).toBeInTheDocument()
    expect(screen.getByText('未选择无人机')).toBeInTheDocument()
  })
})