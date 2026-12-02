import { describe, expect, it } from 'vitest'
import { getUavTaskDisabledReason } from '../utils/uavTaskAvailability'

describe('getUavTaskDisabledReason', () => {
  it.each(['Unlock', 'unlock', ' Lost '])('blocks the exclusive loc_mode %s', (locMode) => {
    expect(
      getUavTaskDisabledReason({ flight_mode: 'ready', loc_mode: locMode }, 'mapping'),
    ).toContain('无法下发任务')
    expect(
      getUavTaskDisabledReason({ flight_mode: 'ready', loc_mode: locMode }, 'inspect'),
    ).toContain('无法下发任务')
  })

  it.each(['GPS', 'RTK', 'IMU', 'Lidar', 'Vision', 'Lidar，IMU'])(
    'treats display-only loc_mode %s as available',
    (locMode) => {
      expect(
        getUavTaskDisabledReason({ flight_mode: 'ready', loc_mode: locMode }, 'mapping'),
      ).toBeNull()
      expect(
        getUavTaskDisabledReason({ flight_mode: 'ready', loc_mode: locMode }, 'inspect'),
      ).toBeNull()
    },
  )

  it('unready blocks mapping and inspect', () => {
    expect(
      getUavTaskDisabledReason({ flight_mode: 'unready', loc_mode: 'GPS' }, 'mapping'),
    ).toContain('无法下发建图任务')
    expect(
      getUavTaskDisabledReason({ flight_mode: 'unready', loc_mode: 'GPS' }, 'inspect'),
    ).toContain('无法下发巡检任务')
  })

  it('ready allows mapping and inspect', () => {
    expect(
      getUavTaskDisabledReason({ flight_mode: 'ready', loc_mode: 'GPS' }, 'mapping'),
    ).toBeNull()
    expect(
      getUavTaskDisabledReason({ flight_mode: 'ready', loc_mode: 'GPS' }, 'inspect'),
    ).toBeNull()
  })

  it.each(['manual', 'auto'] as const)(
    '%s allows mapping but blocks inspect',
    (flightMode) => {
      expect(
        getUavTaskDisabledReason({ flight_mode: flightMode, loc_mode: 'GPS' }, 'mapping'),
      ).toBeNull()
      expect(
        getUavTaskDisabledReason({ flight_mode: flightMode, loc_mode: 'GPS' }, 'inspect'),
      ).toContain('无法下发巡检任务')
    },
  )
})
