'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

/**
 * Read the SSID of the host's current Wi-Fi association (Windows).
 * Returns null when offline, non-Windows, or detection fails.
 * Never attempts to read the Wi-Fi password.
 */
async function getHostWifiSsid(options = {}) {
  const run = options.execFileAsync || execFileAsync;
  if (process.platform !== 'win32' && !options.force) {
    return null;
  }
  try {
    const { stdout } = await run(
      'netsh',
      ['wlan', 'show', 'interfaces'],
      { windowsHide: true, timeout: options.timeoutMs || 4000, encoding: 'utf8' },
    );
    return parseNetshWlanInterfaces(String(stdout || ''));
  } catch {
    return null;
  }
}

function parseNetshWlanInterfaces(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  let connected = false;
  let ssid = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // English: "State : connected" / Chinese: "状态 : 已连接"
    if (/^(State|状态)\s*:\s*/i.test(line)) {
      const value = line.replace(/^(State|状态)\s*:\s*/i, '').trim().toLowerCase();
      connected =
        value === 'connected' ||
        value === '已连接' ||
        value.startsWith('已连接');
      continue;
    }
    // Prefer "SSID" but skip "BSSID"
    if (/^BSSID\s*:/i.test(line)) continue;
    if (/^(SSID|SSID\s*名称)\s*:\s*/i.test(line) || /^SSID\s*:\s*/i.test(line)) {
      const value = line.replace(/^(SSID\s*名称|SSID)\s*:\s*/i, '').trim();
      if (value) ssid = value;
    }
  }
  if (!ssid) return null;
  // If we never saw a state line, still return SSID when present (some locales omit it).
  if (!connected && /State|状态/i.test(stdout) && !/connected|已连接/i.test(stdout)) {
    return null;
  }
  return ssid;
}

/**
 * Resolve provision credentials: request body wins; blank/omitted falls back to .env.
 * - ssid blank/omitted → env ssid
 * - password omitted/null → env password
 * - password "" (explicit empty string in body) → open network (empty)
 */
function resolveProvisionCredentials(body, defaults = {}) {
  const raw = body && typeof body === 'object' ? body : {};
  const defaultSsid = String(defaults.ssid || '');
  const defaultPassword = String(defaults.password || '');
  const ssid = String(raw.ssid != null ? raw.ssid : '').trim() || defaultSsid;
  const password =
    raw.password === undefined || raw.password === null
      ? defaultPassword
      : String(raw.password);
  return { ssid, password };
}

module.exports = {
  getHostWifiSsid,
  parseNetshWlanInterfaces,
  resolveProvisionCredentials,
};
