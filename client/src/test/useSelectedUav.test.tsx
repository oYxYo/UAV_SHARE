import React from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { clearSelectedUav, saveSelectedUav } from '../storage/selectedUav'

const SAMPLE_SN = 'UA-6F04-2407-000001-W'

function Probe() {
  const uav = useSelectedUav()
  const location = useLocation()
  return (
    <div>
      <span data-testid="id">{uav?.id ?? ''}</span>
      <span data-testid="sn">{uav?.serialNumber ?? ''}</span>
      <span data-testid="ip">{uav?.ip ?? ''}</span>
      <span data-testid="port">{uav?.port ?? ''}</span>
      <span data-testid="search">{location.search}</span>
    </div>
  )
}

function ProbeNoStorage() {
  const uav = useSelectedUav({ storageFallback: false })
  return <span data-testid="ip">{uav?.ip ?? ''}</span>
}

describe('useSelectedUav', () => {
  beforeEach(() => {
    clearSelectedUav()
  })

  it('resolves from URL search params', async () => {
    render(
      <MemoryRouter initialEntries={[`/uav?ip=10.6.209.8&port=8071&sn=${SAMPLE_SN}`]}>
        <Routes>
          <Route path="/uav" element={<Probe />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('ip').textContent).toBe('10.6.209.8')
    expect(screen.getByTestId('port').textContent).toBe('8071')
    expect(screen.getByTestId('sn').textContent).toBe(SAMPLE_SN)
    expect(screen.getByTestId('id').textContent).toBe(SAMPLE_SN)
  })

  it('resolves from location.state and syncs URL', async () => {
    const uav = {
      serialNumber: SAMPLE_SN,
      id: 'UAV-A',
      ip: '192.168.1.1',
      port: '9000',
      status: 'failed',
    }
    render(
      <MemoryRouter initialEntries={[{ pathname: '/inspect', state: { uav } }]}>
        <Routes>
          <Route path="/inspect" element={<Probe />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('id').textContent).toBe('UAV-A')
    await waitFor(() => {
      expect(screen.getByTestId('search').textContent).toContain('sn=')
      expect(screen.getByTestId('search').textContent).toContain('ip=192.168.1.1')
      expect(screen.getByTestId('search').textContent).toContain('port=9000')
    })
  })

  it('falls back to sessionStorage and syncs URL', async () => {
    saveSelectedUav({ serialNumber: SAMPLE_SN, id: 'STORED', ip: '1.2.3.4', port: '8071' })
    render(
      <MemoryRouter initialEntries={['/manual-flight']}>
        <Routes>
          <Route path="/manual-flight" element={<Probe />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('id').textContent).toBe('STORED')
    await waitFor(() => {
      expect(screen.getByTestId('search').textContent).toContain('sn=')
      expect(screen.getByTestId('search').textContent).toContain('ip=1.2.3.4')
    })
  })

  it('can disable sessionStorage fallback', () => {
    saveSelectedUav({ serialNumber: SAMPLE_SN, id: 'STORED', ip: '1.2.3.4', port: '8071' })
    render(
      <MemoryRouter initialEntries={['/inspection-data']}>
        <Routes>
          <Route path="/inspection-data" element={<ProbeNoStorage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('ip').textContent).toBe('')
  })
})
