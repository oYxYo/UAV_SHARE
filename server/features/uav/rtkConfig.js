'use strict';

const RTK_CONFIG_TASK_PREFIX = 'TASK_RTK_CONFIG_';

function isValidIpv4(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return false;
  }
  return true;
}

function isValidHostname(host) {
  const value = String(host || '').trim();
  if (!value || value.length > 253) return false;
  if (value === 'localhost') return true;
  return /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(value);
}

/** RTK 服务地址：IP 或域名，不含协议、端口、路径。 */
function isRtkServiceHost(value) {
  const host = String(value || '').trim();
  if (!host || host !== String(value || '').trim()) return false;
  if (/[\s/:?#\\@]/.test(host)) return false;
  return isValidIpv4(host) || isValidHostname(host);
}

function isRtkMountpoint(value) {
  const mountpoint = String(value || '').trim();
  return mountpoint.length >= 1 && mountpoint.length <= 128 && /^[A-Za-z0-9_-]+$/.test(mountpoint);
}

function isRtkUsername(value) {
  const username = String(value || '').trim();
  if (!username || username.length > 128) return false;
  if (username === '******' || /^\*+$/.test(username)) return false;
  if (/[\r\n\t]/.test(username)) return false;
  return true;
}

function isRtkPassword(value) {
  if (typeof value !== 'string') return false;
  if (!value || value.length > 256 || !value.trim()) return false;
  if (/^\*+$/.test(value)) return false;
  if (/[\r\n]/.test(value)) return false;
  return true;
}

function parseRtkConfigBody(body) {
  const source = body && typeof body === 'object' ? body : {};
  const ip = typeof source.ip === 'string' ? source.ip.trim() : '';
  const port = source.port == null ? '' : String(source.port).trim();
  const host = typeof source.host === 'string' ? source.host.trim() : '';
  const servicePort = source.servicePort;
  const mountpoint = typeof source.mountpoint === 'string' ? source.mountpoint.trim() : '';
  const username = typeof source.username === 'string' ? source.username.trim() : '';
  const password = source.password;
  const tls = source.tls === undefined ? false : source.tls;

  if (!ip || !port) return { ok: false, error: 'invalid_request' };
  if (!isRtkServiceHost(host)) return { ok: false, error: 'invalid_rtk_host' };
  if (typeof servicePort !== 'number' || !Number.isInteger(servicePort) || servicePort < 1 || servicePort > 65535) {
    return { ok: false, error: 'invalid_rtk_port' };
  }
  if (!isRtkMountpoint(mountpoint)) return { ok: false, error: 'invalid_rtk_mountpoint' };
  if (!isRtkUsername(username)) return { ok: false, error: 'invalid_rtk_username' };
  if (!isRtkPassword(password)) return { ok: false, error: 'invalid_rtk_password' };
  if (typeof tls !== 'boolean') return { ok: false, error: 'invalid_rtk_tls' };

  return {
    ok: true,
    value: {
      ip,
      port,
      host,
      servicePort,
      mountpoint,
      username,
      password,
      tls,
    },
  };
}

/**
 * 仅未解锁（flight_mode=unready）且没有任务时允许下发。
 * 不按 UAV IP 过滤；目标机由连接与 serialNumber 确定。
 */
function assertRtkConfigPreconditions({ hasState, flightMode, missionState, busy } = {}) {
  if (busy) return { ok: false, status: 409, error: 'uav_mission_active' };
  if (!hasState) return { ok: false, status: 409, error: 'uav_state_unknown' };
  const mission = typeof missionState === 'string' ? missionState.trim() : '';
  if (!mission) return { ok: false, status: 409, error: 'uav_state_unknown' };
  if (mission !== 'no_mission') return { ok: false, status: 409, error: 'uav_mission_active' };
  const flight = typeof flightMode === 'string' ? flightMode.trim().toLowerCase() : '';
  if (!flight) return { ok: false, status: 409, error: 'uav_state_unknown' };
  if (flight !== 'unready') return { ok: false, status: 409, error: 'uav_unlocked' };
  return { ok: true };
}

/** 飞行日志只保留非凭据字段。 */
function rtkConfigLogParams(value) {
  return {
    host: value.host,
    port: value.servicePort,
    mountpoint: value.mountpoint,
    tls: value.tls === true,
  };
}

function newRtkConfigTaskId(random = Math.random) {
  const suffix = random().toString(36).slice(2, 12).toUpperCase();
  return `${RTK_CONFIG_TASK_PREFIX}${suffix || 'X'}`;
}

module.exports = {
  RTK_CONFIG_TASK_PREFIX,
  assertRtkConfigPreconditions,
  isRtkMountpoint,
  isRtkPassword,
  isRtkServiceHost,
  isRtkUsername,
  newRtkConfigTaskId,
  parseRtkConfigBody,
  rtkConfigLogParams,
};
