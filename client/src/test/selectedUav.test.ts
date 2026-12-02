import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildUavSearch,
  clearSelectedUav,
  loadSelectedUav,
  saveSelectedUav,
  uavHref,
} from '../storage/selectedUav'

const SAMPLE_SN = 'UA-6F04-2407-000001-W'

describe('selectedUav storage', () => {
  beforeEach(() => {
    clearSelectedUav()
  })

  it('round-trips save/load', () => {
    saveSelectedUav({
      serialNumber: SAMPLE_SN,
      id: 'UAV-1',
      ip: '10.0.0.1',
      port: '8071',
      status: 'failed',
    })
    expect(loadSelectedUav()).toEqual({
      serialNumber: SAMPLE_SN,
      id: 'UAV-1',
      ip: '10.0.0.1',
      port: '8071',
      status: 'failed',
    })
  })

  it('rejects invalid payloads', () => {
    sessionStorage.setItem('uav_selected_v2', JSON.stringify({ ip: '1.1.1.1' }))
    expect(loadSelectedUav()).toBeNull()
  })

  it('builds href with sn/ip/port query', () => {
    expect(buildUavSearch({ serialNumber: SAMPLE_SN, ip: '127.0.0.1', port: '8071' })).toBe(
      `ip=127.0.0.1&port=8071&sn=${encodeURIComponent(SAMPLE_SN)}`,
    )
    expect(uavHref('/inspect', { serialNumber: SAMPLE_SN, ip: '127.0.0.1', port: '8071' })).toBe(
      `/inspect?ip=127.0.0.1&port=8071&sn=${encodeURIComponent(SAMPLE_SN)}`,
    )
  })
})
