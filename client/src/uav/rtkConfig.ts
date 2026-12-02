export type RtkConfigFormInput = {
  host: string
  servicePort: string
  mountpoint: string
  username: string
  password: string
  tls: boolean
}

export type RtkConfigValue = {
  host: string
  servicePort: number
  mountpoint: string
  username: string
  password: string
  tls: boolean
}

function isIpv4(value: string) {
  const parts = value.split('.')
  if (parts.length !== 4) return false
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
}

function isHostname(value: string) {
  if (!value || value.length > 253) return false
  if (value === 'localhost') return true
  return /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(value)
}

export function getRtkConfigBlockedReason(
  robotState: { flight_mode?: string | null; mission_state?: string | null } | null | undefined,
): string | null {
  if (!robotState) return '尚未收到无人机状态，不能保存 RTK 配置'
  const mission = String(robotState.mission_state ?? '').trim()
  if (!mission) return '尚未收到任务状态，不能保存 RTK 配置'
  if (mission !== 'no_mission') return '无人机有任务时不能保存 RTK 配置'
  const flight = String(robotState.flight_mode ?? '').trim().toLowerCase()
  if (!flight) return '尚未收到飞行状态，不能保存 RTK 配置'
  if (flight !== 'unready') return '仅在无人机未解锁时可以保存 RTK 配置'
  return null
}

export function validateRtkConfigForm(
  input: RtkConfigFormInput,
): { ok: true; value: RtkConfigValue } | { ok: false; error: string } {
  const host = input.host.trim()
  if (!host || /[\s/:?#\\@]/.test(host) || (!isIpv4(host) && !isHostname(host))) {
    return { ok: false, error: '服务地址须为 IP 或域名，不要带协议、端口或路径' }
  }
  const portText = input.servicePort.trim()
  if (!/^\d+$/.test(portText)) return { ok: false, error: '服务端口须为 1–65535 的整数' }
  const servicePort = Number(portText)
  if (!Number.isInteger(servicePort) || servicePort < 1 || servicePort > 65535) {
    return { ok: false, error: '服务端口须为 1–65535 的整数' }
  }
  const mountpoint = input.mountpoint.trim()
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(mountpoint)) {
    return { ok: false, error: '请填写服务商提供的挂载点' }
  }
  const username = input.username.trim()
  if (!username || username.length > 128 || /^\*+$/.test(username)) {
    return { ok: false, error: '请填写 RTK 账号' }
  }
  const password = input.password
  if (!password.trim() || password.length > 256 || /^\*+$/.test(password)) {
    return { ok: false, error: '请填写 RTK 密码，不要使用占位符' }
  }
  return {
    ok: true,
    value: {
      host,
      servicePort,
      mountpoint,
      username,
      password,
      tls: input.tls === true,
    },
  }
}

export function rtkConfigErrorMessage(code: string): string {
  switch (code) {
    case 'uav_offline':
      return '无人机未连接'
    case 'uav_not_secure':
      return '无人机安全校验未通过'
    case 'uav_state_unknown':
      return '尚未收到无人机状态，不能保存'
    case 'uav_unlocked':
      return '无人机已解锁，不能保存 RTK 配置'
    case 'uav_mission_active':
      return '无人机有任务，不能保存 RTK 配置'
    case 'ack_timeout':
      return '无人机未确认，请稍后重试'
    case 'invalid_request':
    case 'invalid_rtk_host':
    case 'invalid_rtk_port':
    case 'invalid_rtk_mountpoint':
    case 'invalid_rtk_username':
    case 'invalid_rtk_password':
    case 'invalid_rtk_tls':
    case 'invalid_rtk_config':
      return '请检查服务地址、端口、挂载点、账号和密码'
    case 'send_failed':
      return '下发失败'
    case 'serial_mismatch':
      return '序列号校验未通过'
    case 'invalid_taskId':
      return '任务号无效'
    case 'credential_save_failed':
      return '机载保存凭据失败'
    default:
      return '保存 RTK 配置失败'
  }
}
