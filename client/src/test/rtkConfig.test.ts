import { describe, expect, it } from 'vitest'
import { getRtkConfigBlockedReason, validateRtkConfigForm } from '../uav/rtkConfig'

const valid = {
  host: '120.253.239.161',
  servicePort: '8002',
  mountpoint: 'RTCM33_GRCEJ',
  username: 'example-account',
  password: 'example-password',
  tls: false,
}

describe('rtk config form', () => {
  it('allows a manual host, port, mountpoint and credentials', () => {
    const parsed = validateRtkConfigForm(valid)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value).toMatchObject({
      host: '120.253.239.161',
      servicePort: 8002,
      mountpoint: 'RTCM33_GRCEJ',
      tls: false,
    })
    expect(parsed.value.password).toBe('example-password')
  })

  it('rejects scheme, embedded port, and asterisk placeholders', () => {
    expect(validateRtkConfigForm({ ...valid, host: 'http://120.253.239.161' }).ok).toBe(false)
    expect(validateRtkConfigForm({ ...valid, host: '120.253.239.161:8002' }).ok).toBe(false)
    expect(validateRtkConfigForm({ ...valid, password: '******' }).ok).toBe(false)
    expect(validateRtkConfigForm({ ...valid, servicePort: '8002.5' }).ok).toBe(false)
  })

  it('blocks RTK config unless the UAV is disarmed and idle', () => {
    expect(getRtkConfigBlockedReason(null)).toMatch(/尚未收到/)
    expect(
      getRtkConfigBlockedReason({ flight_mode: 'unready', mission_state: 'no_mission' }),
    ).toBeNull()
    expect(
      getRtkConfigBlockedReason({ flight_mode: 'ready', mission_state: 'no_mission' }),
    ).toMatch(/未解锁/)
    expect(
      getRtkConfigBlockedReason({ flight_mode: 'unready', mission_state: 'mapping' }),
    ).toMatch(/任务/)
  })
})
