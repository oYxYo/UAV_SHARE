import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import FlightLogPage from '../pages/FlightLogPage'

const navigateMock = vi.fn()

let flightLogHandler: ((msg: any) => void) | null = null

const listFlightLogEventsMock = vi.fn()
const getLatestVideoStreamUrlMock = vi.fn()
const getMappingIndexMock = vi.fn()

vi.mock('react-router-dom', () => ({
  useLocation: () => ({
    pathname: '/flight-log',
    search: '?ip=127.0.0.1&port=8071',
    hash: '',
    state: {
      uav: {
        serialNumber: 'UA-6F04-2407-000001-W',
        id: 'UAV-LOG-01',
        ip: '127.0.0.1',
        port: '8071',
        status: 'success',
      },
    },
  }),
  useNavigate: () => navigateMock,
  useSearchParams: () => [new URLSearchParams('ip=127.0.0.1&port=8071'), vi.fn()],
}))

vi.mock('../ws/WsProvider', () => ({
  useWs: () => ({
    subscribe: (type: string, handler: (msg: any) => void) => {
      if (type === 'flight_log_event') flightLogHandler = handler
      return () => {}
    },
  }),
}))

vi.mock('../api/flightLog', () => ({
  listFlightLogEvents: (...args: unknown[]) => listFlightLogEventsMock(...args),
}))

vi.mock('../api/uav', () => ({
  getLatestVideoStreamUrl: (...args: unknown[]) => getLatestVideoStreamUrlMock(...args),
}))

vi.mock('../api/mapping', () => ({
  getMappingIndex: (...args: unknown[]) => getMappingIndexMock(...args),
}))

describe('FlightLogPage minimal history + live', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    flightLogHandler = null
    getLatestVideoStreamUrlMock.mockResolvedValue(null)
    getMappingIndexMock.mockResolvedValue({ chunks: [] })
  })

  it('renders history and appends live event', async () => {
    listFlightLogEventsMock.mockResolvedValue([
      {
        id: 'ev1',
        uavKey: '127.0.0.1:8071',
        type: 'cmd_sent',
        ts: new Date('2026-05-07T10:00:00.000Z').toISOString(),
        taskId: 'TASK_RETURN_XXX',
        payload: { cmdType: 'cmd_return', params: { timestamp: new Date('2026-05-07T10:00:00.000Z').toISOString() } },
      },
    ])

    render(<FlightLogPage />)

    expect(await screen.findByText('指令下发')).toBeInTheDocument()
    expect(screen.getByText(/cmd_return/)).toBeInTheDocument()

    expect(flightLogHandler).toBeTypeOf('function')

    const liveEv = {
      id: 'ev2',
      uavKey: '127.0.0.1:8071',
      type: 'cmd_sent',
      ts: new Date('2026-05-07T10:00:01.000Z').toISOString(),
      taskId: 'TASK_LAND_YYY',
      payload: { cmdType: 'cmd_land', params: { timestamp: new Date('2026-05-07T10:00:01.000Z').toISOString() } },
    }

    flightLogHandler?.({ data: liveEv })

    await waitFor(() => {
      expect(screen.getByText(/cmd_land/)).toBeInTheDocument()
    })
  })
})

